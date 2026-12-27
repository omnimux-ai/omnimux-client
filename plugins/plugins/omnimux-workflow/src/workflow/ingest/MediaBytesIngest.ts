/**
 * Bounded bytes-only media import (image / video / audio).
 * Uses async fs operations + magic-byte sniffing + symlink-free managed dirs + atomic link publish.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { MEDIA_BYTES_SAVE_LIMITS } from '../../shared/projectAssets.ts';
import { resolveProjectPaths, resolveSafeProjectPath, toProjectRelativePath } from '../../projects/paths.ts';
import { identifyAudio } from '../audioHeader.ts';
import { assertDiskSpace, type StatFsFn } from './IngestionPipeline.ts';

export type PastedMediaKind = 'image' | 'video' | 'audio';

export interface IdentifiedPastedMedia {
  type: PastedMediaKind;
  extension: string;
  mimeType: string;
}

export interface ImportedMediaBytes {
  type: PastedMediaKind;
  relativePath: string;
  name: string;
  size: number;
  mimeType: string;
  sha256: string;
}

export class MediaBytesError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status = 400, message = code) {
    super(message);
    this.name = 'MediaBytesError';
    this.code = code;
    this.status = status;
  }
}

const SNIFF_HEAD_BYTES = 4096;
const VIDEO_FTYP_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'mp71',
  'avc1',
  'hvc1',
  'hev1',
  'M4V ',
  '3gp4',
  '3gp5',
  '3gp6',
  'dash',
  'msnv',
]);

function bytesEq(buf: Uint8Array, offset: number, sig: readonly number[]): boolean {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

function asciiAt(buf: Uint8Array, offset: number, len: number): string {
  if (buf.length < offset + len) return '';
  return Buffer.from(buf.buffer, buf.byteOffset + offset, len).toString('ascii');
}

function asciiEq(buf: Uint8Array, offset: number, text: string): boolean {
  return asciiAt(buf, offset, text.length) === text;
}

/**
 * Strict magic-byte media sniffer.
 * Accepts safe raster images, videos, and audio formats; explicitly refuses SVG, HTML, scripts, JSON, and text.
 */
export function identifyPastedMedia(head: Uint8Array): IdentifiedPastedMedia | null {
  const bytes = head instanceof Uint8Array ? head : new Uint8Array(head);
  if (bytes.length === 0) return null;

  // Raster images
  if (bytesEq(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { type: 'image', extension: '.png', mimeType: 'image/png' };
  }
  if (bytesEq(bytes, 0, [0xff, 0xd8, 0xff])) {
    return { type: 'image', extension: '.jpg', mimeType: 'image/jpeg' };
  }
  if (asciiEq(bytes, 0, 'GIF87a') || asciiEq(bytes, 0, 'GIF89a')) {
    return { type: 'image', extension: '.gif', mimeType: 'image/gif' };
  }
  if (bytes.length >= 12 && asciiEq(bytes, 0, 'RIFF') && asciiEq(bytes, 8, 'WEBP')) {
    return { type: 'image', extension: '.webp', mimeType: 'image/webp' };
  }
  if (bytes.length >= 14 && asciiEq(bytes, 0, 'BM')) {
    return { type: 'image', extension: '.bmp', mimeType: 'image/bmp' };
  }
  if (bytesEq(bytes, 0, [0x49, 0x49, 0x2a, 0x00]) || bytesEq(bytes, 0, [0x4d, 0x4d, 0x00, 0x2a])) {
    return { type: 'image', extension: '.tiff', mimeType: 'image/tiff' };
  }

  // RIFF AVI
  if (bytes.length >= 12 && asciiEq(bytes, 0, 'RIFF') && asciiEq(bytes, 8, 'AVI ')) {
    return { type: 'video', extension: '.avi', mimeType: 'video/x-msvideo' };
  }

  // ISOBMFF (AVIF / HEIC / M4A / MOV / MP4)
  if (bytes.length >= 12 && asciiEq(bytes, 4, 'ftyp')) {
    const major = asciiAt(bytes, 8, 4);
    if (major === 'avif' || major === 'avis') {
      return { type: 'image', extension: '.avif', mimeType: 'image/avif' };
    }
    if (major === 'heic' || major === 'heix') {
      return { type: 'image', extension: '.heic', mimeType: 'image/heic' };
    }
    if (major === 'mif1' || major === 'msf1') {
      const boxSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
      const scanEnd = Math.min(boxSize >= 16 ? boxSize : bytes.length, bytes.length);
      for (let offset = 16; offset + 4 <= scanEnd; offset += 4) {
        const brand = asciiAt(bytes, offset, 4);
        if (brand === 'avif' || brand === 'avis') {
          return { type: 'image', extension: '.avif', mimeType: 'image/avif' };
        }
        if (brand === 'heic' || brand === 'heix') {
          return { type: 'image', extension: '.heic', mimeType: 'image/heic' };
        }
      }
      return { type: 'image', extension: '.heic', mimeType: 'image/heic' };
    }
    if (major === 'M4A ' || major === 'M4B ') {
      return { type: 'audio', extension: '.m4a', mimeType: 'audio/mp4' };
    }
    if (major === 'qt  ') {
      return { type: 'video', extension: '.mov', mimeType: 'video/quicktime' };
    }
    if (VIDEO_FTYP_BRANDS.has(major)) {
      return { type: 'video', extension: '.mp4', mimeType: 'video/mp4' };
    }
    const boxSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    const scanEnd = Math.min(boxSize >= 16 ? boxSize : bytes.length, bytes.length);
    for (let offset = 16; offset + 4 <= scanEnd; offset += 4) {
      const brand = asciiAt(bytes, offset, 4);
      if (brand === 'qt  ') return { type: 'video', extension: '.mov', mimeType: 'video/quicktime' };
      if (brand === 'M4A ' || brand === 'M4B ') return { type: 'audio', extension: '.m4a', mimeType: 'audio/mp4' };
      if (VIDEO_FTYP_BRANDS.has(brand)) return { type: 'video', extension: '.mp4', mimeType: 'video/mp4' };
    }
    return null;
  }

  // EBML (WebM / Matroska)
  if (bytesEq(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
    const headerStr = Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      Math.min(bytes.length, 512),
    ).toString('latin1');
    if (headerStr.includes('matroska')) {
      return { type: 'video', extension: '.mkv', mimeType: 'video/x-matroska' };
    }
    if (headerStr.includes('webm')) {
      return { type: 'video', extension: '.webm', mimeType: 'video/webm' };
    }
    return { type: 'video', extension: '.webm', mimeType: 'video/webm' };
  }

  // Audio formats (WAV / FLAC / MP3 / AAC / M4A / OGG / OPUS)
  const audio = identifyAudio(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (audio) {
    return { type: 'audio', extension: audio.extension, mimeType: audio.mimeType };
  }

  return null;
}

/**
 * Sanitize an optional user-provided filename into a safe stem without extension or path traversal.
 */
export function sanitizeMediaNameStem(rawName: string | undefined, fallbackPrefix: string): string {
  if (typeof rawName !== 'string') return fallbackPrefix;
  const normalized = rawName.replace(/\\/g, '/').split('/').pop() ?? '';
  const withoutControl = normalized.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '');
  const withoutExt = withoutControl.replace(/\.[^.]+$/, '');
  const trimmed = withoutExt.replace(/^\.+/, '').replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return fallbackPrefix;
  return trimmed.slice(0, 64);
}

async function ensureManagedDirectory(dirPath: string, root: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  try {
    const st = await lstat(dirPath);
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw new MediaBytesError('path-denied', 403, 'managed path is not a safe directory');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    try {
      await mkdir(dirPath, { mode: 0o700 });
    } catch (mkdirError) {
      if ((mkdirError as NodeJS.ErrnoException)?.code !== 'EEXIST') throw mkdirError;
      const st = await lstat(dirPath);
      if (!st.isDirectory() || st.isSymbolicLink()) {
        throw new MediaBytesError('path-denied', 403, 'managed path is not a safe directory');
      }
    }
  }
  await resolveSafeProjectPath(dirPath, root, signal, { rejectSymlinks: true });
}

async function cleanupUnregisteredInode(
  path: string,
  identity: { dev: number | bigint; ino: number | bigint } | null,
): Promise<void> {
  if (!identity) return;
  try {
    const st = await lstat(path, { bigint: true });
    if (st.dev === BigInt(identity.dev) && st.ino === BigInt(identity.ino)) {
      await unlink(path);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.warn('[MediaBytesIngest] Failed to clean up unregistered temp/dest file:', (error as Error)?.message ?? String(error));
    }
  }
}

export async function ingestMediaBytes<T>(options: {
  projectRoot: string;
  source: Readable;
  signal: AbortSignal;
  originalName?: string;
  maxBytes?: number;
  declaredLength?: number;
  register: (media: ImportedMediaBytes) => T;
  statfs?: StatFsFn;
}): Promise<T> {
  const { projectRoot, source, signal, originalName, register } = options;
  const maxBytes = options.maxBytes ?? MEDIA_BYTES_SAVE_LIMITS.bytes;
  signal.throwIfAborted();
  const paths = resolveProjectPaths(projectRoot);
  const precheckBytes = typeof options.declaredLength === 'number' && Number.isFinite(options.declaredLength) && options.declaredLength > 0
    ? Math.min(maxBytes, options.declaredLength)
    : Math.min(maxBytes, 64 * 1024 * 1024);
  assertDiskSpace(projectRoot, precheckBytes, options.statfs);

  await ensureManagedDirectory(join(projectRoot, 'assets'), projectRoot, signal);
  await ensureManagedDirectory(paths.importedDir, projectRoot, signal);
  await ensureManagedDirectory(paths.metaDir, projectRoot, signal);

  const token = randomUUID();
  const tmp = join(paths.importedDir, `.media-${token}.tmp`);
  await resolveSafeProjectPath(tmp, projectRoot, signal, { rejectSymlinks: true });

  let handle: Awaited<ReturnType<typeof open>> | null = null;
  let identity: { dev: bigint; ino: bigint } | null = null;
  let dest: string | null = null;
  let registered = false;

  const abortStream = (): void => {
    source.destroy(new MediaBytesError('media-save-cancelled', 408));
  };
  signal.addEventListener('abort', abortStream, { once: true });

  try {
    const openFlags = constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0);
    handle = await open(tmp, openFlags, 0o600);
    const initialStat = await handle.stat({ bigint: true });
    identity = { dev: initialStat.dev, ino: initialStat.ino };

    let size = 0;
    const hash = createHash('sha256');
    const headChunks: Buffer[] = [];
    let headBytes = 0;

    for await (const chunk of source) {
      signal.throwIfAborted();
      if (!Buffer.isBuffer(chunk)) {
        throw new MediaBytesError('media-bytes-invalid', 400);
      }
      size += chunk.length;
      if (size > maxBytes) {
        throw new MediaBytesError('media-save-budget', 413);
      }
      hash.update(chunk);
      if (headBytes < SNIFF_HEAD_BYTES && chunk.length > 0) {
        const take = chunk.subarray(0, Math.min(chunk.length, SNIFF_HEAD_BYTES - headBytes));
        headChunks.push(take);
        headBytes += take.length;
      }
      let offset = 0;
      while (offset < chunk.length) {
        const written = await handle.write(chunk, offset, chunk.length - offset);
        if (written.bytesWritten <= 0) {
          throw new MediaBytesError('media-save-failed', 500, 'short write while saving pasted media');
        }
        offset += written.bytesWritten;
      }
    }

    signal.throwIfAborted();
    const head = Buffer.concat(headChunks);
    const format = identifyPastedMedia(head);
    if (!format) {
      throw new MediaBytesError('unsupported-media', 415);
    }
    const sha256 = hash.digest('hex');

    await handle.close();
    handle = null;

    // Revalidate managed directories and temp inode after streaming.
    await ensureManagedDirectory(join(projectRoot, 'assets'), projectRoot, signal);
    await ensureManagedDirectory(paths.importedDir, projectRoot, signal);
    await ensureManagedDirectory(paths.metaDir, projectRoot, signal);
    await resolveSafeProjectPath(tmp, projectRoot, signal, { rejectSymlinks: true });

    const completed = await lstat(tmp, { bigint: true });
    if (!identity || completed.dev !== identity.dev || completed.ino !== identity.ino || !completed.isFile()) {
      throw new MediaBytesError('media-file-changed', 409);
    }

    const fallbackPrefix = `pasted-${format.type}`;
    const stem = sanitizeMediaNameStem(originalName, fallbackPrefix);
    const shortToken = token.slice(0, 8);
    const name = `${stem}-${shortToken}${format.extension}`;
    dest = join(paths.importedDir, name);
    await resolveSafeProjectPath(dest, projectRoot, signal, { rejectSymlinks: true });

    // Exclusive atomic publish: fails if dest already exists, never overwrites.
    await link(tmp, dest);

    const result = register({
      type: format.type,
      relativePath: toProjectRelativePath(projectRoot, dest),
      name,
      size,
      mimeType: format.mimeType,
      sha256,
    });
    registered = true;
    return result;
  } finally {
    signal.removeEventListener('abort', abortStream);
    if (handle !== null) {
      await handle.close().catch((err: unknown) => {
        console.warn('[MediaBytesIngest] Failed to close temp handle:', (err as Error)?.message ?? String(err));
      });
    }
    await cleanupUnregisteredInode(tmp, identity);
    if (dest && !registered) {
      await cleanupUnregisteredInode(dest, identity);
    }
  }
}
