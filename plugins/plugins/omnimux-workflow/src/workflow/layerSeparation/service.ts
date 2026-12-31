import { copyFile, lstat, mkdir, mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isPrivateHostname } from '../../../lib/host-kit.js';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import {
  LAYER_DECOMPOSITION_OPERATION,
  buildLayerSeparationPrompt,
} from '../../shared/imageTools/layerSeparationContract.ts';
import { resolveStrictLocalImagePath } from '../imageCleanRegion/service.ts';
import { LayerSeparationError } from './errors.ts';
import type { LayerSeparationResultItem, ParsedLayerSeparationRequest } from './schema.ts';

interface ImageGenerateSeamLike {
  execute: (req: Record<string, unknown>) => Promise<{
    mode?: string;
    taskId?: string | null;
    url?: string | null;
    urls?: string[];
    dest?: string;
  }>;
}

export interface LayerSeparationServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  fetcher?: typeof fetch;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_LAYER_BYTES = 32 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil((MAX_LAYER_BYTES * 4) / 3) + 16;
const ALLOWED_RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const logger = createWorkflowLogger('image-layer-separation');

function isAbortLike(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return Boolean(error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError');
}

function sniffRasterImageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  return null;
}

async function sniffFileHeaderMime(filePath: string): Promise<'image/png' | 'image/jpeg' | 'image/webp' | null> {
  const handle = await open(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    const { bytesRead } = await handle.read(header, 0, 16, 0);
    return sniffRasterImageMime(header.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function extFromMime(mimeType: string, fallbackUrl?: string): string {
  const normalized = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (normalized === 'image/png') return '.png';
  if (normalized === 'image/webp') return '.webp';
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') return '.jpg';
  if (fallbackUrl && /^https?:\/\//i.test(fallbackUrl)) {
    try {
      const ext = extname(new URL(fallbackUrl).pathname).toLowerCase();
      if (ext === '.png' || ext === '.webp' || ext === '.jpg' || ext === '.jpeg') {
        return ext === '.jpeg' ? '.jpg' : ext;
      }
    } catch (error) {
      logger.warn('failed to parse layer url extension; defaulting to .png', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return '.png';
}

function decodeDataUrl(dataUrl: string): { bytes: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } | null {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!match) return null;
  const encoded = match[2]!;
  if (encoded.length === 0 || encoded.length > MAX_BASE64_CHARS) return null;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_LAYER_BYTES) return null;
  const sniffed = sniffRasterImageMime(bytes);
  if (!sniffed) return null;
  return { mimeType: sniffed, bytes };
}

function assertSafeRemoteLayerUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (urlErr) {
    logger.debug('invalid remote layer url', {
      reason: urlErr instanceof Error ? urlErr.message : String(urlErr),
    });
    throw new Error('无效的图层地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('不支持的图层地址协议');
  }
  if (parsed.username || parsed.password) {
    throw new Error('图层地址不允许包含凭据');
  }
  const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host || host.includes('%') || isPrivateHostname(host, { allowPublicIpv6Literal: true })) {
    throw new Error('已拒绝访问私网或环回图层地址');
  }
  return parsed;
}

async function readBoundedResponseBytes(
  resp: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const contentLenRaw = resp.headers?.get?.('content-length');
  if (contentLenRaw) {
    const contentLen = Number(contentLenRaw);
    if (Number.isFinite(contentLen) && contentLen > maxBytes) {
      throw new Error('图层文件超出大小限制');
    }
  }
  const reader = (resp as { body?: { getReader?: () => ReadableStreamDefaultReader<Uint8Array> } }).body?.getReader?.();
  if (!reader) {
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length === 0 || buf.length > maxBytes) {
      throw new Error('图层文件大小无效');
    }
    return buf;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel('layer-size-limit-exceeded').catch((cancelErr) => {
          logger.debug('failed to cancel oversized layer response stream', {
            reason: cancelErr instanceof Error ? cancelErr.message : String(cancelErr),
          });
        });
        throw new Error('图层文件超出大小限制');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock?.();
  }
  if (total === 0) {
    throw new Error('图层文件大小无效');
  }
  return Buffer.concat(chunks, total);
}

async function inspectLocalLayerFile(filePath: string): Promise<{ sizeBytes: number } | null> {
  try {
    const info = await lstat(filePath);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    if (info.size <= 0 || info.size > MAX_LAYER_BYTES) {
      throw new Error('图层文件大小无效');
    }
    return { sizeBytes: (await stat(filePath)).size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
}

export function createLayerSeparationService(deps: LayerSeparationServiceDeps) {
  return async function runLayerSeparation(
    workspaceId: string,
    input: ParsedLayerSeparationRequest,
    signal?: AbortSignal,
  ): Promise<{ taskId: string | null; layers: LayerSeparationResultItem[] }> {
    signal?.throwIfAborted();
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new LayerSeparationError('invalid-workspace', '工作区标识无效', 400);
    }
    let workspaceExists = false;
    try {
      workspaceExists = Boolean(deps.store.get(workspaceId));
    } catch (lookupErr) {
      logger.warn('workspace lookup failed for layer separation', {
        reason: lookupErr instanceof Error ? lookupErr.message : String(lookupErr),
      });
      workspaceExists = false;
    }
    if (!workspaceExists) {
      throw new LayerSeparationError('workspace-not-found', '工作区不存在', 404);
    }

    const imageSeam = deps.getSeam?.('imageGenerate') as ImageGenerateSeamLike | undefined;
    if (!imageSeam || typeof imageSeam.execute !== 'function') {
      throw new LayerSeparationError('seam-unavailable', '当前图片生成服务不可用，请检查插件状态', 503);
    }

    const sourcePath = await resolveStrictLocalImagePath(
      {
        store: deps.store,
        mediaDir: deps.mediaDir,
        getSeam: deps.getSeam,
        resolveProjectFile: deps.resolveProjectFile,
      },
      workspaceId,
      input.imagePath,
      signal,
    ).catch((error) => {
      if (isAbortLike(error, signal)) throw error;
      const status = error && typeof error === 'object' && typeof (error as { status?: unknown }).status === 'number'
        ? (error as { status: number }).status
        : 400;
      const message = error instanceof Error && error.message ? error.message : '源图片不可读取';
      throw new LayerSeparationError('invalid-source-image', message, status);
    });

    const scratchDir = await mkdtemp(join(tmpdir(), 'omnimux-layer-sep-'));
    try {
      const firstDest = join(scratchDir, 'layer-0.png');
      const composedPrompt = buildLayerSeparationPrompt(input.prompt, input.boxes);
      const allowedGroups = input.routing?.allowedGroups?.length
        ? input.routing.allowedGroups
        : (input.routing?.channelGroupId ? [input.routing.channelGroupId] : []);
      const executeResult = await imageSeam.execute({
        model: input.model,
        operation: LAYER_DECOMPOSITION_OPERATION,
        image: sourcePath,
        dest: firstDest,
        wait: true,
        ...(composedPrompt ? { prompt: composedPrompt } : {}),
        ...(input.resolution ? { resolution: input.resolution } : {}),
        ...(input.routing?.strategy ? { strategy: input.routing.strategy } : {}),
        ...(allowedGroups.length > 0 ? { allowedGroups } : {}),
        ...(signal ? { signal } : {}),
      });

      const rawUrls = Array.isArray(executeResult.urls) && executeResult.urls.length > 0
        ? executeResult.urls.filter((u): u is string => typeof u === 'string' && Boolean(u.trim()))
        : (typeof executeResult.url === 'string' && executeResult.url.trim() ? [executeResult.url.trim()] : []);

      if (rawUrls.length === 0) {
        throw new LayerSeparationError('empty-layers', '模型未返回任何图层图片', 502);
      }

      const fetcher = deps.fetcher ?? fetch;
      const boundRoot = deps.store.resolveProjectRoot(workspaceId)?.path;
      const layers: LayerSeparationResultItem[] = [];

      signal?.throwIfAborted();
      for (let i = 0; i < rawUrls.length; i += 1) {
        const layerUrl = rawUrls[i]!;
        try {
          signal?.throwIfAborted();
          let localFile = '';
          let mimeType: 'image/png' | 'image/jpeg' | 'image/webp' = 'image/png';
          let sizeBytes = 0;

          const preDownloaded = i === 0 && executeResult.dest
            ? await inspectLocalLayerFile(executeResult.dest)
            : null;
          if (preDownloaded && executeResult.dest) {
            const sniffed = await sniffFileHeaderMime(executeResult.dest);
            if (!sniffed) {
              throw new Error('图层文件格式无效');
            }
            mimeType = sniffed;
            localFile = join(scratchDir, `layer_${i}_${randomUUID()}${extFromMime(mimeType)}`);
            await copyFile(executeResult.dest, localFile);
            sizeBytes = preDownloaded.sizeBytes;
          } else if (layerUrl.startsWith('data:')) {
            const decoded = decodeDataUrl(layerUrl);
            if (!decoded) {
              throw new Error('无效的图层数据');
            }
            mimeType = decoded.mimeType;
            localFile = join(scratchDir, `layer_${i}_${randomUUID()}${extFromMime(mimeType)}`);
            await writeFile(localFile, decoded.bytes);
            sizeBytes = decoded.bytes.length;
          } else {
            const parsedUrl = assertSafeRemoteLayerUrl(layerUrl);
            const resp = await fetcher(parsedUrl.toString(), { signal, redirect: 'error' });
            if (!resp.ok) {
              throw new Error(`图层下载失败 (HTTP ${resp.status})`);
            }
            const headerMime = resp.headers?.get?.('content-type') ?? '';
            const cleanMime = headerMime.split(';', 1)[0]?.trim().toLowerCase() ?? '';
            if (cleanMime && !ALLOWED_RASTER_MIMES.has(cleanMime)) {
              throw new Error(`图层响应类型无效 (${cleanMime})`);
            }
            const buf = await readBoundedResponseBytes(resp, MAX_LAYER_BYTES, signal);
            const sniffed = sniffRasterImageMime(buf);
            if (!sniffed) {
              throw new Error('图层文件内容不是受支持的位图格式');
            }
            mimeType = sniffed;
            localFile = join(scratchDir, `layer_${i}_${randomUUID()}${extFromMime(mimeType, parsedUrl.toString())}`);
            await writeFile(localFile, buf);
            sizeBytes = buf.length;
          }

          const ext = extFromMime(mimeType, layerUrl);
          const filename = `layer_${Date.now()}_${i}_${randomUUID().slice(0, 8)}${ext}`;
          if (boundRoot && deps.persistProjectMedia) {
            const saved = await deps.persistProjectMedia({
              workspaceId,
              sourcePath: localFile,
              mode: 'copy',
              bucket: 'artifacts',
              subdir: 'layer-separation',
              materialType: 'image',
              filename,
              mimeType,
              ...(signal ? { signal } : {}),
              lineage: {
                kind: 'image_layer_separation',
                ...(input.nodeId ? { sourceImageNodeId: input.nodeId } : {}),
                layerIndex: i,
              },
            });
            if (saved) {
              layers.push({
                index: i,
                ok: true,
                mediaUrl: saved.url,
                relativePath: saved.relativePath,
                ...(saved.sha256 ? { sha256: saved.sha256 } : {}),
                ...(saved.assetId ? { assetId: saved.assetId } : {}),
                mimeType: saved.mimeType || mimeType,
                sizeBytes: saved.sizeBytes ?? sizeBytes,
              });
              continue;
            }
          }
          const containmentRoot = deps.mediaDir
            ? deps.mediaDir
            : join(deps.store.workspacesDir || process.cwd(), workspaceId);
          const safeDir = deps.mediaDir
            ? join(deps.mediaDir, 'layer-separation', workspaceId)
            : join(containmentRoot, '.omnimux', 'media', 'layer-separation');
          const resolvedDir = await resolveSafeProjectPath(safeDir, containmentRoot, signal, { rejectSymlinks: true });
          const targetPath = await resolveSafeProjectPath(join(safeDir, filename), containmentRoot, signal, { rejectSymlinks: true });
          await mkdir(resolvedDir, { recursive: true });
          await copyFile(localFile, targetPath);
          const mediaUrl = deps.mediaDir
            ? `/omnimux-workflow/media/layer-separation/${workspaceId}/${filename}`
            : localFileMediaUrl(targetPath);
          layers.push({
            index: i,
            ok: true,
            mediaUrl,
            mimeType,
            sizeBytes,
          });
        } catch (layerErr) {
          if (isAbortLike(layerErr, signal)) throw layerErr;
          const message = layerErr instanceof Error && layerErr.message
            ? layerErr.message
            : '图层保存失败';
          logger.warn('layer persistence failed', { layerIndex: i, reason: message });
          layers.push({
            index: i,
            ok: false,
            error: message,
          });
        }
      }

      return {
        taskId: executeResult.taskId ?? null,
        layers,
      };
    } finally {
      await rm(scratchDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch((cleanupErr) => {
        logger.debug('failed to clean layer separation temp dir', {
          code: cleanupErr instanceof Error ? cleanupErr.name : 'unknown',
        });
      });
    }
  };
}
