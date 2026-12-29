/**
 * Shared asynchronous safe audio source resolver for workflow audio endpoints.
 *
 * Strictly uses `node:fs/promises` (zero sync I/O on the Host main thread),
 * enforces symlink rejection via `resolveSafeProjectPath` and `lstat`/`realpath`
 * equality for persisted imported nodes, blocks virtual-media `?path=` smuggling,
 * and allows only public credential-free HTTP(S) URLs.
 */

import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { ProjectPathError, resolveProjectRelPath, resolveSafeProjectPath } from '../../projects/paths.ts';
import { materialTypeFromFilename } from '../../shared/localMedia.ts';
import { isPrivateHostname } from '../../../lib/host-kit.js';

export interface SafeAudioSourceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
}

export type SafeAudioSourceResult =
  | { ok: true; pathOrUrl: string; isRemote: boolean }
  | { ok: false; code: 'invalid-request' | 'path-denied' | 'audio-not-found'; status: 400 | 404; message: string };

const ANY_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;
const VIRTUAL_MEDIA_PREFIX_RE = /^\/(?:omnimux-workflow|dsh-workflow)\/media\//;

export function isPublicRemoteAudioUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    return !isPrivateHostname(url.hostname);
  } catch {
    return false;
  }
}

async function checkContainedRegularFile(
  candidate: string,
  root: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const safePath = await resolveSafeProjectPath(candidate, root, signal, { rejectSymlinks: true });
  try {
    const info = await stat(safePath);
    return info.isFile() ? safePath : null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

async function checkPersistedImportedAudio(
  absCandidate: string,
  nodeId: string,
  snapshot: unknown,
): Promise<string | null> {
  if (!isAbsolute(absCandidate) || materialTypeFromFilename(absCandidate) !== 'audio') return null;
  const normalized = resolve(absCandidate);
  const nodes = snapshot && typeof snapshot === 'object' && Array.isArray((snapshot as { nodes?: unknown }).nodes)
    ? (snapshot as { nodes: unknown[] }).nodes
    : [];
  const matched = nodes.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const node = item as { id?: unknown; data?: Record<string, unknown> };
    if (node.id !== nodeId || !node.data || typeof node.data !== 'object') return false;
    const realPath = typeof node.data.realPath === 'string' ? node.data.realPath.trim() : '';
    const audioPath = typeof node.data.audioPath === 'string' ? node.data.audioPath.trim() : '';
    const sourceAudioPath = typeof node.data.sourceAudioPath === 'string' ? node.data.sourceAudioPath.trim() : '';
    return (
      (realPath && resolve(realPath) === normalized)
      || (audioPath && resolve(audioPath) === normalized)
      || (sourceAudioPath && resolve(sourceAudioPath) === normalized)
    );
  });
  if (!matched) return null;
  try {
    const info = await lstat(normalized);
    if (info.isSymbolicLink() || !info.isFile()) return null;
    const real = await realpath(normalized);
    if (real !== normalized) return null;
    return normalized;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

export async function resolveStrictAudioSource(
  deps: SafeAudioSourceDeps,
  workspaceId: string,
  nodeId: string,
  audioPath: string,
  snapshot: unknown,
  signal?: AbortSignal,
): Promise<SafeAudioSourceResult> {
  signal?.throwIfAborted();
  const trimmed = audioPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return { ok: false, code: 'path-denied', status: 400, message: '音频路径非法' };
  }
  if (/^https?:\/\//i.test(trimmed)) {
    if (!isPublicRemoteAudioUrl(trimmed)) {
      return { ok: false, code: 'path-denied', status: 400, message: '不支持内网、回环或携带凭据的音频链接' };
    }
    return { ok: true, pathOrUrl: trimmed, isRemote: true };
  }
  if (ANY_SCHEME_RE.test(trimmed)) {
    return { ok: false, code: 'path-denied', status: 400, message: '不支持的音频协议地址' };
  }

  const boundRoot = deps.store.resolveProjectRoot?.(workspaceId)?.path;
  const workspaceDir = resolve(deps.store.workspacesDir, workspaceId);
  const mediaRoot = deps.mediaDir ? resolve(deps.mediaDir) : undefined;

  let parsedUrl: URL | null = null;
  if (trimmed.startsWith('/')) {
    try {
      parsedUrl = new URL(trimmed, 'http://localhost');
    } catch {
      return { ok: false, code: 'invalid-request', status: 400, message: '音频路径格式无效' };
    }
  }

  if (parsedUrl?.pathname && VIRTUAL_MEDIA_PREFIX_RE.test(parsedUrl.pathname)) {
    if (parsedUrl.searchParams.has('path')) {
      return { ok: false, code: 'path-denied', status: 400, message: '虚拟媒体路径不允许携带 path 参数' };
    }
  }

  if (parsedUrl?.searchParams.has('rel')) {
    const rel = parsedUrl.searchParams.get('rel') ?? '';
    if (!rel || rel.includes('\0') || isAbsolute(rel)) {
      return { ok: false, code: 'path-denied', status: 400, message: '音频路径必须为项目内相对路径' };
    }
    if (boundRoot) {
      try {
        const candidate = resolveProjectRelPath(boundRoot, rel);
        const found = await checkContainedRegularFile(candidate, boundRoot, signal);
        if (found) return { ok: true, pathOrUrl: found, isRemote: false };
        const safeTarget = await resolveSafeProjectPath(candidate, boundRoot, signal, { rejectSymlinks: true });
        try {
          const info = await stat(safeTarget);
          if (!info.isFile()) {
            return { ok: false, code: 'path-denied', status: 400, message: '音频路径必须指向常规文件' };
          }
        } catch (statErr) {
          const code = (statErr as NodeJS.ErrnoException).code;
          if (code !== 'ENOENT' && code !== 'ENOTDIR') throw statErr;
        }
      } catch (error) {
        if (error instanceof ProjectPathError) {
          return { ok: false, code: 'path-denied', status: 400, message: '音频路径超出当前项目安全范围' };
        }
        throw error;
      }
      return { ok: false, code: 'audio-not-found', status: 404, message: '未找到指定音频文件' };
    }
    if (deps.resolveProjectFile) {
      try {
        const resolved = deps.resolveProjectFile(workspaceId, rel);
        const found = await checkContainedRegularFile(resolved, workspaceDir, signal);
        if (found) return { ok: true, pathOrUrl: found, isRemote: false };
      } catch (error) {
        if (error instanceof ProjectPathError) {
          return { ok: false, code: 'path-denied', status: 400, message: '音频路径超出当前项目安全范围' };
        }
        const errCode = error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : '';
        if (errCode === 'not-found' || errCode === 'project-not-found') {
          return { ok: false, code: 'audio-not-found', status: 404, message: '未找到指定音频文件' };
        }
        if (errCode === 'not-a-file') {
          return { ok: false, code: 'path-denied', status: 400, message: '音频路径必须指向常规文件' };
        }
        throw error;
      }
    }
    return { ok: false, code: 'audio-not-found', status: 404, message: '未找到指定音频文件' };
  }

  if (parsedUrl?.searchParams.has('path')) {
    const decoded = parsedUrl.searchParams.get('path') ?? '';
    if (!decoded || decoded.includes('\0') || !isAbsolute(decoded)) {
      return { ok: false, code: 'path-denied', status: 400, message: '本地音频路径非法' };
    }
    const allowedRoots = [boundRoot, workspaceDir, mediaRoot].filter((v): v is string => Boolean(v));
    for (const root of allowedRoots) {
      try {
        const found = await checkContainedRegularFile(decoded, root, signal);
        if (found) return { ok: true, pathOrUrl: found, isRemote: false };
      } catch (error) {
        if (!(error instanceof ProjectPathError)) throw error;
      }
    }
    const persisted = await checkPersistedImportedAudio(decoded, nodeId, snapshot);
    if (persisted) return { ok: true, pathOrUrl: persisted, isRemote: false };
    return { ok: false, code: 'path-denied', status: 400, message: '音频路径超出当前工作区或媒体目录安全范围' };
  }

  const cleanPath = parsedUrl ? parsedUrl.pathname : (trimmed.split(/[?#]/)[0] ?? trimmed);
  const mediaPrefixMatch = /^\/(?:omnimux-workflow|dsh-workflow)\/media\/(.+)$/.exec(cleanPath);
  if (mediaPrefixMatch?.[1] && mediaRoot) {
    let stripped: string;
    try {
      stripped = decodeURIComponent(mediaPrefixMatch[1]);
    } catch {
      return { ok: false, code: 'invalid-request', status: 400, message: '媒体路径编码无效' };
    }
    if (
      !stripped
      || stripped.includes('\0')
      || stripped.includes('\\')
      || isAbsolute(stripped)
      || stripped.split('/').includes('..')
    ) {
      return { ok: false, code: 'path-denied', status: 400, message: '音频路径超出媒体目录安全范围' };
    }
    const candidates = [
      join(mediaRoot, stripped),
      join(mediaRoot, 'extracted-audio', workspaceId, basename(stripped)),
      join(mediaRoot, 'audio-stems', workspaceId, basename(stripped)),
      join(mediaRoot, basename(stripped)),
    ];
    let sawEscape = false;
    for (const candidate of candidates) {
      try {
        const found = await checkContainedRegularFile(candidate, mediaRoot, signal);
        if (found) return { ok: true, pathOrUrl: found, isRemote: false };
      } catch (error) {
        if (error instanceof ProjectPathError) sawEscape = true;
        else throw error;
      }
    }
    if (sawEscape) {
      return { ok: false, code: 'path-denied', status: 400, message: '音频路径超出媒体目录安全范围' };
    }
    return { ok: false, code: 'audio-not-found', status: 404, message: '未找到指定音频文件' };
  }

  const rootsAndCandidates: Array<{ root: string; candidate: string }> = [];
  if (boundRoot) {
    rootsAndCandidates.push({
      root: boundRoot,
      candidate: isAbsolute(cleanPath) ? cleanPath : resolve(boundRoot, cleanPath),
    });
  }
  rootsAndCandidates.push({
    root: workspaceDir,
    candidate: isAbsolute(cleanPath) ? cleanPath : resolve(workspaceDir, cleanPath),
  });
  if (mediaRoot) {
    rootsAndCandidates.push({
      root: mediaRoot,
      candidate: isAbsolute(cleanPath) ? cleanPath : resolve(mediaRoot, cleanPath),
    });
  }

  let sawContainmentError = false;
  for (const { root, candidate } of rootsAndCandidates) {
    try {
      const found = await checkContainedRegularFile(candidate, root, signal);
      if (found) return { ok: true, pathOrUrl: found, isRemote: false };
    } catch (error) {
      if (error instanceof ProjectPathError) sawContainmentError = true;
      else throw error;
    }
  }
  if (isAbsolute(cleanPath)) {
    const persisted = await checkPersistedImportedAudio(cleanPath, nodeId, snapshot);
    if (persisted) return { ok: true, pathOrUrl: persisted, isRemote: false };
    return { ok: false, code: 'path-denied', status: 400, message: '音频路径超出当前工作区或媒体目录安全范围' };
  }
  if (sawContainmentError) {
    return { ok: false, code: 'path-denied', status: 400, message: '音频路径超出当前工作区或媒体目录安全范围' };
  }
  return { ok: false, code: 'audio-not-found', status: 404, message: '未找到指定音频文件' };
}
