import { copyFile, lstat, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { ProjectPathError, resolveProjectRelPath, resolveSafeProjectPath } from '../../projects/paths.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import {
  VIDEO_RETIME_FALLBACK_FPS,
  computeAntiClampLimits,
  validateVideoRetimeDraft,
} from '../../shared/videoTools/videoRetimeContract.ts';
import { VideoRetimeError } from './errors.ts';
import type { ParsedVideoRetimeRequest, VideoRetimeResult } from './schema.ts';

export interface VideoRetimeServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ANY_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;
const logger = createWorkflowLogger('video-retime');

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

export async function resolveStrictLocalVideoPath(
  deps: VideoRetimeServiceDeps,
  workspaceId: string,
  videoPath: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const trimmed = videoPath.trim();
  if (!trimmed || trimmed.includes('\0') || ANY_SCHEME_RE.test(trimmed)) {
    throw new VideoRetimeError('path-denied', '视频变速仅支持当前工作区内的本地视频文件', 400);
  }

  const boundRoot = deps.store.resolveProjectRoot(workspaceId)?.path;
  const workspaceDir = resolve(deps.store.workspacesDir, workspaceId);
  const mediaRoot = deps.mediaDir ? resolve(deps.mediaDir) : undefined;

  let parsedUrl: URL | null = null;
  if (trimmed.startsWith('/')) {
    try {
      parsedUrl = new URL(trimmed, 'http://localhost');
    } catch {
      throw new VideoRetimeError('invalid-request', '视频路径格式无效', 400);
    }
  }

  if (parsedUrl?.pathname && /^\/(?:omnimux-workflow|dsh-workflow)\/media\//.test(parsedUrl.pathname)) {
    if (parsedUrl.searchParams.has('path')) {
      throw new VideoRetimeError('path-denied', '虚拟媒体路径不允许携带 path 参数', 400);
    }
  }

  if (parsedUrl?.searchParams.has('rel')) {
    const rel = parsedUrl.searchParams.get('rel') ?? '';
    if (!rel || rel.includes('\0') || isAbsolute(rel)) {
      throw new VideoRetimeError('path-denied', '视频路径必须为项目内相对路径', 400);
    }
    if (boundRoot) {
      try {
        const candidate = resolveProjectRelPath(boundRoot, rel);
        const found = await checkContainedRegularFile(candidate, boundRoot, signal);
        if (found) return found;
      } catch (error) {
        if (error instanceof ProjectPathError) {
          throw new VideoRetimeError('path-denied', '视频路径超出当前项目安全范围', 400);
        }
        throw error;
      }
      throw new VideoRetimeError('video-not-found', '未找到指定视频文件', 404);
    }
    if (deps.resolveProjectFile) {
      try {
        const resolved = deps.resolveProjectFile(workspaceId, rel);
        const found = await checkContainedRegularFile(resolved, workspaceDir, signal);
        if (found) return found;
      } catch (error) {
        if (error instanceof ProjectPathError) {
          throw new VideoRetimeError('path-denied', '视频路径超出当前项目安全范围', 400);
        }
        const errCode = error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : '';
        if (errCode === 'not-found' || errCode === 'project-not-found') {
          throw new VideoRetimeError('video-not-found', '未找到指定视频文件', 404);
        }
        throw error;
      }
    }
    throw new VideoRetimeError('video-not-found', '未找到指定视频文件', 404);
  }

  if (parsedUrl?.searchParams.has('path')) {
    const decoded = parsedUrl.searchParams.get('path') ?? '';
    if (!decoded || decoded.includes('\0') || !isAbsolute(decoded)) {
      throw new VideoRetimeError('path-denied', '本地视频路径非法', 400);
    }
    const allowedRoots = [boundRoot, workspaceDir, mediaRoot].filter((v): v is string => Boolean(v));
    for (const root of allowedRoots) {
      try {
        const found = await checkContainedRegularFile(decoded, root, signal);
        if (found) return found;
      } catch (error) {
        if (!(error instanceof ProjectPathError)) throw error;
      }
    }
    throw new VideoRetimeError('path-denied', '视频路径超出当前工作区或媒体目录安全范围', 400);
  }

  const cleanPath = parsedUrl ? parsedUrl.pathname : (trimmed.split(/[?#]/)[0] ?? trimmed);
  const mediaPrefixMatch = /^\/(?:omnimux-workflow|dsh-workflow)\/media\/(.+)$/.exec(cleanPath);
  if (mediaPrefixMatch?.[1] && mediaRoot) {
    let stripped: string;
    try {
      stripped = decodeURIComponent(mediaPrefixMatch[1]);
    } catch {
      throw new VideoRetimeError('invalid-request', '媒体路径编码无效', 400);
    }
    if (
      !stripped
      || stripped.includes('\0')
      || stripped.includes('\\')
      || isAbsolute(stripped)
      || stripped.split('/').includes('..')
    ) {
      throw new VideoRetimeError('path-denied', '视频路径超出媒体目录安全范围', 400);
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
        if (found) return found;
      } catch (error) {
        if (error instanceof ProjectPathError) sawEscape = true;
        else throw error;
      }
    }
    if (sawEscape) {
      throw new VideoRetimeError('path-denied', '视频路径超出媒体目录安全范围', 400);
    }
    throw new VideoRetimeError('video-not-found', '未找到指定视频文件', 404);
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
      if (found) return found;
    } catch (error) {
      if (error instanceof ProjectPathError) sawContainmentError = true;
      else throw error;
    }
  }
  if (sawContainmentError) {
    throw new VideoRetimeError('path-denied', '视频路径超出当前工作区或媒体目录安全范围', 400);
  }
  throw new VideoRetimeError('video-not-found', '未找到指定视频文件', 404);
}

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '视频变速处理超时，请缩短视频后重试',
  canceled: '视频变速处理已取消',
  'invalid-request': '视频变速请求参数无效',
  'retime-failed': '视频变速处理失败，请重试',
};

export function mapVideoRetimeExecutionError(error: unknown): VideoRetimeError {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  logger.warn('video retime upstream failure', { code: code || 'unknown' });
  const mapped = UPSTREAM_CODE_MAP[code];
  if (mapped) {
    const [routeCode, status] = mapped;
    const baseMessage = FAILURE_MESSAGES[routeCode] ?? '视频变速处理失败，请重试';
    return new VideoRetimeError(routeCode, baseMessage, status, { code });
  }
  return new VideoRetimeError('retime-failed', FAILURE_MESSAGES['retime-failed']!, 502, {
    code: code || 'unknown',
  });
}

interface VideoProcessSeam {
  execute?: (args: Record<string, unknown>) => Promise<{
    files?: Array<{ path?: string; kind?: string; meta?: Record<string, unknown> }>;
    result?: Record<string, unknown>;
  }>;
}

export function createVideoRetimeService(deps: VideoRetimeServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoRetimeRequest,
    signal?: AbortSignal,
  ): Promise<VideoRetimeResult> => {
    signal?.throwIfAborted();
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoRetimeError('invalid-id', '工作区标识无效', 400);
    }
    deps.store.get(workspaceId);

    const trimmedPath = input.videoPath.trim();
    if (!trimmedPath || trimmedPath.includes('\0') || ANY_SCHEME_RE.test(trimmedPath)) {
      throw new VideoRetimeError('path-denied', '视频变速仅支持本地工作区视频文件', 400);
    }

    const absVideoPath = deps.resolveVideoPath
      ? await deps.resolveVideoPath(workspaceId, trimmedPath)
      : await resolveStrictLocalVideoPath(deps, workspaceId, trimmedPath, signal);

    if (!absVideoPath) {
      throw new VideoRetimeError('video-not-found', '未找到指定视频文件', 404);
    }

    const videoProcess = deps.getSeam?.('videoProcess') as VideoProcessSeam | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new VideoRetimeError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }

    let sourceDurationSeconds = 0;
    let sourceFps = VIDEO_RETIME_FALLBACK_FPS;
    try {
      const probe = await videoProcess.execute({
        capability: 'media_metadata',
        input: { mediaUrl: absVideoPath, mediaKind: 'video' },
        ...(signal ? { signal } : {}),
      });
      const probeResult = probe?.result ?? {};
      const probedDuration = Number(probeResult.duration ?? probeResult.durationSeconds);
      if (Number.isFinite(probedDuration) && probedDuration > 0) {
        sourceDurationSeconds = probedDuration;
      }
      const probedFps = Number(probeResult.fps);
      if (Number.isFinite(probedFps) && probedFps > 0) {
        // Match omnimux-video retime.js effective fps cap (60fps)
        sourceFps = Math.min(probedFps, 60);
      }
    } catch (error) {
      if (error instanceof VideoRetimeError) throw error;
      throw mapVideoRetimeExecutionError(error);
    }

    if (sourceDurationSeconds <= 0) {
      throw new VideoRetimeError('invalid-request', '无法读取源视频有效时长，请确认文件未损坏', 400);
    }

    const checked = validateVideoRetimeDraft(
      { speed: input.speed, mode: input.mode, keepAudio: input.keepAudio },
      sourceDurationSeconds,
      sourceFps,
    );
    if (!checked.ok || checked.estimatedDurationSeconds === null) {
      throw new VideoRetimeError('invalid-request', checked.ok ? '目标时长计算无效' : checked.message, 400);
    }

    const targetDurationSeconds = checked.estimatedDurationSeconds;
    const { maxSpeedup, maxSlowdown } = computeAntiClampLimits(checked.draft.speed);

    const tempDir = await mkdtemp(join(tmpdir(), 'omnimux-retime-'));
    const filename = `retime_${Date.now()}_${randomUUID().slice(0, 8)}.mp4`;
    const destPath = join(tempDir, filename);

    try {
      const procRes = await videoProcess.execute({
        capability: 'video_retime',
        input: {
          videoUrl: absVideoPath,
          targetDurationSeconds,
          mode: checked.draft.mode,
          bookend: true,
          maxSpeedup,
          maxSlowdown,
          keepAudio: checked.draft.keepAudio,
        },
        dest: destPath,
        ...(signal ? { signal } : {}),
      });

      let sizeBytes = 0;
      try {
        const info = await lstat(destPath);
        if (!info.isFile() || info.size <= 0) {
          throw new Error('empty output file');
        }
        sizeBytes = info.size;
      } catch {
        throw new VideoRetimeError('retime-failed', '视频变速未生成有效文件，请重试', 502, {
          code: 'missing-output',
        });
      }

      const r = procRes?.result ?? {};
      const durationSeconds = Number.isFinite(Number(r.durationSeconds)) && Number(r.durationSeconds) > 0
        ? Number(r.durationSeconds)
        : targetDurationSeconds;
      const width = Number.isFinite(Number(r.width)) && Number(r.width) > 0 ? Math.round(Number(r.width)) : undefined;
      const height = Number.isFinite(Number(r.height)) && Number(r.height) > 0 ? Math.round(Number(r.height)) : undefined;
      const fps = Number.isFinite(Number(r.fps)) && Number(r.fps) > 0 ? Number(r.fps) : undefined;
      const appliedMode = typeof r.appliedMode === 'string' && r.appliedMode ? r.appliedMode : checked.draft.mode;
      const degraded = r.degraded === true;

      if (deps.persistProjectMedia) {
        const persisted = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: destPath,
          mode: 'copy',
          bucket: 'artifacts',
          subdir: 'video-retime',
          materialType: 'video',
          filename,
          mimeType: 'video/mp4',
          ...(signal ? { signal } : {}),
          lineage: {
            kind: 'video_retime',
            sourceVideoNodeId: input.nodeId,
            speed: checked.draft.speed,
            mode: checked.draft.mode,
          },
        });
        if (persisted) {
          return {
            videoPath: persisted.destAbs,
            mediaUrl: persisted.url,
            previewUrl: persisted.url,
            relativePath: persisted.relativePath,
            relPath: persisted.relPath,
            sha256: persisted.sha256,
            assetId: persisted.assetId,
            sizeBytes: persisted.sizeBytes ?? sizeBytes,
            mimeType: 'video/mp4',
            ...(width ? { width } : {}),
            ...(height ? { height } : {}),
            ...(fps ? { fps } : {}),
            durationSeconds,
            sourceDurationSeconds: Number(sourceDurationSeconds.toFixed(3)),
            appliedSpeed: checked.draft.speed,
            appliedMode,
            keepAudio: checked.draft.keepAudio,
            degraded,
            title: input.title,
          };
        }
      }

      const containmentRoot = deps.mediaDir
        ? deps.mediaDir
        : join(deps.store.workspacesDir || process.cwd(), workspaceId);
      const fallbackDir = deps.mediaDir
        ? join(deps.mediaDir, 'video-retime', workspaceId)
        : join(containmentRoot, '.omnimux', 'media', 'video-retime');
      let safeFallbackDir: string;
      let finalPath: string;
      try {
        safeFallbackDir = await resolveSafeProjectPath(fallbackDir, containmentRoot, signal, { rejectSymlinks: true });
        finalPath = await resolveSafeProjectPath(join(fallbackDir, filename), containmentRoot, signal, { rejectSymlinks: true });
      } catch {
        throw new VideoRetimeError('retime-failed', '变速视频输出目录不安全', 500, { code: 'unsafe-dest' });
      }
      await mkdir(safeFallbackDir, { recursive: true });
      await copyFile(destPath, finalPath);
      const mediaUrl = deps.mediaDir
        ? `/omnimux-workflow/media/video-retime/${workspaceId}/${filename}`
        : localFileMediaUrl(finalPath);
      return {
        videoPath: finalPath,
        mediaUrl,
        previewUrl: mediaUrl,
        sizeBytes,
        mimeType: 'video/mp4',
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        ...(fps ? { fps } : {}),
        durationSeconds,
        sourceDurationSeconds: Number(sourceDurationSeconds.toFixed(3)),
        appliedSpeed: checked.draft.speed,
        appliedMode,
        keepAudio: checked.draft.keepAudio,
        degraded,
        title: input.title,
      };
    } catch (error) {
      if (error instanceof VideoRetimeError) throw error;
      throw mapVideoRetimeExecutionError(error);
    } finally {
      await rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch((cleanupErr) => {
        logger.debug('failed to clean retime temp dir', {
          code: cleanupErr instanceof Error ? cleanupErr.name : 'unknown',
        });
      });
    }
  };
}
