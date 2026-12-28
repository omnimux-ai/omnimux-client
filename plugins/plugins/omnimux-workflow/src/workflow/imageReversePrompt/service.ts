import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { ProjectPathError, resolveProjectRelPath, resolveSafeProjectPath } from '../../projects/paths.ts';
import { WORKFLOW_IMAGE_REVERSE_PROMPT_SKILL } from '../workflowSkills.ts';
import {
  IMAGE_REVERSE_PROMPT_SCHEMA,
  buildImageReversePromptInput,
  normalizeReversePromptResult,
} from '../../shared/imageTools/reversePromptContract.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import type { HeadlessSkillSeam } from '../videoAnalysisSchema.ts';
import { ImageReversePromptError } from './errors.ts';
import {
  describeImageAnalyzeModelFailure,
  resolveImageAnalyzeModel,
} from './modelResolver.ts';
import type {
  ParsedReversePromptImageRequest,
  ReversePromptImageResult,
} from './schema.ts';

const logger = createWorkflowLogger('image-reverse-prompt');

function sanitizeLogDetail(raw: string): string {
  return raw
    .replace(/Bearer\s+\S+/gi, 'Bearer <redacted>')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-<redacted>')
    .replace(/https?:\/\/\S+/gi, '<url>')
    .replace(/(?:[A-Za-z]:)?[/\\][^\s"']+/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export interface ImageReversePromptServiceDeps {
  store: WorkspaceStore;
  getSeam?: (name: string) => unknown;
  mediaDir?: string;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
}

interface ResolvedImageRef {
  pathOrUrl: string;
  mime?: string;
  isRemote: boolean;
}

function guessImageMime(pathOrUrl: string): string | undefined {
  const ext = extname(pathOrUrl.split(/[?#]/)[0] ?? pathOrUrl).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return undefined;
}

async function regularFileStat(absPath: string) {
  try {
    const info = await stat(absPath);
    return info.isFile() ? info : null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

async function checkContainedRegularFile(
  candidate: string,
  root: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const safePath = await resolveSafeProjectPath(candidate, root, signal);
  const info = await regularFileStat(safePath);
  return info ? safePath : null;
}

function isPrivateOrLocalIp(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  const family = isIP(host);
  if (family === 4) {
    const [a, b] = host.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    return false;
  }
  if (family === 6) {
    // Reject unspecified, loopback, IPv4-mapped/compatible (Node normalizes ::ffff:127.0.0.1 to ::ffff:7f00:1),
    // unique-local (fc00::/7), link-local (fe80::/10), and multicast (ff00::/8).
    if (host.startsWith('::') || host.includes(':ffff:') || host.startsWith('0:')) return true;
    if (/^(?:fc|fd|fe[89ab]|ff)/i.test(host)) return true;
    return false;
  }
  // Reject single-label internal hostnames (e.g. http://metadata/)
  return !host.includes('.');
}

function isPublicRemoteImageUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (isPrivateOrLocalIp(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve an image reference strictly inside the workspace project root,
 * workspace storage dir, plugin mediaDir, or as an explicit public http(s) URL.
 * `resolveContainedImageRef` performs async `node:fs/promises` I/O only.
 */
export async function resolveContainedImageRef(
  deps: ImageReversePromptServiceDeps,
  workspaceId: string,
  imagePath: string,
  signal?: AbortSignal,
): Promise<ResolvedImageRef> {
  signal?.throwIfAborted();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(workspaceId)) {
    throw new ImageReversePromptError('invalid-id', '工作区标识无效', 400);
  }
  const trimmed = imagePath.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    if (!isPublicRemoteImageUrl(trimmed)) {
      throw new ImageReversePromptError('path-denied', '不支持内网或回环地址图片链接', 400);
    }
    return { pathOrUrl: trimmed, mime: guessImageMime(trimmed), isRemote: true };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(trimmed)) {
    throw new ImageReversePromptError('path-denied', '不支持的图片协议地址', 400);
  }
  if (trimmed.includes('\0')) {
    throw new ImageReversePromptError('path-denied', '图片路径包含非法空字符', 400);
  }

  const boundRoot = deps.store.resolveProjectRoot(workspaceId)?.path;
  const workspaceDir = resolve(deps.store.workspacesDir, workspaceId);
  const mediaRoot = deps.mediaDir ? resolve(deps.mediaDir) : undefined;

  let parsedUrl: URL | null = null;
  if (trimmed.startsWith('/')) {
    try {
      parsedUrl = new URL(trimmed, 'http://localhost');
    } catch {
      throw new ImageReversePromptError('invalid-request', '图片路径格式无效', 400);
    }
  }

  // 1. Project-relative query form: ?rel=<relative>
  if (parsedUrl?.searchParams.has('rel')) {
    const rel = parsedUrl.searchParams.get('rel') ?? '';
    if (!rel || rel.includes('\0') || isAbsolute(rel)) {
      throw new ImageReversePromptError('path-denied', '图片路径必须为项目内相对路径', 400);
    }
    if (boundRoot) {
      try {
        const candidate = resolveProjectRelPath(boundRoot, rel);
        const found = await checkContainedRegularFile(candidate, boundRoot, signal);
        if (found) return { pathOrUrl: found, mime: guessImageMime(found), isRemote: false };
      } catch (error) {
        if (error instanceof ProjectPathError) {
          throw new ImageReversePromptError('path-denied', '图片路径超出当前项目安全范围', 400);
        }
        throw error;
      }
      throw new ImageReversePromptError('image-not-found', '未找到指定图片文件', 404);
    }
    if (deps.resolveProjectFile) {
      try {
        const resolved = deps.resolveProjectFile(workspaceId, rel);
        const found = await checkContainedRegularFile(resolved, workspaceDir, signal);
        if (found) return { pathOrUrl: found, mime: guessImageMime(found), isRemote: false };
      } catch (error) {
        const errCode = error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : '';
        if (error instanceof ProjectPathError) {
          throw new ImageReversePromptError('path-denied', '图片路径超出当前项目安全范围', 400);
        }
        if (errCode === 'not-found' || errCode === 'project-not-found') {
          throw new ImageReversePromptError('image-not-found', '未找到指定图片文件', 404);
        }
        throw error;
      }
    }
    throw new ImageReversePromptError('image-not-found', '未找到指定图片文件', 404);
  }

  // 2. Local-file query form: ?path=<abs>
  if (parsedUrl?.searchParams.has('path')) {
    const decoded = parsedUrl.searchParams.get('path') ?? '';
    if (!decoded || decoded.includes('\0') || !isAbsolute(decoded)) {
      throw new ImageReversePromptError('path-denied', '本地图片路径非法', 400);
    }
    const allowedRoots = [boundRoot, workspaceDir, mediaRoot].filter((v): v is string => Boolean(v));
    for (const root of allowedRoots) {
      try {
        const found = await checkContainedRegularFile(decoded, root, signal);
        if (found) return { pathOrUrl: found, mime: guessImageMime(found), isRemote: false };
      } catch (error) {
        if (!(error instanceof ProjectPathError)) throw error;
      }
    }
    throw new ImageReversePromptError('path-denied', '图片路径超出当前工作区或媒体目录安全范围', 400);
  }

  // 3. Media route prefix: ^/(omnimux-workflow|dsh-workflow)/media/<rel>
  const cleanPath = parsedUrl ? parsedUrl.pathname : (trimmed.split(/[?#]/)[0] ?? trimmed);
  const mediaPrefixMatch = /^\/(?:omnimux-workflow|dsh-workflow)\/media\/(.+)$/.exec(cleanPath);
  if (mediaPrefixMatch?.[1] && mediaRoot) {
    let stripped: string;
    try {
      stripped = decodeURIComponent(mediaPrefixMatch[1]);
    } catch {
      throw new ImageReversePromptError('invalid-request', '媒体路径编码无效', 400);
    }
    if (
      !stripped
      || stripped.includes('\0')
      || stripped.includes('\\')
      || isAbsolute(stripped)
      || stripped.split('/').includes('..')
    ) {
      throw new ImageReversePromptError('path-denied', '图片路径超出媒体目录安全范围', 400);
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
        if (found) return { pathOrUrl: found, mime: guessImageMime(found), isRemote: false };
      } catch (error) {
        if (error instanceof ProjectPathError) sawEscape = true;
        else throw error;
      }
    }
    if (sawEscape) {
      throw new ImageReversePromptError('path-denied', '图片路径超出媒体目录安全范围', 400);
    }
    throw new ImageReversePromptError('image-not-found', '未找到指定图片文件', 404);
  }

  // 4. Plain path: must resolve strictly inside boundRoot, workspaceDir, or mediaRoot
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
      if (found) return { pathOrUrl: found, mime: guessImageMime(found), isRemote: false };
    } catch (error) {
      if (error instanceof ProjectPathError) sawContainmentError = true;
      else throw error;
    }
  }
  if (sawContainmentError) {
    throw new ImageReversePromptError('path-denied', '图片路径超出当前工作区或媒体目录安全范围', 400);
  }
  throw new ImageReversePromptError('image-not-found', '未找到指定图片文件', 404);
}

export async function computeAsyncImageFingerprint(input: {
  workspaceId: string;
  nodeId: string;
  imageRef: ResolvedImageRef;
  model: string;
}): Promise<string> {
  let fileStat: { size: number; mtimeMs: number } | null = null;
  if (!input.imageRef.isRemote) {
    const info = await regularFileStat(input.imageRef.pathOrUrl);
    if (info) {
      fileStat = { size: info.size, mtimeMs: Math.trunc(info.mtimeMs) };
    }
  }
  return createHash('sha256')
    .update(JSON.stringify({
      operation: 'image-reverse-prompt',
      workspaceId: input.workspaceId,
      nodeId: input.nodeId,
      mediaPathOrUrl: input.imageRef.pathOrUrl,
      fileStat,
      model: input.model,
    }))
    .digest('hex');
}

export function createImageReversePromptService(deps: ImageReversePromptServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedReversePromptImageRequest,
    signal?: AbortSignal,
  ): Promise<ReversePromptImageResult> => {
    signal?.throwIfAborted();
    deps.store.get(workspaceId);

    const imageRef = await resolveContainedImageRef(deps, workspaceId, input.imagePath, signal);

    const headlessSkill = deps.getSeam?.('headlessSkill') as HeadlessSkillSeam | undefined;
    if (!headlessSkill || typeof headlessSkill.run !== 'function') {
      throw new ImageReversePromptError(
        'analyze-unavailable',
        '图像理解能力不可用，请确认已启用执行中枢无头技能服务后重试',
        502,
      );
    }

    const modelRes = resolveImageAnalyzeModel(deps.getSeam);
    if (!modelRes.ok || !modelRes.modelId) {
      throw new ImageReversePromptError(
        'analyze-model-unavailable',
        describeImageAnalyzeModelFailure(modelRes),
        502,
      );
    }

    const inputFingerprint = await computeAsyncImageFingerprint({
      workspaceId,
      nodeId: input.nodeId,
      imageRef,
      model: modelRes.modelId,
    });

    let rawData: unknown;
    let usedModel = modelRes.modelId;
    try {
      const response = await headlessSkill.run({
        skillName: WORKFLOW_IMAGE_REVERSE_PROMPT_SKILL,
        input: buildImageReversePromptInput({ title: input.title, locale: input.locale }),
        references: [{
          type: 'image',
          pathOrUrl: imageRef.pathOrUrl,
          ...(imageRef.mime ? { mime: imageRef.mime } : {}),
        }],
        outputSchema: IMAGE_REVERSE_PROMPT_SCHEMA,
        modality: 'image',
        label: `提示词反推：${input.title}`,
        ownerPlugin: 'omnimux-workflow',
        targetId: `${workspaceId}:${input.nodeId}:reverse-prompt`,
        inputFingerprint,
        verifyFingerprint: async () => {
          const latestModel = modelRes.deferToHub ? resolveImageAnalyzeModel(deps.getSeam) : modelRes;
          if (!latestModel.ok || !latestModel.modelId) return false;
          const current = await computeAsyncImageFingerprint({
            workspaceId,
            nodeId: input.nodeId,
            imageRef,
            model: latestModel.modelId,
          });
          return current === inputFingerprint;
        },
        ...(modelRes.deferToHub ? {} : { model: modelRes.modelId }),
        ...(signal ? { signal } : {}),
      });
      if (response && 'mode' in response && response.mode !== undefined && response.mode !== 'live') {
        throw new ImageReversePromptError(
          'analyze-unavailable',
          '图像理解服务未处于实时执行模式，请检查执行中枢配置后重试',
          502,
        );
      }
      if (typeof response?.model === 'string' && response.model.trim()) {
        usedModel = response.model.trim();
      }
      rawData = response?.data;
    } catch (error) {
      if (error instanceof ImageReversePromptError) throw error;
      const code = error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code ?? '')
        : '';
      logger.error('headlessSkill image reverse-prompt failed', {
        code: code || 'unknown',
        error: sanitizeLogDetail(error instanceof Error ? error.message : String(error)),
      });
      if (code === 'headless-skill-stale-input') {
        throw new ImageReversePromptError(
          'stale-input',
          '图片内容在反推过程中发生变化，请重试',
          409,
        );
      }
      if (code === 'needs-provider') {
        throw new ImageReversePromptError(
          'analyze-unavailable',
          '提示词反推尚未接入可用的模型渠道，请先在设置中配置渠道后重试',
          502,
        );
      }
      if (code === 'needs-omnimux' || code === 'headless-skill-not-found') {
        throw new ImageReversePromptError(
          'analyze-unavailable',
          '提示词反推依赖的执行中枢或技能未就绪，请重启应用后重试',
          502,
        );
      }
      if (code === 'headless-skill-transport-exceeded') {
        throw new ImageReversePromptError(
          'invalid-request',
          '图片文件超出分析传输容量限制，请压缩或缩小后重试',
          400,
        );
      }
      if (code === 'headless-skill-timeout') {
        throw new ImageReversePromptError(
          'analyze-failed',
          '提示词反推超时，请稍后重试',
          502,
        );
      }
      if (code === 'headless-skill-cancelled') {
        throw new ImageReversePromptError(
          'analyze-failed',
          '提示词反推已取消',
          502,
        );
      }
      if (
        code === 'headless-skill-schema-invalid'
        || code === 'headless-skill-empty-response'
        || code === 'omnimux-invalid-response'
      ) {
        throw new ImageReversePromptError(
          'analyze-empty',
          '模型未返回有效的提示词反推结果，请重试',
          502,
        );
      }
      if (code === 'headless-skill-invalid-request') {
        throw new ImageReversePromptError(
          'invalid-request',
          '提示词反推请求参数无效',
          400,
        );
      }
      throw new ImageReversePromptError(
        'analyze-failed',
        '提示词反推调用失败，请检查模型渠道配置后重试',
        502,
      );
    }

    const normalized = normalizeReversePromptResult(rawData);
    if (!normalized) {
      throw new ImageReversePromptError(
        'analyze-empty',
        '模型未返回有效的提示词反推结果，请重试',
        502,
      );
    }

    return {
      ...normalized,
      model: usedModel,
    };
  };
}
