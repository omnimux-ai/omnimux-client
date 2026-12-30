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
import { VideoCleanRegionError } from './errors.ts';
import type { ParsedVideoCleanRegionRequest, VideoCleanRegionResult } from './schema.ts';

export interface VideoCleanRegionServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const logger = createWorkflowLogger('video-remove-subtitle');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '去字幕处理超时，请重试',
  canceled: '去字幕处理已取消',
  'invalid-request': '去字幕请求参数无效',
  'clean-failed': '去字幕处理失败，请重试',
};

export function mapVideoCleanRegionExecutionError(error: unknown): VideoCleanRegionError {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const mapped = UPSTREAM_CODE_MAP[code];
  if (mapped) {
    const [routeCode, status] = mapped;
    return new VideoCleanRegionError(routeCode, FAILURE_MESSAGES[routeCode] ?? '去字幕处理失败，请重试', status, { code });
  }
  return new VideoCleanRegionError('clean-failed', FAILURE_MESSAGES['clean-failed']!, 502, { code: code || 'unknown' });
}

export function createVideoCleanRegionService(deps: VideoCleanRegionServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoCleanRegionRequest,
    signal?: AbortSignal,
  ): Promise<VideoCleanRegionResult> => {
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoCleanRegionError('invalid-id', '工作区标识无效', 400);
    }
    deps.store.get(workspaceId);

    const absVideoPath = deps.resolveVideoPath
      ? await deps.resolveVideoPath(workspaceId, input.videoPath)
      : await resolveSafeVideoSource(deps, workspaceId, input.videoPath, signal);

    if (!absVideoPath) {
      throw new VideoCleanRegionError('video-not-found', '未找到指定视频文件', 404);
    }

    let containmentRoot: string;
    let cleanDir: string;
    let getMediaUrl: (filename: string) => string;
    let isManagedMediaDir = false;
    if (deps.mediaDir) {
      containmentRoot = deps.mediaDir;
      cleanDir = join(deps.mediaDir, 'video-clean', workspaceId);
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/video-clean/${workspaceId}/${filename}`;
      isManagedMediaDir = true;
    } else {
      const baseDir = deps.store.workspacesDir || process.cwd();
      containmentRoot = join(baseDir, workspaceId);
      cleanDir = join(containmentRoot, '.omnimux', 'media', 'video-clean');
      getMediaUrl = (filename: string) => localFileMediaUrl(join(cleanDir, filename));
    }

    let safeCleanDir: string;
    try {
      safeCleanDir = await resolveSafeProjectPath(cleanDir, containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoCleanRegionError('clean-failed', '去字幕输出目录不安全', 500, { code: 'unsafe-dest' });
    }

    try {
      await mkdir(safeCleanDir, { recursive: true });
    } catch (error) {
      logger.error('failed to create clean output directory', {
        code: error instanceof Error ? error.name : 'unknown',
      });
      throw new VideoCleanRegionError('clean-failed', '去字幕输出目录创建失败', 500, { code: 'mkdir-failed' });
    }

    const filename = `clean_${Date.now()}_${randomUUID().slice(0, 8)}.mp4`;
    let destPath: string;
    try {
      destPath = await resolveSafeProjectPath(join(cleanDir, filename), containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoCleanRegionError('clean-failed', '去字幕输出路径不安全', 500, { code: 'unsafe-dest' });
    }

    const videoProcess = deps.getSeam?.('videoProcess') as
      | {
          execute?: (args: Record<string, unknown>) => Promise<{
            files?: Array<{ meta?: Record<string, unknown> }>;
            result?: { regionCount?: number; degraded?: string[] };
          }>;
        }
      | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new VideoCleanRegionError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }

    let regionCount = input.mode === 'box' ? (input.regions?.length ?? 0) : 0;
    let degraded: string[] = [];
    try {
      const procRes = await videoProcess.execute({
        capability: 'video_clean_region',
        input: {
          videoUrl: absVideoPath,
          regions: input.mode === 'auto' ? 'auto' : input.regions,
          method: input.method,
          keepAudio: input.keepAudio,
        },
        dest: destPath,
        ...(signal ? { signal } : {}),
      });
      const rawCount = procRes?.result?.regionCount ?? procRes?.files?.[0]?.meta?.cleanedRegionCount;
      if (typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0) {
        regionCount = rawCount;
      }
      if (Array.isArray(procRes?.result?.degraded)) {
        degraded = procRes.result.degraded.filter((item): item is string => typeof item === 'string');
      }
    } catch (error) {
      await unlink(destPath).catch((unlinkErr) => {
        logger.debug('failed to remove partial cleaned video', {
          code: unlinkErr instanceof Error ? unlinkErr.name : 'unknown',
        });
      });
      throw mapVideoCleanRegionExecutionError(error);
    }

    if (input.mode === 'auto' && (regionCount === 0 || degraded.includes('no-overlays-detected'))) {
      await unlink(destPath).catch((unlinkErr) => {
        logger.debug('failed to remove untouched auto-clean output', {
          code: unlinkErr instanceof Error ? unlinkErr.name : 'unknown',
        });
      });
      throw new VideoCleanRegionError(
        'no-subtitle-detected',
        '未检测到明显硬字幕或固定叠加层，请改用框选去字幕手动框选',
        422,
      );
    }

    let sizeBytes = 0;
    try {
      const info = await lstat(destPath);
      if (!info.isFile() || info.size <= 0) {
        await unlink(destPath).catch((unlinkErr) => {
          logger.debug('failed to remove invalid cleaned video', {
            code: unlinkErr instanceof Error ? unlinkErr.name : 'unknown',
          });
        });
        throw new Error('empty output file');
      }
      sizeBytes = info.size;
    } catch {
      throw new VideoCleanRegionError('clean-failed', '去字幕未生成有效文件，请重试', 502, {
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
          materialType: 'video',
          filename,
          mimeType: 'video/mp4',
          ...(input.durationSeconds !== undefined ? { durationSec: input.durationSeconds } : {}),
          ...(signal ? { signal } : {}),
          lineage: {
            kind: 'video_remove_subtitle',
            sourceVideoNodeId: input.nodeId,
          },
        });
      } catch (err) {
        await unlink(destPath).catch((unlinkErr) => {
          logger.debug('failed to remove staging cleaned video', {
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
          mode: input.mode,
          method: input.method,
          regionCount,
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
      mode: input.mode,
      method: input.method,
      regionCount,
      keepAudio: input.keepAudio,
      title: input.title,
    };
  };
}
