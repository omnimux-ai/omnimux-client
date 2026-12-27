import { access, mkdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import { resolveSafeVideoSource } from '../media/resolveSafeVideoSource.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoFrameCaptureError } from './errors.ts';
import type { ParsedVideoFrameCaptureRequest, VideoFrameCaptureResult } from './schema.ts';

export interface VideoFrameCaptureServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  /** Safe project-relative resolver (typically assetsStore.resolveProjectFile). */
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  /** Optional custom video path resolver override (used by unit tests). */
  resolveVideoPath?: (workspaceId: string, videoPath: string) => string;
  /** Optional project-local persister; moves captured PNGs into `<ProjectRoot>/artifacts/`. */
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const logger = createWorkflowLogger('video-frame-capture');

function errorCodeOf(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return error instanceof Error ? error.name : 'unknown';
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

export function mapVideoFrameCaptureExecutionError(error: unknown): VideoFrameCaptureError {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const mapped = UPSTREAM_CODE_MAP[code];
  if (mapped) {
    const [routeCode, status] = mapped;
    return new VideoFrameCaptureError(
      routeCode,
      FAILURE_MESSAGES[routeCode] ?? '片段截图失败，请重试',
      status,
      { code },
    );
  }
  return new VideoFrameCaptureError(
    'capture-failed',
    FAILURE_MESSAGES['capture-failed'] ?? '片段截图失败，请重试',
    502,
    { code: code || 'unknown' },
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
    signal?: AbortSignal,
  ): Promise<VideoFrameCaptureResult> => {
    // 1. Validate workspace id format before touching store or filesystem.
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoFrameCaptureError('invalid-id', '工作区标识无效', 400);
    }
    deps.store.get(workspaceId);

    // 2. Resolve source video asynchronously with strict containment for relative/virtual paths.
    const absVideoPath = deps.resolveVideoPath
      ? deps.resolveVideoPath(workspaceId, input.videoPath)
      : await resolveSafeVideoSource(deps, workspaceId, input.videoPath, signal);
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

    // 3. Prepare output directory asynchronously with lexical + symlink containment on both branches.
    let containmentRoot: string;
    let framesDir: string;
    let getMediaUrl: (filename: string) => string;
    if (deps.mediaDir) {
      containmentRoot = deps.mediaDir;
      framesDir = join(deps.mediaDir, 'video-frames', workspaceId);
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/video-frames/${workspaceId}/${filename}`;
    } else {
      const baseDir = deps.store.workspacesDir || process.cwd();
      containmentRoot = join(baseDir, workspaceId);
      framesDir = join(containmentRoot, '.omnimux', 'media', 'video-frames');
      getMediaUrl = (filename: string) => localFileMediaUrl(join(framesDir, filename));
    }

    const rawFramesDir = framesDir;
    let safeFramesDir: string;
    try {
      safeFramesDir = await resolveSafeProjectPath(rawFramesDir, containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoFrameCaptureError('capture-failed', '片段截图输出目录不安全', 500, {
        code: 'unsafe-dest',
      });
    }

    try {
      await mkdir(safeFramesDir, { recursive: true });
    } catch {
      throw new VideoFrameCaptureError('capture-failed', '片段截图输出目录创建失败', 500, {
        code: 'mkdir-failed',
      });
    }

    const filename = `frame_${input.mode}_${Date.now()}_${randomUUID().slice(0, 8)}.png`;
    let destImagePath: string;
    try {
      destImagePath = await resolveSafeProjectPath(join(rawFramesDir, filename), containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoFrameCaptureError('capture-failed', '片段截图输出路径不安全', 500, {
        code: 'unsafe-dest',
      });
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
        ...(signal ? { signal } : {}),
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
        });
      }
      sizeBytes = info.size;
    } catch (error) {
      if (error instanceof VideoFrameCaptureError) throw error;
      throw new VideoFrameCaptureError('capture-failed', '片段截图未生成有效图片文件，请重试', 502, {
        code: 'missing-output',
      });
    }

    const meta = outcome?.files?.[0]?.meta;
    const width = positiveFinite(meta?.width);
    const height = positiveFinite(meta?.height);
    const timeSecondsRaw = Number(meta?.timeSeconds);
    const timeSeconds = Number.isFinite(timeSecondsRaw) && timeSecondsRaw >= 0
      ? timeSecondsRaw
      : input.timeSeconds;

    if (deps.persistProjectMedia) {
      let persisted;
      try {
        persisted = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: destImagePath,
          mode: 'move',
          bucket: 'artifacts',
          materialType: 'image',
          filename: input.title || filename,
          mimeType: 'image/png',
          lineage: {
            kind: 'video_frame_capture',
            sourceVideoNodeId: input.nodeId,
            mode: input.mode,
            ...(timeSeconds !== undefined ? { timeSeconds } : {}),
          },
          signal,
        });
      } catch (err) {
        await unlink(destImagePath).catch((unlinkErr: unknown) => {
          logger.debug('failed to remove staging frame after persist error', { code: errorCodeOf(unlinkErr) });
        });
        throw err;
      }
      if (persisted) {
        return {
          imagePath: persisted.destAbs,
          mediaUrl: persisted.url,
          previewUrl: persisted.url,
          relativePath: persisted.relativePath,
          relPath: persisted.relPath,
          sha256: persisted.sha256,
          assetId: persisted.assetId,
          mimeType: 'image/png',
          sizeBytes: persisted.sizeBytes,
          ...(width ? { width: Math.round(width) } : {}),
          ...(height ? { height: Math.round(height) } : {}),
          mode: input.mode,
          ...(timeSeconds !== undefined ? { timeSeconds } : {}),
          title: input.title,
        };
      }
    }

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
