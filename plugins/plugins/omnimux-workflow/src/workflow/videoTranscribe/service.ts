import { lstat, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { SpeechToTextSeam } from '../../shared/speechToText.ts';
import type { VideoTranscribeResult } from '../../shared/videoTools/videoTranscribeContract.ts';
import { ProjectPathError, resolveProjectRelPath, resolveSafeProjectPath } from '../../projects/paths.ts';
import { materialTypeFromFilename } from '../../shared/localMedia.ts';
import { isPublicRemoteVideoUrl } from '../videoReversePrompt/service.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoTranscribeError, videoTranscribeFailure } from './errors.ts';
import type { ParsedVideoTranscribeRequest } from './schema.ts';

export interface VideoTranscribeServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
}

interface VideoProcessSeam {
  execute(req: {
    capability: string;
    input: Record<string, unknown>;
    dest: string;
    signal?: AbortSignal;
  }): Promise<{
    result?: Record<string, unknown>;
  }>;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ANY_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;
const VIRTUAL_MEDIA_PREFIX_RE = /^\/(?:omnimux-workflow|dsh-workflow)\/media\//;
const RETRYABLE_RM_CODES = new Set(['EBUSY', 'ENOTEMPTY', 'EPERM']);
const logger = createWorkflowLogger('video-transcribe');

async function removeTempDirWithRetry(dirPath: string): Promise<void> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await rm(dirPath, { recursive: true, force: true });
      return;
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : '';
      if (attempt >= maxAttempts || !RETRYABLE_RM_CODES.has(code)) {
        logger.warn('failed to cleanup transcribe temp dir', { code: code || 'unknown', attempt });
        return;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 40 * attempt));
    }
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

async function checkPersistedImportedVideo(
  absCandidate: string,
  nodeId: string,
  snapshot: unknown,
): Promise<string | null> {
  if (!isAbsolute(absCandidate) || materialTypeFromFilename(absCandidate) !== 'video') return null;
  const normalized = resolve(absCandidate);
  const nodes = snapshot && typeof snapshot === 'object' && Array.isArray((snapshot as { nodes?: unknown }).nodes)
    ? (snapshot as { nodes: unknown[] }).nodes
    : [];
  const matched = nodes.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const node = item as { id?: unknown; data?: Record<string, unknown> };
    if (node.id !== nodeId || !node.data || typeof node.data !== 'object') return false;
    const realPath = typeof node.data.realPath === 'string' ? node.data.realPath.trim() : '';
    const sourceVideoPath = typeof node.data.sourceVideoPath === 'string' ? node.data.sourceVideoPath.trim() : '';
    return (realPath && resolve(realPath) === normalized) || (sourceVideoPath && resolve(sourceVideoPath) === normalized);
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

/**
 * Strictly resolve a video source for transcription with zero sync I/O,
 * symlink rejection, virtual-media `?path=` smuggling rejection, and SSRF
 * containment on remote URLs.
 */
export async function resolveStrictTranscribeVideoRef(
  deps: VideoTranscribeServiceDeps,
  workspaceId: string,
  nodeId: string,
  videoPath: string,
  snapshot: unknown,
  signal?: AbortSignal,
): Promise<{ pathOrUrl: string; isRemote: boolean }> {
  signal?.throwIfAborted();
  const trimmed = videoPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new VideoTranscribeError('path-denied', '视频路径非法', 400);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    if (!isPublicRemoteVideoUrl(trimmed)) {
      throw new VideoTranscribeError('path-denied', '不支持内网、回环或携带凭据的视频链接', 400);
    }
    return { pathOrUrl: trimmed, isRemote: true };
  }
  if (ANY_SCHEME_RE.test(trimmed)) {
    throw new VideoTranscribeError('path-denied', '不支持的视频协议地址', 400);
  }

  const boundRoot = deps.store.resolveProjectRoot?.(workspaceId)?.path;
  const workspaceDir = resolve(deps.store.workspacesDir, workspaceId);
  const mediaRoot = deps.mediaDir ? resolve(deps.mediaDir) : undefined;

  let parsedUrl: URL | null = null;
  if (trimmed.startsWith('/')) {
    try {
      parsedUrl = new URL(trimmed, 'http://localhost');
    } catch {
      throw new VideoTranscribeError('invalid-request', '视频路径格式无效', 400);
    }
  }

  if (parsedUrl?.pathname && VIRTUAL_MEDIA_PREFIX_RE.test(parsedUrl.pathname)) {
    if (parsedUrl.searchParams.has('path')) {
      throw new VideoTranscribeError('path-denied', '虚拟媒体路径不允许携带 path 参数', 400);
    }
  }

  if (parsedUrl?.searchParams.has('rel')) {
    const rel = parsedUrl.searchParams.get('rel') ?? '';
    if (!rel || rel.includes('\0') || isAbsolute(rel)) {
      throw new VideoTranscribeError('path-denied', '视频路径必须为项目内相对路径', 400);
    }
    if (boundRoot) {
      try {
        const candidate = resolveProjectRelPath(boundRoot, rel);
        const found = await checkContainedRegularFile(candidate, boundRoot, signal);
        if (found) return { pathOrUrl: found, isRemote: false };
      } catch (error) {
        if (error instanceof ProjectPathError) {
          throw new VideoTranscribeError('path-denied', '视频路径超出当前项目安全范围', 400);
        }
        throw error;
      }
      throw new VideoTranscribeError('video-not-found', '未找到指定视频文件', 404);
    }
    if (deps.resolveProjectFile) {
      try {
        const resolved = deps.resolveProjectFile(workspaceId, rel);
        const found = await checkContainedRegularFile(resolved, workspaceDir, signal);
        if (found) return { pathOrUrl: found, isRemote: false };
      } catch (error) {
        if (error instanceof ProjectPathError) {
          throw new VideoTranscribeError('path-denied', '视频路径超出当前项目安全范围', 400);
        }
        const errCode = error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : '';
        if (errCode === 'not-found' || errCode === 'project-not-found') {
          throw new VideoTranscribeError('video-not-found', '未找到指定视频文件', 404);
        }
        if (errCode === 'not-a-file') {
          throw new VideoTranscribeError('path-denied', '视频路径必须指向常规文件', 400);
        }
        throw error;
      }
    }
    throw new VideoTranscribeError('video-not-found', '未找到指定视频文件', 404);
  }

  if (parsedUrl?.searchParams.has('path')) {
    const decoded = parsedUrl.searchParams.get('path') ?? '';
    if (!decoded || decoded.includes('\0') || !isAbsolute(decoded)) {
      throw new VideoTranscribeError('path-denied', '本地视频路径非法', 400);
    }
    const allowedRoots = [boundRoot, workspaceDir, mediaRoot].filter((v): v is string => Boolean(v));
    for (const root of allowedRoots) {
      try {
        const found = await checkContainedRegularFile(decoded, root, signal);
        if (found) return { pathOrUrl: found, isRemote: false };
      } catch (error) {
        if (!(error instanceof ProjectPathError)) throw error;
      }
    }
    const persisted = await checkPersistedImportedVideo(decoded, nodeId, snapshot);
    if (persisted) return { pathOrUrl: persisted, isRemote: false };
    throw new VideoTranscribeError('path-denied', '视频路径超出当前工作区或媒体目录安全范围', 400);
  }

  const cleanPath = parsedUrl ? parsedUrl.pathname : (trimmed.split(/[?#]/)[0] ?? trimmed);
  const mediaPrefixMatch = /^\/(?:omnimux-workflow|dsh-workflow)\/media\/(.+)$/.exec(cleanPath);
  if (mediaPrefixMatch?.[1] && mediaRoot) {
    let stripped: string;
    try {
      stripped = decodeURIComponent(mediaPrefixMatch[1]);
    } catch {
      throw new VideoTranscribeError('invalid-request', '媒体路径编码无效', 400);
    }
    if (
      !stripped
      || stripped.includes('\0')
      || stripped.includes('\\')
      || isAbsolute(stripped)
      || stripped.split('/').includes('..')
    ) {
      throw new VideoTranscribeError('path-denied', '视频路径超出媒体目录安全范围', 400);
    }
    const candidates = [
      join(mediaRoot, stripped),
      join(mediaRoot, 'videos', basename(stripped)),
      join(mediaRoot, basename(stripped)),
    ];
    let sawEscape = false;
    for (const candidate of candidates) {
      try {
        const found = await checkContainedRegularFile(candidate, mediaRoot, signal);
        if (found) return { pathOrUrl: found, isRemote: false };
      } catch (error) {
        if (error instanceof ProjectPathError) sawEscape = true;
        else throw error;
      }
    }
    if (sawEscape) {
      throw new VideoTranscribeError('path-denied', '视频路径超出媒体目录安全范围', 400);
    }
    throw new VideoTranscribeError('video-not-found', '未找到指定视频文件', 404);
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
      if (found) return { pathOrUrl: found, isRemote: false };
    } catch (error) {
      if (error instanceof ProjectPathError) sawContainmentError = true;
      else throw error;
    }
  }
  if (isAbsolute(cleanPath)) {
    const persisted = await checkPersistedImportedVideo(cleanPath, nodeId, snapshot);
    if (persisted) return { pathOrUrl: persisted, isRemote: false };
    throw new VideoTranscribeError('path-denied', '视频路径超出当前工作区或媒体目录安全范围', 400);
  }
  if (sawContainmentError) {
    throw new VideoTranscribeError('path-denied', '视频路径超出当前工作区或媒体目录安全范围', 400);
  }
  throw new VideoTranscribeError('video-not-found', '未找到指定视频文件', 404);
}

export function createVideoTranscribeService(deps: VideoTranscribeServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoTranscribeRequest,
    signal?: AbortSignal,
  ): Promise<VideoTranscribeResult> => {
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoTranscribeError('invalid-id', '工作区标识无效', 400);
    }
    const workspace = deps.store.get(workspaceId);

    const videoProcess = deps.getSeam?.('videoProcess') as VideoProcessSeam | undefined;
    if (!videoProcess || typeof videoProcess !== 'object' || typeof videoProcess.execute !== 'function') {
      throw new VideoTranscribeError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }
    const speechToText = deps.getSeam?.('speechToText') as SpeechToTextSeam | undefined;
    if (!speechToText || typeof speechToText !== 'object' || typeof speechToText.execute !== 'function') {
      throw new VideoTranscribeError('needs-provider', '语音转写服务未注入，请启用中枢 speechToText 服务', 503);
    }

    const resolved = await resolveStrictTranscribeVideoRef(
      deps,
      workspaceId,
      input.nodeId,
      input.videoPath,
      workspace,
      signal,
    );

    const tempDir = await mkdtemp(join(tmpdir(), 'omnimux-video-transcribe-'));
    const tempAudioPath = join(tempDir, 'track.mp3');

    try {
      signal?.throwIfAborted();
      let extractResult: { result?: Record<string, unknown> } | undefined;
      try {
        extractResult = await videoProcess.execute({
          capability: 'audio_extract',
          input: {
            videoUrl: resolved.pathOrUrl,
            outputFormat: 'mp3',
          },
          dest: tempAudioPath,
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        if (error instanceof VideoTranscribeError) throw error;
        const mapped = videoTranscribeFailure(error);
        if (mapped.body.code !== 'transcribe-failed') {
          throw new VideoTranscribeError(mapped.body.code, mapped.body.message, mapped.status);
        }
        throw new VideoTranscribeError('extract-failed', '提取源视频音轨失败，请重试', 502);
      }

      signal?.throwIfAborted();
      if (extractResult?.result?.no_audio_stream === true) {
        throw new VideoTranscribeError('no-audio-stream', '源视频不含音轨，无法转为文字', 422);
      }

      try {
        const info = await lstat(tempAudioPath);
        if (info.isSymbolicLink() || !info.isFile() || info.size <= 0) {
          throw new Error('empty extracted audio');
        }
      } catch {
        throw new VideoTranscribeError('extract-failed', '提取源视频音轨失败，未生成有效音频文件', 502);
      }

      signal?.throwIfAborted();
      const sttResult = await speechToText.execute({
        model: input.model,
        audio: tempAudioPath,
        response_format: input.format,
        ...(input.language ? { language: input.language } : {}),
        ...(signal ? { signal } : {}),
      });

      signal?.throwIfAborted();
      if (sttResult?.mode !== 'live' || typeof sttResult.text !== 'string') {
        throw new VideoTranscribeError('transcribe-failed', '语音转写服务未返回有效结果', 502);
      }
      const text = sttResult.text.trim();
      if (!text) {
        throw new VideoTranscribeError('empty-transcript', '未识别到有效语音内容', 422);
      }

      const rawDuration = typeof sttResult.duration === 'number' && Number.isFinite(sttResult.duration) && sttResult.duration >= 0
        ? sttResult.duration
        : typeof extractResult?.result?.duration === 'number' && Number.isFinite(extractResult.result.duration) && extractResult.result.duration >= 0
          ? extractResult.result.duration
          : undefined;
      const language = typeof sttResult.language === 'string' && sttResult.language.trim()
        ? sttResult.language.trim()
        : undefined;

      return {
        text,
        format: input.format,
        model: typeof sttResult.model === 'string' && sttResult.model.trim()
          ? sttResult.model.trim()
          : input.model,
        ...(language ? { language } : {}),
        ...(rawDuration !== undefined ? { duration: rawDuration } : {}),
      };
    } finally {
      await removeTempDirWithRetry(tempDir);
    }
  };
}
