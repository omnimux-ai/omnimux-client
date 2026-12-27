/**
 * Unified project-local media persistence helper for workflow extraction and derivation services.
 *
 * Moves or copies validated media files from managed staging directories into
 * `<ProjectRoot>/assets/imported/` or `<ProjectRoot>/artifacts[/<subdir>]/`,
 * enforces symlink-free containment, disk headroom, magic-byte sniffing,
 * SHA-256 deduplication inside the same bucket, and registers the durable ledger
 * entry in `.omnimux/assets.json`.
 */
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectFileMediaUrl, sniffMimeType } from '../../shared/localMedia.ts';
import { assertProjectWriteSafe, isInsideDir, resolveProjectPaths, resolveSafeProjectPath, toProjectRelativePath } from '../../projects/paths.ts';
import { readMediaContentDigest } from '../../projects/mediaRevision.ts';
import type { ProjectAssetsStore, RegisterGeneratedAssetPayload } from '../workspace/ProjectAssetsStore.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';
import { assertDiskSpace, uniqueImportedName, type StatFsFn } from './IngestionPipeline.ts';
import { identifyPastedMedia, sanitizeMediaNameStem } from './MediaBytesIngest.ts';

export type ProjectMediaBucket = 'imported' | 'artifacts';
export type ProjectMediaKind = 'image' | 'video' | 'audio';

export interface PersistProjectMediaInput {
  workspaceId: string;
  sourcePath: string;
  mode?: 'move' | 'copy';
  bucket: ProjectMediaBucket;
  /** Optional relative subdirectory inside `artifacts/` (never allowed to escape). */
  subdir?: string;
  materialType: ProjectMediaKind;
  filename: string;
  mimeType?: string | null;
  durationSec?: number | null;
  lineage?: unknown;
  dedupeBySha256?: boolean;
  signal?: AbortSignal;
}

export interface PersistedProjectMedia {
  relativePath: string;
  relPath: string;
  sha256: string;
  assetId: string;
  url: string;
  destAbs: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
}

export type PersistProjectMediaFn = (
  input: PersistProjectMediaInput,
) => Promise<PersistedProjectMedia | null>;

export interface CreateProjectMediaPersisterDeps {
  resolveProjectRoot: (workspaceId: string) => { path: string } | null;
  assetsStore: Pick<ProjectAssetsStore, 'get' | 'registerGenerated'>;
  statfs?: StatFsFn;
}

const SNIFF_HEAD_BYTES = 4096;
const SUBDIR_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const BLOCKED_MIMES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'application/javascript',
  'text/javascript',
  'text/xml',
  'application/xml',
]);
const BLOCKED_EXTENSIONS = new Set(['.svg', '.svgz', '.html', '.htm', '.xhtml', '.xml', '.js', '.mjs', '.cjs']);
const NON_MEDIA_BODY_RE = /^\s*(?:<!doctype\s|<html[\s>]|<\?xml[\s?]|<svg[\s>]|<head[\s>]|<body[\s>]|<script[\s>]|<Error[\s>]|<\?php)/i;

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/heic': '.heic',
  'image/bmp': '.bmp',
  'image/tiff': '.tiff',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-matroska': '.mkv',
  'video/x-msvideo': '.avi',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac',
  'audio/wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/flac': '.flac',
};

function validateSubdir(subdir: string | undefined): string[] {
  if (!subdir || !subdir.trim()) return [];
  const raw = subdir.trim();
  if (raw.includes('\0') || raw.includes('\\') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new WorkflowStoreError('path-denied', 'invalid media subdirectory');
  }
  const segments = raw.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || !SUBDIR_SEGMENT_RE.test(segment)) {
      throw new WorkflowStoreError('path-denied', 'invalid media subdirectory segment');
    }
  }
  return segments;
}

async function readLeadingBytes(filePath: string, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const handle = await open(filePath, flags);
  try {
    const buf = Buffer.allocUnsafe(SNIFF_HEAD_BYTES);
    let offset = 0;
    while (offset < SNIFF_HEAD_BYTES) {
      const { bytesRead } = await handle.read(buf, offset, SNIFF_HEAD_BYTES - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return offset === SNIFF_HEAD_BYTES ? buf : buf.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

function resolveVerifiedMediaFormat(
  head: Buffer,
  materialType: ProjectMediaKind,
  requestedFilename: string,
  hintMime?: string | null,
): { mimeType: string; extension: string } {
  const ext = extname(requestedFilename).toLowerCase();
  if (BLOCKED_EXTENSIONS.has(ext)) {
    throw new WorkflowStoreError('unsupported-media', 'blocked media file extension');
  }
  const cleanHint = typeof hintMime === 'string'
    ? hintMime.split(';')[0]?.trim().toLowerCase() ?? ''
    : '';
  if (cleanHint && BLOCKED_MIMES.has(cleanHint)) {
    throw new WorkflowStoreError('unsupported-media', 'blocked media content type');
  }
  if (head.length === 0) {
    throw new WorkflowStoreError('unsupported-media', 'media file is empty');
  }
  if (
    head.length >= 2
    && ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff))
  ) {
    throw new WorkflowStoreError('unsupported-media', 'text BOM payload is not allowed');
  }
  const headText = head.subarray(0, Math.min(head.length, 512)).toString('utf8');
  if (NON_MEDIA_BODY_RE.test(headText)) {
    throw new WorkflowStoreError('unsupported-media', 'markup payload is not a valid media file');
  }

  const strict = identifyPastedMedia(head);
  const rawSniffed = strict?.mimeType ?? sniffMimeType(head);
  if (!rawSniffed || BLOCKED_MIMES.has(rawSniffed)) {
    throw new WorkflowStoreError('unsupported-media', 'unrecognized or unsafe media signature');
  }

  // TikTok and similar CDNs serve M4A audio streams inside generic MP4 ftyp=isom containers.
  const effectiveMime =
    materialType === 'audio' && rawSniffed === 'video/mp4' && (cleanHint === 'audio/mp4' || ext === '.m4a')
      ? 'audio/mp4'
      : rawSniffed;

  if (!effectiveMime.startsWith(`${materialType}/`)) {
    throw new WorkflowStoreError(
      'unsupported-media',
      `media content type ${effectiveMime} does not match expected ${materialType}`,
    );
  }
  const extension = EXT_BY_MIME[effectiveMime];
  if (!extension) {
    throw new WorkflowStoreError('unsupported-media', `unsupported media mime type ${effectiveMime}`);
  }
  return { mimeType: effectiveMime, extension };
}

async function unlinkBestEffort(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.warn('[persistProjectMedia] Failed to unlink staging file:', (err as Error)?.message ?? String(err));
    }
  }
}

async function ensureSafeManagedDir(dirPath: string, projectRoot: string, signal?: AbortSignal): Promise<string> {
  const safe = await resolveSafeProjectPath(dirPath, projectRoot, signal, { rejectSymlinks: true });
  await mkdir(safe, { recursive: true });
  return resolveSafeProjectPath(dirPath, projectRoot, signal, { rejectSymlinks: true });
}

async function findExistingBySha256(opts: {
  workspaceId: string;
  projectRoot: string;
  bucketPrefix: string;
  sha256: string;
  materialType: ProjectMediaKind;
  assetsStore: Pick<ProjectAssetsStore, 'get'>;
  signal?: AbortSignal;
}): Promise<{
  item: { id: string; relative_path: string; name: string; mimeType?: string | null; size?: number | null; sizeBytes?: number | null; durationSec?: number | null };
  absPath: string;
  sizeBytes: number;
} | null> {
  let items;
  try {
    items = opts.assetsStore.get(opts.workspaceId).items;
  } catch (err) {
    console.warn('[persistProjectMedia] Could not inspect ledger for dedupe:', (err as Error)?.message ?? String(err));
    return null;
  }
  for (const item of items) {
    if (item.sha256 !== opts.sha256) continue;
    if (item.type !== opts.materialType) continue;
    if (typeof item.relative_path !== 'string' || !item.relative_path.startsWith(opts.bucketPrefix)) continue;
    try {
      const candidateAbs = join(opts.projectRoot, item.relative_path);
      const safeAbs = await resolveSafeProjectPath(candidateAbs, opts.projectRoot, opts.signal, { rejectSymlinks: true });
      const info = await lstat(safeAbs);
      if (info.isSymbolicLink() || !info.isFile() || info.size <= 0) continue;
      return { item, absPath: safeAbs, sizeBytes: info.size };
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        console.debug?.('[persistProjectMedia] Skipping dedupe candidate:', (err as Error)?.message ?? String(err));
      }
    }
  }
  return null;
}

/**
 * Persist one already-downloaded or generated local file into the workspace's bound project directory.
 * Returns `null` when the workspace has no project root (keeps unbound test harnesses backward-compatible).
 */
export async function persistProjectMediaFile(
  input: PersistProjectMediaInput,
  deps: CreateProjectMediaPersisterDeps,
): Promise<PersistedProjectMedia | null> {
  input.signal?.throwIfAborted();
  const bound = deps.resolveProjectRoot(input.workspaceId);
  if (!bound) return null;

  const mode = input.mode ?? 'move';
  const paths = resolveProjectPaths(bound.path);
  const subdirSegments = input.bucket === 'artifacts' ? validateSubdir(input.subdir) : [];
  if (input.bucket === 'imported' && input.subdir && input.subdir.trim()) {
    throw new WorkflowStoreError('path-denied', 'imported bucket does not accept subdir');
  }

  const rawTargetDir = input.bucket === 'imported'
    ? paths.importedDir
    : (subdirSegments.length > 0 ? join(paths.artifactsDir, ...subdirSegments) : paths.artifactsDir);
  if (!isInsideDir(resolve(rawTargetDir), paths.projectRoot)) {
    throw new WorkflowStoreError('path-denied', 'target media directory escapes project root');
  }

  // Validate source file without following symlinks on the leaf.
  const sourceStat = await lstat(input.sourcePath);
  if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
    throw new WorkflowStoreError('not-a-file', 'source media path must be a regular file');
  }

  const head = await readLeadingBytes(input.sourcePath, input.signal);
  const verified = resolveVerifiedMediaFormat(head, input.materialType, input.filename, input.mimeType);
  const sha256 = await readMediaContentDigest(input.sourcePath, input.signal);
  const sizeBytes = sourceStat.size;
  const durationSec = typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) && input.durationSec >= 0
    ? input.durationSec
    : null;

  const bucketPrefix = input.bucket === 'imported'
    ? 'assets/imported/'
    : (subdirSegments.length > 0 ? `artifacts/${subdirSegments.join('/')}/` : 'artifacts/');

  if (input.dedupeBySha256 !== false) {
    const existing = await findExistingBySha256({
      workspaceId: input.workspaceId,
      projectRoot: paths.projectRoot,
      bucketPrefix,
      sha256,
      materialType: input.materialType,
      assetsStore: deps.assetsStore,
      signal: input.signal,
    });
    if (existing) {
      if (mode === 'move' && resolve(input.sourcePath) !== resolve(existing.absPath)) {
        await unlinkBestEffort(input.sourcePath);
      }
      return {
        relativePath: existing.item.relative_path,
        relPath: existing.item.relative_path,
        sha256,
        assetId: existing.item.id,
        url: projectFileMediaUrl(input.workspaceId, existing.item.relative_path, sha256),
        destAbs: existing.absPath,
        name: existing.item.name,
        mimeType: existing.item.mimeType || verified.mimeType,
        sizeBytes: existing.sizeBytes,
        durationSec: durationSec ?? existing.item.durationSec ?? null,
      };
    }
  }

  assertDiskSpace(paths.projectRoot, sizeBytes, deps.statfs);
  const safeTargetDir = await ensureSafeManagedDir(rawTargetDir, paths.projectRoot, input.signal);
  await ensureSafeManagedDir(paths.metaDir, paths.projectRoot, input.signal);
  const realProjectRoot = await realpath(paths.projectRoot);

  const rawStem = sanitizeMediaNameStem(input.filename || basename(input.sourcePath), input.materialType);
  const uniqueName = uniqueImportedName(safeTargetDir, `${rawStem}${verified.extension}`);
  const destAbs = join(rawTargetDir, uniqueName);
  const safeDest = await resolveSafeProjectPath(destAbs, paths.projectRoot, input.signal, { rejectSymlinks: true });
  const relativePath = toProjectRelativePath(realProjectRoot, safeDest);

  const tmpDest = join(rawTargetDir, `.persist-${randomUUID()}.tmp`);
  let published = false;
  let movedDirectly = false;
  try {
    input.signal?.throwIfAborted();
    if (mode === 'move') {
      try {
        await rename(input.sourcePath, safeDest);
        movedDirectly = true;
        published = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'EXDEV') throw err;
      }
    }
    if (!movedDirectly) {
      await resolveSafeProjectPath(tmpDest, paths.projectRoot, input.signal, { rejectSymlinks: true });
      await copyFile(input.sourcePath, tmpDest, constants.COPYFILE_EXCL);
      input.signal?.throwIfAborted();
      await resolveSafeProjectPath(destAbs, paths.projectRoot, input.signal, { rejectSymlinks: true });
      try {
        await link(tmpDest, safeDest);
        published = true;
        await unlinkBestEffort(tmpDest);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EINVAL' || code === 'EXDEV') {
          await rename(tmpDest, safeDest);
          published = true;
        } else {
          throw err;
        }
      }
      if (mode === 'move' && resolve(input.sourcePath) !== resolve(safeDest)) {
        await unlinkBestEffort(input.sourcePath);
      }
    }

    assertProjectWriteSafe(safeDest, realProjectRoot);
    const registerPayload: RegisterGeneratedAssetPayload = {
      relative_path: relativePath,
      name: uniqueName,
      type: input.materialType,
      size: sizeBytes,
      mimeType: verified.mimeType,
      durationSec,
      sha256,
      ...(input.lineage !== undefined ? { lineage: input.lineage } : {}),
    };
    const document = deps.assetsStore.registerGenerated(input.workspaceId, registerPayload);
    const assetId = document.items.find((row) => row.relative_path === relativePath)?.id ?? uniqueName;
    return {
      relativePath,
      relPath: relativePath,
      sha256,
      assetId,
      url: projectFileMediaUrl(input.workspaceId, relativePath, sha256),
      destAbs: safeDest,
      name: uniqueName,
      mimeType: verified.mimeType,
      sizeBytes,
      durationSec,
    };
  } catch (err) {
    if (!published) {
      await unlinkBestEffort(tmpDest);
    }
    if (err instanceof WorkflowStoreError) throw err;
    throw err;
  } finally {
    await unlinkBestEffort(tmpDest);
  }
}

export function createProjectMediaPersister(
  deps: CreateProjectMediaPersisterDeps,
): PersistProjectMediaFn {
  return (input) => persistProjectMediaFile(input, deps);
}
