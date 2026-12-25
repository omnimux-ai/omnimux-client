import { access, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { assertProjectWriteSafe } from '../../projects/paths.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { VideoFrameCaptureError } from './errors.ts';
import type { ParsedVideoFrameCaptureRequest, VideoFrameCaptureResult } from './schema.ts';

export interface VideoFrameCaptureServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  /** Resolve source video path/URL (shared with video deconstruct & video depth routes). */
  resolveVideoPath: (workspaceId: string, videoPath: string) => string;
}

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '片段截图超时，请重试',
  canceled: '片段截图已取消',
  'invalid-request': '片段截图请求参数无效',
  'capture-failed': '片段截图失败，请重试',
};

function upstreamDetail(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const hint = typeof (error as { hint?: unknown }).hint === 'string' ? (error as { hint: string }).hint : '';
  const message = error instanceof Error ? error.message : '';
  return String(hint || message).slice(0, 400);
}

export function mapVideoFrameCaptureExecutionError(error: unknown): VideoFrameCaptureError {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const detail = upstreamDetail(error);
  const mapped = UPSTREAM_CODE_MAP[code];
  if (mapped) {
    const [routeCode, status] = mapped;
    return new VideoFrameCaptureError(
      routeCode,
      FAILURE_MESSAGES[routeCode] ?? '片段截图失败，请重试',
      status,
      { code, detail },
    );
  }
  return new VideoFrameCaptureError(
    'capture-failed',
    FAILURE_MESSAGES['capture-failed'] ?? '片段截图失败，请重试',
    502,
    { code: code || 'unknown', detail },
  );
}

function positiveFinite(value: unknown): number | undefined {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

export function createVideoFrameCaptureService(deps: VideoFrameCaptureServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoFrameCaptureRequest,
  ): Promise<VideoFrameCaptureResult> => {
    // 1. Validate workspace existence.
    deps.store.get(workspaceId);

    // 2. Resolve source video. Local files must exist; remote http(s) URLs are materialized by omnimux-video.
    const absVideoPath = deps.resolveVideoPath(workspaceId, input.videoPath);
    const isRemoteVideo = /^https?:\/\//i.test(String(absVideoPath || ''));
    if (!absVideoPath) {
      throw new VideoFrameCaptureError('video-not-found', '未找到指定视频文件', 404);
    }
    if (!isRemoteVideo) {
      try {
        await access(absVideoPath);
      } catch {
        throw new VideoFrameCaptureError('video-not-found', '未找到指定视频文件', 404);
      }
    }

    // 3. Prepare output directory under plugin mediaDir (or workspace local media dir fallback).
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(workspaceId)) {
      throw new VideoFrameCaptureError('invalid-id', '工作区标识无效', 400);
    }
    let framesDir: string;
    let getMediaUrl: (filename: string) => string;
    if (deps.mediaDir) {
      framesDir = join(deps.mediaDir, 'video-frames', workspaceId);
      try {
        assertProjectWriteSafe(framesDir, deps.mediaDir);
      } catch (error) {
        throw new VideoFrameCaptureError('capture-failed', '片段截图输出目录不安全', 500, {
          code: 'unsafe-dest',
          detail: error instanceof Error ? error.message : String(error),
        });
      }
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/video-frames/${workspaceId}/${filename}`;
    } else {
      const baseDir = deps.store.workspacesDir || process.cwd();
      framesDir = join(baseDir, workspaceId, '.omnimux', 'media', 'video-frames');
      getMediaUrl = (filename: string) => localFileMediaUrl(join(framesDir, filename));
    }

    try {
      await mkdir(framesDir, { recursive: true });
    } catch (error) {
      throw new VideoFrameCaptureError('capture-failed', '片段截图输出目录创建失败', 500, {
        code: 'mkdir-failed',
        detail: error instanceof Error ? error.message : String(error),
      });
    }

    const filename = `frame_${input.mode}_${Date.now()}_${randomUUID().slice(0, 8)}.png`;
    const destImagePath = join(framesDir, filename);
    if (deps.mediaDir) {
      try {
        assertProjectWriteSafe(destImagePath, deps.mediaDir);
      } catch (error) {
        throw new VideoFrameCaptureError('capture-failed', '片段截图输出路径不安全', 500, {
          code: 'unsafe-dest',
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // 4. Acquire videoProcess seam.
    const videoProcess = deps.getSeam?.('videoProcess') as
      | { execute?: (args: Record<string, unknown>) => Promise<{ files?: Array<{ meta?: Record<string, unknown> }> }> }
      | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new VideoFrameCaptureError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }

    // 5. Execute native-resolution precision frame capture.
    let outcome: { files?: Array<{ meta?: Record<string, unknown> }> } | undefined;
    try {
      outcome = await videoProcess.execute({
        capability: 'video_thumbnail_extract',
        input: {
          videoUrl: absVideoPath,
          mode: input.mode === 'current' ? 'time' : input.mode,
          ...(input.mode === 'current' ? { timeSeconds: input.timeSeconds ?? 0 } : {}),
          originalResolution: true,
          exactTime: true,
        },
        dest: destImagePath,
      });
    } catch (error) {
      throw mapVideoFrameCaptureExecutionError(error);
    }

    // 6. Verify non-empty PNG output file asynchronously.
    let sizeBytes = 0;
    try {
      const info = await stat(destImagePath);
      if (!info.isFile() || info.size <= 0) {
        throw new VideoFrameCaptureError('capture-failed', '片段截图未生成有效图片文件，请重试', 502, {
          code: 'missing-output',
          detail: 'output file is empty or not a regular file',
        });
      }
      sizeBytes = info.size;
    } catch (error) {
      if (error instanceof VideoFrameCaptureError) throw error;
      throw new VideoFrameCaptureError('capture-failed', '片段截图未生成有效图片文件，请重试', 502, {
        code: 'missing-output',
        detail: error instanceof Error ? error.message : 'videoProcess returned without writing dest',
      });
    }

    const meta = outcome?.files?.[0]?.meta;
    const width = positiveFinite(meta?.width);
    const height = positiveFinite(meta?.height);
    const timeSecondsRaw = Number(meta?.timeSeconds);
    const timeSeconds = Number.isFinite(timeSecondsRaw) && timeSecondsRaw >= 0
      ? timeSecondsRaw
      : input.timeSeconds;
    const mediaUrl = getMediaUrl(filename);

    return {
      imagePath: destImagePath,
      mediaUrl,
      previewUrl: mediaUrl,
      mimeType: 'image/png',
      sizeBytes,
      ...(width ? { width: Math.round(width) } : {}),
      ...(height ? { height: Math.round(height) } : {}),
      mode: input.mode,
      ...(timeSeconds !== undefined ? { timeSeconds } : {}),
      title: input.title,
    };
  };
}
