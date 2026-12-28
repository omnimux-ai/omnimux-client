import { copyFile, lstat, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { ProjectPathError, resolveProjectRelPath, resolveSafeProjectPath } from '../../projects/paths.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { formatFfmpegInstallHint } from '../ffmpegHint.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { ImageCleanRegionError } from './errors.ts';
import type { ImageCleanRegionResult, ParsedImageCleanRegionRequest } from './schema.ts';

export interface ImageCleanRegionServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveImagePath?: (workspaceId: string, imagePath: string) => Promise<string | null> | string | null;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ANY_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;
const logger = createWorkflowLogger('image-clean-region');

const UPSTREAM_CODE_MAP: Record<string, [string, number]> = {
  'ffmpeg-missing': ['ffmpeg-missing', 503],
  'video-timeout': ['timeout', 504],
  'video-canceled': ['canceled', 502],
  'video-invalid-input': ['invalid-request', 400],
};

const FAILURE_MESSAGES: Record<string, string> = {
  'ffmpeg-missing': formatFfmpegInstallHint(),
  timeout: '本地去水印处理超时，请重试',
  canceled: '本地去水印处理已取消',
  'invalid-request': '去水印请求参数无效',
  'clean-failed': '本地去水印处理失败，请重试',
};

export function mapImageCleanRegionExecutionError(error: unknown): ImageCleanRegionError {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const mapped = Object.hasOwn(UPSTREAM_CODE_MAP, code) ? UPSTREAM_CODE_MAP[code] : undefined;
  if (mapped) {
    const [routeCode, status] = mapped;
    return new ImageCleanRegionError(routeCode, FAILURE_MESSAGES[routeCode] ?? '本地去水印处理失败，请重试', status, { code });
  }
  return new ImageCleanRegionError('clean-failed', FAILURE_MESSAGES['clean-failed']!, 502, { code: code || 'unknown' });
}

async function checkContainedRegularFile(
  candidate: string,
  root: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const safePath = await resolveSafeProjectPath(candidate, root, signal, { rejectSymlinks: true });
  try {
    const info = await stat(safePath);
    return info.isFile() ? safePath : null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

/**
 * Strictly resolve a local workspace/project/media image path.
 * Explicitly rejects remote URLs, custom schemes, null bytes, traversal, and escaping symlinks.
 */
export async function resolveStrictLocalImagePath(
  deps: ImageCleanRegionServiceDeps,
  workspaceId: string,
  imagePath: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const trimmed = imagePath.trim();
  if (ANY_SCHEME_RE.test(trimmed) || trimmed.startsWith('//')) {
    throw new ImageCleanRegionError('path-denied', '本地去水印仅支持当前工作区内的本地图片文件', 400);
  }
  if (!trimmed || trimmed.includes('\0')) {
    throw new ImageCleanRegionError('path-denied', '图片路径包含非法字符', 400);
  }

  const boundRoot = deps.store.resolveProjectRoot(workspaceId)?.path;
  const workspaceDir = resolve(deps.store.workspacesDir, workspaceId);
  const mediaRoot = deps.mediaDir ? resolve(deps.mediaDir) : undefined;

  let parsedUrl: URL | null = null;
  if (trimmed.startsWith('/')) {
    try {
      parsedUrl = new URL(trimmed, 'http://localhost');
    } catch {
      throw new ImageCleanRegionError('invalid-request', '图片路径格式无效', 400);
    }
  }

  if (parsedUrl?.pathname && /^\/(?:omnimux-workflow|dsh-workflow)\/media\//.test(parsedUrl.pathname)) {
    if (parsedUrl.searchParams.has('path')) {
      throw new ImageCleanRegionError('path-denied', '虚拟媒体路径不允许携带 path 参数', 400);
    }
  }

  // 1. ?rel=<relative>
  if (parsedUrl?.searchParams.has('rel')) {
    const rel = parsedUrl.searchParams.get('rel') ?? '';
    if (!rel || rel.includes('\0') || isAbsolute(rel)) {
      throw new ImageCleanRegionError('path-denied', '图片路径必须为项目内相对路径', 400);
    }
    if (boundRoot) {
      try {
        const candidate = resolveProjectRelPath(boundRoot, rel);
        const found = await checkContainedRegularFile(candidate, boundRoot, signal);
        if (found) return found;
      } catch (error) {
        if (error instanceof ProjectPathError) {
          throw new ImageCleanRegionError('path-denied', '图片路径超出当前项目安全范围', 400);
        }
        throw error;
      }
      throw new ImageCleanRegionError('image-not-found', '未找到指定图片文件', 404);
    }
    if (deps.resolveProjectFile) {
      try {
        const resolved = deps.resolveProjectFile(workspaceId, rel);
        const found = await checkContainedRegularFile(resolved, workspaceDir, signal);
        if (found) return found;
      } catch (error) {
        if (error instanceof ProjectPathError) {
          throw new ImageCleanRegionError('path-denied', '图片路径超出当前项目安全范围', 400);
        }
        const errCode = error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : '';
        if (errCode === 'not-found' || errCode === 'project-not-found') {
          throw new ImageCleanRegionError('image-not-found', '未找到指定图片文件', 404);
        }
        throw error;
      }
    }
    throw new ImageCleanRegionError('image-not-found', '未找到指定图片文件', 404);
  }

  // 2. ?path=<abs>
  if (parsedUrl?.searchParams.has('path')) {
    const decoded = parsedUrl.searchParams.get('path') ?? '';
    if (!decoded || decoded.includes('\0') || !isAbsolute(decoded)) {
      throw new ImageCleanRegionError('path-denied', '本地图片路径非法', 400);
    }
    const allowedRoots = [boundRoot, workspaceDir, mediaRoot].filter((v): v is string => Boolean(v));
    for (const root of allowedRoots) {
      try {
        const found = await checkContainedRegularFile(decoded, root, signal);
        if (found) return found;
      } catch (error) {
        if (!(error instanceof ProjectPathError)) throw error;
      }
    }
    throw new ImageCleanRegionError('path-denied', '图片路径超出当前工作区或媒体目录安全范围', 400);
  }

  // 3. /omnimux-workflow/media/<rel> or /dsh-workflow/media/<rel>
  const cleanPath = parsedUrl ? parsedUrl.pathname : (trimmed.split(/[?#]/)[0] ?? trimmed);
  const mediaPrefixMatch = /^\/(?:omnimux-workflow|dsh-workflow)\/media\/(.+)$/.exec(cleanPath);
  if (mediaPrefixMatch?.[1] && mediaRoot) {
    let stripped: string;
    try {
      stripped = decodeURIComponent(mediaPrefixMatch[1]);
    } catch {
      throw new ImageCleanRegionError('invalid-request', '媒体路径编码无效', 400);
    }
    if (
      !stripped
      || stripped.includes('\0')
      || stripped.includes('\\')
      || isAbsolute(stripped)
      || stripped.split('/').includes('..')
    ) {
      throw new ImageCleanRegionError('path-denied', '图片路径超出媒体目录安全范围', 400);
    }
    const candidates = [
      join(mediaRoot, stripped),
      join(mediaRoot, 'images', basename(stripped)),
      join(mediaRoot, basename(stripped)),
    ];
    let sawEscape = false;
    for (const candidate of candidates) {
      try {
        const found = await checkContainedRegularFile(candidate, mediaRoot, signal);
        if (found) return found;
      } catch (error) {
        if (error instanceof ProjectPathError) sawEscape = true;
        else throw error;
      }
    }
    if (sawEscape) {
      throw new ImageCleanRegionError('path-denied', '图片路径超出媒体目录安全范围', 400);
    }
    throw new ImageCleanRegionError('image-not-found', '未找到指定图片文件', 404);
  }

  // 4. Plain path strictly contained inside boundRoot / workspaceDir / mediaRoot
  const rootsAndCandidates: Array<{ root: string; candidate: string }> = [];
  if (boundRoot) {
    rootsAndCandidates.push({
      root: boundRoot,
      candidate: isAbsolute(cleanPath) ? cleanPath : resolve(boundRoot, cleanPath),
    });
  }
  rootsAndCandidates.push({
    root: workspaceDir,
    candidate: isAbsolute(cleanPath) ? cleanPath : resolve(workspaceDir, cleanPath),
  });
  if (mediaRoot) {
    rootsAndCandidates.push({
      root: mediaRoot,
      candidate: isAbsolute(cleanPath) ? cleanPath : resolve(mediaRoot, cleanPath),
    });
  }

  let sawContainmentError = false;
  for (const { root, candidate } of rootsAndCandidates) {
    try {
      const found = await checkContainedRegularFile(candidate, root, signal);
      if (found) return found;
    } catch (error) {
      if (error instanceof ProjectPathError) sawContainmentError = true;
      else throw error;
    }
  }
  if (sawContainmentError) {
    throw new ImageCleanRegionError('path-denied', '图片路径超出当前工作区或媒体目录安全范围', 400);
  }
  throw new ImageCleanRegionError('image-not-found', '未找到指定图片文件', 404);
}

interface VideoProcessSeam {
  execute?: (args: Record<string, unknown>) => Promise<{
    files?: Array<{ path?: string; kind?: string; meta?: Record<string, unknown> }>;
    result?: Record<string, unknown>;
  }>;
}

export function createImageCleanRegionService(deps: ImageCleanRegionServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedImageCleanRegionRequest,
    signal?: AbortSignal,
  ): Promise<ImageCleanRegionResult> => {
    signal?.throwIfAborted();
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new ImageCleanRegionError('invalid-id', '工作区标识无效', 400);
    }
    deps.store.get(workspaceId);

    const trimmedPath = input.imagePath.trim();
    if (!trimmedPath || trimmedPath.includes('\0') || ANY_SCHEME_RE.test(trimmedPath) || trimmedPath.startsWith('//')) {
      throw new ImageCleanRegionError('path-denied', '本地去水印仅支持当前工作区内的本地图片文件', 400);
    }

    const absImagePath = deps.resolveImagePath
      ? await deps.resolveImagePath(workspaceId, trimmedPath)
      : await resolveStrictLocalImagePath(deps, workspaceId, trimmedPath, signal);

    if (!absImagePath) {
      throw new ImageCleanRegionError('image-not-found', '未找到指定图片文件', 404);
    }

    const videoProcess = deps.getSeam?.('videoProcess') as VideoProcessSeam | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new ImageCleanRegionError('service-unavailable', '图像处理服务不可用，请检查视频插件配置', 503);
    }

    const srcExt = extname(absImagePath).toLowerCase();
    const isJpeg = srcExt === '.jpg' || srcExt === '.jpeg';
    const outExt = isJpeg ? '.jpg' : '.png';
    const mimeType = isJpeg ? 'image/jpeg' : 'image/png';
    const tempDir = await mkdtemp(join(tmpdir(), 'omnimux-img-clean-'));
    const filename = `clean_img_${Date.now()}_${randomUUID().slice(0, 8)}${outExt}`;
    const destPath = join(tempDir, filename);

    try {
      const procRes = await videoProcess.execute({
        capability: 'video_clean_region',
        input: {
          imageUrl: absImagePath,
          regions: input.regions,
          method: input.method,
          padFraction: input.padFraction,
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
        throw new ImageCleanRegionError('clean-failed', '本地去水印未生成有效图片，请重试', 502, {
          code: 'missing-output',
        });
      }

      const r = procRes?.result ?? {};
      const width = Number.isFinite(Number(r.width)) && Number(r.width) > 0 ? Math.round(Number(r.width)) : undefined;
      const height = Number.isFinite(Number(r.height)) && Number(r.height) > 0 ? Math.round(Number(r.height)) : undefined;
      const cleanedRegionCount =
        typeof r.regionCount === 'number' && Number.isFinite(r.regionCount)
          ? r.regionCount
          : input.regions.length;
      const methodsUsed = Array.isArray(r.methodsUsed)
        ? r.methodsUsed.filter((item): item is string => typeof item === 'string')
        : [];
      const degraded = Array.isArray(r.degraded)
        ? r.degraded.filter((item): item is string => typeof item === 'string')
        : [];

      if (deps.persistProjectMedia) {
        const persisted = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: destPath,
          mode: 'copy',
          bucket: 'artifacts',
          subdir: 'image-clean',
          materialType: 'image',
          filename,
          mimeType,
          ...(signal ? { signal } : {}),
          lineage: {
            kind: 'image_remove_watermark',
            sourceImageNodeId: input.nodeId,
            regionCount: cleanedRegionCount,
          },
        });
        if (persisted) {
          return {
            imagePath: persisted.destAbs,
            mediaUrl: persisted.url,
            previewUrl: persisted.url,
            relativePath: persisted.relativePath,
            relPath: persisted.relPath,
            sha256: persisted.sha256,
            assetId: persisted.assetId,
            sizeBytes: persisted.sizeBytes ?? sizeBytes,
            mimeType,
            ...(width ? { width } : {}),
            ...(height ? { height } : {}),
            cleanedRegionCount,
            methodsUsed,
            degraded,
            title: input.title,
          };
        }
      }

      const containmentRoot = deps.mediaDir
        ? deps.mediaDir
        : join(deps.store.workspacesDir || process.cwd(), workspaceId);
      const fallbackDir = deps.mediaDir
        ? join(deps.mediaDir, 'image-clean', workspaceId)
        : join(containmentRoot, '.omnimux', 'media', 'image-clean');
      let safeFallbackDir: string;
      let finalPath: string;
      try {
        safeFallbackDir = await resolveSafeProjectPath(fallbackDir, containmentRoot, signal, { rejectSymlinks: true });
        finalPath = await resolveSafeProjectPath(join(fallbackDir, filename), containmentRoot, signal, { rejectSymlinks: true });
      } catch {
        throw new ImageCleanRegionError('clean-failed', '去水印输出目录不安全', 500, { code: 'unsafe-dest' });
      }
      await mkdir(safeFallbackDir, { recursive: true });
      await copyFile(destPath, finalPath);
      const mediaUrl = deps.mediaDir
        ? `/omnimux-workflow/media/image-clean/${workspaceId}/${filename}`
        : localFileMediaUrl(finalPath);
      return {
        imagePath: finalPath,
        mediaUrl,
        previewUrl: mediaUrl,
        sizeBytes,
        mimeType,
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        cleanedRegionCount,
        methodsUsed,
        degraded,
        title: input.title,
      };
    } catch (error) {
      if (error instanceof ImageCleanRegionError) throw error;
      throw mapImageCleanRegionExecutionError(error);
    } finally {
      await rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch((cleanupErr) => {
        logger.debug('failed to clean image watermark temp dir', {
          code: cleanupErr instanceof Error ? cleanupErr.name : 'unknown',
        });
      });
    }
  };
}
