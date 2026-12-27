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
import { VideoCropError } from './errors.ts';
import type { ParsedVideoCropRequest, VideoCropResult } from './schema.ts';

export interface VideoCropServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const logger = createWorkflowLogger('video-crop');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '画面裁切超时，请重试',
  canceled: '画面裁切已取消',
  'invalid-request': '画面裁切请求参数无效',
  'crop-failed': '画面裁切失败，请重试',
};

export function mapVideoCropExecutionError(error: unknown): VideoCropError {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const mapped = UPSTREAM_CODE_MAP[code];
  if (mapped) {
    const [routeCode, status] = mapped;
    return new VideoCropError(routeCode, FAILURE_MESSAGES[routeCode] ?? '画面裁切失败，请重试', status, { code });
  }
  return new VideoCropError('crop-failed', FAILURE_MESSAGES['crop-failed']!, 502, { code: code || 'unknown' });
}

function readMetaNumber(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
}

export function createVideoCropService(deps: VideoCropServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoCropRequest,
    signal?: AbortSignal,
  ): Promise<VideoCropResult> => {
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoCropError('invalid-id', '工作区标识无效', 400);
    }
    deps.store.get(workspaceId);

    const absVideoPath = deps.resolveVideoPath
      ? await deps.resolveVideoPath(workspaceId, input.videoPath)
      : await resolveSafeVideoSource(deps, workspaceId, input.videoPath, signal);

    if (!absVideoPath) {
      throw new VideoCropError('video-not-found', '未找到指定视频文件', 404);
    }

    let containmentRoot: string;
    let cropDir: string;
    let getMediaUrl: (filename: string) => string;
    let isManagedMediaDir = false;
    if (deps.mediaDir) {
      containmentRoot = deps.mediaDir;
      cropDir = join(deps.mediaDir, 'video-crop', workspaceId);
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/video-crop/${workspaceId}/${filename}`;
      isManagedMediaDir = true;
    } else {
      const baseDir = deps.store.workspacesDir || process.cwd();
      containmentRoot = join(baseDir, workspaceId);
      cropDir = join(containmentRoot, '.omnimux', 'media', 'video-crop');
      getMediaUrl = (filename: string) => localFileMediaUrl(join(cropDir, filename));
    }

    let safeCropDir: string;
    try {
      safeCropDir = await resolveSafeProjectPath(cropDir, containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoCropError('crop-failed', '画面裁切输出目录不安全', 500, { code: 'unsafe-dest' });
    }

    try {
      await mkdir(safeCropDir, { recursive: true });
    } catch (error) {
      logger.error('failed to create crop output directory', {
        code: error instanceof Error ? error.name : 'unknown',
      });
      throw new VideoCropError('crop-failed', '画面裁切输出目录创建失败', 500, { code: 'mkdir-failed' });
    }

    const filename = `crop_${Date.now()}_${randomUUID().slice(0, 8)}.mp4`;
    let destPath: string;
    try {
      destPath = await resolveSafeProjectPath(join(cropDir, filename), containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoCropError('crop-failed', '画面裁切输出路径不安全', 500, { code: 'unsafe-dest' });
    }

    const videoProcess = deps.getSeam?.('videoProcess') as
      | { execute?: (args: Record<string, unknown>) => Promise<{ files?: Array<{ meta?: Record<string, unknown> }> }> }
      | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new VideoCropError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }

    let procMeta: Record<string, unknown> | undefined;
    try {
      const procRes = await videoProcess.execute({
        capability: 'video_crop',
        input: {
          videoUrl: absVideoPath,
          x: input.crop.x,
          y: input.crop.y,
          width: input.crop.width,
          height: input.crop.height,
          normalized: input.normalized,
          keepAudio: input.keepAudio,
        },
        dest: destPath,
        ...(signal ? { signal } : {}),
      });
      procMeta = procRes?.files?.[0]?.meta;
    } catch (error) {
      throw mapVideoCropExecutionError(error);
    }

    let sizeBytes = 0;
    try {
      const info = await lstat(destPath);
      if (!info.isFile() || info.size <= 0) {
        await unlink(destPath).catch((unlinkErr) => {
          logger.debug('failed to remove invalid cropped video', {
            code: unlinkErr instanceof Error ? unlinkErr.name : 'unknown',
          });
        });
        throw new Error('empty output file');
      }
      sizeBytes = info.size;
    } catch {
      throw new VideoCropError('crop-failed', '画面裁切未生成有效文件，请重试', 502, {
        code: 'missing-output',
      });
    }

    const outWidth = readMetaNumber(procMeta?.width);
    const outHeight = readMetaNumber(procMeta?.height);
    const outX = readMetaNumber(procMeta?.x);
    const outY = readMetaNumber(procMeta?.y);

    if (deps.persistProjectMedia) {
      let persisted;
      try {
        persisted = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: destPath,
          mode: 'move',
          bucket: 'artifacts',
          materialType: 'video',
          filename,
          mimeType: 'video/mp4',
          ...(input.durationSeconds !== undefined ? { durationSec: input.durationSeconds } : {}),
          ...(signal ? { signal } : {}),
          lineage: {
            kind: 'video_crop',
            sourceVideoNodeId: input.nodeId,
          },
        });
      } catch (err) {
        await unlink(destPath).catch((unlinkErr) => {
          logger.debug('failed to remove staging cropped video', {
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
          mimeType: 'video/mp4',
          sizeBytes: persisted.sizeBytes ?? sizeBytes,
          ...(outWidth !== undefined ? { width: outWidth } : {}),
          ...(outHeight !== undefined ? { height: outHeight } : {}),
          ...(outX !== undefined ? { x: outX } : {}),
          ...(outY !== undefined ? { y: outY } : {}),
          keepAudio: input.keepAudio,
          title: input.title,
        };
      }
    }

    const mediaUrl = getMediaUrl(filename);
    return {
      videoPath: destPath,
      mediaUrl,
      previewUrl: isManagedMediaDir ? mediaUrl : localFileMediaUrl(destPath),
      mimeType: 'video/mp4',
      sizeBytes,
      ...(outWidth !== undefined ? { width: outWidth } : {}),
      ...(outHeight !== undefined ? { height: outHeight } : {}),
      ...(outX !== undefined ? { x: outX } : {}),
      ...(outY !== undefined ? { y: outY } : {}),
      keepAudio: input.keepAudio,
      title: input.title,
    };
  };
}
