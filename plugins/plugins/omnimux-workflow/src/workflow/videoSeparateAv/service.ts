import { copyFile, lstat, mkdir, rename, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import { resolveSafeVideoSource } from '../media/resolveSafeVideoSource.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoSeparateAvError } from './errors.ts';
import type {
  ParsedVideoSeparateAvRequest,
  SeparatedMediaAsset,
  VideoSeparateAvResult,
} from './schema.ts';

export interface VideoSeparateAvServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const logger = createWorkflowLogger('video-separate-av');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'audio-stems-deps-missing': ['stems-deps-missing', 503],
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'stems-deps-missing': '人声/伴奏分离依赖未安装，请安装 numpy 与 onnxruntime，或配置 Python/uv 环境后重试',
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '音视频分离处理超时，请重试',
  canceled: '音视频分离处理已取消',
  'invalid-request': '音视频分离请求参数无效',
  'separate-failed': '音视频分离失败，请重试',
};

export function mapVideoSeparateAvExecutionError(error: unknown): VideoSeparateAvError {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const mapped = UPSTREAM_CODE_MAP[code];
  if (mapped) {
    const [routeCode, status] = mapped;
    return new VideoSeparateAvError(routeCode, FAILURE_MESSAGES[routeCode] ?? '音视频分离失败，请重试', status, { code });
  }
  return new VideoSeparateAvError('separate-failed', FAILURE_MESSAGES['separate-failed']!, 502, { code: code || 'unknown' });
}

async function safeUnlink(filePath: string, reason: string): Promise<void> {
  await unlink(filePath).catch((err) => {
    logger.debug(`failed to remove ${reason}`, {
      code: err instanceof Error ? err.name : 'unknown',
    });
  });
}

async function ensureRegularNonEmptyFile(filePath: string, label: string): Promise<number> {
  try {
    const info = await lstat(filePath);
    if (!info.isFile() || info.size <= 0) {
      await safeUnlink(filePath, `invalid ${label}`);
      throw new Error('empty output file');
    }
    return info.size;
  } catch {
    throw new VideoSeparateAvError('separate-failed', `音视频分离未生成有效的${label}文件，请重试`, 502, {
      code: 'missing-output',
    });
  }
}

async function moveFileAcrossOrSameFs(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
      await copyFile(src, dest);
      await safeUnlink(src, 'cross-device stem staging file');
      return;
    }
    throw err;
  }
}

interface PersistSpec {
  workspaceId: string;
  filePath: string;
  filename: string;
  materialType: 'video' | 'audio';
  mimeType: string;
  sizeBytes: number;
  duration?: number;
  format?: string;
  lineageKind: 'video_separate_video' | 'video_separate_audio';
  sourceNodeId: string;
  getMediaUrl: (filename: string) => string;
  isManagedMediaDir: boolean;
  signal?: AbortSignal;
}

async function finalizeOutputAsset(
  deps: VideoSeparateAvServiceDeps,
  spec: PersistSpec,
): Promise<SeparatedMediaAsset> {
  if (deps.persistProjectMedia) {
    const persisted = await deps.persistProjectMedia({
      workspaceId: spec.workspaceId,
      sourcePath: spec.filePath,
      mode: 'move',
      bucket: 'artifacts',
      materialType: spec.materialType,
      filename: spec.filename,
      mimeType: spec.mimeType,
      ...(spec.duration !== undefined ? { durationSec: spec.duration } : {}),
      ...(spec.signal ? { signal: spec.signal } : {}),
      lineage: {
        kind: spec.lineageKind,
        sourceVideoNodeId: spec.sourceNodeId,
      },
    });
    if (persisted) {
      return {
        path: persisted.destAbs,
        mediaUrl: persisted.url,
        previewUrl: persisted.url,
        relativePath: persisted.relativePath,
        relPath: persisted.relPath,
        sha256: persisted.sha256,
        assetId: persisted.assetId,
        mimeType: spec.mimeType,
        sizeBytes: persisted.sizeBytes ?? spec.sizeBytes,
        ...(spec.duration !== undefined ? { duration: spec.duration } : {}),
        ...(spec.format ? { format: spec.format } : {}),
      };
    }
  }
  const mediaUrl = spec.getMediaUrl(spec.filename);
  return {
    path: spec.filePath,
    mediaUrl,
    previewUrl: spec.isManagedMediaDir ? mediaUrl : localFileMediaUrl(spec.filePath),
    mimeType: spec.mimeType,
    sizeBytes: spec.sizeBytes,
    ...(spec.duration !== undefined ? { duration: spec.duration } : {}),
    ...(spec.format ? { format: spec.format } : {}),
  };
}

export function createVideoSeparateAvService(deps: VideoSeparateAvServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoSeparateAvRequest,
    signal?: AbortSignal,
  ): Promise<VideoSeparateAvResult> => {
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoSeparateAvError('invalid-id', '工作区标识无效', 400);
    }
    deps.store.get(workspaceId);

    const absVideoPath = deps.resolveVideoPath
      ? await deps.resolveVideoPath(workspaceId, input.videoPath)
      : await resolveSafeVideoSource(deps, workspaceId, input.videoPath, signal);

    if (!absVideoPath) {
      throw new VideoSeparateAvError('video-not-found', '未找到指定视频文件', 404);
    }

    let containmentRoot: string;
    let sepDir: string;
    let getMediaUrl: (filename: string) => string;
    let isManagedMediaDir = false;
    if (deps.mediaDir) {
      containmentRoot = deps.mediaDir;
      sepDir = join(deps.mediaDir, 'video-separate', workspaceId);
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/video-separate/${workspaceId}/${filename}`;
      isManagedMediaDir = true;
    } else {
      const baseDir = deps.store.workspacesDir || process.cwd();
      containmentRoot = join(baseDir, workspaceId);
      sepDir = join(containmentRoot, '.omnimux', 'media', 'video-separate');
      getMediaUrl = (filename: string) => localFileMediaUrl(join(sepDir, filename));
    }

    const videoProcess = deps.getSeam?.('videoProcess') as
      | {
          execute?: (args: Record<string, unknown>) => Promise<{
            files?: Array<{ path?: string; meta?: Record<string, unknown> }>;
            result?: { no_audio_stream?: boolean; duration?: number; durationSeconds?: number };
          }>;
        }
      | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new VideoSeparateAvError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }

    let safeSepDir: string;
    try {
      safeSepDir = await resolveSafeProjectPath(sepDir, containmentRoot, signal, { rejectSymlinks: true });
    } catch {
      throw new VideoSeparateAvError('separate-failed', '音视频分离输出目录不安全', 500, { code: 'unsafe-dest' });
    }

    try {
      await mkdir(safeSepDir, { recursive: true });
    } catch (error) {
      logger.error('failed to create separate-av output directory', {
        code: error instanceof Error ? error.name : 'unknown',
      });
      throw new VideoSeparateAvError('separate-failed', '音视频分离输出目录创建失败', 500, { code: 'mkdir-failed' });
    }

    const resolveSafeDest = async (filename: string): Promise<string> => {
      try {
        return await resolveSafeProjectPath(join(sepDir, filename), containmentRoot, signal, { rejectSymlinks: true });
      } catch {
        throw new VideoSeparateAvError('separate-failed', '音视频分离输出路径不安全', 500, { code: 'unsafe-dest' });
      }
    };

    const stamp = `${Date.now()}_${randomUUID().slice(0, 8)}`;

    if (input.mode === 'av') {
      const wantAudio = input.only !== 'video';
      const wantVideo = input.only !== 'audio';
      const audioExt = input.outputFormat;
      const audioFilename = `sep_audio_${stamp}.${audioExt}`;
      const videoFilename = `sep_video_${stamp}.mp4`;
      const audioDest = wantAudio ? await resolveSafeDest(audioFilename) : '';
      const videoDest = wantVideo ? await resolveSafeDest(videoFilename) : '';
      let audioDuration = input.durationSeconds;
      let audioSize = 0;
      let videoSize = 0;

      let audioPersisted = false;
      let videoPersisted = false;
      let audioAsset: SeparatedMediaAsset | undefined;
      let videoAsset: SeparatedMediaAsset | undefined;

      const cleanupUnpersisted = async () => {
        if (audioDest && !audioPersisted) await safeUnlink(audioDest, 'staging separated audio');
        if (videoDest && !videoPersisted) await safeUnlink(videoDest, 'staging separated video');
      };

      try {
        // Probe & extract audio FIRST so silent clips fail fast before copying video streams.
        if (wantAudio) {
          let extractRes;
          try {
            extractRes = await videoProcess.execute({
              capability: 'audio_extract',
              input: { videoUrl: absVideoPath, outputFormat: audioExt },
              dest: audioDest,
              ...(signal ? { signal } : {}),
            });
          } catch (error) {
            throw mapVideoSeparateAvExecutionError(error);
          }
          if (extractRes?.result?.no_audio_stream === true) {
            throw new VideoSeparateAvError('no-audio-stream', '该视频未检测到音轨，无法分离', 422);
          }
          if (typeof extractRes?.result?.duration === 'number' && Number.isFinite(extractRes.result.duration)) {
            audioDuration = extractRes.result.duration;
          }
          audioSize = await ensureRegularNonEmptyFile(audioDest, '音频');
        }

        if (wantVideo) {
          try {
            await videoProcess.execute({
              capability: 'video_trim',
              input: { videoUrl: absVideoPath, keepAudio: false },
              dest: videoDest,
              ...(signal ? { signal } : {}),
            });
          } catch (error) {
            throw mapVideoSeparateAvExecutionError(error);
          }
          videoSize = await ensureRegularNonEmptyFile(videoDest, '视频');
        }

        // Persist the larger video file first so a failure on video never strands an already-registered audio asset.
        if (wantVideo) {
          videoAsset = await finalizeOutputAsset(deps, {
            workspaceId,
            filePath: videoDest,
            filename: videoFilename,
            materialType: 'video',
            mimeType: 'video/mp4',
            sizeBytes: videoSize,
            duration: input.durationSeconds ?? audioDuration,
            format: 'mp4',
            lineageKind: 'video_separate_video',
            sourceNodeId: input.nodeId,
            getMediaUrl,
            isManagedMediaDir,
            signal,
          });
          videoPersisted = Boolean(videoAsset.relativePath || videoAsset.relPath);
        }
        if (wantAudio) {
          audioAsset = await finalizeOutputAsset(deps, {
            workspaceId,
            filePath: audioDest,
            filename: audioFilename,
            materialType: 'audio',
            mimeType: audioExt === 'm4a' ? 'audio/mp4' : 'audio/mpeg',
            sizeBytes: audioSize,
            duration: audioDuration,
            format: audioExt,
            lineageKind: 'video_separate_audio',
            sourceNodeId: input.nodeId,
            getMediaUrl,
            isManagedMediaDir,
            signal,
          });
          audioPersisted = Boolean(audioAsset.relativePath || audioAsset.relPath);
        }

        return {
          mode: 'av',
          ...(videoAsset ? { video: videoAsset } : {}),
          ...(audioAsset ? { audio: audioAsset } : {}),
          title: input.title,
        };
      } catch (err) {
        if (videoPersisted && videoAsset?.assetId) {
          logger.error('separated video remained registered after audio persistence failed', {
            code: 'orphaned-video-asset',
            assetId: videoAsset.assetId,
          });
        }
        if (audioPersisted && audioAsset?.assetId) {
          logger.error('separated audio remained registered after persistence failed', {
            code: 'orphaned-audio-asset',
            assetId: audioAsset.assetId,
          });
        }
        await cleanupUnpersisted();
        throw err;
      }
    }

    // `vocals` | `music`: isolate stems into a dedicated staging directory and always delete unused stems.
    const stemDirName = `stems_${stamp}`;
    const safeStemsDir = await resolveSafeDest(stemDirName);
    const outFilename = `sep_${input.mode}_${stamp}.wav`;
    const destAudioPath = await resolveSafeDest(outFilename);
    let stemDuration = input.durationSeconds;

    let destPersisted = false;
    try {
      try {
        await mkdir(safeStemsDir, { recursive: true });
        let stemRes;
        try {
          stemRes = await videoProcess.execute({
            capability: 'audio_stems',
            input: { videoUrl: absVideoPath },
            dest: safeStemsDir,
            ...(signal ? { signal } : {}),
          });
        } catch (error) {
          throw mapVideoSeparateAvExecutionError(error);
        }

        if (stemRes?.result?.no_audio_stream === true) {
          throw new VideoSeparateAvError('no-audio-stream', '该视频未检测到音轨，无法提取分轨', 422);
        }
        if (typeof stemRes?.result?.durationSeconds === 'number' && Number.isFinite(stemRes.result.durationSeconds)) {
          stemDuration = stemRes.result.durationSeconds;
        }

        const stemFilename = input.mode === 'vocals' ? 'vocals.wav' : 'music.wav';
        let pickedStemPath: string;
        try {
          pickedStemPath = await resolveSafeProjectPath(
            join(safeStemsDir, stemFilename),
            safeStemsDir,
            signal,
            { rejectSymlinks: true },
          );
        } catch {
          throw new VideoSeparateAvError('separate-failed', '分轨输出路径不安全', 500, { code: 'unsafe-dest' });
        }
        await ensureRegularNonEmptyFile(pickedStemPath, '分轨音频');
        await moveFileAcrossOrSameFs(pickedStemPath, destAudioPath);
      } finally {
        await rm(safeStemsDir, { recursive: true, force: true }).catch((rmErr) => {
          logger.debug('failed to remove stem staging directory', {
            code: rmErr instanceof Error ? rmErr.name : 'unknown',
          });
        });
      }

      const sizeBytes = await ensureRegularNonEmptyFile(destAudioPath, '分轨音频');
      const audioAsset = await finalizeOutputAsset(deps, {
        workspaceId,
        filePath: destAudioPath,
        filename: outFilename,
        materialType: 'audio',
        mimeType: 'audio/wav',
        sizeBytes,
        duration: stemDuration,
        format: 'wav',
        lineageKind: 'video_separate_audio',
        sourceNodeId: input.nodeId,
        getMediaUrl,
        isManagedMediaDir,
        signal,
      });
      destPersisted = Boolean(audioAsset.relativePath || audioAsset.relPath);
      return {
        mode: input.mode,
        audio: audioAsset,
        title: input.title,
      };
    } catch (err) {
      if (!destPersisted) {
        await safeUnlink(destAudioPath, 'staging stem output');
      }
      throw err;
    }
  };
}
