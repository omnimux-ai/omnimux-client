import { mkdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import { resolveSafeVideoSource } from '../media/resolveSafeVideoSource.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoTrimError } from './errors.ts';
import type { ParsedVideoTrimRequest, VideoTrimResult } from './schema.ts';

export interface VideoTrimServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const logger = createWorkflowLogger('video-trim');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '片段截取超时，请重试',
  canceled: '片段截取已取消',
  'invalid-request': '片段截取请求参数无效',
  'trim-failed': '片段截取失败，请重试',
};

export function mapVideoTrimExecutionError(error: unknown): VideoTrimError {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const mapped = UPSTREAM_CODE_MAP[code];
  if (mapped) {
    const [routeCode, status] = mapped;
    return new VideoTrimError(routeCode, FAILURE_MESSAGES[routeCode] ?? '片段截取失败，请重试', status, { code });
  }
  return new VideoTrimError('trim-failed', FAILURE_MESSAGES['trim-failed']!, 502, { code: code || 'unknown' });
}

export function createVideoTrimService(deps: VideoTrimServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoTrimRequest,
    signal?: AbortSignal,
  ): Promise<VideoTrimResult> => {
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoTrimError('invalid-id', '工作区标识无效', 400);
    }
    deps.store.get(workspaceId);

    const absVideoPath = deps.resolveVideoPath
      ? await deps.resolveVideoPath(workspaceId, input.videoPath)
      : await resolveSafeVideoSource(deps, workspaceId, input.videoPath, signal);

    if (!absVideoPath) {
      throw new VideoTrimError('video-not-found', '未找到指定视频文件', 404);
    }

    let containmentRoot: string;
    let trimDir: string;
    let getMediaUrl: (filename: string) => string;
    let isManagedMediaDir = false;
    if (deps.mediaDir) {
      containmentRoot = deps.mediaDir;
      trimDir = join(deps.mediaDir, 'video-trim', workspaceId);
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/video-trim/${workspaceId}/${filename}`;
      isManagedMediaDir = true;
    } else {
      const baseDir = deps.store.workspacesDir || process.cwd();
      containmentRoot = join(baseDir, workspaceId);
      trimDir = join(containmentRoot, '.omnimux', 'media', 'video-trim');
      getMediaUrl = (filename: string) => localFileMediaUrl(join(trimDir, filename));
    }

    let safeTrimDir: string;
    try {
      safeTrimDir = await resolveSafeProjectPath(trimDir, containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoTrimError('trim-failed', '片段截取输出目录不安全', 500, { code: 'unsafe-dest' });
    }

    try {
      await mkdir(safeTrimDir, { recursive: true });
    } catch (error) {
      logger.error('failed to create trim output directory', {
        code: error instanceof Error ? error.name : 'unknown',
      });
      throw new VideoTrimError('trim-failed', '片段截取输出目录创建失败', 500, { code: 'mkdir-failed' });
    }

    const filename = `trim_${Date.now()}_${randomUUID().slice(0, 8)}.mp4`;
    let destPath: string;
    try {
      destPath = await resolveSafeProjectPath(join(trimDir, filename), containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoTrimError('trim-failed', '片段截取输出路径不安全', 500, { code: 'unsafe-dest' });
    }

    const videoProcess = deps.getSeam?.('videoProcess') as
      | { execute?: (args: Record<string, unknown>) => Promise<unknown> }
      | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new VideoTrimError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }

    const durationSeconds = Number((input.endSeconds - input.startSeconds).toFixed(3));
    try {
      await videoProcess.execute({
        capability: 'video_trim',
        input: {
          videoUrl: absVideoPath,
          startSeconds: input.startSeconds,
          endSeconds: input.endSeconds,
          durationSeconds,
          keepAudio: input.keepAudio,
          precise: input.precise,
        },
        dest: destPath,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      throw mapVideoTrimExecutionError(error);
    }

    let sizeBytes = 0;
    try {
      const info = await stat(destPath);
      if (!info.isFile() || info.size <= 0) {
        await unlink(destPath).catch((unlinkErr) => {
          logger.debug('failed to remove invalid trimmed video', {
            code: unlinkErr instanceof Error ? unlinkErr.name : 'unknown',
          });
        });
        throw new Error('empty output file');
      }
      sizeBytes = info.size;
    } catch {
      throw new VideoTrimError('trim-failed', '片段截取未生成有效文件，请重试', 502, {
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
          filename: input.title || filename,
          mimeType: 'video/mp4',
          durationSec: durationSeconds,
          ...(signal ? { signal } : {}),
          lineage: {
            kind: 'video_trim',
            sourceVideoNodeId: input.nodeId,
          },
        });
      } catch (err) {
        try {
          await unlink(destPath);
        } catch (unlinkErr) {
          logger.debug('failed to remove staging trimmed video', {
            code: unlinkErr instanceof Error ? unlinkErr.name : 'unknown',
          });
        }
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
          startSeconds: input.startSeconds,
          endSeconds: input.endSeconds,
          durationSeconds,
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
      startSeconds: input.startSeconds,
      endSeconds: input.endSeconds,
      durationSeconds,
      keepAudio: input.keepAudio,
      title: input.title,
    };
  };
}
