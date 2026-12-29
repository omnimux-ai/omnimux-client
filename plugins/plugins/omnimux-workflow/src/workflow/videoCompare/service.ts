import { copyFile, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import {
  VIDEO_COMPARE_DURATION_EPSILON_SECONDS,
  VIDEO_COMPARE_MAX_DURATION_SECONDS,
} from '../../shared/videoTools/videoCompareContract.ts';
import { VideoRetimeError } from '../videoRetime/errors.ts';
import { resolveStrictLocalVideoPath } from '../videoRetime/service.ts';
import { VideoCompareError } from './errors.ts';
import type { ParsedVideoCompareRequest, VideoCompareResult } from './schema.ts';

export interface VideoCompareServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ANY_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;
const SAFE_ERROR_CODE_RE = /^[a-z0-9_-]{1,64}$/i;
const logger = createWorkflowLogger('video-compare');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 499],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '视频对比处理超时，请缩短视频时长后重试',
  canceled: '视频对比处理已取消',
  'invalid-request': '视频对比请求参数无效',
  'compare-failed': '视频对比处理失败，请重试',
};

export function mapVideoCompareExecutionError(error: unknown): VideoCompareError {
  if (error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError') {
    return new VideoCompareError('canceled', FAILURE_MESSAGES.canceled!, 499, { code: 'aborted' });
  }
  const rawCode =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const code = SAFE_ERROR_CODE_RE.test(rawCode) ? rawCode : 'unknown';
  logger.warn('video compare upstream failure', { code });
  const mapped = Object.hasOwn(UPSTREAM_CODE_MAP, code) ? UPSTREAM_CODE_MAP[code] : undefined;
  if (mapped) {
    const [routeCode, status] = mapped;
    const message = Object.hasOwn(FAILURE_MESSAGES, routeCode)
      ? FAILURE_MESSAGES[routeCode]!
      : FAILURE_MESSAGES['compare-failed']!;
    return new VideoCompareError(routeCode, message, status, { code });
  }
  return new VideoCompareError('compare-failed', FAILURE_MESSAGES['compare-failed']!, 502, { code });
}

interface VideoProcessSeam {
  execute?: (args: Record<string, unknown>) => Promise<{
    files?: Array<{ path?: string; kind?: string; meta?: Record<string, unknown> }>;
    result?: Record<string, unknown>;
  }>;
}

async function resolveInputVideo(
  deps: VideoCompareServiceDeps,
  workspaceId: string,
  rawPathInput: string,
  roleLabel: string,
  signal?: AbortSignal,
): Promise<string> {
  const rawPath = rawPathInput.trim();
  if (!rawPath || rawPath.includes('\0') || rawPath.startsWith('//') || ANY_SCHEME_RE.test(rawPath)) {
    throw new VideoCompareError('path-denied', `${roleLabel}仅支持当前工作区内的本地视频文件`, 403);
  }
  let resolved: string | null;
  try {
    resolved = deps.resolveVideoPath
      ? await deps.resolveVideoPath(workspaceId, rawPath)
      : await resolveStrictLocalVideoPath(deps, workspaceId, rawPath, signal);
  } catch (error) {
    if (error instanceof VideoRetimeError) {
      const status = error.code === 'path-denied' ? 403 : error.status;
      throw new VideoCompareError(error.code, `${roleLabel}路径无效：${error.message}`, status);
    }
    throw error;
  }
  if (!resolved) {
    throw new VideoCompareError('video-not-found', `未找到${roleLabel}文件`, 404);
  }
  return resolved;
}

async function probeSourceVideo(
  videoProcess: Required<VideoProcessSeam>,
  absPath: string,
  roleLabel: string,
  signal?: AbortSignal,
): Promise<{ durationSeconds: number; fps?: number }> {
  try {
    const probe = await videoProcess.execute({
      capability: 'media_metadata',
      input: { mediaUrl: absPath, mediaKind: 'video' },
      ...(signal ? { signal } : {}),
    });
    const res = probe?.result ?? {};
    const hasCodecType = Object.hasOwn(res, 'codec_type');
    if (
      res.has_video === false
      || res.hasVideo === false
      || (hasCodecType && res.codec_type !== 'video')
      || (hasCodecType && (Number(res.width) <= 0 || Number(res.height) <= 0))
    ) {
      throw new VideoCompareError('no-video-stream', `${roleLabel}未包含有效视频画面`, 422);
    }
    const duration = Number(res.duration ?? res.durationSeconds);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new VideoCompareError('no-video-stream', `无法读取${roleLabel}有效时长或画面流`, 422);
    }
    if (duration > VIDEO_COMPARE_MAX_DURATION_SECONDS) {
      throw new VideoCompareError(
        'duration-too-long',
        `${roleLabel}时长超过 ${VIDEO_COMPARE_MAX_DURATION_SECONDS} 秒上限`,
        422,
      );
    }
    const fps = Number.isFinite(Number(res.fps)) && Number(res.fps) > 0 ? Number(res.fps) : undefined;
    return { durationSeconds: duration, ...(fps ? { fps } : {}) };
  } catch (error) {
    if (error instanceof VideoCompareError) throw error;
    throw mapVideoCompareExecutionError(error);
  }
}

export function createVideoCompareService(deps: VideoCompareServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoCompareRequest,
    signal?: AbortSignal,
  ): Promise<VideoCompareResult> => {
    if (signal?.aborted) {
      throw new VideoCompareError('canceled', FAILURE_MESSAGES.canceled!, 499, { code: 'aborted' });
    }
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoCompareError('invalid-id', '工作区标识无效', 400);
    }
    deps.store.get(workspaceId);

    const mediaDir = deps.mediaDir?.trim() ?? '';
    if (!mediaDir) {
      throw new VideoCompareError('service-unavailable', '媒体存储目录未配置，视频对比不可用', 503);
    }

    const videoProcess = deps.getSeam?.('videoProcess') as VideoProcessSeam | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new VideoCompareError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }
    const seam = videoProcess as Required<VideoProcessSeam>;

    const origAbs = await resolveInputVideo(deps, workspaceId, input.original.videoPath, '原视频', signal);
    let remakeAbs: string | undefined;
    if (input.mode === 'compare') {
      remakeAbs = await resolveInputVideo(deps, workspaceId, input.remake.videoPath, '对比视频', signal);
    }

    const origMeta = await probeSourceVideo(seam, origAbs, '原视频', signal);
    let remakeDuration = 0;
    let effectiveRevealEnd = 0;

    if (input.mode === 'compare') {
      const remakeMeta = await probeSourceVideo(seam, remakeAbs!, '对比视频', signal);
      remakeDuration = remakeMeta.durationSeconds;
    } else {
      if (input.revealStartSeconds >= origMeta.durationSeconds) {
        throw new VideoCompareError('invalid-range', '高光起始时间超出视频总时长', 400);
      }
      if (input.revealEndSeconds > origMeta.durationSeconds + VIDEO_COMPARE_DURATION_EPSILON_SECONDS) {
        throw new VideoCompareError('invalid-range', '高光结束时间超出视频总时长', 400);
      }
      effectiveRevealEnd = Math.min(input.revealEndSeconds, origMeta.durationSeconds);
      if (effectiveRevealEnd <= input.revealStartSeconds) {
        throw new VideoCompareError('invalid-range', '高光结束时间必须大于起始时间', 400);
      }
    }

    const tmpBase = join(mediaDir, '.tmp');
    await mkdir(tmpBase, { recursive: true });
    const tempDir = await mkdtemp(join(tmpBase, 'omnimux-compare-'));
    const filename = `compare_${Date.now()}_${randomUUID().slice(0, 8)}.mp4`;
    const destPath = join(tempDir, 'compare.mp4');

    try {
      const capabilityInput: Record<string, unknown> =
        input.mode === 'compare'
          ? {
              mode: 'compare',
              originalUrl: origAbs,
              remakeUrl: remakeAbs!,
              layout: input.layout,
              audioSource: input.audioSource,
              durationMode: input.durationMode,
              showLabels: input.showLabels,
              originalLabel: input.originalLabel,
              remakeLabel: input.remakeLabel,
              maxDurationSeconds: VIDEO_COMPARE_MAX_DURATION_SECONDS,
            }
          : {
              mode: 'reveal_slowmo',
              originalUrl: origAbs,
              revealStartSeconds: input.revealStartSeconds,
              revealEndSeconds: effectiveRevealEnd,
              leadInSeconds: input.leadInSeconds,
              reactionSeconds: input.reactionSeconds,
              frameHoldSeconds: input.frameHoldSeconds,
              freezeSeconds: input.freezeSeconds,
              zoomFactor: input.zoomFactor,
              focusX: input.focusX,
              focusY: input.focusY,
            };

      const procRes = await seam.execute({
        capability: 'video_compare',
        input: capabilityInput,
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
        throw new VideoCompareError('compare-failed', '视频对比未生成有效文件，请重试', 502, {
          code: 'missing-output',
        });
      }

      const r = procRes?.result ?? {};
      const fallbackDuration =
        input.mode === 'compare'
          ? input.durationMode === 'longest'
            ? Math.max(origMeta.durationSeconds, remakeDuration)
            : Math.min(origMeta.durationSeconds, remakeDuration)
          : Number.isFinite(Number(r.estimatedDurationSeconds)) && Number(r.estimatedDurationSeconds) > 0
            ? Number(r.estimatedDurationSeconds)
            : origMeta.durationSeconds;

      let durationSeconds =
        Number.isFinite(Number(r.durationSeconds)) && Number(r.durationSeconds) > 0
          ? Number(Number(r.durationSeconds).toFixed(3))
          : Number(fallbackDuration.toFixed(3));
      let width = Number.isFinite(Number(r.width)) && Number(r.width) > 0 ? Math.round(Number(r.width)) : undefined;
      let height = Number.isFinite(Number(r.height)) && Number(r.height) > 0 ? Math.round(Number(r.height)) : undefined;
      let fps = Number.isFinite(Number(r.fps)) && Number(r.fps) > 0 ? Number(r.fps) : undefined;
      let hasAudio = input.mode === 'compare' ? input.audioSource !== 'none' : false;

      try {
        const outProbe = await seam.execute({
          capability: 'media_metadata',
          input: { mediaUrl: destPath, mediaKind: 'auto' },
          ...(signal ? { signal } : {}),
        });
        const out = outProbe?.result ?? {};
        const outDur = Number(out.duration ?? out.durationSeconds);
        if (Number.isFinite(outDur) && outDur > 0) durationSeconds = Number(outDur.toFixed(3));
        if (Number.isFinite(Number(out.width)) && Number(out.width) > 0) width = Math.round(Number(out.width));
        if (Number.isFinite(Number(out.height)) && Number(out.height) > 0) height = Math.round(Number(out.height));
        if (Number.isFinite(Number(out.fps)) && Number(out.fps) > 0) fps = Number(out.fps);
        if (typeof out.has_audio === 'boolean') hasAudio = out.has_audio;
      } catch (probeErr) {
        logger.warn('video compare output metadata probe failed', {
          code: probeErr instanceof Error ? probeErr.name : 'unknown',
        });
      }

      const degraded = Array.isArray(r.degraded)
        ? r.degraded.filter((item): item is string => typeof item === 'string' && item.length > 0)
        : [];
      const labelsApplied = typeof r.labelsApplied === 'boolean' ? r.labelsApplied : undefined;
      const sourceVideoNodeIds =
        input.mode === 'compare' ? [input.original.nodeId, input.remake.nodeId] : [input.original.nodeId];

      const extraFields: Partial<VideoCompareResult> & { mode: typeof input.mode } = {
        mode: input.mode,
        ...(input.mode === 'compare'
          ? {
              layout: input.layout,
              audioSource: input.audioSource,
              durationMode: input.durationMode,
              ...(labelsApplied !== undefined ? { labelsApplied } : {}),
            }
          : {}),
        ...(degraded.length > 0 ? { degraded } : {}),
        ...(input.title ? { title: input.title } : {}),
      };

      if (deps.persistProjectMedia) {
        const persisted = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: destPath,
          mode: 'copy',
          bucket: 'artifacts',
          subdir: 'video-compare',
          materialType: 'video',
          filename,
          mimeType: 'video/mp4',
          ...(signal ? { signal } : {}),
          lineage: {
            kind: 'video_compare',
            mode: input.mode,
            sourceVideoNodeIds,
            ...(input.mode === 'compare' ? { layout: input.layout } : {}),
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
            hasAudio,
            ...extraFields,
          };
        }
      }

      const fallbackDir = join(mediaDir, 'video-compare', workspaceId);
      let safeFallbackDir: string;
      let finalPath: string;
      try {
        safeFallbackDir = await resolveSafeProjectPath(fallbackDir, mediaDir, signal, { rejectSymlinks: true });
        finalPath = await resolveSafeProjectPath(join(fallbackDir, filename), mediaDir, signal, { rejectSymlinks: true });
      } catch {
        throw new VideoCompareError('compare-failed', '对比视频输出目录不安全', 500, { code: 'unsafe-dest' });
      }
      await mkdir(safeFallbackDir, { recursive: true });
      await copyFile(destPath, finalPath);
      const mediaUrl = `/omnimux-workflow/media/video-compare/${workspaceId}/${filename}`;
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
        hasAudio,
        ...extraFields,
      };
    } catch (error) {
      if (error instanceof VideoCompareError) throw error;
      throw mapVideoCompareExecutionError(error);
    } finally {
      await rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch((cleanupErr) => {
        logger.debug('failed to clean compare temp dir', {
          code: cleanupErr instanceof Error ? cleanupErr.name : 'unknown',
        });
      });
    }
  };
}
