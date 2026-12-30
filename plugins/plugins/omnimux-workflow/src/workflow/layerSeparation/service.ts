import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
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
const logger = createWorkflowLogger('image-layer-separation');

function extFromMime(mimeType: string, fallbackUrl?: string): string {
  const normalized = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (normalized === 'image/png') return '.png';
  if (normalized === 'image/webp') return '.webp';
  if (normalized === 'image/jpeg') return '.jpg';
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

function decodeDataUrl(dataUrl: string): { bytes: Buffer; mimeType: string } | null {
  const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/.exec(dataUrl);
  if (!match) return null;
  return {
    mimeType: match[1]!.toLowerCase(),
    bytes: Buffer.from(match[2]!, 'base64'),
  };
}

export function createLayerSeparationService(deps: LayerSeparationServiceDeps) {
  return async function runLayerSeparation(
    workspaceId: string,
    input: ParsedLayerSeparationRequest,
    signal?: AbortSignal,
  ): Promise<{ taskId: string | null; layers: LayerSeparationResultItem[] }> {
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new LayerSeparationError('invalid-workspace', '工作区标识无效', 400);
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

      for (let i = 0; i < rawUrls.length; i += 1) {
        const layerUrl = rawUrls[i]!;
        try {
          signal?.throwIfAborted();
          let localFile = join(scratchDir, `layer_${i}_${randomUUID()}.png`);
          let mimeType = 'image/png';
          let sizeBytes = 0;

          if (i === 0 && executeResult.dest && existsSync(executeResult.dest)) {
            await copyFile(executeResult.dest, localFile);
            sizeBytes = (await stat(localFile)).size;
          } else if (layerUrl.startsWith('data:')) {
            const decoded = decodeDataUrl(layerUrl);
            if (!decoded || decoded.bytes.length === 0 || decoded.bytes.length > MAX_LAYER_BYTES) {
              throw new Error('无效的图层数据');
            }
            mimeType = decoded.mimeType;
            localFile = join(scratchDir, `layer_${i}_${randomUUID()}${extFromMime(mimeType)}`);
            await writeFile(localFile, decoded.bytes);
            sizeBytes = decoded.bytes.length;
          } else {
            let parsedUrl: URL;
            try {
              parsedUrl = new URL(layerUrl);
            } catch {
              throw new Error('无效的图层地址');
            }
            if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
              throw new Error('不支持的图层地址协议');
            }
            const resp = await fetcher(parsedUrl.toString(), { signal });
            if (!resp.ok) {
              throw new Error(`图层下载失败 (HTTP ${resp.status})`);
            }
            const headerMime = resp.headers?.get?.('content-type') ?? '';
            const cleanMime = headerMime.split(';', 1)[0]?.trim().toLowerCase() ?? '';
            if (cleanMime && (!cleanMime.startsWith('image/') || cleanMime === 'image/svg+xml')) {
              throw new Error(`图层响应类型无效 (${cleanMime})`);
            }
            mimeType = cleanMime || 'image/png';
            const buf = Buffer.from(await resp.arrayBuffer());
            if (buf.length === 0 || buf.length > MAX_LAYER_BYTES) {
              throw new Error('图层文件大小无效');
            }
            localFile = join(scratchDir, `layer_${i}_${randomUUID()}${extFromMime(mimeType, layerUrl)}`);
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
      await rm(scratchDir, { recursive: true, force: true });
    }
  };
}
