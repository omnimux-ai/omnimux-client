/**
 * Local imported media helpers: preview URL builders + type probes.
 * Project ingest copies into `<ProjectRoot>/assets/imported/`; `local-file`
 * remains a probe/source stream. blob: URLs must not persist.
 */
import { WORKFLOW_ROUTE_PREFIX } from './api.ts';
import type { MaterialType } from './canvasTypes.ts';

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'heic']);
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus']);
const TEXT_EXT = new Set(['txt', 'md']);
const DOCUMENT_EXT = new Set(['json']);
const IMPORT_EXTENSIONS: Record<MaterialType, ReadonlySet<string>> = {
  image: IMAGE_EXT,
  video: VIDEO_EXT,
  audio: AUDIO_EXT,
  text: TEXT_EXT,
  document: DOCUMENT_EXT,
};

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  m4v: 'video/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  json: 'application/json',
};

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
};

const SNIFF_HEAD_BYTES = 512;
export const LOCAL_FILE_PROBE_LIMIT = 64;

interface NodeFsSync {
  openSync(path: string, flags: string): number;
  readSync(
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): number;
  closeSync(fd: number): void;
}

function bytesEq(buf: Uint8Array, offset: number, signature: readonly number[]): boolean {
  if (buf.length < offset + signature.length) return false;
  for (let i = 0; i < signature.length; i += 1) {
    if (buf[offset + i] !== signature[i]) return false;
  }
  return true;
}

function asciiEq(buf: Uint8Array, offset: number, text: string): boolean {
  if (buf.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (buf[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function latin1Head(buf: Uint8Array, maxBytes = SNIFF_HEAD_BYTES): string {
  const n = Math.min(buf.length, maxBytes);
  if (typeof TextDecoder === 'function') {
    return new TextDecoder('latin1').decode(buf.subarray(0, n));
  }
  let out = '';
  for (let i = 0; i < n; i += 1) {
    out += String.fromCharCode(buf[i] ?? 0);
  }
  return out;
}

/**
 * Magic-byte MIME probe. Node `Buffer` is a `Uint8Array` subclass, so either
 * is accepted. Returns undefined when the buffer is empty or unknown.
 */
export function sniffMimeType(buf: Uint8Array): string | undefined {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.length === 0) return undefined;

  // PNG: 89 50 4E 47
  if (bytesEq(bytes, 0, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  // JPEG: FF D8 FF
  if (bytesEq(bytes, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // GIF: 47 49 46 38 ("GIF8")
  if (asciiEq(bytes, 0, 'GIF8')) return 'image/gif';
  // WebP: RIFF....WEBP
  if (asciiEq(bytes, 0, 'RIFF') && asciiEq(bytes, 8, 'WEBP')) return 'image/webp';
  // WAV: RIFF....WAVE
  if (asciiEq(bytes, 0, 'RIFF') && asciiEq(bytes, 8, 'WAVE')) return 'audio/wav';
  if (asciiEq(bytes, 0, 'fLaC')) return 'audio/flac';
  if (bytesEq(bytes, 0, [0x49, 0x49, 0x2a, 0]) || bytesEq(bytes, 0, [0x4d, 0x4d, 0, 0x2a])) return 'image/tiff';
  if (asciiEq(bytes, 0, 'BM')) return 'image/bmp';
  if (asciiEq(bytes, 0, 'RIFF') && asciiEq(bytes, 8, 'AVI ')) return 'video/x-msvideo';
  // The ftyp brand distinguishes containers that share the same file header.
  if (asciiEq(bytes, 4, 'ftyp')) {
    if (asciiEq(bytes, 8, 'qt  ')) return 'video/quicktime';
    if (asciiEq(bytes, 8, 'M4A ') || asciiEq(bytes, 8, 'M4B ')) return 'audio/mp4';
    if (asciiEq(bytes, 8, 'avif') || asciiEq(bytes, 8, 'avis')) return 'image/avif';
    if (asciiEq(bytes, 8, 'heic') || asciiEq(bytes, 8, 'heix')) return 'image/heic';
    if (asciiEq(bytes, 8, 'mif1') || asciiEq(bytes, 8, 'msf1')) {
      const boxLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
      for (let offset = 16; offset + 4 <= Math.min(boxLength, bytes.length); offset += 4) {
        if (asciiEq(bytes, offset, 'avif') || asciiEq(bytes, offset, 'avis')) return 'image/avif';
        if (asciiEq(bytes, offset, 'heic') || asciiEq(bytes, offset, 'heix')) return 'image/heic';
      }
      return 'image/heif';
    }
    return 'video/mp4';
  }
  if (bytesEq(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
    // EBML DocType appears in the header before the media data.
    return latin1Head(bytes).includes('matroska') ? 'video/x-matroska' : 'video/webm';
  }
  if (asciiEq(bytes, 0, 'OggS')) return latin1Head(bytes).includes('OpusHead') ? 'audio/opus' : 'audio/ogg';
  if (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xf6) === 0xf0) return 'audio/aac';
  if (asciiEq(bytes, 0, 'ID3') || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) return 'audio/mpeg';
  const markup = latin1Head(bytes).replace(/^\u00ef\u00bb\u00bf/, '');
  if (/^\s*(?:(?:<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE svg[^>]*>)\s*)*<svg(?:\s|\/?>)/i.test(markup)) return 'image/svg+xml';

  return undefined;
}

/** Map a sniffed buffer onto a file extension (`png`, `jpg`, `svg`, …). */
export function sniffMediaExtension(buf: Uint8Array): string | undefined {
  const mime = sniffMimeType(buf);
  if (!mime) return undefined;
  return EXT_BY_MIME[mime];
}

function nodeFsSync(): NodeFsSync | undefined {
  try {
    const proc = (globalThis as {
      process?: { getBuiltinModule?: (name: string) => unknown };
    }).process;
    const fs = proc?.getBuiltinModule?.('node:fs') as NodeFsSync | undefined;
    if (!fs?.openSync || !fs.readSync || !fs.closeSync) return undefined;
    return fs;
  } catch {
    return undefined;
  }
}

function readFileHead(filePath: string, maxBytes = SNIFF_HEAD_BYTES): Uint8Array | undefined {
  const fs = nodeFsSync();
  if (!fs) return undefined;
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = new Uint8Array(maxBytes);
    const n = fs.readSync(fd, buf, 0, maxBytes, 0);
    if (n <= 0) return new Uint8Array();
    return n === maxBytes ? buf : buf.subarray(0, n);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close races
      }
    }
  }
}

/** Read a local text file on Node/Electron hosts; undefined in browser-only contexts. */
export function readLocalTextFile(filePath: string): string | undefined {
  try {
    const proc = (globalThis as {
      process?: { getBuiltinModule?: (name: string) => unknown };
    }).process;
    const fs = proc?.getBuiltinModule?.('node:fs') as { readFileSync?: (path: string, encoding: string) => string } | undefined;
    return fs?.readFileSync?.(filePath, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Prefer magic-byte MIME over the filename extension so a historical
 * `artifacts/*.svg` that is actually PNG still serves as `image/png`.
 */
export function detectMimeFromFile(
  filePath: string,
  fallbackMime = 'application/octet-stream',
): string {
  return detectMimeFromHead(filePath, readFileHead(filePath), fallbackMime);
}

export function detectMimeFromHead(filePath: string, head?: Uint8Array, fallbackMime = 'application/octet-stream'): string {
  return (head ? sniffMimeType(head.subarray(0, SNIFF_HEAD_BYTES)) : undefined) ?? mimeFromFilename(filePath) ?? fallbackMime;
}

/** The positioned probe leaves the stream offset on this handle unchanged. */
export async function detectMimeFromHandle(handle: {
  read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
}, filePath: string,
  fallbackMime?: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const buffer = new Uint8Array(SNIFF_HEAD_BYTES);
  const read = await handle.read(buffer, 0, buffer.length, 0).catch(() => null);
  signal?.throwIfAborted();
  return detectMimeFromHead(filePath, read ? buffer.subarray(0, read.bytesRead) : undefined, fallbackMime);
}

export function extensionOf(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? filename;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function mimeFromFilename(filename: string): string | undefined {
  return MIME_BY_EXT[extensionOf(filename)];
}

export function extensionsForMimes(mimes: readonly string[]): string[] {
  const allowed = new Set(mimes.map(mime => mime.trim().toLowerCase()));
  return Object.entries(MIME_BY_EXT).filter(([, mime]) => allowed.has(mime)).map(([extension]) => extension);
}

export function extensionsForMaterialType(type: MaterialType): string[] {
  return [...IMPORT_EXTENSIONS[type]];
}

/** Workflow's file chooser maps a named slot's MIME allowlist onto native extensions. */
export interface SlotFileFilter {
  slot: string;
  materialType: MaterialType;
  allowedMimes?: readonly string[];
}

export function extensionsForSlotFiles({ materialType, allowedMimes }: SlotFileFilter, requested?: readonly string[]): string[] {
  const allowed = allowedMimes?.length ? extensionsForMimes(allowedMimes) : undefined;
  return extensionsForMaterialType(materialType).filter(extension =>
    (!allowed || allowed.includes(extension)) && (!requested || requested.includes(extension)));
}

export function materialTypeFromFilename(filename: string, mime = ''): MaterialType | null {
  const normalized = (mime || '').toLowerCase().trim();
  if (normalized.split(';')[0]?.trim() === 'application/json') return 'document';
  if (normalized.startsWith('image/')) return 'image';
  if (normalized.startsWith('video/')) return 'video';
  if (normalized.startsWith('audio/')) return 'audio';
  const ext = extensionOf(filename);
  if (DOCUMENT_EXT.has(ext)) return 'document';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (TEXT_EXT.has(ext)) return 'text';
  return null;
}

export function isAllowedImportedMedia(filename: string, mime = ''): boolean {
  return materialTypeFromFilename(filename, mime) !== null;
}

export function isBlobUrl(url: unknown): boolean {
  return typeof url === 'string' && url.startsWith('blob:');
}

export function isLocalFileUrl(url: unknown): boolean {
  if (typeof url !== 'string' || url.length === 0) return false;
  return url.includes('/api/local-file');
}

export function localFileMediaUrl(realPath: string): string {
  return `${WORKFLOW_ROUTE_PREFIX}/api/local-file?path=${encodeURIComponent(realPath)}`;
}

const SHA256_REVISION_PREFIX = 'sha256:';
const isSha256 = (value: string) => /^[a-f0-9]{64}$/u.test(value);

export function normalizeSha256(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  return isSha256(normalized) ? normalized : undefined;
}

export function normalizeSafeRelPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.startsWith('blob:') || looksAbsolutePath(trimmed)) {
    return undefined;
  }
  const posix = trimmed.replace(/\\/g, '/');
  if (posix.startsWith('/')) return undefined;
  const segments = posix.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return undefined;
  }
  return posix;
}

export function projectRelativePathFromUrl(url: unknown, workspaceId?: string): string | undefined {
  if (typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed.startsWith('/')) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'https://workflow.invalid');
  } catch {
    return undefined;
  }
  const wsMatch = /^\/(?:omnimux-workflow|dsh-workflow)\/api\/workspaces\/([^/]+)\/file$/u.exec(parsed.pathname);
  if (wsMatch) {
    let targetWs: string;
    try {
      targetWs = decodeURIComponent(wsMatch[1]!);
    } catch {
      return undefined;
    }
    if (workspaceId && targetWs !== workspaceId) return undefined;
    return normalizeSafeRelPath(parsed.searchParams.get('rel'));
  }
  if (/^\/(?:omnimux-workflow|dsh-workflow)\/api\/project-file$/u.test(parsed.pathname)) {
    const targetWs = parsed.searchParams.get('workspace') || '';
    if (workspaceId && targetWs !== workspaceId) return undefined;
    return normalizeSafeRelPath(parsed.searchParams.get('rel'));
  }
  return undefined;
}

export function extractProjectFileRevisionDigest(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed.startsWith('/')) return undefined;
  try {
    const parsed = new URL(trimmed, 'https://workflow.invalid');
    return projectFileRevisionDigest(parsed.searchParams.get('rev'));
  } catch {
    return undefined;
  }
}

export function projectFileRevisionDigest(revision: string | null): string | undefined {
  if (!revision?.startsWith(SHA256_REVISION_PREFIX)) return undefined;
  const digest = revision.slice(SHA256_REVISION_PREFIX.length);
  return isSha256(digest) ? digest : undefined;
}

export function projectFileMediaUrl(workspaceId: string, relativePath: string, digest?: string): string {
  const url = `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${encodeURIComponent(workspaceId)}/file?rel=${encodeURIComponent(relativePath)}`;
  return digest && isSha256(digest) ? `${url}&rev=${encodeURIComponent(SHA256_REVISION_PREFIX + digest)}` : url;
}

export function preserveProjectFileMediaRevision(workspaceId: string, relativePath: string, previous: unknown): string {
  const url = projectFileMediaUrl(workspaceId, relativePath);
  if (typeof previous !== 'string' || !previous.startsWith(`${url.split('?')[0]}?`)) return url;
  const { hash, searchParams } = new URL(previous, 'https://workflow.invalid');
  if (hash || searchParams.size !== 2 || searchParams.get('rel') !== relativePath) return url;
  return projectFileMediaUrl(workspaceId, relativePath, projectFileRevisionDigest(searchParams.get('rev')));
}

export function localFilePathFromUrl(url: unknown): string | null {
  if (typeof url !== 'string' || url.length === 0) return null;
  try {
    const parsed = new URL(url, 'http://127.0.0.1');
    if (!parsed.pathname.endsWith('/api/local-file')) return null;
    const path = parsed.searchParams.get('path');
    return path && path.length > 0 ? path : null;
  } catch {
    return null;
  }
}

export function looksAbsolutePath(path: string): boolean {
  if (!path || path.includes('\0')) return false;
  // A Windows UNC root must name both a server and a share. Three or more
  // forward slashes still denote a POSIX path, like a single forward slash.
  if (/^[\\/]{2}/.test(path) && !path.startsWith('///')) {
    const [server, share] = path.slice(2).split(/[\\/]/, 2);
    return [server, share].every(part =>
      typeof part === 'string' && part.trim() !== '' && part !== '.' && part !== '..'
      && !/[<>:"|?*\u0000-\u001f]/.test(part));
  }
  return path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(path);
}

export function displayNameOf(realPath: string, originalName?: string): string {
  const named = typeof originalName === 'string' ? originalName.trim() : '';
  if (named) return named;
  const trimmed = realPath.replace(/[/\\]+$/, '');
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] || realPath;
}

export interface ImportedMediaAssetField {
  type: MaterialType;
  url: string;
  path?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  mimeType?: string | null;
  sizeBytes?: number | null;
  durationSec?: number | null;
}

export interface ImportedMediaFields {
  [key: string]: unknown;
  mediaUrl: string;
  status: 'ready';
  content: string;
  originalName: string;
  realPath?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  /** Canonical MIME; null when unknown (never invent octet-stream). */
  mimeType: string | null;
  /** Canonical byte size; null when unknown (never invent 0). */
  sizeBytes: number | null;
  /** Canonical duration seconds; null when unknown / non-AV. */
  durationSec: number | null;
  /** Legacy alias of sizeBytes (same null semantics). */
  fileSize: number | null;
  /** Legacy alias of durationSec (same null semantics). */
  duration: number | null;
  isMissing: false;
  mediaAssets: ImportedMediaAssetField[];
}

export function buildImportedMediaData(input: {
  realPath: string;
  name: string;
  materialType: MaterialType;
  mime?: string | null;
  size?: number | null;
  durationSec?: number | null;
  duration?: number | null;
  relativePath?: string | null;
  relPath?: string | null;
  sha256?: string | null;
  workspaceId?: string | null;
  assetId?: string | null;
}): ImportedMediaFields {
  const rel = normalizeSafeRelPath(input.relativePath ?? input.relPath);
  const digest = normalizeSha256(input.sha256);
  const workspaceId = typeof input.workspaceId === 'string' && input.workspaceId.trim() ? input.workspaceId.trim() : undefined;
  const assetId = typeof input.assetId === 'string' && input.assetId.trim() ? input.assetId.trim() : undefined;
  const useProjectUrl = Boolean(rel && workspaceId);
  const url = useProjectUrl
    ? projectFileMediaUrl(workspaceId!, rel!, digest)
    : localFileMediaUrl(input.realPath);
  // Lazy import avoided — keep localMedia free of circular deps by inlining
  // the null-safe normalize rules (mirrors shared/mediaMetadata.ts).
  const rawMime =
    (typeof input.mime === 'string' && input.mime.trim() ? input.mime.trim() : '')
    || mimeFromFilename(input.name)
    || mimeFromFilename(input.realPath)
    || '';
  const mimeLower = rawMime.toLowerCase();
  const mimeType =
    rawMime
    && mimeLower !== 'unknown'
    && mimeLower !== 'application/octet-stream'
      ? rawMime
      : null;
  const sizeBytes =
    typeof input.size === 'number' && Number.isFinite(input.size) && input.size >= 0
      ? input.size
      : null;
  const durationSec =
    (typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) && input.durationSec >= 0
      ? input.durationSec
      : null)
    ?? (typeof input.duration === 'number' && Number.isFinite(input.duration) && input.duration >= 0
      ? input.duration
      : null);
  const assetEntry: ImportedMediaAssetField = {
    type: input.materialType,
    url,
    ...(!useProjectUrl ? { path: input.realPath } : {}),
    ...(rel ? { relativePath: rel, relPath: rel } : {}),
    ...(digest ? { sha256: digest } : {}),
    ...(assetId ? { assetId } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(sizeBytes !== null ? { sizeBytes } : {}),
    ...(durationSec !== null ? { durationSec } : {}),
  };
  return {
    mediaUrl: url,
    status: 'ready',
    content: input.name,
    originalName: input.name,
    ...(!useProjectUrl ? { realPath: input.realPath } : {}),
    ...(rel ? { relativePath: rel, relPath: rel } : {}),
    ...(digest ? { sha256: digest } : {}),
    ...(assetId ? { assetId } : {}),
    mimeType,
    sizeBytes,
    durationSec,
    fileSize: sizeBytes,
    duration: durationSec,
    isMissing: false,
    mediaAssets: [assetEntry],
  };
}

export interface LocalMediaProbeItem {
  path: string;
  exists: boolean;
  size?: number;
  mime?: string;
  name?: string;
  /** Content SHA-256 hex digest when requested via includeDigest. */
  sha256?: string;
  /** Probed media duration in seconds for video/audio files when requested via includeDuration. */
  durationSec?: number;
  /** A transient version of the file that supplied the content metadata. */
  revision?: string;
}

function hasSafeRelativeIdentity(data: Record<string, unknown>): boolean {
  if (normalizeSafeRelPath(data.relativePath ?? data.relPath)) return true;
  if (projectRelativePathFromUrl(data.mediaUrl)) return true;
  if (Array.isArray(data.mediaAssets)) {
    return data.mediaAssets.some(
      (asset) => asset && typeof asset === 'object'
        && Boolean(
          normalizeSafeRelPath((asset as Record<string, unknown>).relativePath ?? (asset as Record<string, unknown>).relPath)
          || projectRelativePathFromUrl((asset as Record<string, unknown>).url),
        ),
    );
  }
  return false;
}

function externalLocalProbePath(data: Record<string, unknown>): string {
  const realPath = typeof data.realPath === 'string' ? data.realPath.trim() : '';
  if (realPath) return realPath;
  if (hasSafeRelativeIdentity(data)) return '';
  return localFilePathFromUrl(data.mediaUrl) ?? '';
}

export interface ApplyLocalMediaProbeOptions {
  /** Backfill missing sha256 digests onto already-healthy nodes (false by default so opening legacy workspaces stays read-only). */
  backfillDigest?: boolean;
}

export function applyLocalMediaProbe<T extends { data?: Record<string, unknown> }>(
  nodes: T[],
  items: LocalMediaProbeItem[],
  opts: ApplyLocalMediaProbeOptions = {},
): T[] {
  const byPath = new Map(items.map((item) => [item.path, item]));
  const allowBackfill = opts.backfillDigest === true;
  return nodes.map((node) => {
    const rawData = node.data && typeof node.data === 'object' ? node.data : undefined;
    if (!rawData) return node;
    const probePath = externalLocalProbePath(rawData);
    if (!probePath) return node;
    const hit = byPath.get(probePath);
    if (!hit) return node;
    if (hit.exists) {
      let mutated = false;
      const data: Record<string, unknown> = { ...rawData };
      if (data.status === 'offline' || data.isMissing === true || data.fileMissing === true || data.isOffline === true || data.probeStatus !== undefined) {
        data.status = 'ready';
        data.isMissing = false;
        delete data.fileMissing;
        delete data.isOffline;
        delete data.probeStatus;
        if (!data.mediaUrl) {
          data.mediaUrl = localFileMediaUrl(probePath);
        }
        mutated = true;
      }
      const hitDigest = normalizeSha256(hit.sha256);
      if (allowBackfill && hitDigest && normalizeSha256(data.sha256) !== hitDigest) {
        data.sha256 = hitDigest;
        mutated = true;
      }
      if (allowBackfill && hitDigest && Array.isArray(data.mediaAssets)) {
        let assetsMutated = false;
        const nextAssets = data.mediaAssets.map((asset) => {
          if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return asset;
          const row = asset as Record<string, unknown>;
          if (normalizeSha256(row.sha256) === hitDigest) return asset;
          assetsMutated = true;
          return { ...row, sha256: hitDigest };
        });
        if (assetsMutated) {
          data.mediaAssets = nextAssets;
          mutated = true;
        }
      }
      return mutated ? { ...node, data } : node;
    }
    if (rawData.status === 'offline' && rawData.isMissing === true) return node;
    const data: Record<string, unknown> = { ...rawData, status: 'offline', isMissing: true };
    return { ...node, data };
  });
}

export function collectRealPaths(nodes: Array<{ data?: Record<string, unknown> }>): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    const data = node.data && typeof node.data === 'object' ? node.data : undefined;
    if (!data) continue;
    const probePath = externalLocalProbePath(data);
    if (!probePath || seen.has(probePath)) continue;
    seen.add(probePath);
    paths.push(probePath);
  }
  return paths;
}

export interface WorkspaceMediaRelinkTarget {
  nodeId: string;
  relPath?: string;
  relativePath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  originalName?: string;
  materialType?: MaterialType;
}

export interface WorkspaceMediaRelinkItem {
  nodeId?: string;
  status: 'ok' | 'relinked' | 'missing' | 'mismatch';
  exists: boolean;
  relinked: boolean;
  previousRelPath?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  mediaUrl?: string;
  assetId?: string;
  name?: string;
  sizeBytes?: number;
  mimeType?: string;
  truncated?: boolean;
}

function isMediaNodeMaterialType(value: unknown): value is Exclude<MaterialType, 'text'> {
  return value === 'image' || value === 'video' || value === 'audio' || value === 'document';
}

export function collectRelinkableMediaTargets(
  nodes: Array<{ id?: unknown; type?: unknown; data?: Record<string, unknown> }>,
  opts: { workspaceId?: string; includeMissingExternal?: boolean } = {},
): WorkspaceMediaRelinkTarget[] {
  const includeMissingExternal = opts.includeMissingExternal !== false;
  const targets: WorkspaceMediaRelinkTarget[] = [];
  const seen = new Set<string>();

  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || !node.id || seen.has(node.id)) continue;
    if (typeof node.type === 'string' && node.type !== 'material') continue;
    const data = node.data && typeof node.data === 'object' ? node.data : undefined;
    if (!data) continue;
    if (data.status === 'generating' || data.executionStatus === 'pending' || data.executionStatus === 'running') {
      continue;
    }
    const rawType = data.materialType;
    if (rawType === 'text' || rawType === 'table') continue;
    const assets = Array.isArray(data.mediaAssets) ? data.mediaAssets : [];
    const primaryAsset = assets.find((asset) => asset && typeof asset === 'object' && !Array.isArray(asset)) as Record<string, unknown> | undefined;
    const materialType = isMediaNodeMaterialType(rawType)
      ? rawType
      : isMediaNodeMaterialType(primaryAsset?.type)
        ? primaryAsset.type
        : undefined;

    const rel = normalizeSafeRelPath(data.relativePath ?? data.relPath)
      ?? projectRelativePathFromUrl(data.mediaUrl, opts.workspaceId)
      ?? normalizeSafeRelPath(primaryAsset?.relativePath ?? primaryAsset?.relPath)
      ?? projectRelativePathFromUrl(primaryAsset?.url, opts.workspaceId);

    const sha256 = normalizeSha256(data.sha256)
      ?? normalizeSha256(primaryAsset?.sha256)
      ?? extractProjectFileRevisionDigest(data.mediaUrl)
      ?? extractProjectFileRevisionDigest(primaryAsset?.url);

    if (!rel && !sha256) continue;
    if (!rel && sha256) {
      const isMarkedMissing = data.isMissing === true
        || data.fileMissing === true
        || data.fileCorrupted === true
        || data.isOffline === true
        || data.status === 'offline'
        || data.status === 'missing';
      const hasExternalPath = Boolean(externalLocalProbePath(data));
      const isRemoteHttp = typeof data.mediaUrl === 'string' && /^https?:\/\//i.test(data.mediaUrl.trim());
      if (!includeMissingExternal) continue;
      if ((hasExternalPath || isRemoteHttp) && !isMarkedMissing) continue;
    }

    seen.add(node.id);
    const assetId = typeof data.assetId === 'string' && data.assetId.trim()
      ? data.assetId.trim()
      : typeof primaryAsset?.assetId === 'string' && primaryAsset.assetId.trim()
        ? primaryAsset.assetId.trim()
        : undefined;
    const rawSize = typeof data.sizeBytes === 'number' && Number.isFinite(data.sizeBytes) && data.sizeBytes >= 0
      ? data.sizeBytes
      : typeof data.fileSize === 'number' && Number.isFinite(data.fileSize) && data.fileSize >= 0
        ? data.fileSize
        : typeof primaryAsset?.sizeBytes === 'number' && Number.isFinite(primaryAsset.sizeBytes) && primaryAsset.sizeBytes >= 0
          ? primaryAsset.sizeBytes
          : undefined;
    const originalName = typeof data.originalName === 'string' && data.originalName.trim()
      ? data.originalName.trim()
      : typeof data.fileName === 'string' && data.fileName.trim()
        ? data.fileName.trim()
        : undefined;

    targets.push({
      nodeId: node.id,
      ...(rel ? { relativePath: rel, relPath: rel } : {}),
      ...(sha256 ? { sha256 } : {}),
      ...(assetId ? { assetId } : {}),
      ...(rawSize !== undefined ? { sizeBytes: rawSize } : {}),
      ...(originalName ? { originalName } : {}),
      ...(materialType ? { materialType } : {}),
    });
  }

  return targets;
}

export interface ApplyWorkspaceMediaRelinkOptions {
  /** Backfill missing relPath/sha256 metadata onto already-healthy nodes on status === 'ok' (false by default so opening legacy workspaces stays read-only). */
  backfillMetadata?: boolean;
}

export function applyWorkspaceMediaRelink<T extends { id?: unknown; data?: Record<string, unknown> }>(
  nodes: T[],
  items: WorkspaceMediaRelinkItem[],
  workspaceId: string,
  opts: ApplyWorkspaceMediaRelinkOptions = {},
): T[] {
  const byNodeId = new Map<string, WorkspaceMediaRelinkItem>();
  for (const item of items) {
    if (typeof item.nodeId === 'string' && item.nodeId) {
      byNodeId.set(item.nodeId, item);
    }
  }
  if (byNodeId.size === 0) return nodes;
  const allowBackfill = opts.backfillMetadata === true;

  return nodes.map((node) => {
    if (!node || typeof node.id !== 'string') return node;
    const hit = byNodeId.get(node.id);
    if (!hit) return node;
    const rawData = node.data && typeof node.data === 'object' ? node.data : {};

    if (hit.status === 'ok') {
      let mutated = false;
      const data: Record<string, unknown> = { ...rawData };
      if (
        data.status === 'offline'
        || data.status === 'missing'
        || data.status === 'corrupted'
        || data.isMissing === true
        || data.fileMissing === true
        || data.fileCorrupted === true
        || data.isOffline === true
        || data.probeStatus !== undefined
      ) {
        data.status = 'ready';
        data.isMissing = false;
        delete data.fileMissing;
        delete data.fileCorrupted;
        delete data.isOffline;
        delete data.probeStatus;
        mutated = true;
      }
      const rel = normalizeSafeRelPath(hit.relativePath ?? hit.relPath);
      const sha256 = normalizeSha256(hit.sha256);
      if (allowBackfill && rel) {
        if (data.relativePath !== rel) { data.relativePath = rel; mutated = true; }
        if (data.relPath !== rel) { data.relPath = rel; mutated = true; }
      }
      if (allowBackfill && sha256 && normalizeSha256(data.sha256) !== sha256) {
        data.sha256 = sha256;
        mutated = true;
      }
      if (!data.mediaUrl && rel) {
        data.mediaUrl = hit.mediaUrl ?? projectFileMediaUrl(workspaceId, rel, sha256 ?? normalizeSha256(data.sha256));
        mutated = true;
      }
      if (allowBackfill && (rel || sha256) && Array.isArray(data.mediaAssets)) {
        let assetsMutated = false;
        const nextAssets = data.mediaAssets.map((asset) => {
          if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return asset;
          const row = { ...(asset as Record<string, unknown>) };
          let rowChanged = false;
          if (rel) {
            if (row.relativePath !== rel) { row.relativePath = rel; rowChanged = true; }
            if (row.relPath !== rel) { row.relPath = rel; rowChanged = true; }
          }
          if (sha256 && normalizeSha256(row.sha256) !== sha256) {
            row.sha256 = sha256;
            rowChanged = true;
          }
          if (!row.url && rel) {
            row.url = hit.mediaUrl ?? projectFileMediaUrl(workspaceId, rel, sha256 ?? normalizeSha256(data.sha256));
            rowChanged = true;
          }
          if (rowChanged) assetsMutated = true;
          return rowChanged ? row : asset;
        });
        if (assetsMutated) {
          data.mediaAssets = nextAssets;
          mutated = true;
        }
      }
      return mutated ? { ...node, data } : node;
    }

    if (hit.status === 'relinked') {
      const rel = normalizeSafeRelPath(hit.relativePath ?? hit.relPath);
      if (!rel) return node;
      const sha256 = normalizeSha256(hit.sha256) ?? normalizeSha256(rawData.sha256);
      const nextUrl = hit.mediaUrl ?? projectFileMediaUrl(workspaceId, rel, sha256);
      const isGenerateNode = rawData.nodeKind === 'generate'
        || (rawData.nodeKind !== 'import'
          && typeof rawData.selectedTool === 'string'
          && rawData.selectedTool.trim() !== ''
          && rawData.selectedTool.trim() !== 'import');
      const data: Record<string, unknown> = { ...rawData };
      delete data.realPath;
      delete data.real_path;
      delete data.fileMissing;
      delete data.fileCorrupted;
      delete data.isOffline;
      delete data.probeStatus;
      data.status = 'ready';
      data.isMissing = false;
      if (!isGenerateNode) {
        data.nodeKind = 'import';
        data.selectedTool = 'import';
      }
      data.relativePath = rel;
      data.relPath = rel;
      data.mediaUrl = nextUrl;
      if (sha256) data.sha256 = sha256;
      if (typeof hit.assetId === 'string' && hit.assetId.trim()) data.assetId = hit.assetId.trim();
      if (typeof hit.mimeType === 'string' && hit.mimeType.trim()) data.mimeType = hit.mimeType.trim();
      if (typeof hit.sizeBytes === 'number' && Number.isFinite(hit.sizeBytes) && hit.sizeBytes >= 0) {
        data.sizeBytes = hit.sizeBytes;
        data.fileSize = hit.sizeBytes;
      }
      if (!isGenerateNode && typeof hit.name === 'string' && hit.name.trim()) {
        data.originalName = hit.name.trim();
        data.content = hit.name.trim();
      }
      const existingAssets = Array.isArray(data.mediaAssets) ? data.mediaAssets : [];
      const updatedAssets = existingAssets
        .map((asset) => {
          if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return null;
          const row: Record<string, unknown> = { ...(asset as Record<string, unknown>) };
          delete row.path;
          delete row.realPath;
          delete row.real_path;
          row.url = nextUrl;
          row.relativePath = rel;
          row.relPath = rel;
          if (sha256) row.sha256 = sha256;
          if (typeof hit.assetId === 'string' && hit.assetId.trim()) row.assetId = hit.assetId.trim();
          if (typeof hit.mimeType === 'string' && hit.mimeType.trim()) row.mimeType = hit.mimeType.trim();
          if (typeof hit.sizeBytes === 'number' && Number.isFinite(hit.sizeBytes) && hit.sizeBytes >= 0) {
            row.sizeBytes = hit.sizeBytes;
          }
          return row;
        })
        .filter((row): row is Record<string, unknown> => row !== null);
      if (updatedAssets.length > 0) {
        data.mediaAssets = updatedAssets;
      } else {
        const inferredType = isMediaNodeMaterialType(data.materialType)
          ? data.materialType
          : hit.name ? materialTypeFromFilename(hit.name, hit.mimeType ?? '') : null;
        if (inferredType && inferredType !== 'text') {
          data.mediaAssets = [{
            type: inferredType,
            url: nextUrl,
            relativePath: rel,
            relPath: rel,
            ...(sha256 ? { sha256 } : {}),
            ...(typeof data.assetId === 'string' && data.assetId ? { assetId: data.assetId } : {}),
            ...(typeof data.mimeType === 'string' && data.mimeType ? { mimeType: data.mimeType } : {}),
            ...(typeof data.sizeBytes === 'number' ? { sizeBytes: data.sizeBytes } : {}),
          }];
        }
      }
      return { ...node, data };
    }

    if (hit.status === 'mismatch') {
      if (
        rawData.status === 'offline'
        && rawData.isMissing === true
        && rawData.fileCorrupted === true
        && rawData.probeStatus === 'corrupted'
      ) {
        return node;
      }
      return {
        ...node,
        data: {
          ...rawData,
          status: 'offline',
          isMissing: true,
          fileCorrupted: true,
          probeStatus: 'corrupted',
        },
      };
    }

    if (rawData.status === 'offline' && rawData.isMissing === true) return node;
    return {
      ...node,
      data: {
        ...rawData,
        status: 'offline',
        isMissing: true,
      },
    };
  });
}

const LEGACY_WORKFLOW_MEDIA_URL_RE = /^\/(?:omnimux-workflow|dsh-workflow)\/media\/.+/;

export interface LegacyWorkflowMediaTarget {
  nodeId: string;
  url: string;
}

/**
 * Collect media nodes whose effective preview/media URL still points at the legacy
 * global `/omnimux-workflow/media/` cache without a durable project `relativePath`.
 */
export function collectLegacyWorkflowMediaUrls(
  nodes: Array<{ id?: unknown; type?: unknown; data?: Record<string, unknown> }>,
): LegacyWorkflowMediaTarget[] {
  const targets: LegacyWorkflowMediaTarget[] = [];
  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || !node.id) continue;
    if (typeof node.type === 'string' && node.type !== 'material') continue;
    const data = node.data && typeof node.data === 'object' ? node.data : undefined;
    if (!data) continue;
    if (data.status === 'generating' || data.executionStatus === 'pending' || data.executionStatus === 'running') {
      continue;
    }
    const rawType = data.materialType;
    if (rawType === 'text' || rawType === 'table') continue;
    if (hasSafeRelativeIdentity(data)) continue;

    const assets = Array.isArray(data.mediaAssets) ? data.mediaAssets : [];
    const primaryAsset = assets.find((asset) => asset && typeof asset === 'object' && !Array.isArray(asset)) as Record<string, unknown> | undefined;
    const candidate = [primaryAsset?.url, data.mediaUrl, data.previewUrl]
      .find((value): value is string => typeof value === 'string' && LEGACY_WORKFLOW_MEDIA_URL_RE.test(value.trim()));
    if (!candidate) continue;
    targets.push({ nodeId: node.id, url: candidate.trim() });
  }
  return targets;
}

/**
 * Mark nodes whose legacy `/omnimux-workflow/media/` URL returned 404 as offline.
 * Leaves already-offline or unaffected nodes untouched for idempotent boot probes.
 */
export function applyLegacyWorkflowMediaProbe<T extends { id?: unknown; data?: Record<string, unknown> }>(
  nodes: T[],
  missingUrls: ReadonlySet<string>,
): T[] {
  if (missingUrls.size === 0) return nodes;
  const missingNodeIds = new Set(
    collectLegacyWorkflowMediaUrls(nodes)
      .filter((entry) => missingUrls.has(entry.url))
      .map((entry) => entry.nodeId),
  );
  if (missingNodeIds.size === 0) return nodes;
  return nodes.map((node) => {
    if (!node || typeof node.id !== 'string' || !missingNodeIds.has(node.id)) return node;
    const rawData = node.data && typeof node.data === 'object' ? node.data : undefined;
    if (!rawData) return node;
    if (rawData.status === 'offline' && rawData.isMissing === true) return node;
    return {
      ...node,
      data: {
        ...rawData,
        status: 'offline',
        isMissing: true,
      },
    };
  });
}
