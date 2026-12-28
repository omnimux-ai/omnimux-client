import { lstat, mkdir, readdir, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { DEFAULT_SPEECH_TO_TEXT_MODEL, type SpeechToTextSeam } from '../../shared/speechToText.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import { resolveSafeVideoSource } from '../media/resolveSafeVideoSource.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import {
  DUBBING_MAX_DURATION_SECONDS,
  DUBBING_MIN_DURATION_SECONDS,
} from '../../shared/videoTools/videoDubbingContract.ts';
import { VideoDubbingError } from './errors.ts';
import {
  isValidStemToken,
  type ParsedVideoDubPrepareRequest,
  type ParsedVideoDubRenderRequest,
  type VideoDubPrepareResult,
  type VideoDubRenderResult,
} from './schema.ts';
import { buildDubTranslationMessages, parseDubTranslationResponse } from './translate.ts';

export interface VideoDubbingServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

interface VideoProcessSeam {
  execute(req: { capability: string; input: Record<string, unknown>; dest: string; signal?: AbortSignal }): Promise<{
    files?: Array<{ path?: string; kind?: string; meta?: Record<string, unknown> }>;
    result?: Record<string, unknown>;
  }>;
}

interface TextCompleteSeam {
  execute(req: { system?: string; prompt: string; signal?: AbortSignal }): Promise<{ text?: string }>;
}

interface AudioGenerateSeam {
  execute(req: Record<string, unknown>): Promise<{ mode?: string; url?: string; taskId?: string }>;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const STAGING_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_CLONE_SAMPLE_SECONDS = 15;
const logger = createWorkflowLogger('video-dubbing');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'audio-stems-deps-missing': ['stems-deps-missing', 503],
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
  'needs-provider': ['needs-provider', 503],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'stems-deps-missing': '人声与伴奏分离依赖未安装，请安装 numpy 与 onnxruntime，或取消勾选保留背景音乐后重试',
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '多语种配音处理超时，请重试',
  canceled: '多语种配音处理已取消',
  'invalid-request': '多语种配音请求参数无效',
  'needs-provider': '所需云端语音或文本服务不可用，请检查中枢配置',
  'dub-failed': '多语种配音处理失败，请重试',
};

export function mapVideoDubbingUpstreamError(error: unknown): VideoDubbingError {
  if (error instanceof VideoDubbingError) return error;
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  logger.warn('video dubbing upstream failure', { code: code || 'unknown' });
  const mapped = UPSTREAM_CODE_MAP[code];
  if (mapped) {
    const [routeCode, status] = mapped;
    return new VideoDubbingError(routeCode, FAILURE_MESSAGES[routeCode] ?? FAILURE_MESSAGES['dub-failed']!, status, { code });
  }
  return new VideoDubbingError('dub-failed', FAILURE_MESSAGES['dub-failed']!, 502, { code: code || 'unknown' });
}

function getStagingBaseRoot(deps: VideoDubbingServiceDeps): string {
  if (deps.mediaDir) return deps.mediaDir;
  return join(tmpdir(), 'omnimux-dub-stems');
}

function getStagingRoot(deps: VideoDubbingServiceDeps, workspaceId: string): string {
  return join(getStagingBaseRoot(deps), ...(deps.mediaDir ? ['dub-stems', workspaceId] : [workspaceId]));
}

async function safeUnlink(filePath: string): Promise<void> {
  await unlink(filePath).catch((err) => {
    logger.debug('failed to remove temp file', { code: err instanceof Error ? err.name : 'unknown' });
  });
}

async function safeRmDir(dirPath: string): Promise<void> {
  await rm(dirPath, { recursive: true, force: true }).catch((err) => {
    logger.debug('failed to remove staging dir', { code: err instanceof Error ? err.name : 'unknown' });
  });
}

async function pruneExpiredStaging(root: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return;
  }
  const now = Date.now();
  await Promise.all(entries.map(async (entry) => {
    if (!isValidStemToken(entry)) return;
    const candidate = join(root, entry);
    try {
      const info = await lstat(candidate);
      if (!info.isSymbolicLink() && info.isDirectory() && now - info.mtimeMs > STAGING_TTL_MS) {
        await safeRmDir(candidate);
      }
    } catch {
      return;
    }
  }));
}

function requireSeam<T extends object>(deps: VideoDubbingServiceDeps, name: string, method: keyof T, message: string): T {
  const seam = deps.getSeam?.(name);
  if (!seam || typeof seam !== 'object' || typeof (seam as Record<string, unknown>)[method as string] !== 'function') {
    throw new VideoDubbingError('needs-provider', message, 503, { code: `${name}-missing` });
  }
  return seam as T;
}

async function ensureNonEmptyRegularFile(filePath: string, errorCode: string, message: string): Promise<number> {
  try {
    const info = await lstat(filePath);
    if (!info.isFile() || info.size <= 0) {
      throw new Error('invalid file');
    }
    return info.size;
  } catch {
    throw new VideoDubbingError(errorCode, message, 502, { code: 'missing-output' });
  }
}

async function resolveVideoOrThrow(
  deps: VideoDubbingServiceDeps,
  workspaceId: string,
  videoPath: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!WORKSPACE_ID_RE.test(workspaceId)) {
    throw new VideoDubbingError('invalid-id', '工作区标识无效', 400);
  }
  deps.store.get(workspaceId);
  const absVideoPath = deps.resolveVideoPath
    ? await deps.resolveVideoPath(workspaceId, videoPath)
    : await resolveSafeVideoSource(deps, workspaceId, videoPath, signal);
  if (!absVideoPath) {
    throw new VideoDubbingError('video-not-found', '未找到指定视频文件', 404);
  }
  return absVideoPath;
}

async function extractStemsOrAudio(
  videoProcess: VideoProcessSeam,
  absVideoPath: string,
  outDir: string,
  preserveBgm: boolean,
  signal?: AbortSignal,
): Promise<{ vocalsPath: string; bgmPath?: string }> {
  await mkdir(outDir, { recursive: true });
  if (preserveBgm) {
    const res = await videoProcess.execute({
      capability: 'audio_stems',
      input: { mediaUrl: absVideoPath },
      dest: outDir,
      signal,
    });
    if (res?.result?.no_audio_stream === true) {
      throw new VideoDubbingError('no-audio-stream', '源视频不含音轨，无法执行配音翻配', 422, { code: 'no-audio-stream' });
    }
    const vocalsPath = typeof res?.result?.vocalsPath === 'string' && res.result.vocalsPath
      ? res.result.vocalsPath
      : join(outDir, 'vocals.wav');
    const musicPath = typeof res?.result?.musicPath === 'string' && res.result.musicPath
      ? res.result.musicPath
      : join(outDir, 'music.wav');
    await ensureNonEmptyRegularFile(vocalsPath, 'dub-failed', '人声分离未生成有效人声轨');
    await ensureNonEmptyRegularFile(musicPath, 'dub-failed', '人声分离未生成有效伴奏轨');
    return { vocalsPath, bgmPath: musicPath };
  }

  const audioPath = join(outDir, 'speech.mp3');
  const res = await videoProcess.execute({
    capability: 'audio_extract',
    input: { videoUrl: absVideoPath, outputFormat: 'mp3' },
    dest: audioPath,
    signal,
  });
  if (res?.result?.no_audio_stream === true) {
    throw new VideoDubbingError('no-audio-stream', '源视频不含音轨，无法执行配音翻配', 422, { code: 'no-audio-stream' });
  }
  await ensureNonEmptyRegularFile(audioPath, 'dub-failed', '提取源视频音轨失败');
  return { vocalsPath: audioPath };
}

function readDurationFromMeta(res: { result?: Record<string, unknown> } | undefined): number {
  const result = res?.result ?? {};
  const direct = Number(result.duration ?? result.durationSeconds ?? (result.format as { duration?: unknown } | undefined)?.duration);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const streams = Array.isArray(result.streams) ? result.streams : [];
  for (const s of streams) {
    const d = Number((s as { duration?: unknown })?.duration);
    if (Number.isFinite(d) && d > 0) return d;
  }
  return 0;
}

export function createVideoDubPrepareService(deps: VideoDubbingServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoDubPrepareRequest,
    signal?: AbortSignal,
  ): Promise<VideoDubPrepareResult> => {
    const absVideoPath = await resolveVideoOrThrow(deps, workspaceId, input.videoPath, signal);
    const videoProcess = requireSeam<VideoProcessSeam>(deps, 'videoProcess', 'execute', '视频处理服务未就绪，请检查 omnimux-video 插件');
    const speechToText = requireSeam<SpeechToTextSeam>(deps, 'speechToText', 'execute', '语音转写服务未注入，请启用中枢 speechToText 服务');
    const textComplete = requireSeam<TextCompleteSeam>(deps, 'textComplete', 'execute', '文本翻译服务未注入，请启用中枢 textComplete 服务');

    let durationSeconds = 0;
    try {
      const meta = await videoProcess.execute({
        capability: 'media_metadata',
        input: { mediaUrl: absVideoPath },
        dest: '',
        signal,
      });
      durationSeconds = readDurationFromMeta(meta);
    } catch (error) {
      throw mapVideoDubbingUpstreamError(error);
    }
    if (durationSeconds < DUBBING_MIN_DURATION_SECONDS || durationSeconds > DUBBING_MAX_DURATION_SECONDS) {
      throw new VideoDubbingError(
        'duration-out-of-range',
        `多语种翻配支持 ${DUBBING_MIN_DURATION_SECONDS} 至 ${DUBBING_MAX_DURATION_SECONDS} 秒视频`,
        422,
      );
    }

    const stagingBaseRoot = getStagingBaseRoot(deps);
    const stagingRoot = await resolveSafeProjectPath(getStagingRoot(deps, workspaceId), stagingBaseRoot, signal, { rejectSymlinks: true });
    await pruneExpiredStaging(stagingRoot);
    const stemToken = randomUUID();
    const stageDir = await resolveSafeProjectPath(join(stagingRoot, stemToken), stagingRoot, signal, { rejectSymlinks: true });

    try {
      const extracted = await extractStemsOrAudio(videoProcess, absVideoPath, stageDir, input.preserveBgm, signal);
      const sttRes = await speechToText.execute({
        model: DEFAULT_SPEECH_TO_TEXT_MODEL,
        audio: extracted.vocalsPath,
        response_format: 'verbose_json',
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted) {
        throw new VideoDubbingError('canceled', '多语种配音处理已取消', 502, { code: 'video-canceled' });
      }
      const sourceText = typeof sttRes?.text === 'string' ? sttRes.text.trim() : '';
      if (!sourceText) {
        throw new VideoDubbingError('empty-transcript', '未识别到有效口播内容，无法翻译', 422, { code: 'empty-transcript' });
      }
      const segments = Array.isArray(sttRes.segments) ? sttRes.segments : [];
      const firstStart = Number(segments[0]?.start);
      const lastEnd = Number(segments.at(-1)?.end);
      const speechStartSeconds = Number.isFinite(firstStart) && firstStart >= 0 && firstStart < durationSeconds
        ? Math.round(firstStart * 1000) / 1000
        : 0;
      const speechEndSeconds = Number.isFinite(lastEnd) && lastEnd > speechStartSeconds
        ? Math.min(durationSeconds, Math.round(lastEnd * 1000) / 1000)
        : Math.round(durationSeconds * 1000) / 1000;
      const detectedLanguage = typeof sttRes.language === 'string' && sttRes.language.trim()
        ? sttRes.language.trim()
        : undefined;

      const messages = buildDubTranslationMessages(sourceText, detectedLanguage, input.targetLangs, durationSeconds);
      const translated = await textComplete.execute({
        system: messages.system,
        prompt: messages.prompt,
        signal,
      });
      const translations = parseDubTranslationResponse(translated?.text ?? '', input.targetLangs);

      return {
        stemToken,
        preserveBgm: input.preserveBgm,
        durationSeconds: Math.round(durationSeconds * 1000) / 1000,
        speechStartSeconds,
        speechEndSeconds,
        ...(detectedLanguage ? { detectedLanguage } : {}),
        sourceText,
        translations,
      };
    } catch (error) {
      await safeRmDir(stageDir);
      throw mapVideoDubbingUpstreamError(error);
    }
  };
}

async function resolveStagedTrack(
  root: string,
  token: string,
  candidates: readonly string[],
  signal?: AbortSignal,
): Promise<string | null> {
  if (!isValidStemToken(token)) return null;
  for (const name of candidates) {
    try {
      const safe = await resolveSafeProjectPath(join(root, token, name), root, signal, { rejectSymlinks: true });
      const info = await lstat(safe);
      if (info.isFile() && info.size > 0) return safe;
    } catch {
      continue;
    }
  }
  return null;
}

export function createVideoDubRenderService(deps: VideoDubbingServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedVideoDubRenderRequest,
    signal?: AbortSignal,
  ): Promise<VideoDubRenderResult> => {
    const absVideoPath = await resolveVideoOrThrow(deps, workspaceId, input.videoPath, signal);
    const videoProcess = requireSeam<VideoProcessSeam>(deps, 'videoProcess', 'execute', '视频处理服务未就绪，请检查 omnimux-video 插件');
    const audioGenerate = requireSeam<AudioGenerateSeam>(deps, 'audioGenerate', 'execute', '语音合成服务未注入，请启用中枢 audioGenerate 服务');

    const stagingBaseRoot = getStagingBaseRoot(deps);
    const stagingRoot = await resolveSafeProjectPath(getStagingRoot(deps, workspaceId), stagingBaseRoot, signal, { rejectSymlinks: true });
    const tmpWorkDir = await resolveSafeProjectPath(join(stagingRoot, `render-${randomUUID()}`), stagingRoot, signal, { rejectSymlinks: true });
    await mkdir(tmpWorkDir, { recursive: true });

    let containmentRoot: string;
    let outDir: string;
    let getMediaUrl: (filename: string) => string;
    let isManagedMediaDir = false;
    if (deps.mediaDir) {
      containmentRoot = deps.mediaDir;
      const urlSubDir = `dubbed-videos/${encodeURIComponent(workspaceId)}`;
      outDir = await resolveSafeProjectPath(join(deps.mediaDir, 'dubbed-videos', workspaceId), containmentRoot, signal, { rejectSymlinks: true });
      isManagedMediaDir = true;
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/${urlSubDir}/${encodeURIComponent(filename)}`;
    } else {
      const boundRoot = deps.store.resolveProjectRoot(workspaceId);
      containmentRoot = boundRoot?.path || join(deps.store.workspacesDir, workspaceId);
      outDir = await resolveSafeProjectPath(join(containmentRoot, '.omnimux', 'media', 'dubbed-videos'), containmentRoot, signal, { rejectSymlinks: true });
      getMediaUrl = (filename: string) => localFileMediaUrl(join(outDir, filename));
    }

    const outName = `dub-${input.targetLang}-${randomUUID().slice(0, 8)}.mp4`;
    const outPath = await resolveSafeProjectPath(join(outDir, outName), outDir, signal, { rejectSymlinks: true });
    let outputWritten = false;

    try {
      let vocalsPath = input.stemToken
        ? await resolveStagedTrack(stagingRoot, input.stemToken, ['vocals.wav', 'speech.mp3'], signal)
        : null;
      let bgmPath = input.preserveBgm && input.stemToken
        ? await resolveStagedTrack(stagingRoot, input.stemToken, ['music.wav'], signal)
        : null;

      // Re-extract into ephemeral tmp dir when stemToken is absent or expired (e.g. in-place retry).
      if ((input.preserveBgm && !bgmPath) || (input.requiresReferenceAudio && !vocalsPath)) {
        const reExtracted = await extractStemsOrAudio(
          videoProcess,
          absVideoPath,
          join(tmpWorkDir, 're-extract'),
          input.preserveBgm,
          signal,
        );
        vocalsPath = reExtracted.vocalsPath;
        bgmPath = input.preserveBgm ? reExtracted.bgmPath ?? null : null;
      }

      const synthReq: Record<string, unknown> = {
        dest: join(tmpWorkDir, 'dub-speech.mp3'),
        model: input.modelId,
        operation: input.voiceMode === 'clone' ? 'voice_clone' : 'text_to_speech',
        prompt: input.translatedText,
        ...(input.voice ? { voice: input.voice } : {}),
        ...(input.routingGroupId ? { allowedGroups: [input.routingGroupId] } : {}),
        ...(signal ? { signal } : {}),
      };

      if (input.requiresReferenceAudio) {
        if (!vocalsPath) {
          throw new VideoDubbingError('dub-failed', '缺少用于克隆音色的人声参考样本', 422, { code: 'missing-voice-sample' });
        }
        const samplePath = join(tmpWorkDir, 'voice-sample.mp3');
        await videoProcess.execute({
          capability: 'audio_extract',
          input: {
            videoUrl: vocalsPath,
            outputFormat: 'mp3',
            startSeconds: input.speechStartSeconds,
            durationSeconds: MAX_CLONE_SAMPLE_SECONDS,
          },
          dest: samplePath,
          signal,
        });
        await ensureNonEmptyRegularFile(samplePath, 'dub-failed', '裁剪人声参考样本失败');
        synthReq.audioTrack = {
          type: 'audio',
          role: 'audio_track',
          pathOrUrl: samplePath,
        };
      }

      const dubbedAudioPath = synthReq.dest as string;
      const synthRes = await audioGenerate.execute(synthReq);
      if (synthRes?.mode && synthRes.mode !== 'live') {
        throw new VideoDubbingError('dub-failed', '语音合成未返回已完成音频', 502, { code: 'incomplete-audio' });
      }
      await ensureNonEmptyRegularFile(dubbedAudioPath, 'dub-failed', '语音合成未生成有效音频文件');

      await mkdir(outDir, { recursive: true });
      outputWritten = true;
      const mixRes = await videoProcess.execute({
        capability: 'video_audio_mix',
        input: {
          videoUrl: absVideoPath,
          audioUrl: dubbedAudioPath,
          ...(bgmPath ? { bgmUrl: bgmPath, bgmVolume: input.bgmVolume } : {}),
          offsetSec: input.speechStartSeconds,
          fitDuration: input.fitDuration,
        },
        dest: outPath,
        signal,
      });
      const sizeBytes = await ensureNonEmptyRegularFile(outPath, 'dub-failed', '配音合流未生成有效视频文件');

      let finalPath = outPath;
      let mediaUrl = getMediaUrl(outName);
      let relativePath: string | undefined;
      let sha256: string | undefined;
      let assetId: string | undefined;

      if (deps.persistProjectMedia) {
        const persisted = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: outPath,
          mode: 'move',
          bucket: 'artifacts',
          subdir: 'dubbed-videos',
          materialType: 'video',
          filename: outName,
          mimeType: 'video/mp4',
          ...(signal ? { signal } : {}),
          lineage: {
            kind: 'video_dubbing',
            sourceVideoNodeId: input.nodeId,
            targetLang: input.targetLang,
            voiceMode: input.voiceMode,
          },
        });
        outputWritten = false;
        if (persisted) {
          finalPath = persisted.destAbs;
          relativePath = persisted.relativePath || persisted.relPath;
          sha256 = persisted.sha256;
          assetId = persisted.assetId;
          mediaUrl = persisted.url;
        }
      } else if (isManagedMediaDir && deps.mediaDir) {
        relativePath = join('dubbed-videos', workspaceId, outName).replace(/\\/g, '/');
      }

      return {
        targetLang: input.targetLang,
        videoPath: finalPath,
        mediaUrl,
        previewUrl: mediaUrl,
        ...(relativePath ? { relativePath, relPath: relativePath } : {}),
        ...(sha256 ? { sha256 } : {}),
        ...(assetId ? { assetId } : {}),
        sizeBytes,
        mimeType: 'video/mp4',
        durationSeconds: Number(mixRes?.result?.durationSeconds) || 0,
        speechTempo: Number(mixRes?.result?.speechTempo) || 1,
        hasBgm: Boolean(bgmPath),
        voiceMode: input.voiceMode,
        modelId: input.modelId,
      };
    } catch (error) {
      if (outputWritten) await safeUnlink(outPath);
      throw mapVideoDubbingUpstreamError(error);
    } finally {
      await safeRmDir(tmpWorkDir);
    }
  };
}
