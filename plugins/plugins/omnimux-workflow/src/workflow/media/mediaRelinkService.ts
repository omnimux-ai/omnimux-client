/**
 * Bounded workspace content-hash media self-healing service (Issue #711).
 *
 * Security invariants:
 * - Derives project root strictly server-side from `resolveAssetsRoot(workspaceId)`.
 * - Verifies all relative paths with `resolveProjectRelPath` + `resolveSafeProjectPath(..., { rejectSymlinks: true })`.
 * - Refuses symlinks (files and directories), SVG/HTML/script payloads, and sensitive dotfiles (`.env*`, `.ssh`, etc.).
 * - Enforces hard recursion depth, directory entry, file byte size, and hash candidate caps.
 */
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { CanvasWorkspaceSnapshot, MaterialType } from '../../shared/canvasTypes.ts';
import {
  applyWorkspaceMediaRelink,
  collectRelinkableMediaTargets,
  extensionOf,
  isAllowedImportedMedia,
  LOCAL_FILE_PROBE_LIMIT,
  materialTypeFromFilename,
  mimeFromFilename,
  normalizeSafeRelPath,
  normalizeSha256,
  projectFileMediaUrl,
  type WorkspaceMediaRelinkItem,
  type WorkspaceMediaRelinkTarget,
} from '../../shared/localMedia.ts';
import { readMediaIntegrity } from '../../projects/mediaRevision.ts';
import { isInsideDir, ProjectPathError, resolveProjectRelPath, resolveSafeProjectPath } from '../../projects/paths.ts';
import type { ProjectAssetsStore } from '../workspace/ProjectAssetsStore.ts';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';

export const DEFAULT_RELINK_MAX_DEPTH = 8;
export const HARD_RELINK_MAX_DEPTH = 12;
export const DEFAULT_RELINK_MAX_ENTRIES = 4000;
export const DEFAULT_RELINK_MAX_HASH_CANDIDATES = 128;
export const DEFAULT_RELINK_MAX_FILE_BYTES = 512 * 1024 * 1024;
export const MAX_RELINK_TARGETS = LOCAL_FILE_PROBE_LIMIT;

const SKIPPED_DIR_NAMES = new Set([
  '.git',
  '.omnimux',
  'node_modules',
  '.Trash',
  '.DS_Store',
  '.ssh',
  '.aws',
  '.gnupg',
]);

const SKIPPED_DIR_NAMES_LOWER = new Set(
  Array.from(SKIPPED_DIR_NAMES, (name) => name.toLowerCase()),
);

const TEXT_LIKE_EXTENSIONS = new Set(['txt', 'md', 'json']);

function isBlockedSegmentName(segment: string): boolean {
  const lower = segment.trim().toLowerCase();
  return SKIPPED_DIR_NAMES_LOWER.has(lower) || lower === '.env' || lower.startsWith('.env.');
}

function hasBlockedPathSegment(rel: string): boolean {
  const safe = normalizeSafeRelPath(rel);
  if (!safe) return true;
  return safe.split('/').some((segment) => isBlockedSegmentName(segment));
}

const BLOCKED_MEDIA_MIMES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'application/javascript',
  'text/javascript',
]);

const BLOCKED_EXTENSIONS = new Set([
  'svg',
  'svgz',
  'html',
  'htm',
  'xhtml',
  'js',
  'mjs',
  'cjs',
]);

export interface RelinkBounds {
  maxDepth: number;
  maxEntriesVisited: number;
  maxHashCandidates: number;
  maxFileSizeBytes: number;
}

export interface MediaRelinkServiceDeps {
  store: WorkspaceStore;
  assetsStore: Pick<ProjectAssetsStore, 'get'>;
  resolveAssetsRoot: (workspaceId: string) => { path: string } | null;
  bounds?: Partial<RelinkBounds>;
}

export interface RelinkWorkspaceMediaOptions {
  targets?: WorkspaceMediaRelinkTarget[];
  apply?: boolean;
  expectedVersion?: number;
  signal?: AbortSignal;
}

export interface RelinkWorkspaceMediaResult {
  items: WorkspaceMediaRelinkItem[];
  relinkedCount: number;
  missingCount: number;
  mismatchCount: number;
  truncated: boolean;
  workspace?: CanvasWorkspaceSnapshot;
}

interface NormalizedRelinkTarget {
  nodeId: string;
  rel?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  originalName?: string;
  materialType?: MaterialType;
  hadMismatchAtRel?: boolean;
}

interface InspectedCandidate {
  rel: string;
  abs: string;
  digest: string;
  size: number;
  mimeType?: string;
  name: string;
}

function isBlockedExtensionOrMime(nameOrPath: string, mime?: string | null): boolean {
  const ext = extensionOf(nameOrPath);
  if (ext && BLOCKED_EXTENSIONS.has(ext)) return true;
  if (!mime) return false;
  const clean = mime.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return BLOCKED_MEDIA_MIMES.has(clean);
}

async function hasBlockedMarkupHead(filePath: string, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(filePath, flags);
    const buf = Buffer.allocUnsafe(2048);
    const { bytesRead } = await handle.read(buf, 0, 2048, 0);
    if (bytesRead <= 0) return false;
    // Reject UTF-16 / UTF-32 BOM encoded payloads (commonly used to evade ASCII HTML/script sniffing).
    if (
      bytesRead >= 2
      && (
        (buf[0] === 0xff && buf[1] === 0xfe)
        || (buf[0] === 0xfe && buf[1] === 0xff)
      )
    ) {
      return true;
    }
    if (
      bytesRead >= 4
      && buf[0] === 0x00
      && buf[1] === 0x00
      && buf[2] === 0xfe
      && buf[3] === 0xff
    ) {
      return true;
    }
    // Strip UTF-8 BOM if present before stripping leading whitespace/comments/PIs.
    const offset = (
      bytesRead >= 3
      && buf[0] === 0xef
      && buf[1] === 0xbb
      && buf[2] === 0xbf
    ) ? 3 : 0;
    let head = buf.subarray(offset, bytesRead).toString('utf8').toLowerCase();
    while (true) {
      const trimmed = head.trimStart();
      if (trimmed.startsWith('<!--')) {
        const closeIdx = trimmed.indexOf('-->', 4);
        if (closeIdx === -1) {
          return /<(?:html|svg|script|!doctype\s+html)\b/.test(trimmed);
        }
        head = trimmed.slice(closeIdx + 3);
        continue;
      }
      if (trimmed.startsWith('<?')) {
        const closeIdx = trimmed.indexOf('?>', 2);
        if (closeIdx === -1) {
          return trimmed.includes('<svg') || trimmed.includes('<html') || trimmed.includes('<script');
        }
        head = trimmed.slice(closeIdx + 2);
        continue;
      }
      head = trimmed;
      break;
    }
    return head.startsWith('<!doctype html')
      || head.startsWith('<html')
      || head.startsWith('<svg')
      || head.startsWith('<script');
  } catch (err) {
    if (signal?.aborted) throw err;
    console.warn('[mediaRelinkService] failed reading file head:', err instanceof Error ? err.message : String(err));
    return true;
  } finally {
    if (handle) {
      await handle.close().catch((err) => {
        console.warn('[mediaRelinkService] failed closing file handle:', err instanceof Error ? err.message : String(err));
      });
    }
  }
}

async function inspectSafeWorkspaceCandidate(
  projectRoot: string,
  physicalRoot: string,
  rel: string,
  maxFileSizeBytes: number,
  signal?: AbortSignal,
): Promise<InspectedCandidate | null> {
  signal?.throwIfAborted();
  if (hasBlockedPathSegment(rel) || isBlockedExtensionOrMime(rel) || !isAllowedImportedMedia(rel)) {
    return null;
  }

  let safeAbs: string;
  try {
    const abs = resolveProjectRelPath(projectRoot, rel);
    safeAbs = await resolveSafeProjectPath(abs, projectRoot, signal, { rejectSymlinks: true });
  } catch (err) {
    if (err instanceof ProjectPathError) {
      return null;
    }
    throw err;
  }
  signal?.throwIfAborted();
  if (!isInsideDir(safeAbs, physicalRoot) || safeAbs === physicalRoot) {
    return null;
  }

  let linfo;
  let binfo;
  try {
    linfo = await lstat(safeAbs);
    if (linfo.isSymbolicLink() || !linfo.isFile()) return null;
    binfo = await stat(safeAbs, { bigint: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return null;
    throw err;
  }
  signal?.throwIfAborted();

  const numericSize = Number(binfo.size);
  if (!binfo.isFile() || !Number.isFinite(numericSize) || numericSize <= 0 || numericSize > maxFileSizeBytes) {
    return null;
  }

  let integrity;
  try {
    integrity = await readMediaIntegrity(safeAbs, signal, binfo);
  } catch (err) {
    if (signal?.aborted) throw err;
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || (err instanceof Error && err.message === 'media-changed')) {
      return null;
    }
    console.warn('[mediaRelinkService] failed reading candidate integrity:', err instanceof Error ? err.message : String(err));
    return null;
  }

  const ext = extensionOf(rel);
  if (TEXT_LIKE_EXTENSIONS.has(ext)) {
    if (integrity.sniffedMime) return null;
  } else if (!integrity.sniffedMime) {
    return null;
  }
  const mimeType = integrity.sniffedMime ?? mimeFromFilename(basename(rel));
  if (isBlockedExtensionOrMime(rel, mimeType) || !isAllowedImportedMedia(rel, mimeType ?? '')) {
    return null;
  }
  if (await hasBlockedMarkupHead(safeAbs, signal)) {
    return null;
  }

  return {
    rel,
    abs: safeAbs,
    digest: integrity.digest,
    size: integrity.size,
    ...(mimeType ? { mimeType } : {}),
    name: basename(rel),
  };
}

function candidateRankTuple(candidate: InspectedCandidate, target: NormalizedRelinkTarget): [number, number, number, string] {
  const originalBase = target.originalName ? basename(target.originalName).toLowerCase() : '';
  const nameMatch = originalBase && candidate.name.toLowerCase() === originalBase ? 0 : 1;
  const preferredDir = candidate.rel.startsWith('assets/') || candidate.rel.startsWith('artifacts/') ? 0 : 1;
  const depth = candidate.rel.split('/').length;
  return [nameMatch, preferredDir, depth, candidate.rel];
}

function pickBestCandidate(candidates: InspectedCandidate[], target: NormalizedRelinkTarget): InspectedCandidate | undefined {
  if (candidates.length === 0) return undefined;
  let best = candidates[0]!;
  let bestTuple = candidateRankTuple(best, target);
  for (let i = 1; i < candidates.length; i++) {
    const cand = candidates[i]!;
    const tuple = candidateRankTuple(cand, target);
    const better =
      tuple[0] < bestTuple[0]
      || (tuple[0] === bestTuple[0] && (
        tuple[1] < bestTuple[1]
        || (tuple[1] === bestTuple[1] && (
          tuple[2] < bestTuple[2]
          || (tuple[2] === bestTuple[2] && tuple[3].localeCompare(bestTuple[3], 'en') < 0)
        ))
      ));
    if (better) {
      best = cand;
      bestTuple = tuple;
    }
  }
  return best;
}

function dirSortPriority(name: string, depth: number): number {
  if (depth === 0 && name === 'assets') return 0;
  if (depth === 0 && name === 'artifacts') return 1;
  return 2;
}

function validateBounds(raw?: Partial<RelinkBounds>): RelinkBounds {
  const maxDepthRaw = raw?.maxDepth ?? DEFAULT_RELINK_MAX_DEPTH;
  const maxDepth = Math.max(0, Math.min(HARD_RELINK_MAX_DEPTH, Math.floor(maxDepthRaw)));
  const maxEntriesVisited = Math.max(1, Math.floor(raw?.maxEntriesVisited ?? DEFAULT_RELINK_MAX_ENTRIES));
  const maxHashCandidates = Math.max(1, Math.floor(raw?.maxHashCandidates ?? DEFAULT_RELINK_MAX_HASH_CANDIDATES));
  const maxFileSizeBytes = Math.max(1, Math.floor(raw?.maxFileSizeBytes ?? DEFAULT_RELINK_MAX_FILE_BYTES));
  return { maxDepth, maxEntriesVisited, maxHashCandidates, maxFileSizeBytes };
}

function normalizeRequestedTargets(rawTargets: WorkspaceMediaRelinkTarget[]): NormalizedRelinkTarget[] {
  if (rawTargets.length > MAX_RELINK_TARGETS) {
    throw new WorkflowStoreError('invalid-args', `targets exceeds limit (${String(MAX_RELINK_TARGETS)})`);
  }
  const seen = new Set<string>();
  const out: NormalizedRelinkTarget[] = [];
  for (const row of rawTargets) {
    const nodeId = typeof row.nodeId === 'string' ? row.nodeId.trim() : '';
    if (!nodeId || nodeId.length > 256 || seen.has(nodeId)) {
      throw new WorkflowStoreError('invalid-args', 'each target must have a unique non-empty nodeId');
    }
    seen.add(nodeId);

    const rawRel = row.relativePath ?? row.relPath;
    let rel: string | undefined;
    if (rawRel !== undefined) {
      rel = normalizeSafeRelPath(rawRel);
      if (!rel) {
        throw new WorkflowStoreError('path-denied', 'target relative path must stay inside project root');
      }
    }
    if (row.relativePath !== undefined && row.relPath !== undefined) {
      const a = normalizeSafeRelPath(row.relativePath);
      const b = normalizeSafeRelPath(row.relPath);
      if (!a || !b || a !== b) {
        throw new WorkflowStoreError('invalid-args', 'target relPath and relativePath do not match');
      }
    }

    let sha256: string | undefined;
    if (row.sha256 !== undefined) {
      sha256 = normalizeSha256(row.sha256);
      if (!sha256) {
        throw new WorkflowStoreError('invalid-args', 'target sha256 must be a 64-character hex digest');
      }
    }

    const sizeBytes =
      typeof row.sizeBytes === 'number' && Number.isFinite(row.sizeBytes) && row.sizeBytes >= 0
        ? row.sizeBytes
        : undefined;
    const assetId = typeof row.assetId === 'string' && row.assetId.trim() ? row.assetId.trim() : undefined;
    const originalName = typeof row.originalName === 'string' && row.originalName.trim() ? row.originalName.trim() : undefined;
    out.push({
      nodeId,
      ...(rel ? { rel } : {}),
      ...(sha256 ? { sha256 } : {}),
      ...(assetId ? { assetId } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(originalName ? { originalName } : {}),
      ...(row.materialType ? { materialType: row.materialType } : {}),
    });
  }
  return out;
}

export function createMediaRelinkService(deps: MediaRelinkServiceDeps) {
  const bounds = validateBounds(deps.bounds);

  async function relinkWorkspaceMedia(
    workspaceId: string,
    opts: RelinkWorkspaceMediaOptions = {},
  ): Promise<RelinkWorkspaceMediaResult> {
    const signal = opts.signal;
    signal?.throwIfAborted();

    const snapshot = deps.store.get(workspaceId);
    const boundRoot = deps.resolveAssetsRoot(workspaceId);
    if (!boundRoot?.path) {
      throw new WorkflowStoreError('project-required', `workspace ${workspaceId} is not bound to a local project`);
    }

    let physicalRoot: string;
    try {
      const rootStat = await lstat(boundRoot.path);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        throw new WorkflowStoreError('path-denied', 'workspace project root cannot be resolved safely');
      }
      physicalRoot = await realpath(boundRoot.path);
    } catch (err) {
      if (err instanceof WorkflowStoreError) throw err;
      throw new WorkflowStoreError('project-required', 'workspace project root is unavailable on disk');
    }

    const requested = opts.targets !== undefined
      ? normalizeRequestedTargets(opts.targets)
      : normalizeRequestedTargets(
          collectRelinkableMediaTargets(snapshot.nodes, { workspaceId, includeMissingExternal: true })
            .slice(0, MAX_RELINK_TARGETS),
        );

    const resultsByNodeId = new Map<string, WorkspaceMediaRelinkItem>();
    const unresolved: NormalizedRelinkTarget[] = [];

    // Phase 1: direct relPath verification
    for (const target of requested) {
      signal?.throwIfAborted();
      if (!target.rel) {
        if (target.sha256) {
          unresolved.push(target);
        } else {
          resultsByNodeId.set(target.nodeId, {
            nodeId: target.nodeId,
            status: 'missing',
            exists: false,
            relinked: false,
          });
        }
        continue;
      }

      const candidate = await inspectSafeWorkspaceCandidate(
        physicalRoot,
        physicalRoot,
        target.rel,
        bounds.maxFileSizeBytes,
        signal,
      );
      if (candidate) {
        if (!target.sha256 || candidate.digest === target.sha256) {
          resultsByNodeId.set(target.nodeId, {
            nodeId: target.nodeId,
            status: 'ok',
            exists: true,
            relinked: false,
            relativePath: candidate.rel,
            relPath: candidate.rel,
            sha256: candidate.digest,
            mediaUrl: projectFileMediaUrl(workspaceId, candidate.rel, candidate.digest),
            ...(target.assetId ? { assetId: target.assetId } : {}),
            name: candidate.name,
            sizeBytes: candidate.size,
            ...(candidate.mimeType ? { mimeType: candidate.mimeType } : {}),
          });
          continue;
        }
        target.hadMismatchAtRel = true;
        unresolved.push(target);
        continue;
      }

      if (target.sha256) {
        unresolved.push(target);
      } else {
        resultsByNodeId.set(target.nodeId, {
          nodeId: target.nodeId,
          status: 'missing',
          exists: false,
          relinked: false,
          previousRelPath: target.rel,
        });
      }
    }

    // Read workspace ledger for fast-path relink & assetId enrichment
    const ledgerItems = (() => {
      try {
        return deps.assetsStore.get(workspaceId).items;
      } catch (err) {
        console.warn('[mediaRelinkService] could not read project assets ledger:', err instanceof Error ? err.message : String(err));
        return [];
      }
    })();
    const ledgerAssetIdByRel = new Map<string, string>();
    for (const item of ledgerItems) {
      const rel = normalizeSafeRelPath(item.relative_path);
      if (rel && item.id) ledgerAssetIdByRel.set(rel, item.id);
    }

    // Phase 2: project ledger fast-path by sha256 or assetId
    const stillUnresolved: NormalizedRelinkTarget[] = [];
    for (const target of unresolved) {
      signal?.throwIfAborted();
      const targetDigest = target.sha256;
      if (!targetDigest) {
        stillUnresolved.push(target);
        continue;
      }

      const ledgerCandidates = ledgerItems.filter((item) => {
        const itemDigest = normalizeSha256(item.sha256);
        return itemDigest === targetDigest || (target.assetId !== undefined && item.id === target.assetId);
      });

      const verifiedMatches: Array<{ candidate: InspectedCandidate; ledgerAssetId?: string }> = [];
      for (const ledgerItem of ledgerCandidates) {
        const rel = normalizeSafeRelPath(ledgerItem.relative_path);
        if (!rel) continue;
        const inspected = await inspectSafeWorkspaceCandidate(
          physicalRoot,
          physicalRoot,
          rel,
          bounds.maxFileSizeBytes,
          signal,
        );
        if (inspected && inspected.digest === targetDigest) {
          verifiedMatches.push({ candidate: inspected, ledgerAssetId: ledgerItem.id });
        }
      }

      if (verifiedMatches.length > 0) {
        const best = pickBestCandidate(verifiedMatches.map((entry) => entry.candidate), target)!;
        const matchedLedger = verifiedMatches.find((entry) => entry.candidate.rel === best.rel);
        const assetId = matchedLedger?.ledgerAssetId ?? target.assetId ?? ledgerAssetIdByRel.get(best.rel);
        resultsByNodeId.set(target.nodeId, {
          nodeId: target.nodeId,
          status: 'relinked',
          exists: true,
          relinked: true,
          ...(target.rel ? { previousRelPath: target.rel } : {}),
          relativePath: best.rel,
          relPath: best.rel,
          sha256: best.digest,
          mediaUrl: projectFileMediaUrl(workspaceId, best.rel, best.digest),
          ...(assetId ? { assetId } : {}),
          name: best.name,
          sizeBytes: best.size,
          ...(best.mimeType ? { mimeType: best.mimeType } : {}),
        });
      } else {
        stillUnresolved.push(target);
      }
    }

    // Phase 3: bounded single-pass recursive walk by content digest
    let truncated = false;
    if (stillUnresolved.length > 0) {
      const wantedDigests = new Map<string, NormalizedRelinkTarget[]>();
      for (const target of stillUnresolved) {
        if (!target.sha256) continue;
        const bucket = wantedDigests.get(target.sha256) ?? [];
        bucket.push(target);
        wantedDigests.set(target.sha256, bucket);
      }

      const foundByDigest = new Map<string, InspectedCandidate[]>();
      let entriesVisited = 0;
      let hashCandidates = 0;
      let hitBudgetLimit = false;
      let hitDepthLimit = false;
      const queue: Array<{ dirAbs: string; relPrefix: string; depth: number }> = [
        { dirAbs: physicalRoot, relPrefix: '', depth: 0 },
      ];

      while (queue.length > 0 && !hitBudgetLimit) {
        signal?.throwIfAborted();
        const { dirAbs, relPrefix, depth } = queue.shift()!;
        let entries;
        try {
          entries = await readdir(dirAbs, { withFileTypes: true });
        } catch (err) {
          console.warn('[mediaRelinkService] skipping unreadable directory:', err instanceof Error ? err.message : String(err));
          continue;
        }
        entries.sort((a, b) => {
          const pa = dirSortPriority(a.name, depth);
          const pb = dirSortPriority(b.name, depth);
          if (pa !== pb) return pa - pb;
          return a.name.localeCompare(b.name, 'en');
        });

        for (const entry of entries) {
          signal?.throwIfAborted();
          entriesVisited += 1;
          if (entriesVisited > bounds.maxEntriesVisited) {
            hitBudgetLimit = true;
            break;
          }
          if (isBlockedSegmentName(entry.name)) {
            continue;
          }
          // Reject EVERY symlink (both directories and files).
          if (entry.isSymbolicLink()) {
            continue;
          }

          const entryRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
          const entryAbs = join(dirAbs, entry.name);
          let entryLstat;
          try {
            entryLstat = await lstat(entryAbs);
          } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code === 'ENOENT' || code === 'EACCES') continue;
            throw err;
          }
          if (entryLstat.isSymbolicLink()) {
            continue;
          }

          if (entryLstat.isDirectory()) {
            let entryReal: string;
            try {
              entryReal = await realpath(entryAbs);
            } catch (err) {
              console.warn('[mediaRelinkService] could not resolve subdirectory:', err instanceof Error ? err.message : String(err));
              continue;
            }
            if (!isInsideDir(entryReal, physicalRoot)) continue;
            if (depth + 1 <= bounds.maxDepth) {
              queue.push({ dirAbs: entryReal, relPrefix: entryRel, depth: depth + 1 });
            } else {
              // Skip only this deeper subtree without halting remaining shallower siblings.
              hitDepthLimit = true;
            }
            continue;
          }

          if (!entryLstat.isFile()) continue;
          if (isBlockedExtensionOrMime(entry.name) || !isAllowedImportedMedia(entry.name)) continue;
          if (entryLstat.size <= 0 || entryLstat.size > bounds.maxFileSizeBytes) continue;

          const candMaterialType = materialTypeFromFilename(entry.name);
          const matchesPreFilter = stillUnresolved.some((target) => {
            if (!target.sha256) return false;
            const sizeOk = target.sizeBytes === undefined || target.sizeBytes === entryLstat.size;
            const typeOk = !target.materialType || !candMaterialType || target.materialType === candMaterialType;
            return sizeOk && typeOk;
          });
          if (!matchesPreFilter) continue;

          if (hashCandidates >= bounds.maxHashCandidates) {
            hitBudgetLimit = true;
            break;
          }
          hashCandidates += 1;

          const inspected = await inspectSafeWorkspaceCandidate(
            physicalRoot,
            physicalRoot,
            entryRel,
            bounds.maxFileSizeBytes,
            signal,
          );
          if (!inspected) continue;
          if (wantedDigests.has(inspected.digest)) {
            const matches = foundByDigest.get(inspected.digest) ?? [];
            matches.push(inspected);
            foundByDigest.set(inspected.digest, matches);
          }
        }
      }

      const wasTruncated = hitBudgetLimit || hitDepthLimit;
      let anyRemainingUnresolved = false;
      for (const target of stillUnresolved) {
        const matches = target.sha256 ? foundByDigest.get(target.sha256) ?? [] : [];
        const best = pickBestCandidate(matches, target);
        if (best) {
          const assetId = target.assetId ?? ledgerAssetIdByRel.get(best.rel);
          resultsByNodeId.set(target.nodeId, {
            nodeId: target.nodeId,
            status: 'relinked',
            exists: true,
            relinked: true,
            ...(target.rel ? { previousRelPath: target.rel } : {}),
            relativePath: best.rel,
            relPath: best.rel,
            sha256: best.digest,
            mediaUrl: projectFileMediaUrl(workspaceId, best.rel, best.digest),
            ...(assetId ? { assetId } : {}),
            name: best.name,
            sizeBytes: best.size,
            ...(best.mimeType ? { mimeType: best.mimeType } : {}),
          });
        } else {
          anyRemainingUnresolved = true;
          resultsByNodeId.set(target.nodeId, {
            nodeId: target.nodeId,
            status: target.hadMismatchAtRel ? 'mismatch' : 'missing',
            exists: Boolean(target.hadMismatchAtRel),
            relinked: false,
            ...(target.rel ? { previousRelPath: target.rel } : {}),
            ...(target.sha256 && !target.hadMismatchAtRel ? { sha256: target.sha256 } : {}),
            ...(wasTruncated ? { truncated: true } : {}),
          });
        }
      }
      truncated = wasTruncated && anyRemainingUnresolved;
    }

    const items = requested.map((target) => resultsByNodeId.get(target.nodeId)!);
    const relinkedCount = items.filter((item) => item.status === 'relinked').length;
    const missingCount = items.filter((item) => item.status === 'missing').length;
    const mismatchCount = items.filter((item) => item.status === 'mismatch').length;

    let savedWorkspace: CanvasWorkspaceSnapshot | undefined;
    if (opts.apply === true) {
      const latest = deps.store.get(workspaceId);
      if (opts.expectedVersion !== undefined && latest.version !== opts.expectedVersion) {
        throw new WorkflowStoreError(
          'version_conflict',
          `workspace ${workspaceId} moved on: expected ${String(opts.expectedVersion)}, current ${String(latest.version)}`,
          { current: latest.version },
        );
      }
      const patchedNodes = applyWorkspaceMediaRelink(latest.nodes, items, workspaceId);
      const changed = patchedNodes.some((node, index) => node !== latest.nodes[index]);
      if (changed) {
        const result = deps.store.save(workspaceId, {
          expectedVersion: opts.expectedVersion ?? latest.version,
          nodes: patchedNodes,
          edges: latest.edges,
        });
        savedWorkspace = result.snapshot;
      } else {
        savedWorkspace = latest;
      }
    }

    return {
      items,
      relinkedCount,
      missingCount,
      mismatchCount,
      truncated,
      ...(savedWorkspace ? { workspace: savedWorkspace } : {}),
    };
  }

  return {
    relinkWorkspaceMedia,
  };
}

export function sha256HexOfBuffer(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
