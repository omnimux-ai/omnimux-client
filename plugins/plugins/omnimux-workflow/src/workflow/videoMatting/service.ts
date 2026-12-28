import { lstat, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import { resolveSafeVideoSource } from '../media/resolveSafeVideoSource.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoMattingError } from './errors.ts';
import type { ParsedVideoMattingRequest, VideoMattingResult } from './schema.ts';

export interface VideoMattingServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const logger = createWorkflowLogger('video-matting');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'video-matting-deps-missing': ['deps-missing', 503],
  'uv-missing': ['deps-missing', 503],
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'deps-missing':
    '本机缺少人像抠像 Python 依赖（numpy / opencv-python / onnxruntime），可改用绿幕抠像或安装依赖后重试',
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '智能抠像处理超时，请缩短视频后重试',
  canceled: '智能抠像处理已取消',
  'invalid-request': '智能抠像请求参数无效',
  'matting-failed': '智能抠像处理失败，请重试',
};

function upstreamDetail(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const hint = typeof (error as { hint?: unknown }).hint === 'string' ? (error as { hint: string }).hint : '';
  const message = error instanceof Error ? error.message : '';
  return String(hint || message).slice(0, 400);
}

export function mapVideoMattingExecutionError(error: unknown): VideoMattingError {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const detail = upstreamDetail(error);
  const mapped = UPSTREAM_CODE_MAP[code];
  if (mapped) {
    const [routeCode, status] = mapped;
    const baseMessage = FAILURE_MESSAGES[routeCode] ?? '智能抠像处理失败，请重试';
    return new VideoMattingError(routeCode, baseMessage, status, { code, detail });
  }
  return new VideoMattingError('matting-failed', FAILURE_MESSAGES['matting-failed']!, 502, {
    code: code || 'unknown',
    detail,
  });
}

export function createVideoMattingService(deps: VideoMattingServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoMattingRequest,
    signal?: AbortSignal,
  ): Promise<VideoMattingResult> => {
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoMattingError('invalid-id', '工作区标识无效', 400);
    }
    deps.store.get(workspaceId);

    const absVideoPath = deps.resolveVideoPath
      ? await deps.resolveVideoPath(workspaceId, input.videoPath)
      : await resolveSafeVideoSource(deps, workspaceId, input.videoPath, signal);

    if (!absVideoPath) {
      throw new VideoMattingError('video-not-found', '未找到指定视频文件', 404);
    }

    let containmentRoot: string;
    let outDir: string;
    let getMediaUrl: (filename: string) => string;
    let isManagedMediaDir = false;
    if (deps.mediaDir) {
      containmentRoot = deps.mediaDir;
      outDir = join(deps.mediaDir, 'video-matting', workspaceId);
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/video-matting/${workspaceId}/${filename}`;
      isManagedMediaDir = true;
    } else {
      const baseDir = deps.store.workspacesDir || process.cwd();
      containmentRoot = join(baseDir, workspaceId);
      outDir = join(containmentRoot, '.omnimux', 'media', 'video-matting');
      getMediaUrl = (filename: string) => localFileMediaUrl(join(outDir, filename));
    }

    let safeOutDir: string;
    try {
      safeOutDir = await resolveSafeProjectPath(outDir, containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoMattingError('matting-failed', '抠像输出目录不安全', 500, { code: 'unsafe-dest' });
    }

    try {
      await mkdir(safeOutDir, { recursive: true });
    } catch (error) {
      logger.error('failed to create matting output directory', {
        code: error instanceof Error ? error.name : 'unknown',
      });
      throw new VideoMattingError('matting-failed', '抠像输出目录创建失败', 500, { code: 'mkdir-failed' });
    }

    const format: 'webm' | 'mp4' = input.background === 'transparent' ? 'webm' : 'mp4';
    const mimeType = format === 'webm' ? 'video/webm' : 'video/mp4';
    const filename = `matting_${Date.now()}_${randomUUID().slice(0, 8)}.${format}`;
    let destPath: string;
    try {
      destPath = await resolveSafeProjectPath(join(outDir, filename), containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoMattingError('matting-failed', '抠像输出路径不安全', 500, { code: 'unsafe-dest' });
    }

    const videoProcess = deps.getSeam?.('videoProcess') as
      | {
          execute?: (args: Record<string, unknown>) => Promise<{
            files?: Array<{ meta?: Record<string, unknown> }>;
            result?: { audioPreserved?: boolean };
          }>;
        }
      | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new VideoMattingError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }

    let audioPreserved = input.keepAudio;
    try {
      const procRes = await videoProcess.execute({
        capability: 'video_matting',
        input: {
          videoUrl: absVideoPath,
          engine: input.engine,
          mode: input.mode,
          background: input.background,
          backgroundColor: input.backgroundColor,
          blurAmount: input.blurAmount,
          edgeBlur: input.edgeBlur,
          keyColor: input.keyColor,
          similarity: input.similarity,
          blend: input.blend,
          despill: input.despill,
          keepAudio: input.keepAudio,
        },
        dest: destPath,
        ...(signal ? { signal } : {}),
      });
      if (typeof procRes?.result?.audioPreserved === 'boolean') {
        audioPreserved = procRes.result.audioPreserved;
      }
    } catch (error) {
      await unlink(destPath).catch((unlinkErr) => {
        logger.debug('failed to remove partial matted video', {
          code: unlinkErr instanceof Error ? unlinkErr.name : 'unknown',
        });
      });
      throw mapVideoMattingExecutionError(error);
    }

    let sizeBytes = 0;
    try {
      const info = await lstat(destPath);
      if (!info.isFile() || info.size <= 0) {
        await unlink(destPath).catch((unlinkErr) => {
          logger.debug('failed to remove invalid matted video', {
            code: unlinkErr instanceof Error ? unlinkErr.name : 'unknown',
          });
        });
        throw new Error('empty output file');
      }
      sizeBytes = info.size;
    } catch {
      throw new VideoMattingError('matting-failed', '抠像未生成有效文件，请重试', 502, {
        code: 'missing-output',
      });
    }

    if (deps.persistProjectMedia) {
      let persisted;
      try {
        persisted = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: destPath,
          mode: 'move',
          bucket: 'artifacts',
          subdir: 'video-matting',
          materialType: 'video',
          filename,
          mimeType,
          ...(signal ? { signal } : {}),
          lineage: {
            kind: 'video_matting',
            sourceVideoNodeId: input.nodeId,
            engine: input.engine,
            background: input.background,
          },
        });
      } catch (err) {
        await unlink(destPath).catch((unlinkErr) => {
          logger.debug('failed to remove staging matted video', {
            code: unlinkErr instanceof Error ? unlinkErr.name : 'unknown',
          });
        });
        throw err;
      }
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
          mimeType,
          engine: input.engine,
          background: input.background,
          format,
          audioPreserved,
          title: input.title,
        };
      }
    }

    const mediaUrl = getMediaUrl(filename);
    return {
      videoPath: destPath,
      mediaUrl,
      previewUrl: isManagedMediaDir ? mediaUrl : localFileMediaUrl(destPath),
      sizeBytes,
      mimeType,
      engine: input.engine,
      background: input.background,
      format,
      audioPreserved,
      title: input.title,
    };
  };
}
