/**
 * Shared host-side media source resolver for workflow agent tools.
 * Resolves local file paths, workspace/public URLs, project ledger assets,
 * and global asset-library references into canonical MaterialNode import data.
 */

import { homedir } from 'node:os';
import { realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { withRegularFile } from '../../projects/asyncFiles.ts';
import { readMediaContentDigest } from '../../projects/mediaRevision.ts';
import { isInsideDir, ProjectPathError, resolveSafeProjectPath, toProjectRelativePath } from '../../projects/paths.ts';
import type { MaterialType } from '../../shared/canvasTypes.ts';
import {
  buildImportedMediaData,
  displayNameOf,
  extensionOf,
  isAllowedImportedMedia,
  localFilePathFromUrl,
  looksAbsolutePath,
  materialTypeFromFilename,
  mimeFromFilename,
  normalizeSha256,
  preserveProjectFileMediaRevision,
  projectFileMediaUrl,
} from '../../shared/localMedia.ts';
import { projectRelativePathFromMediaUrl } from '../execution/executionMediaSource.ts';
import { identifyPastedMedia } from '../ingest/MediaBytesIngest.ts';
import { isSafeHttpUrlLexical } from '../videoExtraction/urlGuard.ts';
import { probeMediaDuration, type ProbeMediaDurationResult } from '../media/probeMediaDuration.ts';
import type { FetchLibraryDetail, ProjectAssetsStore } from '../workspace/ProjectAssetsStore.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';

export type MediaSourceInput =
  | string
  | {
      path?: string;
      url?: string;
      assetId?: string;
      fileId?: string;
    };

export interface ResolveMediaSourceDeps {
  workspaceId: string;
  materialType: Exclude<MaterialType, 'text'>;
  sessionId?: string;
  assetsStore?: ProjectAssetsStore;
  fetchLibraryDetail?: FetchLibraryDetail;
  resolveProjectRoot?: (workspaceId: string) => { path: string } | null;
  signal?: AbortSignal;
  probeDuration?: (filePath: string, signal?: AbortSignal) => Promise<ProbeMediaDurationResult>;
  resolveMediaReference?: (
    rawRef: string,
    auth?: { sessionId?: string },
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean; path?: string; unwrappedPath?: string; reason?: string; message?: string }>;
}

export type ResolveMediaSourceResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: string; message: string };

const ALLOWED_SOURCE_KEYS = new Set(['path', 'url', 'assetId', 'fileId']);
const SENSITIVE_PATH_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.env', 'id_rsa', 'id_ed25519']);
const BLOCKED_MEDIA_MIMES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'application/javascript',
  'text/javascript',
]);
const BLOCKED_EXTENSIONS = new Set(['svg', 'svgz', 'html', 'htm', 'xhtml', 'js', 'mjs', 'cjs']);
const SNIFF_HEAD_BYTES = 4096;
const VALID_BMP_DIB_SIZES = new Set([12, 40, 52, 56, 64, 108, 124]);
const DISALLOWED_URL_SCHEME_RE = /^(?:blob|data|javascript|file|vbscript):/i;
const WORKSPACE_FILE_PATH_RE = /^\/omnimux-workflow\/api\/workspaces\/[^/]+\/file$/;

function fail(error: string, message: string): { ok: false; error: string; message: string } {
  return { ok: false, error, message };
}

function isSensitivePath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, '/');
  if (/^\/(?:private\/)?(?:etc|var\/run|proc|sys|dev)(?:\/|$)/i.test(normalized)) {
    return true;
  }
  const segments = normalized.split('/').filter(Boolean);
  return segments.some((seg) => {
    const lower = seg.toLowerCase();
    return SENSITIVE_PATH_SEGMENTS.has(lower) || lower.startsWith('.env.');
  });
}

function isBlockedMimeOrExtension(filePathOrName: string, mime?: string | null): boolean {
  const normalizedMime = typeof mime === 'string' ? mime.split(';')[0]?.trim().toLowerCase() ?? '' : '';
  if (normalizedMime && BLOCKED_MEDIA_MIMES.has(normalizedMime)) return true;
  const ext = extensionOf(filePathOrName);
  return Boolean(ext && BLOCKED_EXTENSIONS.has(ext));
}

function isValidBmpHeader(head: Uint8Array, fileSize: number): boolean {
  if (head.length < 26 || fileSize < 26) return false;
  if (head[0] !== 0x42 || head[1] !== 0x4d) return false;
  if (head[6] !== 0 || head[7] !== 0 || head[8] !== 0 || head[9] !== 0) return false;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const pixelOffset = view.getUint32(10, true);
  const dibSize = view.getUint32(14, true);
  if (!VALID_BMP_DIB_SIZES.has(dibSize)) return false;
  return pixelOffset >= 14 + dibSize && pixelOffset <= fileSize;
}

function isValidMp3Header(head: Uint8Array): boolean {
  if (head.length < 4) return false;
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) {
    return head.length >= 10
      && head[3]! < 0xff
      && head[4]! < 0xff
      && (head[6]! & 0x80) === 0
      && (head[7]! & 0x80) === 0
      && (head[8]! & 0x80) === 0
      && (head[9]! & 0x80) === 0;
  }
  // Reject UTF-16LE BOM (0xFF 0xFE) which otherwise resembles an MPEG frame sync.
  if (head[0] === 0xff && head[1] === 0xfe) return false;
  if (head[0] !== 0xff || (head[1]! & 0xe0) !== 0xe0) return false;
  const mpegVersion = (head[1]! >> 3) & 0x03;
  const layer = (head[1]! >> 1) & 0x03;
  const bitrateIdx = (head[2]! >> 4) & 0x0f;
  const sampleRateIdx = (head[2]! >> 2) & 0x03;
  return mpegVersion !== 0x01 && layer !== 0x00 && bitrateIdx !== 0x0f && sampleRateIdx !== 0x03;
}

type InspectedRegularMedia =
  | { ok: true; mimeType: string; sizeBytes: number }
  | { ok: false; error: string; message: string };

async function inspectImportedRegularFile(
  absPath: string,
  materialType: Exclude<MaterialType, 'text'>,
  notFoundPrefix: string,
): Promise<InspectedRegularMedia> {
  if (isBlockedMimeOrExtension(absPath)) {
    return fail('unsupported-media', `unsupported media extension for import (${extensionOf(absPath) || absPath})`);
  }

  let head: Buffer;
  let sizeBytes: number;
  try {
    const inspected = await withRegularFile(
      absPath,
      undefined,
      async (handle, info) => {
        const len = Math.min(SNIFF_HEAD_BYTES, Math.max(0, Number(info.size)));
        const buf = Buffer.allocUnsafe(len);
        let offset = 0;
        while (offset < len) {
          const { bytesRead } = await handle.read(buf, offset, len - offset, offset);
          if (bytesRead <= 0) break;
          offset += bytesRead;
        }
        return {
          head: offset === len ? buf : buf.subarray(0, offset),
          size: Number(info.size),
        };
      },
      true,
    );
    head = inspected.head;
    sizeBytes = inspected.size;
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 'not-a-file') {
      return fail('invalid-args', 'source must point to a regular file');
    }
    return fail('not-found', `${notFoundPrefix}: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Strictly sniff magic bytes without falling back to filename extension so spoofed HTML/JS/text fails closed.
  const identified = identifyPastedMedia(head);
  if (!identified) {
    return fail('unsupported-media', 'unsupported or unrecognized media signature for import');
  }
  if (identified.mimeType === 'image/bmp' && !isValidBmpHeader(head, sizeBytes)) {
    return fail('unsupported-media', 'invalid BMP media signature for import');
  }
  if (identified.mimeType === 'audio/mpeg' && !isValidMp3Header(head)) {
    return fail('unsupported-media', 'invalid MP3 media signature for import');
  }

  const sniffed = identified.mimeType;
  if (isBlockedMimeOrExtension(absPath, sniffed) || !isAllowedImportedMedia(absPath, sniffed)) {
    return fail('unsupported-media', `unsupported media type for import (${sniffed})`);
  }

  if (identified.type !== materialType) {
    return fail(
      'invalid-args',
      `source media type "${identified.type}" does not match material_type "${materialType}"`,
    );
  }

  return { ok: true, mimeType: sniffed, sizeBytes };
}

function safeDecodeFilename(rawName: string): string {
  try {
    return decodeURIComponent(rawName);
  } catch (err) {
    console.warn('[mediaSourceResolver] failed to decode filename:', err instanceof Error ? err.message : String(err));
    return rawName;
  }
}

const VIRTUAL_MEDIA_REF_RE = /^(?:@|asset:|rival:)/i;
const LOCAL_AT_PATH_RE = /^@(?:"(\/(?:[^"\r\n\0]+)|~[\\/](?:[^"\r\n\0]+)|[A-Za-z]:[\\/](?:[^"\r\n\0]+))"|(\/(?:[^\s'"`<>\r\n\0]+)|~[\\/](?:[^\s'"`<>\r\n\0]+)|[A-Za-z]:[\\/](?:[^\s'"`<>\r\n\0]+)))$/;

function unwrapWorkflowLocalAtPath(raw: string): string | null {
  const match = LOCAL_AT_PATH_RE.exec(raw.trim());
  if (!match) return null;
  const inner = match[1] ?? match[2] ?? '';
  if (!inner) return null;
  if (inner.startsWith('~/') || inner.startsWith('~\\')) {
    return join(homedir(), inner.slice(2));
  }
  return inner;
}

type NormalizedSource =
  | { kind: 'path'; path: string }
  | { kind: 'url'; url: string }
  | { kind: 'virtual'; ref: string }
  | { kind: 'asset'; assetId?: string; fileId?: string };

function normalizeSourceInput(rawSource: unknown): NormalizedSource | ResolveMediaSourceResult {
  if (typeof rawSource === 'string') {
    const trimmed = rawSource.trim();
    if (!trimmed) return fail('invalid-args', 'source must not be empty');
    const unwrappedAtPath = unwrapWorkflowLocalAtPath(trimmed);
    if (unwrappedAtPath !== null) {
      return { kind: 'path', path: unwrappedAtPath };
    }
    if (VIRTUAL_MEDIA_REF_RE.test(trimmed)) {
      return { kind: 'virtual', ref: trimmed };
    }
    if (
      /^https?:\/\//i.test(trimmed)
      || trimmed.startsWith('/omnimux-workflow/')
      || DISALLOWED_URL_SCHEME_RE.test(trimmed)
    ) {
      return { kind: 'url', url: trimmed };
    }
    if (looksAbsolutePath(trimmed)) {
      return { kind: 'path', path: trimmed };
    }
    if (trimmed.includes('/') || trimmed.includes('\\')) {
      return fail('invalid-args', 'source path must be an absolute path, http(s) URL, workspace file URL, or assetId');
    }
    return { kind: 'asset', assetId: trimmed };
  }

  if (!rawSource || typeof rawSource !== 'object' || Array.isArray(rawSource)) {
    return fail('invalid-args', 'source must be a non-empty string or { path | url | assetId | fileId } object');
  }

  const record = rawSource as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_SOURCE_KEYS.has(key)) {
      return fail('invalid-args', `unknown source field "${key}"`);
    }
    if (record[key] !== undefined && typeof record[key] !== 'string') {
      return fail('invalid-args', `source.${key} must be a string`);
    }
  }

  const readField = (key: string): string | undefined => {
    const val = record[key];
    return typeof val === 'string' ? val.trim() : undefined;
  };

  for (const key of ALLOWED_SOURCE_KEYS) {
    if (record[key] !== undefined && !readField(key)) {
      return fail('invalid-args', `source.${key} must be a non-empty string`);
    }
  }

  const path = readField('path');
  const url = readField('url');
  const assetId = readField('assetId');
  const fileId = readField('fileId');

  const hasPath = path !== undefined;
  const hasUrl = url !== undefined;
  const hasAsset = assetId !== undefined || fileId !== undefined;
  const targetKinds = Number(hasPath) + Number(hasUrl) + Number(hasAsset);

  if (targetKinds === 0) {
    return fail('invalid-args', 'source must specify one of path, url, or assetId/fileId');
  }
  if (targetKinds > 1) {
    return fail('invalid-args', 'source fields path, url, and assetId/fileId are mutually exclusive');
  }

  if (hasPath) {
    const unwrappedAtPath = unwrapWorkflowLocalAtPath(path!);
    if (unwrappedAtPath !== null) return { kind: 'path', path: unwrappedAtPath };
    if (VIRTUAL_MEDIA_REF_RE.test(path!)) return { kind: 'virtual', ref: path! };
    return { kind: 'path', path: path! };
  }
  if (hasUrl) return { kind: 'url', url: url! };
  return { kind: 'asset', ...(assetId !== undefined ? { assetId } : {}), ...(fileId !== undefined ? { fileId } : {}) };
}

async function resolveLocalPathSource(
  rawPath: string,
  materialType: Exclude<MaterialType, 'text'>,
  extra?: { assetId?: string; fileId?: string },
  workspaceContext?: {
    workspaceId: string;
    resolveProjectRoot?: (workspaceId: string) => { path: string } | null;
    signal?: AbortSignal;
    probeDuration?: (filePath: string, signal?: AbortSignal) => Promise<ProbeMediaDurationResult>;
  },
): Promise<ResolveMediaSourceResult> {
  if (rawPath.includes('\0')) {
    return fail('invalid-args', 'source.path contains NUL byte');
  }
  if (rawPath.startsWith('blob:')) {
    return fail('invalid-args', 'blob: URLs are not supported in source.path');
  }
  if (!looksAbsolutePath(rawPath) || !isAbsolute(rawPath)) {
    return fail('invalid-args', 'source.path must be an absolute path');
  }
  if (isSensitivePath(rawPath)) {
    return fail('path-denied', 'access to sensitive system or credential paths is denied');
  }

  let real: string;
  try {
    real = await realpath(rawPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return fail('not-found', `source file not found: ${rawPath}`);
    }
    return fail('not-found', `cannot resolve source file: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (isSensitivePath(real)) {
    return fail('path-denied', 'access to sensitive system or credential paths is denied');
  }

  const inspected = await inspectImportedRegularFile(real, materialType, 'cannot read source file');
  if (!inspected.ok) {
    return inspected;
  }
  const { mimeType: sniffed, sizeBytes } = inspected;

  const sha256 = await readMediaContentDigest(real).catch((err: unknown) => {
    console.warn('[mediaSourceResolver] could not compute sha256 for local file:', err instanceof Error ? err.message : String(err));
    return undefined;
  });

  let projectRelPath: string | undefined;
  if (workspaceContext?.workspaceId && workspaceContext.resolveProjectRoot) {
    const projectRoot = workspaceContext.resolveProjectRoot(workspaceContext.workspaceId)?.path;
    if (projectRoot) {
      try {
        const physicalRoot = await realpath(projectRoot);
        if (isInsideDir(real, physicalRoot) && real !== physicalRoot) {
          const lexicalPath = resolve(rawPath);
          if (isInsideDir(lexicalPath, physicalRoot)) {
            await resolveSafeProjectPath(lexicalPath, physicalRoot, undefined, { rejectSymlinks: true });
          }
          const safeFile = await resolveSafeProjectPath(real, physicalRoot, undefined, { rejectSymlinks: true });
          projectRelPath = toProjectRelativePath(physicalRoot, safeFile);
        }
      } catch (err) {
        console.warn('[mediaSourceResolver] local path outside project containment:', err instanceof Error ? err.message : String(err));
      }
    }
  }

  let durationSec: number | null = null;
  if (materialType === 'video' || materialType === 'audio') {
    try {
      const probed = workspaceContext?.probeDuration
        ? await workspaceContext.probeDuration(real, workspaceContext.signal)
        : await probeMediaDuration(real, { signal: workspaceContext?.signal });
      if (typeof probed?.durationSec === 'number' && Number.isFinite(probed.durationSec) && probed.durationSec > 0) {
        durationSec = Math.round(probed.durationSec * 1000) / 1000;
      } else if (probed?.error) {
        console.warn('[mediaSourceResolver] could not probe media duration for local file:', probed.error);
      }
    } catch (err) {
      if (workspaceContext?.signal?.aborted) throw err;
      console.warn('[mediaSourceResolver] media duration probe failed for local file:', err instanceof Error ? err.message : String(err));
    }
  }

  const name = displayNameOf(real);
  const imported = buildImportedMediaData({
    realPath: real,
    name,
    materialType,
    mime: sniffed,
    size: sizeBytes,
    sha256,
    ...(durationSec !== null ? { durationSec } : {}),
    ...(projectRelPath && workspaceContext?.workspaceId
      ? {
          relativePath: projectRelPath,
          relPath: projectRelPath,
          workspaceId: workspaceContext.workspaceId,
        }
      : {}),
    ...(extra?.assetId ? { assetId: extra.assetId } : {}),
  });

  const baseAsset = imported.mediaAssets[0];
  const enrichedAsset: Record<string, unknown> = {
    ...baseAsset,
    ...(imported.mimeType ? { mimeType: imported.mimeType } : {}),
    ...(imported.sizeBytes !== null ? { sizeBytes: imported.sizeBytes } : {}),
    ...(extra?.assetId ? { assetId: extra.assetId } : {}),
    ...(extra?.fileId ? { fileId: extra.fileId } : {}),
  };

  return {
    ok: true,
    data: {
      ...imported,
      nodeKind: 'import',
      selectedTool: 'import',
      ...(extra?.assetId ? { assetId: extra.assetId } : {}),
      ...(extra?.fileId ? { fileId: extra.fileId } : {}),
      mediaAssets: [enrichedAsset],
    },
  };
}

async function resolveWorkspaceProjectFile(
  workspaceId: string,
  relativePath: string,
  materialType: Exclude<MaterialType, 'text'>,
  assetsStore: ProjectAssetsStore,
  extra?: {
    assetId?: string;
    sha256?: string | null;
    durationSec?: number | null;
    name?: string;
    previousUrl?: string;
    signal?: AbortSignal;
    probeDuration?: (filePath: string, signal?: AbortSignal) => Promise<ProbeMediaDurationResult>;
  },
): Promise<ResolveMediaSourceResult> {
  let absPath: string;
  try {
    absPath = assetsStore.resolveProjectFile(workspaceId, relativePath);
  } catch (err) {
    if (err instanceof WorkflowStoreError || err instanceof ProjectPathError) {
      return fail(err.code, err.message);
    }
    return fail('not-found', err instanceof Error ? err.message : String(err));
  }

  const inspected = await inspectImportedRegularFile(absPath, materialType, 'cannot read project asset file');
  if (!inspected.ok) {
    return inspected;
  }
  const { mimeType: sniffed, sizeBytes } = inspected;

  const ledgerItem = (() => {
    if (extra?.assetId !== undefined) return undefined;
    try {
      return assetsStore.get(workspaceId).items.find((item) => item.relative_path === relativePath);
    } catch (err) {
      console.warn('[mediaSourceResolver] could not look up project ledger item:', err instanceof Error ? err.message : String(err));
      return undefined;
    }
  })();

  const assetId = extra?.assetId ?? ledgerItem?.id;
  const sha256 = normalizeSha256(extra?.sha256 ?? ledgerItem?.sha256)
    ?? await readMediaContentDigest(absPath).catch((err: unknown) => {
      console.warn('[mediaSourceResolver] could not compute sha256 for workspace file:', err instanceof Error ? err.message : String(err));
      return undefined;
    });
  let durationSec = typeof extra?.durationSec === 'number' && Number.isFinite(extra.durationSec) && extra.durationSec > 0
    ? extra.durationSec
    : typeof ledgerItem?.durationSec === 'number' && Number.isFinite(ledgerItem.durationSec) && ledgerItem.durationSec > 0
      ? ledgerItem.durationSec
      : null;
  if (durationSec === null && (materialType === 'video' || materialType === 'audio')) {
    try {
      const probed = extra?.probeDuration
        ? await extra.probeDuration(absPath, extra.signal)
        : await probeMediaDuration(absPath, { signal: extra?.signal });
      if (typeof probed?.durationSec === 'number' && Number.isFinite(probed.durationSec) && probed.durationSec > 0) {
        durationSec = Math.round(probed.durationSec * 1000) / 1000;
      } else if (probed?.error) {
        console.warn('[mediaSourceResolver] could not probe media duration for workspace file:', probed.error);
      }
    } catch (err) {
      if (extra?.signal?.aborted) throw err;
      console.warn('[mediaSourceResolver] media duration probe failed for workspace file:', err instanceof Error ? err.message : String(err));
    }
  }
  const name = extra?.name ?? ledgerItem?.name ?? basename(relativePath);
  const url = sha256
    ? projectFileMediaUrl(workspaceId, relativePath, sha256)
    : extra?.previousUrl
      ? preserveProjectFileMediaRevision(workspaceId, relativePath, extra.previousUrl)
      : projectFileMediaUrl(workspaceId, relativePath);
  const mimeType = sniffed === 'application/octet-stream' ? null : sniffed;

  const assetEntry: Record<string, unknown> = {
    type: materialType,
    url,
    relativePath,
    relPath: relativePath,
    ...(sha256 ? { sha256 } : {}),
    ...(assetId ? { assetId } : {}),
    ...(mimeType ? { mimeType } : {}),
    sizeBytes,
    ...(durationSec !== null ? { durationSec } : {}),
  };

  return {
    ok: true,
    data: {
      nodeKind: 'import',
      selectedTool: 'import',
      status: 'ready',
      isMissing: false,
      mediaUrl: url,
      relativePath,
      relPath: relativePath,
      ...(sha256 ? { sha256 } : {}),
      ...(assetId ? { assetId } : {}),
      originalName: name,
      content: name,
      mimeType,
      sizeBytes,
      fileSize: sizeBytes,
      durationSec,
      duration: durationSec,
      mediaAssets: [assetEntry],
    },
  };
}

async function resolveUrlSource(
  rawUrl: string,
  deps: ResolveMediaSourceDeps,
): Promise<ResolveMediaSourceResult> {
  if (rawUrl.includes('\0')) {
    return fail('invalid-args', 'source.url contains NUL byte');
  }
  if (DISALLOWED_URL_SCHEME_RE.test(rawUrl)) {
    return fail('invalid-args', 'unsupported or unsafe URL scheme in source.url');
  }

  let parsedPathname = '';
  if (rawUrl.startsWith('/')) {
    try {
      const parsed = new URL(rawUrl, 'http://127.0.0.1');
      parsedPathname = parsed.pathname;
    } catch {
      return fail('invalid-args', 'invalid workspace URL in source.url');
    }

    if (WORKSPACE_FILE_PATH_RE.test(parsedPathname)) {
      let rel: string | undefined;
      try {
        rel = projectRelativePathFromMediaUrl(rawUrl, deps.workspaceId);
      } catch (err) {
        if (err instanceof WorkflowStoreError) {
          return fail(err.code, err.message);
        }
        return fail('path-denied', err instanceof Error ? err.message : String(err));
      }
      if (!rel) {
        return fail('invalid-args', 'workspace file URL must include non-empty rel parameter');
      }
      if (!deps.assetsStore) {
        return fail('project-required', 'project assets store is unavailable to verify workspace file URL');
      }
      return resolveWorkspaceProjectFile(deps.workspaceId, rel, deps.materialType, deps.assetsStore, {
        previousUrl: rawUrl,
        signal: deps.signal,
        probeDuration: deps.probeDuration,
      });
    }

    if (localFilePathFromUrl(rawUrl)) {
      return fail('invalid-args', 'use source.path instead of /api/local-file URLs');
    }
    return fail('invalid-args', 'source.url must be a public http(s) URL or current workspace file URL');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return fail('invalid-args', 'source.url is not a valid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return fail('invalid-args', 'source.url only allows http or https URLs');
  }
  if (parsed.username || parsed.password) {
    return fail('invalid-args', 'source.url must not contain embedded credentials');
  }
  if (!isSafeHttpUrlLexical(rawUrl)) {
    return fail('invalid-args', 'source.url points to a blocked private, loopback, or metadata host');
  }

  const rawBasename = basename(parsed.pathname || '');
  const decodedName = rawBasename && rawBasename !== '/' ? safeDecodeFilename(rawBasename) : '';
  const inferredMime = decodedName ? mimeFromFilename(decodedName) ?? null : null;

  if (decodedName && isBlockedMimeOrExtension(decodedName, inferredMime)) {
    return fail('unsupported-media', `unsupported media format in URL (${inferredMime ?? extensionOf(decodedName)})`);
  }

  if (decodedName) {
    const detectedType = materialTypeFromFilename(decodedName, inferredMime ?? '');
    if (detectedType !== null && detectedType !== deps.materialType) {
      return fail(
        'invalid-args',
        `source URL media type "${detectedType}" does not match material_type "${deps.materialType}"`,
      );
    }
  }

  const displayName = decodedName || parsed.hostname || rawUrl;
  const assetEntry: Record<string, unknown> = {
    type: deps.materialType,
    url: rawUrl,
    ...(inferredMime ? { mimeType: inferredMime } : {}),
  };

  return {
    ok: true,
    data: {
      nodeKind: 'import',
      selectedTool: 'import',
      status: 'ready',
      isMissing: false,
      mediaUrl: rawUrl,
      originalName: displayName,
      content: displayName,
      mimeType: inferredMime,
      sizeBytes: null,
      fileSize: null,
      durationSec: null,
      duration: null,
      mediaAssets: [assetEntry],
    },
  };
}

async function resolveAssetSource(
  assetId: string | undefined,
  fileId: string | undefined,
  deps: ResolveMediaSourceDeps,
): Promise<ResolveMediaSourceResult> {
  // 1. Check current workspace project ledger first when available.
  if (deps.assetsStore) {
    let items: ReturnType<ProjectAssetsStore['get']>['items'] | undefined;
    try {
      items = deps.assetsStore.get(deps.workspaceId).items;
    } catch (err) {
      if (err instanceof WorkflowStoreError && err.code === 'project-required') {
        // Free unbound canvases have no project ledger; fall through to global asset library.
        items = undefined;
      } else if (err instanceof WorkflowStoreError || err instanceof ProjectPathError) {
        return fail(err.code, err.message);
      } else {
        return fail('asset-lookup-failed', err instanceof Error ? err.message : String(err));
      }
    }

    if (items) {
      const targetId = assetId ?? fileId;
      const hit = items.find((item) => item.id === targetId);
      if (hit && (!fileId || !assetId || fileId === hit.id)) {
        return resolveWorkspaceProjectFile(deps.workspaceId, hit.relative_path, deps.materialType, deps.assetsStore, {
          assetId: hit.id,
          sha256: hit.sha256,
          durationSec: hit.durationSec,
          name: hit.name,
          signal: deps.signal,
          probeDuration: deps.probeDuration,
        });
      }
    }
  }

  // 2. Fall back to the global asset library.
  if (!assetId) {
    return fail('invalid-args', 'assetId is required alongside fileId when referencing a library asset');
  }
  if (!deps.fetchLibraryDetail) {
    return fail('asset-library-unavailable', 'asset library service is unavailable');
  }

  let detail;
  try {
    detail = await deps.fetchLibraryDetail(assetId);
  } catch (err) {
    return fail('asset-library-unavailable', err instanceof Error ? err.message : String(err));
  }
  if (!detail) {
    return fail('asset-not-found', `asset ${assetId} not found`);
  }

  const visibleFiles = (detail.files ?? []).filter(
    (file) => file && file.visible !== false && file.kind !== 'directory',
  );
  if (visibleFiles.length === 0) {
    return fail('asset-not-found', `asset ${assetId} has no visible files`);
  }

  let selectedFile;
  if (fileId) {
    selectedFile = visibleFiles.find((file) => file.id === fileId);
    if (!selectedFile) {
      return fail('asset-not-found', `file ${fileId} not found in asset ${assetId}`);
    }
  } else {
    const modalityMatches = visibleFiles.filter((file) => {
      const candidate = file.real_path || file.original_name || file.relative_path || '';
      return candidate ? materialTypeFromFilename(candidate) === deps.materialType : false;
    });
    const candidates = modalityMatches.length > 0
      ? modalityMatches
      : visibleFiles.length === 1
        ? visibleFiles
        : [];
    if (candidates.length === 0) {
      return fail('asset-not-found', `asset ${assetId} has no matching ${deps.materialType} files`);
    }
    if (candidates.length > 1) {
      const listed = candidates
        .map((file) => file.id ?? file.original_name ?? 'unknown')
        .join(', ');
      return fail('ambiguous-asset', `asset ${assetId} has multiple ${deps.materialType} files (${listed}); pass source.fileId`);
    }
    selectedFile = candidates[0]!;
  }

  const realPath = typeof selectedFile.real_path === 'string' ? selectedFile.real_path.trim() : '';
  if (!realPath) {
    return fail('asset-not-found', `selected file in asset ${assetId} has no local file path`);
  }

  return resolveLocalPathSource(
    realPath,
    deps.materialType,
    {
      assetId: detail.id,
      ...(selectedFile.id ? { fileId: selectedFile.id } : {}),
    },
    { workspaceId: deps.workspaceId, resolveProjectRoot: deps.resolveProjectRoot, signal: deps.signal, probeDuration: deps.probeDuration },
  );
}

/**
 * Resolve a workflow_node_add / workflow_node_update media source input into
 * canonical MaterialNodeData import fields.
 */
export async function resolveMediaSource(
  rawSource: unknown,
  deps: ResolveMediaSourceDeps,
): Promise<ResolveMediaSourceResult> {
  const normalized = normalizeSourceInput(rawSource);
  if ('ok' in normalized) return normalized;

  if (normalized.kind === 'virtual') {
    if (typeof deps.resolveMediaReference !== 'function') {
      return fail('invalid-args', `virtual media reference requires Hub mediaResolver: ${normalized.ref}`);
    }
    const resolved = await deps.resolveMediaReference(normalized.ref, { sessionId: deps.sessionId });
    const targetPath = resolved?.ok && typeof resolved.path === 'string' && resolved.path
      ? resolved.path
      : (resolved?.reason === 'not-managed' && typeof resolved.unwrappedPath === 'string' && resolved.unwrappedPath
          ? resolved.unwrappedPath
          : null);
    if (!targetPath) {
      return fail(resolved?.reason || 'not-found', resolved?.message || `failed to resolve media reference: ${normalized.ref}`);
    }
    return resolveLocalPathSource(targetPath, deps.materialType, undefined, {
      workspaceId: deps.workspaceId,
      resolveProjectRoot: deps.resolveProjectRoot,
      signal: deps.signal,
      probeDuration: deps.probeDuration,
    });
  }
  if (normalized.kind === 'path') {
    return resolveLocalPathSource(normalized.path, deps.materialType, undefined, {
      workspaceId: deps.workspaceId,
      resolveProjectRoot: deps.resolveProjectRoot,
      signal: deps.signal,
      probeDuration: deps.probeDuration,
    });
  }
  if (normalized.kind === 'url') {
    return resolveUrlSource(normalized.url, deps);
  }
  return resolveAssetSource(normalized.assetId, normalized.fileId, deps);
}
