import { access, mkdir, stat, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl, materialTypeFromFilename } from '../../shared/localMedia.ts';
import { resolveProjectRelPath, resolveSafeProjectPath } from '../../projects/paths.ts';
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
const WORKFLOW_VIRTUAL_PREFIX_RE = /^\/(?:omnimux-workflow|dsh-workflow)\//;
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

async function isReadableFile(path: string): Promise<boolean> {
  try {
    await access(path);
    const info = await stat(path);
    return info.isFile();
  } catch (error) {
    logger.debug('candidate file not readable', { code: errorCodeOf(error) });
    return false;
  }
}

async function safeCandidateInsideRoot(
  root: string,
  candidate: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const safe = await resolveSafeProjectPath(candidate, root, signal);
    return (await isReadableFile(safe)) ? safe : null;
  } catch (error) {
    if (signal?.aborted) throw error;
    logger.debug('candidate rejected by containment guard', { code: errorCodeOf(error) });
    return null;
  }
}

async function resolveSafeCaptureVideoPath(
  deps: VideoFrameCaptureServiceDeps,
  workspaceId: string,
  videoPath: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const trimmed = videoPath.trim();
  if (!trimmed) return null;

  // 1. local-file query (?path=<abs>) — matches imported local node contract.
  const localMatch = /[?&]path=([^&]+)/.exec(trimmed);
  if (localMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(localMatch[1]);
      if (
        isAbsolute(decoded)
        && !WORKFLOW_VIRTUAL_PREFIX_RE.test(decoded)
        && materialTypeFromFilename(decoded) === 'video'
        && (await isReadableFile(decoded))
      ) {
        return decoded;
      }
    } catch (error) {
      logger.debug('invalid local-file query parameter', { code: errorCodeOf(error) });
      return null;
    }
  }

  // 1b. project file query (?rel=<relative>) — strictly contained within project root.
  const relMatch = /[?&]rel=([^&]+)/.exec(trimmed);
  if (relMatch?.[1]) {
    let rel = '';
    try {
      rel = decodeURIComponent(relMatch[1]);
    } catch (error) {
      logger.debug('invalid rel query encoding', { code: errorCodeOf(error) });
      return null;
    }
    if (!rel || isAbsolute(rel)) return null;
    const boundRoot = deps.store.resolveProjectRoot(workspaceId);
    if (deps.resolveProjectFile) {
      try {
        const resolved = deps.resolveProjectFile(workspaceId, rel);
        if (resolved && boundRoot?.path) {
          const safe = await safeCandidateInsideRoot(boundRoot.path, resolved, signal);
          if (safe) return safe;
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        logger.debug('resolveProjectFile rejected rel candidate', { code: errorCodeOf(error) });
      }
    }
    if (boundRoot?.path) {
      try {
        const candidate = resolveProjectRelPath(boundRoot.path, rel);
        const safe = await safeCandidateInsideRoot(boundRoot.path, candidate, signal);
        if (safe) return safe;
      } catch (error) {
        if (signal?.aborted) throw error;
        logger.debug('boundRoot rejected rel candidate', { code: errorCodeOf(error) });
        return null;
      }
    }
    return null;
  }

  // Remote http(s) URLs are passed through to omnimux-video's SSRF-guarded fetcher.
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  const cleanPath = trimmed.split(/[?#]/)[0] ?? trimmed;

  // 2. Virtual workflow media prefix (/omnimux-workflow/media/<rel> or /dsh-workflow/media/<rel>).
  // Never fall back to raw filesystem paths; strictly contain within mediaDir / boundRoot / workspace dir.
  const mediaPrefixMatch = /^\/(?:omnimux-workflow|dsh-workflow)\/media\/(.+)$/.exec(cleanPath);
  if (mediaPrefixMatch?.[1]) {
    let stripped = '';
    try {
      stripped = decodeURIComponent(mediaPrefixMatch[1]);
    } catch (error) {
      logger.debug('invalid media path encoding', { code: errorCodeOf(error) });
      return null;
    }
    if (!stripped || stripped.includes('\0') || stripped.includes('\\') || isAbsolute(stripped)) return null;
    if (deps.mediaDir) {
      const direct = await safeCandidateInsideRoot(deps.mediaDir, join(deps.mediaDir, stripped), signal);
      if (direct) return direct;
      const base = basename(stripped);
      if (base && base !== '.' && base !== '..' && !stripped.includes('..')) {
        const fromVideos = await safeCandidateInsideRoot(deps.mediaDir, join(deps.mediaDir, 'videos', base), signal);
        if (fromVideos) return fromVideos;
        const fromRoot = await safeCandidateInsideRoot(deps.mediaDir, join(deps.mediaDir, base), signal);
        if (fromRoot) return fromRoot;
      }
    }
    const bound = deps.store.resolveProjectRoot(workspaceId);
    if (bound?.path) {
      const safe = await safeCandidateInsideRoot(bound.path, join(bound.path, stripped), signal);
      if (safe) return safe;
    }
    const wsRoot = join(deps.store.workspacesDir, workspaceId);
    const safeWs = await safeCandidateInsideRoot(wsRoot, join(wsRoot, stripped), signal);
    if (safeWs) return safeWs;
    return null;
  }

  // Any other virtual workflow route path must never be treated as a host absolute path.
  if (WORKFLOW_VIRTUAL_PREFIX_RE.test(cleanPath)) {
    return null;
  }

  // 3. Explicit absolute local path (imported video node realPath).
  if (isAbsolute(cleanPath)) {
    return materialTypeFromFilename(cleanPath) === 'video' && (await isReadableFile(cleanPath)) ? cleanPath : null;
  }

  // 4. Relative local path: strictly contained within mediaDir, bound project root, or workspace dir.
  if (deps.mediaDir) {
    const safe = await safeCandidateInsideRoot(deps.mediaDir, join(deps.mediaDir, cleanPath), signal);
    if (safe) return safe;
  }
  const bound = deps.store.resolveProjectRoot(workspaceId);
  if (bound?.path) {
    const safe = await safeCandidateInsideRoot(bound.path, join(bound.path, cleanPath), signal);
    if (safe) return safe;
  }
  const wsRoot = join(deps.store.workspacesDir, workspaceId);
  const safeWs = await safeCandidateInsideRoot(wsRoot, join(wsRoot, cleanPath), signal);
  if (safeWs) return safeWs;

  if (deps.resolveProjectFile && bound?.path) {
    try {
      const resolved = deps.resolveProjectFile(workspaceId, cleanPath);
      if (resolved) {
        const safe = await safeCandidateInsideRoot(bound.path, resolved, signal);
        if (safe) return safe;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      logger.debug('resolveProjectFile rejected relative candidate', { code: errorCodeOf(error) });
      return null;
    }
  }

  return null;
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
      : await resolveSafeCaptureVideoPath(deps, workspaceId, input.videoPath, signal);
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
