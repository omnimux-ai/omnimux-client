/**
 * Shared asynchronous safe video source resolver for workflow media endpoints.
 *
 * Strictly uses `node:fs/promises` (zero sync I/O on the Host main thread),
 * enforces lexical + symlink containment via `resolveSafeProjectPath` for all
 * relative and virtual media paths, and passes remote http(s) URLs through to
 * `omnimux-video`'s SSRF-guarded fetcher.
 */

import { access, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { materialTypeFromFilename } from '../../shared/localMedia.ts';
import { resolveProjectRelPath, resolveSafeProjectPath } from '../../projects/paths.ts';
import { createWorkflowLogger } from '../execution/logger.ts';

export interface SafeVideoSourceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
}

const WORKFLOW_VIRTUAL_PREFIX_RE = /^\/(?:omnimux-workflow|dsh-workflow)\//;
const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const logger = createWorkflowLogger('safe-video-source');

function errorCodeOf(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return error instanceof Error ? error.name : 'unknown';
}

export async function isReadableVideoFile(path: string): Promise<boolean> {
  try {
    await access(path);
    const info = await stat(path);
    return info.isFile();
  } catch (error) {
    logger.debug('candidate video file not readable', { code: errorCodeOf(error) });
    return false;
  }
}

async function safeCandidateInsideRoot(
  root: string,
  candidate: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const safe = await resolveSafeProjectPath(candidate, root, signal);
    return (await isReadableVideoFile(safe)) ? safe : null;
  } catch (error) {
    if (signal?.aborted) throw error;
    logger.debug('video candidate rejected by containment guard', { code: errorCodeOf(error) });
    return null;
  }
}

export async function resolveSafeVideoSource(
  deps: SafeVideoSourceDeps,
  workspaceId: string,
  videoPath: string,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!WORKSPACE_ID_RE.test(workspaceId)) return null;
  const trimmed = videoPath.trim();
  if (!trimmed) return null;

  // 1. Remote http(s) URL passed through to omnimux-video's SSRF-guarded fetcher
  // before inspecting query strings so `?path=` on remote URLs never maps locally.
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  // 2. local-file query (?path=<abs>) for imported local nodes.
  const localMatch = /[?&]path=([^&]+)/.exec(trimmed);
  if (localMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(localMatch[1]);
      if (
        isAbsolute(decoded)
        && !WORKFLOW_VIRTUAL_PREFIX_RE.test(decoded)
        && materialTypeFromFilename(decoded) === 'video'
        && (await isReadableVideoFile(decoded))
      ) {
        return decoded;
      }
    } catch (error) {
      logger.debug('invalid local-file query parameter', { code: errorCodeOf(error) });
      return null;
    }
  }

  // 3. project file query (?rel=<relative>) contained inside the bound project root.
  const relMatch = /[?&]rel=([^&]+)/.exec(trimmed);
  if (relMatch?.[1]) {
    let rel = '';
    try {
      rel = decodeURIComponent(relMatch[1]);
    } catch (error) {
      logger.debug('invalid rel query encoding', { code: errorCodeOf(error) });
      return null;
    }
    if (!rel || isAbsolute(rel)) return null;
    const boundRoot = deps.store.resolveProjectRoot(workspaceId);
    if (deps.resolveProjectFile) {
      try {
        const resolved = deps.resolveProjectFile(workspaceId, rel);
        if (resolved && boundRoot?.path) {
          const safe = await safeCandidateInsideRoot(boundRoot.path, resolved, signal);
          if (safe) return safe;
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        logger.debug('resolveProjectFile rejected rel candidate', { code: errorCodeOf(error) });
      }
    }
    if (boundRoot?.path) {
      try {
        const candidate = resolveProjectRelPath(boundRoot.path, rel);
        const safe = await safeCandidateInsideRoot(boundRoot.path, candidate, signal);
        if (safe) return safe;
      } catch (error) {
        if (signal?.aborted) throw error;
        logger.debug('boundRoot rejected rel candidate', { code: errorCodeOf(error) });
        return null;
      }
    }
    return null;
  }

  const cleanPath = trimmed.split(/[?#]/)[0] ?? trimmed;

  // 4. Virtual workflow media prefix (/omnimux-workflow/media/<rel> or /dsh-workflow/media/<rel>).
  const mediaPrefixMatch = /^\/(?:omnimux-workflow|dsh-workflow)\/media\/(.+)$/.exec(cleanPath);
  if (mediaPrefixMatch?.[1]) {
    let stripped = '';
    try {
      stripped = decodeURIComponent(mediaPrefixMatch[1]);
    } catch (error) {
      logger.debug('invalid media path encoding', { code: errorCodeOf(error) });
      return null;
    }
    if (!stripped || stripped.includes('\0') || stripped.includes('\\') || isAbsolute(stripped)) return null;
    if (deps.mediaDir) {
      const direct = await safeCandidateInsideRoot(deps.mediaDir, join(deps.mediaDir, stripped), signal);
      if (direct) return direct;
      const base = basename(stripped);
      if (base && base !== '.' && base !== '..' && !stripped.includes('..')) {
        const fromVideos = await safeCandidateInsideRoot(deps.mediaDir, join(deps.mediaDir, 'videos', base), signal);
        if (fromVideos) return fromVideos;
        const fromRoot = await safeCandidateInsideRoot(deps.mediaDir, join(deps.mediaDir, base), signal);
        if (fromRoot) return fromRoot;
      }
    }
    const bound = deps.store.resolveProjectRoot(workspaceId);
    if (bound?.path) {
      const safe = await safeCandidateInsideRoot(bound.path, join(bound.path, stripped), signal);
      if (safe) return safe;
    }
    const wsRoot = join(deps.store.workspacesDir, workspaceId);
    const safeWs = await safeCandidateInsideRoot(wsRoot, join(wsRoot, stripped), signal);
    if (safeWs) return safeWs;
    return null;
  }

  if (WORKFLOW_VIRTUAL_PREFIX_RE.test(cleanPath)) {
    return null;
  }

  // 5. Explicit absolute local path (imported video node realPath).
  if (isAbsolute(cleanPath)) {
    return materialTypeFromFilename(cleanPath) === 'video' && (await isReadableVideoFile(cleanPath))
      ? cleanPath
      : null;
  }

  // 6. Relative local path strictly contained within mediaDir, project root, or workspace dir.
  if (deps.mediaDir) {
    const safe = await safeCandidateInsideRoot(deps.mediaDir, join(deps.mediaDir, cleanPath), signal);
    if (safe) return safe;
  }
  const bound = deps.store.resolveProjectRoot(workspaceId);
  if (bound?.path) {
    const safe = await safeCandidateInsideRoot(bound.path, join(bound.path, cleanPath), signal);
    if (safe) return safe;
  }
  const wsRoot = join(deps.store.workspacesDir, workspaceId);
  const safeWs = await safeCandidateInsideRoot(wsRoot, join(wsRoot, cleanPath), signal);
  if (safeWs) return safeWs;

  if (deps.resolveProjectFile && bound?.path) {
    try {
      const resolved = deps.resolveProjectFile(workspaceId, cleanPath);
      if (resolved) {
        const safe = await safeCandidateInsideRoot(bound.path, resolved, signal);
        if (safe) return safe;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      logger.debug('resolveProjectFile rejected relative candidate', { code: errorCodeOf(error) });
    }
  }

  return null;
}
