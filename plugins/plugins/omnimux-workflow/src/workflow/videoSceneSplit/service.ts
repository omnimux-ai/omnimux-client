import { copyFile, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import {
  SCENE_SPLIT_SENSITIVITY_THRESHOLDS,
  VIDEO_SCENE_SPLIT_MAX_SOURCE_DURATION_SECONDS,
  VIDEO_SCENE_SPLIT_MIN_SEGMENT_DURATION_SECONDS,
  VIDEO_SCENE_SPLIT_MIN_SOURCE_DURATION_SECONDS,
  normalizeDetectedShots,
} from '../../shared/videoTools/videoSceneSplitContract.ts';
import { VideoRetimeError } from '../videoRetime/errors.ts';
import { resolveStrictLocalVideoPath } from '../videoRetime/service.ts';
import { VideoSceneSplitError } from './errors.ts';
import type {
  ParsedVideoSceneSplitDetectRequest,
  ParsedVideoSceneSplitExecuteRequest,
  VideoSceneSplitClipResult,
  VideoSceneSplitDetectResult,
  VideoSceneSplitExecuteResult,
} from './schema.ts';

export interface VideoSceneSplitServiceDeps {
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
const logger = createWorkflowLogger('video-scene-split');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '镜头拆段处理超时，请缩短视频或减少片段后重试',
  canceled: '镜头拆段处理已取消',
  'invalid-request': '镜头拆段请求参数无效',
  'split-failed': '镜头拆段处理失败，请重试',
};

export function mapVideoSceneSplitExecutionError(error: unknown): VideoSceneSplitError {
  if (error instanceof Error && error.name === 'AbortError') {
    logger.warn('video scene split upstream failure', { code: 'video-canceled' });
    return new VideoSceneSplitError('canceled', FAILURE_MESSAGES.canceled!, 502, { code: 'video-canceled' });
  }
  const rawCode =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const code = SAFE_ERROR_CODE_RE.test(rawCode) ? rawCode : 'unknown';
  logger.warn('video scene split upstream failure', { code });
  const mapped = Object.hasOwn(UPSTREAM_CODE_MAP, code) ? UPSTREAM_CODE_MAP[code] : undefined;
  if (mapped) {
    const [routeCode, status] = mapped;
    const baseMessage = Object.hasOwn(FAILURE_MESSAGES, routeCode)
      ? FAILURE_MESSAGES[routeCode]!
      : FAILURE_MESSAGES['split-failed']!;
    return new VideoSceneSplitError(routeCode, baseMessage, status, { code });
  }
  return new VideoSceneSplitError('split-failed', FAILURE_MESSAGES['split-failed']!, 502, { code });
}

interface VideoProcessSeam {
  execute?: (args: Record<string, unknown>) => Promise<{
    files?: Array<{ path?: string; kind?: string; meta?: Record<string, unknown> }>;
    result?: Record<string, unknown>;
  }>;
}

async function cleanupTempDir(dir: string) {
  await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch((cleanupErr) => {
    logger.debug('failed to clean scene-split temp dir', {
      code: cleanupErr instanceof Error ? cleanupErr.name : 'unknown',
    });
  });
}

async function resolveAndProbeSource(
  deps: VideoSceneSplitServiceDeps,
  workspaceId: string,
  rawVideoPath: string,
  signal?: AbortSignal,
): Promise<{ absPath: string; videoProcess: VideoProcessSeam & { execute: NonNullable<VideoProcessSeam['execute']> }; duration: number; width?: number; height?: number; hasAudio: boolean }> {
  signal?.throwIfAborted();
  if (!WORKSPACE_ID_RE.test(workspaceId)) {
    throw new VideoSceneSplitError('invalid-id', '工作区标识无效', 400);
  }
  deps.store.get(workspaceId);

  const trimmed = rawVideoPath.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.startsWith('//') || ANY_SCHEME_RE.test(trimmed)) {
    throw new VideoSceneSplitError('path-denied', '镜头拆段仅支持当前工作区内的本地视频文件', 400);
  }

  const videoProcess = deps.getSeam?.('videoProcess') as VideoProcessSeam | undefined;
  if (!videoProcess || typeof videoProcess.execute !== 'function') {
    throw new VideoSceneSplitError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
  }

  let absPath: string | null;
  try {
    absPath = deps.resolveVideoPath
      ? await deps.resolveVideoPath(workspaceId, trimmed)
      : await resolveStrictLocalVideoPath(deps, workspaceId, trimmed, signal);
  } catch (error) {
    if (error instanceof VideoRetimeError) {
      throw new VideoSceneSplitError(error.code, error.message, error.status);
    }
    throw error;
  }
  if (!absPath) {
    throw new VideoSceneSplitError('video-not-found', '未找到指定视频文件', 404);
  }

  let probeResult: Record<string, unknown>;
  try {
    const probe = await videoProcess.execute({
      capability: 'media_metadata',
      input: { mediaUrl: absPath, mediaKind: 'auto' },
      ...(signal ? { signal } : {}),
    });
    probeResult = probe?.result ?? {};
  } catch (error) {
    if (error instanceof VideoSceneSplitError) throw error;
    throw mapVideoSceneSplitExecutionError(error);
  }

  const duration = Number(probeResult.duration ?? probeResult.durationSeconds);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new VideoSceneSplitError('invalid-request', '无法读取源视频有效时长，请确认文件未损坏', 400);
  }
  if (duration < VIDEO_SCENE_SPLIT_MIN_SOURCE_DURATION_SECONDS) {
    throw new VideoSceneSplitError('invalid-request', '源视频时长过短（至少需 0.5 秒）', 400);
  }
  if (duration > VIDEO_SCENE_SPLIT_MAX_SOURCE_DURATION_SECONDS) {
    throw new VideoSceneSplitError('invalid-request', `源视频时长超过 ${VIDEO_SCENE_SPLIT_MAX_SOURCE_DURATION_SECONDS} 秒上限，请先截取片段`, 400);
  }

  const width = Number.isFinite(Number(probeResult.width)) && Number(probeResult.width) > 0
    ? Math.round(Number(probeResult.width))
    : undefined;
  const height = Number.isFinite(Number(probeResult.height)) && Number(probeResult.height) > 0
    ? Math.round(Number(probeResult.height))
    : undefined;
  const hasAudio = probeResult.has_audio === true;

  return {
    absPath,
    videoProcess: videoProcess as VideoProcessSeam & { execute: NonNullable<VideoProcessSeam['execute']> },
    duration,
    width,
    height,
    hasAudio,
  };
}

export function createVideoSceneSplitService(deps: VideoSceneSplitServiceDeps) {
  async function detect(
    workspaceId: string,
    input: ParsedVideoSceneSplitDetectRequest,
    signal?: AbortSignal,
  ): Promise<VideoSceneSplitDetectResult> {
    const { absPath, videoProcess, duration, width, height, hasAudio } = await resolveAndProbeSource(
      deps,
      workspaceId,
      input.videoPath,
      signal,
    );
    const threshold = SCENE_SPLIT_SENSITIVITY_THRESHOLDS[input.sensitivity];
    const tempDir = await mkdtemp(join(tmpdir(), 'omnimux-scene-detect-'));
    try {
      const res = await videoProcess.execute({
        capability: 'video_scene_detect',
        input: {
          videoUrl: absPath,
          threshold,
          minShotSeconds: input.minShotSeconds,
          extractFrames: false,
        },
        dest: tempDir,
        ...(signal ? { signal } : {}),
      });
      const r = res?.result ?? {};
      const shots = normalizeDetectedShots(r, duration);
      return {
        shots,
        totalDetectedCount: shots.length,
        detector: typeof r.detector === 'string' && r.detector ? r.detector : 'auto',
        durationSeconds: Math.round(duration * 1000) / 1000,
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        hasAudio,
      };
    } catch (error) {
      if (error instanceof VideoSceneSplitError) throw error;
      throw mapVideoSceneSplitExecutionError(error);
    } finally {
      await cleanupTempDir(tempDir);
    }
  }

  async function execute(
    workspaceId: string,
    input: ParsedVideoSceneSplitExecuteRequest,
    signal?: AbortSignal,
  ): Promise<VideoSceneSplitExecuteResult> {
    const { absPath, videoProcess, duration, width: sourceW, height: sourceH, hasAudio: sourceHasAudio } =
      await resolveAndProbeSource(deps, workspaceId, input.videoPath, signal);

    const normalizedSegments = input.segments.map((seg, idx) => {
      const start = Math.max(0, seg.startSeconds);
      if (seg.endSeconds > duration + 0.25) {
        throw new VideoSceneSplitError('invalid-request', `第 ${idx + 1} 段镜头超出源视频总时长`, 400);
      }
      const clampedEnd = Math.min(duration, seg.endSeconds);
      const segDur = Math.round((clampedEnd - start) * 1000) / 1000;
      if (segDur < VIDEO_SCENE_SPLIT_MIN_SEGMENT_DURATION_SECONDS) {
        throw new VideoSceneSplitError('invalid-request', `第 ${idx + 1} 段镜头时长过短（至少 0.1 秒）`, 400);
      }
      return {
        index: seg.index,
        startSeconds: start,
        endSeconds: clampedEnd,
        durationSeconds: segDur,
      };
    });

    const tempDir = await mkdtemp(join(tmpdir(), 'omnimux-scene-split-'));
    const runTag = `${Date.now()}_${randomUUID().slice(0, 8)}`;
    const writtenFallbackPaths: string[] = [];
    try {
      await videoProcess.execute({
        capability: 'video_split',
        input: {
          videoUrl: absPath,
          segments: normalizedSegments.map((s) => ({
            startSeconds: s.startSeconds,
            endSeconds: s.endSeconds,
          })),
          keepAudio: input.keepAudio,
        },
        dest: tempDir,
        ...(signal ? { signal } : {}),
      });

      const results: VideoSceneSplitClipResult[] = [];
      for (let i = 0; i < normalizedSegments.length; i += 1) {
        signal?.throwIfAborted();
        const seg = normalizedSegments[i]!;
        const tempFile = join(tempDir, `segment-${String(i + 1).padStart(3, '0')}.mp4`);
        let sizeBytes = 0;
        try {
          const info = await lstat(tempFile);
          if (!info.isFile() || info.size <= 0) throw new Error('empty segment file');
          sizeBytes = info.size;
        } catch {
          throw new VideoSceneSplitError('split-failed', `第 ${i + 1} 段镜头未生成有效文件，请重试`, 502, {
            code: 'missing-output',
          });
        }

        let segDuration = seg.durationSeconds;
        let width = sourceW;
        let height = sourceH;
        let fps: number | undefined;
        let hasAudio = input.keepAudio && sourceHasAudio;
        try {
          const outProbe = await videoProcess.execute({
            capability: 'media_metadata',
            input: { mediaUrl: tempFile, mediaKind: 'auto' },
            ...(signal ? { signal } : {}),
          });
          const out = outProbe?.result ?? {};
          const outDur = Number(out.duration ?? out.durationSeconds);
          if (Number.isFinite(outDur) && outDur > 0) segDuration = Math.round(outDur * 1000) / 1000;
          if (Number.isFinite(Number(out.width)) && Number(out.width) > 0) width = Math.round(Number(out.width));
          if (Number.isFinite(Number(out.height)) && Number(out.height) > 0) height = Math.round(Number(out.height));
          if (Number.isFinite(Number(out.fps)) && Number(out.fps) > 0) fps = Number(out.fps);
          if (typeof out.has_audio === 'boolean') hasAudio = out.has_audio;
        } catch (probeErr) {
          logger.warn('video scene split segment probe failed', {
            segmentIndex: seg.index,
            code: probeErr instanceof Error ? probeErr.name : 'unknown',
          });
        }

        const filename = `split_${runTag}_${String(i + 1).padStart(3, '0')}.mp4`;
        if (deps.persistProjectMedia) {
          const persisted = await deps.persistProjectMedia({
            workspaceId,
            sourcePath: tempFile,
            mode: 'copy',
            bucket: 'artifacts',
            subdir: 'video-scene-split',
            materialType: 'video',
            filename,
            mimeType: 'video/mp4',
            ...(signal ? { signal } : {}),
            lineage: {
              kind: 'video_scene_split',
              sourceVideoNodeId: input.nodeId,
              segmentIndex: seg.index,
              startSeconds: seg.startSeconds,
              endSeconds: seg.endSeconds,
            },
          });
          if (persisted) {
            results.push({
              index: seg.index,
              startSeconds: seg.startSeconds,
              endSeconds: seg.endSeconds,
              durationSeconds: segDuration,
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
              hasAudio,
            });
            continue;
          }
        }

        const containmentRoot = deps.mediaDir
          ? deps.mediaDir
          : join(deps.store.workspacesDir || process.cwd(), workspaceId);
        const fallbackDir = deps.mediaDir
          ? join(deps.mediaDir, 'video-scene-split', workspaceId)
          : join(containmentRoot, '.omnimux', 'media', 'video-scene-split');
        let safeFallbackDir: string;
        let finalPath: string;
        try {
          safeFallbackDir = await resolveSafeProjectPath(fallbackDir, containmentRoot, signal, { rejectSymlinks: true });
          finalPath = await resolveSafeProjectPath(join(fallbackDir, filename), containmentRoot, signal, { rejectSymlinks: true });
        } catch {
          throw new VideoSceneSplitError('split-failed', '镜头拆段输出目录不安全', 500, { code: 'unsafe-dest' });
        }
        await mkdir(safeFallbackDir, { recursive: true });
        await copyFile(tempFile, finalPath);
        writtenFallbackPaths.push(finalPath);
        const mediaUrl = deps.mediaDir
          ? `/omnimux-workflow/media/video-scene-split/${workspaceId}/${filename}`
          : localFileMediaUrl(finalPath);
        results.push({
          index: seg.index,
          startSeconds: seg.startSeconds,
          endSeconds: seg.endSeconds,
          durationSeconds: segDuration,
          videoPath: finalPath,
          mediaUrl,
          previewUrl: mediaUrl,
          sizeBytes,
          mimeType: 'video/mp4',
          ...(width ? { width } : {}),
          ...(height ? { height } : {}),
          ...(fps ? { fps } : {}),
          hasAudio,
        });
      }

      return { segments: results, keepAudio: input.keepAudio };
    } catch (error) {
      for (const writtenPath of writtenFallbackPaths) {
        await rm(writtenPath, { force: true, maxRetries: 3, retryDelay: 50 }).catch((cleanupErr) => {
          logger.debug('failed to clean partial scene-split output', {
            code: cleanupErr instanceof Error ? cleanupErr.name : 'unknown',
          });
        });
      }
      if (error instanceof VideoSceneSplitError) throw error;
      throw mapVideoSceneSplitExecutionError(error);
    } finally {
      await cleanupTempDir(tempDir);
    }
  }

  return { detect, execute };
}
