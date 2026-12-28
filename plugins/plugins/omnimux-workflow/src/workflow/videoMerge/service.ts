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
import { validateVideoMergeRequestDraft } from '../../shared/videoTools/videoMergeContract.ts';
import { VideoRetimeError } from '../videoRetime/errors.ts';
import { resolveStrictLocalVideoPath } from '../videoRetime/service.ts';
import { VideoMergeError } from './errors.ts';
import type { ParsedVideoMergeRequest, VideoMergeResult } from './schema.ts';

export interface VideoMergeServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ANY_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;
const logger = createWorkflowLogger('video-merge');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'video-incompatible-streams': ['incompatible-streams', 422],
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'incompatible-streams': '所选视频的分辨率、编码或音轨规格不一致，请切换为「自动兼容」模式后再拼接',
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '视频拼接处理超时，请减少片段或缩短时长后重试',
  canceled: '视频拼接处理已取消',
  'invalid-request': '视频拼接请求参数无效',
  'merge-failed': '视频拼接处理失败，请重试',
};

const SAFE_ERROR_CODE_RE = /^[a-z0-9_-]{1,64}$/i;

export function mapVideoMergeExecutionError(error: unknown): VideoMergeError {
  const rawCode =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const code = SAFE_ERROR_CODE_RE.test(rawCode) ? rawCode : 'unknown';
  logger.warn('video merge upstream failure', { code });
  const mapped = Object.hasOwn(UPSTREAM_CODE_MAP, code) ? UPSTREAM_CODE_MAP[code] : undefined;
  if (mapped) {
    const [routeCode, status] = mapped;
    const baseMessage = Object.hasOwn(FAILURE_MESSAGES, routeCode)
      ? FAILURE_MESSAGES[routeCode]!
      : FAILURE_MESSAGES['merge-failed']!;
    return new VideoMergeError(routeCode, baseMessage, status, { code });
  }
  return new VideoMergeError('merge-failed', FAILURE_MESSAGES['merge-failed']!, 502, {
    code,
  });
}

interface VideoProcessSeam {
  execute?: (args: Record<string, unknown>) => Promise<{
    files?: Array<{ path?: string; kind?: string; meta?: Record<string, unknown> }>;
    result?: Record<string, unknown>;
  }>;
}

export function createVideoMergeService(deps: VideoMergeServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoMergeRequest,
    signal?: AbortSignal,
  ): Promise<VideoMergeResult> => {
    signal?.throwIfAborted();
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoMergeError('invalid-id', '工作区标识无效', 400);
    }
    deps.store.get(workspaceId);

    const videoProcess = deps.getSeam?.('videoProcess') as VideoProcessSeam | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new VideoMergeError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }

    const absPaths: string[] = [];
    for (let i = 0; i < input.clips.length; i += 1) {
      signal?.throwIfAborted();
      const rawPath = input.clips[i]!.videoPath.trim();
      if (!rawPath || rawPath.includes('\0') || rawPath.startsWith('//') || ANY_SCHEME_RE.test(rawPath)) {
        throw new VideoMergeError(
          'path-denied',
          `第 ${i + 1} 段视频仅支持当前工作区内的本地视频文件`,
          400,
        );
      }
      let resolved: string | null;
      try {
        resolved = deps.resolveVideoPath
          ? await deps.resolveVideoPath(workspaceId, rawPath)
          : await resolveStrictLocalVideoPath(deps, workspaceId, rawPath, signal);
      } catch (error) {
        if (error instanceof VideoRetimeError) {
          throw new VideoMergeError(
            error.code,
            `第 ${i + 1} 段视频路径无效：${error.message}`,
            error.status,
          );
        }
        throw error;
      }
      if (!resolved) {
        throw new VideoMergeError('video-not-found', `未找到第 ${i + 1} 段视频文件`, 404);
      }
      absPaths.push(resolved);
    }

    let totalSourceDuration = 0;
    for (let i = 0; i < absPaths.length; i += 1) {
      signal?.throwIfAborted();
      try {
        const probe = await videoProcess.execute({
          capability: 'media_metadata',
          input: { mediaUrl: absPaths[i]!, mediaKind: 'video' },
          ...(signal ? { signal } : {}),
        });
        const dur = Number(probe?.result?.duration ?? probe?.result?.durationSeconds);
        if (!Number.isFinite(dur) || dur <= 0) {
          throw new VideoMergeError(
            'invalid-request',
            `无法读取第 ${i + 1} 段视频有效时长，请确认文件未损坏`,
            400,
          );
        }
        totalSourceDuration += dur;
      } catch (error) {
        if (error instanceof VideoMergeError) throw error;
        throw mapVideoMergeExecutionError(error);
      }
    }

    const checked = validateVideoMergeRequestDraft(
      input.clips.length,
      { mode: input.mode, keepAudio: input.keepAudio },
      totalSourceDuration,
    );
    if (!checked.ok) {
      throw new VideoMergeError('invalid-request', checked.message, 400);
    }

    const tempDir = await mkdtemp(join(tmpdir(), 'omnimux-merge-'));
    const filename = `merge_${Date.now()}_${randomUUID().slice(0, 8)}.mp4`;
    const destPath = join(tempDir, filename);

    try {
      const procRes = await videoProcess.execute({
        capability: 'video_merge',
        input: {
          videoUrls: absPaths,
          keepAudio: checked.draft.keepAudio,
          mode: checked.draft.mode,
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
        throw new VideoMergeError('merge-failed', '视频拼接未生成有效文件，请重试', 502, {
          code: 'missing-output',
        });
      }

      const r = procRes?.result ?? {};
      let durationSeconds = Number.isFinite(Number(r.durationSeconds)) && Number(r.durationSeconds) > 0
        ? Number(r.durationSeconds)
        : Number(totalSourceDuration.toFixed(3));
      let width = Number.isFinite(Number(r.width)) && Number(r.width) > 0 ? Math.round(Number(r.width)) : undefined;
      let height = Number.isFinite(Number(r.height)) && Number(r.height) > 0 ? Math.round(Number(r.height)) : undefined;
      let fps = Number.isFinite(Number(r.fps)) && Number(r.fps) > 0 ? Number(r.fps) : undefined;
      let hasAudio = typeof r.hasAudio === 'boolean' ? r.hasAudio : checked.draft.keepAudio;

      // Authoritative probe on the final file so copy-mode outputs always report real specs.
      try {
        const outProbe = await videoProcess.execute({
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
        logger.warn('video merge output metadata probe failed', {
          code: probeErr instanceof Error ? probeErr.name : 'unknown',
        });
      }

      const appliedMode: 'copy' | 'reencode' = r.appliedMode === 'reencode' ? 'reencode' : 'copy';
      const normalized = r.normalized === true;

      if (deps.persistProjectMedia) {
        const persisted = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: destPath,
          mode: 'copy',
          bucket: 'artifacts',
          subdir: 'video-merge',
          materialType: 'video',
          filename,
          mimeType: 'video/mp4',
          ...(signal ? { signal } : {}),
          lineage: {
            kind: 'video_merge',
            sourceVideoNodeIds: input.clips.map((c) => c.nodeId),
            mode: checked.draft.mode,
            keepAudio: checked.draft.keepAudio,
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
            appliedMode,
            normalized,
            clipCount: input.clips.length,
            keepAudio: checked.draft.keepAudio,
            hasAudio,
            ...(input.title ? { title: input.title } : {}),
          };
        }
      }

      const containmentRoot = deps.mediaDir
        ? deps.mediaDir
        : join(deps.store.workspacesDir || process.cwd(), workspaceId);
      const fallbackDir = deps.mediaDir
        ? join(deps.mediaDir, 'video-merge', workspaceId)
        : join(containmentRoot, '.omnimux', 'media', 'video-merge');
      let safeFallbackDir: string;
      let finalPath: string;
      try {
        safeFallbackDir = await resolveSafeProjectPath(fallbackDir, containmentRoot, signal, { rejectSymlinks: true });
        finalPath = await resolveSafeProjectPath(join(fallbackDir, filename), containmentRoot, signal, { rejectSymlinks: true });
      } catch {
        throw new VideoMergeError('merge-failed', '拼接视频输出目录不安全', 500, { code: 'unsafe-dest' });
      }
      await mkdir(safeFallbackDir, { recursive: true });
      await copyFile(destPath, finalPath);
      const mediaUrl = deps.mediaDir
        ? `/omnimux-workflow/media/video-merge/${workspaceId}/${filename}`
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
        appliedMode,
        normalized,
        clipCount: input.clips.length,
        keepAudio: checked.draft.keepAudio,
        hasAudio,
        ...(input.title ? { title: input.title } : {}),
      };
    } catch (error) {
      if (error instanceof VideoMergeError) throw error;
      throw mapVideoMergeExecutionError(error);
    } finally {
      await rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch((cleanupErr) => {
        logger.debug('failed to clean merge temp dir', {
          code: cleanupErr instanceof Error ? cleanupErr.name : 'unknown',
        });
      });
    }
  };
}
