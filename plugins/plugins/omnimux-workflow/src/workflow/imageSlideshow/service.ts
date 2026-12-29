import { copyFile, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { ImageCleanRegionError } from '../imageCleanRegion/errors.ts';
import { resolveStrictLocalImagePath } from '../imageCleanRegion/service.ts';
import { resolveStrictAudioSource } from '../media/resolveSafeAudioSource.ts';
import { ImageSlideshowError } from './errors.ts';
import type { ImageSlideshowResult, ParsedImageSlideshowRequest } from './schema.ts';

export interface ImageSlideshowServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveImagePath?: (workspaceId: string, imagePath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ANY_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;
const SAFE_ERROR_CODE_RE = /^[a-z0-9_-]{1,64}$/i;
const logger = createWorkflowLogger('image-slideshow');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 499],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '多图合成视频超时，请减少图片或缩短每图时长后重试',
  canceled: '多图合成视频已取消',
  'invalid-request': '多图合成视频请求参数无效',
  'slideshow-failed': '多图合成视频失败，请重试',
};

export function mapImageSlideshowExecutionError(error: unknown): ImageSlideshowError {
  if (error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError') {
    return new ImageSlideshowError('canceled', FAILURE_MESSAGES.canceled!, 499, { code: 'aborted' });
  }
  const rawCode =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const code = SAFE_ERROR_CODE_RE.test(rawCode) ? rawCode : 'unknown';
  logger.warn('image slideshow upstream failure', { code });
  const mapped = Object.hasOwn(UPSTREAM_CODE_MAP, code) ? UPSTREAM_CODE_MAP[code] : undefined;
  if (mapped) {
    const [routeCode, status] = mapped;
    const message = Object.hasOwn(FAILURE_MESSAGES, routeCode)
      ? FAILURE_MESSAGES[routeCode]!
      : FAILURE_MESSAGES['slideshow-failed']!;
    return new ImageSlideshowError(routeCode, message, status, { code });
  }
  return new ImageSlideshowError('slideshow-failed', FAILURE_MESSAGES['slideshow-failed']!, 502, { code });
}

interface VideoProcessSeam {
  execute?: (args: Record<string, unknown>) => Promise<{
    files?: Array<{ path?: string; kind?: string; meta?: Record<string, unknown> }>;
    result?: Record<string, unknown>;
  }>;
}

async function resolveInputImage(
  deps: ImageSlideshowServiceDeps,
  workspaceId: string,
  rawInput: string,
  index: number,
  signal?: AbortSignal,
): Promise<string> {
  const rawPath = rawInput.trim();
  if (!rawPath || rawPath.includes('\0') || rawPath.startsWith('//') || ANY_SCHEME_RE.test(rawPath)) {
    throw new ImageSlideshowError('path-denied', `第 ${index + 1} 张图片仅支持当前工作区内的本地文件`, 403);
  }
  let resolved: string | null;
  try {
    resolved = deps.resolveImagePath
      ? await deps.resolveImagePath(workspaceId, rawPath)
      : await resolveStrictLocalImagePath(deps, workspaceId, rawPath, signal);
  } catch (error) {
    if (error instanceof ImageCleanRegionError) {
      const status = error.code === 'path-denied' ? 403 : error.status;
      throw new ImageSlideshowError(error.code, `第 ${index + 1} 张图片路径无效：${error.message}`, status);
    }
    throw error;
  }
  if (!resolved) {
    throw new ImageSlideshowError('image-not-found', `未找到第 ${index + 1} 张图片文件`, 404);
  }
  return resolved;
}

async function resolveInputAudio(
  deps: ImageSlideshowServiceDeps,
  workspaceId: string,
  nodeId: string,
  rawInput: string,
  workspace: unknown,
  signal?: AbortSignal,
): Promise<string> {
  const rawPath = rawInput.trim();
  if (!rawPath || rawPath.includes('\0') || rawPath.startsWith('//') || ANY_SCHEME_RE.test(rawPath)) {
    throw new ImageSlideshowError('path-denied', '背景音乐仅支持当前工作区内的本地音频文件', 403);
  }
  const resolved = await resolveStrictAudioSource(deps, workspaceId, nodeId, rawPath, workspace, signal);
  if (!resolved.ok) {
    const status = resolved.code === 'path-denied' ? 403 : resolved.status;
    throw new ImageSlideshowError(resolved.code, resolved.message, status);
  }
  if (resolved.isRemote) {
    throw new ImageSlideshowError('path-denied', '背景音乐仅支持当前工作区内的本地音频文件', 403);
  }
  return resolved.pathOrUrl;
}

async function probeAudioStream(
  seam: Required<VideoProcessSeam>,
  absPath: string,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const probe = await seam.execute({
      capability: 'media_metadata',
      input: { mediaUrl: absPath, mediaKind: 'audio' },
      ...(signal ? { signal } : {}),
    });
    const res = probe?.result ?? {};
    const hasAudioProp = Object.hasOwn(res, 'has_audio');
    const hasCodecProp = Object.hasOwn(res, 'codec_type');
    if ((hasAudioProp && res.has_audio === false) || (hasCodecProp && res.codec_type !== 'audio')) {
      throw new ImageSlideshowError('no-audio-stream', '所选背景音乐文件未包含有效音轨', 422);
    }
  } catch (error) {
    if (error instanceof ImageSlideshowError) throw error;
    throw mapImageSlideshowExecutionError(error);
  }
}

export function createImageSlideshowService(deps: ImageSlideshowServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedImageSlideshowRequest,
    signal?: AbortSignal,
  ): Promise<ImageSlideshowResult> => {
    if (signal?.aborted) {
      throw new ImageSlideshowError('canceled', FAILURE_MESSAGES.canceled!, 499, { code: 'aborted' });
    }
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new ImageSlideshowError('invalid-id', '工作区标识无效', 400);
    }
    const workspace = deps.store.get(workspaceId);

    const mediaDir = deps.mediaDir?.trim() ?? '';
    if (!mediaDir) {
      throw new ImageSlideshowError('service-unavailable', '媒体存储目录未配置，多图合成视频不可用', 503);
    }

    const videoProcess = deps.getSeam?.('videoProcess') as VideoProcessSeam | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new ImageSlideshowError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }
    const seam = videoProcess as Required<VideoProcessSeam>;

    // Validate and resolve ALL inputs before invoking videoProcess.
    const imageAbsPaths: string[] = [];
    for (let i = 0; i < input.images.length; i += 1) {
      if (signal?.aborted) {
        throw new ImageSlideshowError('canceled', FAILURE_MESSAGES.canceled!, 499, { code: 'aborted' });
      }
      imageAbsPaths.push(await resolveInputImage(deps, workspaceId, input.images[i]!.imagePath, i, signal));
    }

    let audioAbs: string | undefined;
    if (input.audio) {
      audioAbs = await resolveInputAudio(deps, workspaceId, input.audio.nodeId, input.audio.audioPath, workspace, signal);
    }

    if (audioAbs) {
      await probeAudioStream(seam, audioAbs, signal);
    }

    const tmpBase = join(mediaDir, '.tmp');
    await mkdir(tmpBase, { recursive: true });
    const tempDir = await mkdtemp(join(tmpBase, 'omnimux-slideshow-'));
    const filename = `slideshow_${Date.now()}_${randomUUID().slice(0, 8)}.mp4`;
    const destPath = join(tempDir, 'slideshow.mp4');

    try {
      const capabilityInput: Record<string, unknown> = {
        imageUrls: imageAbsPaths,
        durationPerImage: input.durationPerImage,
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        transitionType: input.transitionType,
        frameRate: input.frameRate,
        ...(audioAbs ? { audioUrl: audioAbs, audioVolume: input.audioVolume } : {}),
      };

      const procRes = await seam.execute({
        capability: 'slideshow_export',
        input: capabilityInput,
        dest: destPath,
        ...(signal ? { signal } : {}),
      });

      let sizeBytes = 0;
      try {
        const info = await lstat(destPath);
        if (info.isSymbolicLink() || !info.isFile() || info.size <= 0) {
          throw new Error('empty output file');
        }
        sizeBytes = info.size;
      } catch {
        throw new ImageSlideshowError('slideshow-failed', '多图合成视频未生成有效文件，请重试', 502, {
          code: 'missing-output',
        });
      }

      const r = procRes?.result ?? {};
      const fileMeta = procRes?.files?.[0]?.meta ?? {};
      let durationSeconds = input.estimatedDurationSeconds;
      let width = Number.isFinite(Number(fileMeta.width)) && Number(fileMeta.width) > 0
        ? Math.round(Number(fileMeta.width))
        : undefined;
      let height = Number.isFinite(Number(fileMeta.height)) && Number(fileMeta.height) > 0
        ? Math.round(Number(fileMeta.height))
        : undefined;
      let fps: number | undefined = input.frameRate;
      let hasAudio = Boolean(audioAbs);

      try {
        const outProbe = await seam.execute({
          capability: 'media_metadata',
          input: { mediaUrl: destPath, mediaKind: 'auto' },
          ...(signal ? { signal } : {}),
        });
        const out = outProbe?.result ?? {};
        const outDur = Number(out.duration);
        if (Number.isFinite(outDur) && outDur > 0) durationSeconds = Number(outDur.toFixed(3));
        if (Number.isFinite(Number(out.width)) && Number(out.width) > 0) width = Math.round(Number(out.width));
        if (Number.isFinite(Number(out.height)) && Number(out.height) > 0) height = Math.round(Number(out.height));
        if (Number.isFinite(Number(out.fps)) && Number(out.fps) > 0) fps = Number(out.fps);
        if (typeof out.has_audio === 'boolean') hasAudio = out.has_audio;
      } catch (probeErr) {
        logger.warn('image slideshow output metadata probe failed', {
          code: probeErr instanceof Error ? probeErr.name : 'unknown',
        });
      }

      const degraded = Array.isArray(r.degraded)
        ? r.degraded.filter((item): item is string => typeof item === 'string' && item.length > 0)
        : [];
      const sourceImageNodeIds = input.images.map((item) => item.nodeId);

      const commonMeta = {
        mimeType: 'video/mp4',
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        ...(fps ? { fps } : {}),
        durationSeconds,
        hasAudio,
        imageCount: input.images.length,
        transitionType: input.transitionType,
        resolution: input.resolution,
        aspectRatio: input.aspectRatio,
        ...(degraded.length > 0 ? { degraded } : {}),
        ...(input.title ? { title: input.title } : {}),
      };

      if (deps.persistProjectMedia) {
        const persisted = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: destPath,
          mode: 'copy',
          bucket: 'artifacts',
          subdir: 'image-slideshow',
          materialType: 'video',
          filename,
          mimeType: 'video/mp4',
          ...(signal ? { signal } : {}),
          lineage: {
            kind: 'image_slideshow',
            sourceImageNodeIds,
            ...(input.audio ? { sourceAudioNodeId: input.audio.nodeId } : {}),
            transitionType: input.transitionType,
            resolution: input.resolution,
            aspectRatio: input.aspectRatio,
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
            ...commonMeta,
          };
        }
      }

      const fallbackDir = join(mediaDir, 'image-slideshow', workspaceId);
      let safeFallbackDir: string;
      let finalPath: string;
      try {
        safeFallbackDir = await resolveSafeProjectPath(fallbackDir, mediaDir, signal, { rejectSymlinks: true });
        finalPath = await resolveSafeProjectPath(join(fallbackDir, filename), mediaDir, signal, { rejectSymlinks: true });
      } catch {
        throw new ImageSlideshowError('slideshow-failed', '合成视频输出目录不安全', 500, { code: 'unsafe-dest' });
      }
      await mkdir(safeFallbackDir, { recursive: true });
      await copyFile(destPath, finalPath);
      const mediaUrl = `/omnimux-workflow/media/image-slideshow/${workspaceId}/${filename}`;
      return {
        videoPath: finalPath,
        mediaUrl,
        previewUrl: mediaUrl,
        sizeBytes,
        ...commonMeta,
      };
    } catch (error) {
      if (error instanceof ImageSlideshowError) throw error;
      throw mapImageSlideshowExecutionError(error);
    } finally {
      await rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch((cleanupErr) => {
        logger.debug('failed to clean slideshow temp dir', {
          code: cleanupErr instanceof Error ? cleanupErr.name : 'unknown',
        });
      });
    }
  };
}
