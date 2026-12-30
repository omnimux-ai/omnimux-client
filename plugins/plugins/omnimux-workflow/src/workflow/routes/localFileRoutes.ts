/**
 * Local imported-file routes: native pick + probe + stream by realPath.
 * Never copies the source into the workflow media dir.
 */
import { realpath, stat } from 'node:fs/promises';
import { fileIdentity, mapConcurrent, withRegularFile } from '../../projects/asyncFiles.ts';
import { readMediaContentDigest } from '../../projects/mediaRevision.ts';
import { basename, isAbsolute } from 'node:path';
import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { MATERIAL_TYPES } from '../../shared/graph/materialNode.ts';
import {
  LOCAL_FILE_PROBE_LIMIT,
  detectMimeFromHandle,
  extensionsForSlotFiles,
  isAllowedImportedMedia,
  looksAbsolutePath,
  mimeFromFilename,
  type LocalMediaProbeItem,
  type SlotFileFilter,
} from '../../shared/localMedia.ts';
import {
  checkNonOsSymlinkInChain,
  isSensitiveLocalPath,
  isSvgPath,
} from '../media/localFileSecurity.ts';
import { probeMediaDuration, type ProbeMediaDurationResult } from '../media/probeMediaDuration.ts';
import { assertLocalWrite, jsonBodyProblem } from '../../http/helpers.ts';
import type { RouteTry, WorkflowDispatchRequest } from './dispatch.ts';

const PICKER_PROMPTS = {
  file: '选择要导入的素材',
  directory: '选择要导入的文件夹',
} as const;

export type NativePickerKind = 'file' | 'directory';

interface NativePickerOptions {
  prompt?: string;
  extensions?: string[];
  multiple?: boolean;
}

type NativePicker = (
  kind: NativePickerKind,
  options?: NativePickerOptions,
) => Promise<{ path: string | null; paths: string[] }>;

export interface LocalFileRouteDeps {
  /** Injected picker (tests). Production reads the hub `nativeFilePicker` seam. */
  picker?: NativePicker;
  /** Lazy neutral seam lookup from the host context. */
  getService?: (name: string) => unknown;
  /** Optional injected duration probe for deterministic tests. */
  probeDuration?: (filePath: string, signal?: AbortSignal) => Promise<ProbeMediaDurationResult>;
}

function nativePickerFromSeam(getService?: (name: string) => unknown): NativePicker {
  return async (kind, options) => {
    const seam = getService?.('nativeFilePicker') as { pick?: NativePicker } | undefined;
    if (!seam || typeof seam.pick !== 'function') {
      throw Object.assign(new Error('nativeFilePicker seam is unavailable'), { code: 'picker-unavailable' });
    }
    return seam.pick(kind, { ...options, prompt: PICKER_PROMPTS[kind] });
  };
}

function pickerCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('picker-') ? code : null;
}

function jsonError(status: number, error: string, message: string) {
  return { status, body: { error, message } };
}

function isCrossSite(req: WorkflowDispatchRequest): boolean {
  const site = String(req.secFetchSite || '').trim().toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') return true;
  try {
    assertLocalWrite(req);
    return false;
  } catch {
    return true;
  }
}

function guardLoopback(req: WorkflowDispatchRequest): ReturnType<typeof jsonError> | null {
  if (isCrossSite(req)) {
    return jsonError(403, 'not-local', 'cross-origin local-file access refused');
  }
  return null;
}

async function resolveReadableFile(rawPath: string, signal?: AbortSignal): Promise<
  | { ok: true; path: string; size: number }
  | { ok: false; status: number; error: string; message: string }> {
  signal?.throwIfAborted();
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    return { ok: false, status: 400, error: 'invalid-path', message: 'path is required' };
  }
  if (rawPath.includes('\0')) {
    return { ok: false, status: 400, error: 'invalid-path', message: 'path contains NUL' };
  }
  if (!looksAbsolutePath(rawPath) || !isAbsolute(rawPath)) {
    return { ok: false, status: 400, error: 'invalid-path', message: 'path must be absolute' };
  }
  if (isSensitiveLocalPath(rawPath)) {
    return { ok: false, status: 403, error: 'path-denied', message: 'sensitive local path is denied' };
  }
  if (isSvgPath(rawPath)) {
    return { ok: false, status: 415, error: 'unsupported-media', message: 'SVG media is not supported' };
  }
  const chainStatus = await checkNonOsSymlinkInChain(rawPath);
  if (chainStatus === 'missing') {
    return { ok: false, status: 404, error: 'not-found', message: 'file not found' };
  }
  if (chainStatus === 'symlink') {
    return { ok: false, status: 403, error: 'path-denied', message: 'symbolic links are not allowed' };
  }
  let real: string;
  try {
    real = await realpath(rawPath);
  } catch {
    return { ok: false, status: 404, error: 'not-found', message: 'file not found' };
  }
  signal?.throwIfAborted();
  if (isSensitiveLocalPath(real)) {
    return { ok: false, status: 403, error: 'path-denied', message: 'sensitive local path is denied' };
  }
  if (isSvgPath(real)) {
    return { ok: false, status: 415, error: 'unsupported-media', message: 'SVG media is not supported' };
  }
  let info;
  try {
    info = await stat(real);
  } catch {
    return { ok: false, status: 404, error: 'not-found', message: 'file not found' };
  }
  signal?.throwIfAborted();
  if (!info.isFile()) {
    return { ok: false, status: 400, error: 'not-a-file', message: 'path is not a regular file' };
  }
  if (!isAllowedImportedMedia(real)) {
    return { ok: false, status: 415, error: 'unsupported-media', message: 'file type is not an imported media' };
  }
  return { ok: true, path: real, size: info.size };
}

function isSlotFileFilter(value: unknown): value is SlotFileFilter {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const filter = value as Partial<SlotFileFilter>;
  return typeof filter.slot === 'string' && Boolean(filter.slot.trim()) && filter.slot.length <= 128
    && filter.materialType !== undefined && MATERIAL_TYPES.includes(filter.materialType)
    && (filter.allowedMimes === undefined || Array.isArray(filter.allowedMimes) && filter.allowedMimes.length <= LOCAL_FILE_PROBE_LIMIT
      && filter.allowedMimes.every(mime => typeof mime === 'string' && /^[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,64}$/i.test(mime)));
}

export const MAX_PROBE_DIGEST_BYTES = 256 * 1024 * 1024;

async function probeOne(
  rawPath: string,
  contentMime: boolean,
  includeDigest: boolean,
  includeDuration: boolean,
  signal?: AbortSignal,
  probeDuration?: (filePath: string, signal?: AbortSignal) => Promise<ProbeMediaDurationResult>,
): Promise<LocalMediaProbeItem> {
  const resolved = await resolveReadableFile(rawPath, signal);
  if (!resolved.ok) {
    return { path: rawPath, exists: false };
  }
  try {
    const metadata = contentMime
      ? await withRegularFile(resolved.path, signal, async (handle, info) => ({
          mime: await detectMimeFromHandle(handle, resolved.path, undefined, signal),
          size: Number(info.size),
          revision: fileIdentity(info),
        }), true)
      : { mime: mimeFromFilename(resolved.path), size: resolved.size };
    let sha256: string | undefined;
    if (includeDigest && metadata.size !== undefined && metadata.size <= MAX_PROBE_DIGEST_BYTES) {
      try {
        sha256 = await readMediaContentDigest(resolved.path, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        console.warn('[localFileRoutes] could not compute probe sha256:', err instanceof Error ? err.message : String(err));
      }
    }
    let durationSec: number | undefined;
    const isTimedMedia = includeDuration
      && typeof metadata.mime === 'string'
      && (metadata.mime.startsWith('video/') || metadata.mime.startsWith('audio/'));
    if (isTimedMedia) {
      try {
        const probed = probeDuration
          ? await probeDuration(resolved.path, signal)
          : await probeMediaDuration(resolved.path, { signal });
        if (typeof probed?.durationSec === 'number' && Number.isFinite(probed.durationSec) && probed.durationSec > 0) {
          durationSec = Math.round(probed.durationSec * 1000) / 1000;
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        console.warn('[localFileRoutes] could not probe media duration:', err instanceof Error ? err.message : String(err));
      }
    }
    return {
      path: rawPath,
      exists: true,
      ...metadata,
      ...(sha256 ? { sha256 } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      name: basename(resolved.path),
    };
  } catch (err) {
    if (signal?.aborted) throw err;
    console.warn('[localFileRoutes] local file probe failed:', err instanceof Error ? err.message : String(err));
    return { path: rawPath, exists: false };
  }
}

export function createLocalFileRoutes(deps: LocalFileRouteDeps = {}): { tryHandle: RouteTry } {
  const picker = deps.picker ?? nativePickerFromSeam(deps.getService);
  const pickPath = `${WORKFLOW_ROUTE_PREFIX}/api/pick`;
  const filePath = `${WORKFLOW_ROUTE_PREFIX}/api/local-file`;
  const probePath = `${WORKFLOW_ROUTE_PREFIX}/api/local-file/probe`;

  const tryHandle: RouteTry = async (method, path, req) => {
    if (method === 'POST' && path === pickPath) {
      const denied = guardLoopback(req);
      if (denied) return denied;
      const problem = jsonBodyProblem(req.body);
      if (problem) return problem;
      const body = (req.body ?? {}) as { kind?: string; extensions?: unknown; multiple?: unknown; slotFilter?: unknown };
      const kind = body.kind ?? 'file';
      if (kind !== 'file' && kind !== 'directory') {
        return jsonError(400, 'picker-invalid-kind', `unknown pick kind: ${String(kind)}`);
      }
      const { extensions, multiple, slotFilter } = body;
      if (extensions !== undefined && (kind !== 'file' || !Array.isArray(extensions) || extensions.length > LOCAL_FILE_PROBE_LIMIT
        || extensions.some(extension => typeof extension !== 'string' || !/^[a-z0-9]{1,12}$/.test(extension)))) {
        return jsonError(400, 'picker-invalid-extensions', 'extensions must be a list of filename extensions');
      }
      if (multiple !== undefined && (kind !== 'file' || typeof multiple !== 'boolean')) {
        return jsonError(400, 'picker-invalid-multiple', 'multiple must be a boolean for a file picker');
      }
      let nativeExtensions = extensions as string[] | undefined;
      if (slotFilter !== undefined) {
        if (kind !== 'file' || !isSlotFileFilter(slotFilter)) {
          return jsonError(400, 'picker-invalid-extensions', 'invalid named slot file filter');
        }
        nativeExtensions = extensionsForSlotFiles(slotFilter, nativeExtensions);
        // An empty native filter would otherwise mean all file types.
        if (!nativeExtensions.length) return { status: 200, body: { path: null, paths: [] } };
      }
      try {
        const options = { ...(nativeExtensions ? { extensions: nativeExtensions } : {}), ...(multiple !== undefined ? { multiple } : {}) };
        const result = nativeExtensions !== undefined || multiple !== undefined ? await picker(kind, options) : await picker(kind);
        const paths = Array.isArray(result.paths)
          ? result.paths.filter((row) => typeof row === 'string' && row !== '')
          : [];
        if (kind === 'file') {
          const picked = paths.length ? paths : typeof result.path === 'string' && result.path ? [result.path] : [];
          if (picked.length) await req.importSelection?.remember(picked);
        }
        return { status: 200, body: { path: paths[0] ?? result.path ?? null, paths } };
      } catch (error) {
        const code = pickerCode(error);
        if (code) {
          const status =
            code === 'picker-unsupported' ? 501
            : code === 'picker-invalid-kind' ? 400
            : code === 'picker-unavailable' ? 503
            : 500;
          return jsonError(status, code, error instanceof Error ? error.message : String(error));
        }
        return jsonError(500, 'picker-failed', error instanceof Error ? error.message : String(error));
      }
    }

    if (method === 'POST' && path === probePath) {
      const denied = guardLoopback(req);
      if (denied) return denied;
      const problem = jsonBodyProblem(req.body);
      if (problem) return problem;
      const body = (req.body ?? {}) as { paths?: unknown; contentMime?: boolean; includeDigest?: boolean; includeDuration?: boolean };
      if (!Array.isArray(body.paths)) {
        return jsonError(400, 'invalid-json', 'paths must be an array');
      }
      const raw = body.paths.filter((row): row is string => typeof row === 'string').slice(0, LOCAL_FILE_PROBE_LIMIT);
      const items = await mapConcurrent(
        raw,
        2,
        itemPath => probeOne(
          itemPath,
          body.contentMime === true,
          body.includeDigest === true,
          body.includeDuration === true,
          req.signal,
          deps.probeDuration,
        ),
        req.signal,
      );
      return { status: 200, body: { items } };
    }

    if (method === 'GET' && path === filePath) {
      const denied = guardLoopback(req);
      if (denied) return denied;
      const url = new URL(req.url, 'http://127.0.0.1');
      const target = url.searchParams.get('path') ?? '';
      const resolved = await resolveReadableFile(target, req.signal);
      if (!resolved.ok) {
        return jsonError(resolved.status, resolved.error, resolved.message);
      }
      return { status: 200, file: resolved.path, canonical: true };
    }

    return null;
  };

  return { tryHandle };
}
