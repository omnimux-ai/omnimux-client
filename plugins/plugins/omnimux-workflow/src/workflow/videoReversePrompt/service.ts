import { createHash } from 'node:crypto';
import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { isPrivateHostname } from '../../../lib/host-kit.js';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { ProjectPathError, resolveProjectRelPath, resolveSafeProjectPath } from '../../projects/paths.ts';
import { materialTypeFromFilename } from '../../shared/localMedia.ts';
import { WORKFLOW_VIDEO_DECONSTRUCT_SKILL } from '../workflowSkills.ts';
import { describeVideoAnalyzeFailure } from '../videoAnalyzeFailure.ts';
import { describeVideoAnalyzeModelFailure, resolveVideoAnalyzeModel } from '../analyzeModel.ts';
import {
  VIDEO_REVERSE_PROMPT_SCHEMA,
  buildVideoReversePromptInput,
  normalizeVideoReversePromptResult,
} from '../../shared/videoTools/reversePromptContract.ts';
import type { HeadlessSkillSeam } from '../videoAnalysisSchema.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoReversePromptError } from './errors.ts';
import type {
  ParsedReversePromptVideoRequest,
  ReversePromptVideoResult,
} from './schema.ts';

export interface VideoReversePromptServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const logger = createWorkflowLogger('video-reverse-prompt');

export function isPublicRemoteVideoUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!host || host.includes('%')) return false;
    return !isPrivateHostname(host, { allowPublicIpv6Literal: true });
  } catch {
    return false;
  }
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

async function checkPersistedImportedVideo(
  absCandidate: string,
  nodeId: string,
  snapshot: unknown,
): Promise<string | null> {
  if (!isAbsolute(absCandidate) || materialTypeFromFilename(absCandidate) !== 'video') return null;
  const normalized = resolve(absCandidate);
  const nodes = snapshot && typeof snapshot === 'object' && Array.isArray((snapshot as { nodes?: unknown }).nodes)
    ? (snapshot as { nodes: unknown[] }).nodes
    : [];
  const matched = nodes.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const node = item as { id?: unknown; data?: Record<string, unknown> };
    if (node.id !== nodeId || !node.data || typeof node.data !== 'object') return false;
    const realPath = typeof node.data.realPath === 'string' ? node.data.realPath.trim() : '';
    const sourceVideoPath = typeof node.data.sourceVideoPath === 'string' ? node.data.sourceVideoPath.trim() : '';
    return (realPath && resolve(realPath) === normalized) || (sourceVideoPath && resolve(sourceVideoPath) === normalized);
  });
  if (!matched) return null;
  try {
    const linkInfo = await lstat(normalized);
    if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) return null;
    const real = await realpath(normalized);
    if (real !== normalized) return null;
    return normalized;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

/**
 * Strictly contain local video references to `[boundRoot, workspaceDir, mediaDir]`
 * (with symlink rejection via `resolveSafeProjectPath`), or allow an externally
 * imported non-symlink regular video only if it matches the persisted node record.
 * Zero sync fs I/O.
 */
export async function resolveContainedVideoRef(
  deps: VideoReversePromptServiceDeps,
  workspaceId: string,
  nodeId: string,
  videoPath: string,
  snapshot: unknown,
  signal?: AbortSignal,
): Promise<{ pathOrUrl: string; isRemote: boolean }> {
  signal?.throwIfAborted();
  if (!WORKSPACE_ID_RE.test(workspaceId)) {
    throw new VideoReversePromptError('invalid-id', '工作区标识无效', 400);
  }
  const trimmed = videoPath.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    if (!isPublicRemoteVideoUrl(trimmed)) {
      throw new VideoReversePromptError('path-denied', '不支持内网或回环地址视频链接', 400);
    }
    return { pathOrUrl: trimmed, isRemote: true };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(trimmed)) {
    throw new VideoReversePromptError('path-denied', '不支持的视频协议地址', 400);
  }
  if (!trimmed || trimmed.includes('\0')) {
    throw new VideoReversePromptError('path-denied', '视频路径包含非法空字符', 400);
  }

  const boundRoot = deps.store.resolveProjectRoot(workspaceId)?.path;
  const workspaceDir = resolve(deps.store.workspacesDir, workspaceId);
  const mediaRoot = deps.mediaDir ? resolve(deps.mediaDir) : undefined;

  let parsedUrl: URL | null = null;
  if (trimmed.startsWith('/')) {
    try {
      parsedUrl = new URL(trimmed, 'http://localhost');
    } catch {
      throw new VideoReversePromptError('invalid-request', '视频路径格式无效', 400);
    }
  }

  // 1. Project-relative query form: ?rel=<relative>
  if (parsedUrl?.searchParams.has('rel')) {
    const rel = parsedUrl.searchParams.get('rel') ?? '';
    if (!rel || rel.includes('\0') || isAbsolute(rel)) {
      throw new VideoReversePromptError('path-denied', '视频路径必须为项目内相对路径', 400);
    }
    if (boundRoot) {
      try {
        const candidate = resolveProjectRelPath(boundRoot, rel);
        const found = await checkContainedRegularFile(candidate, boundRoot, signal);
        if (found) return { pathOrUrl: found, isRemote: false };
      } catch (error) {
        if (error instanceof ProjectPathError) {
          throw new VideoReversePromptError('path-denied', '视频路径超出当前项目安全范围', 400);
        }
        throw error;
      }
      throw new VideoReversePromptError('video-not-found', '未找到指定视频文件', 404);
    }
    if (deps.resolveProjectFile) {
      try {
        const resolved = deps.resolveProjectFile(workspaceId, rel);
        const found = await checkContainedRegularFile(resolved, workspaceDir, signal);
        if (found) return { pathOrUrl: found, isRemote: false };
      } catch (error) {
        const errCode = error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : '';
        if (error instanceof ProjectPathError) {
          throw new VideoReversePromptError('path-denied', '视频路径超出当前项目安全范围', 400);
        }
        if (errCode === 'not-found' || errCode === 'project-not-found') {
          throw new VideoReversePromptError('video-not-found', '未找到指定视频文件', 404);
        }
        throw error;
      }
    }
    throw new VideoReversePromptError('video-not-found', '未找到指定视频文件', 404);
  }

  // 2. Local-file query form: ?path=<abs>
  if (parsedUrl?.searchParams.has('path')) {
    const decoded = parsedUrl.searchParams.get('path') ?? '';
    if (!decoded || decoded.includes('\0') || !isAbsolute(decoded)) {
      throw new VideoReversePromptError('path-denied', '本地视频路径非法', 400);
    }
    const allowedRoots = [boundRoot, workspaceDir, mediaRoot].filter((v): v is string => Boolean(v));
    for (const root of allowedRoots) {
      try {
        const found = await checkContainedRegularFile(decoded, root, signal);
        if (found) return { pathOrUrl: found, isRemote: false };
      } catch (error) {
        if (!(error instanceof ProjectPathError)) throw error;
      }
    }
    const persisted = await checkPersistedImportedVideo(decoded, nodeId, snapshot);
    if (persisted) return { pathOrUrl: persisted, isRemote: false };
    throw new VideoReversePromptError('path-denied', '视频路径超出当前工作区或媒体目录安全范围', 400);
  }

  // 3. Media route prefix: ^/(omnimux-workflow|dsh-workflow)/media/<rel>
  const cleanPath = parsedUrl ? parsedUrl.pathname : (trimmed.split(/[?#]/)[0] ?? trimmed);
  const mediaPrefixMatch = /^\/(?:omnimux-workflow|dsh-workflow)\/media\/(.+)$/.exec(cleanPath);
  if (mediaPrefixMatch?.[1] && mediaRoot) {
    let stripped: string;
    try {
      stripped = decodeURIComponent(mediaPrefixMatch[1]);
    } catch {
      throw new VideoReversePromptError('invalid-request', '媒体路径编码无效', 400);
    }
    if (
      !stripped
      || stripped.includes('\0')
      || stripped.includes('\\')
      || isAbsolute(stripped)
      || stripped.split('/').includes('..')
    ) {
      throw new VideoReversePromptError('path-denied', '视频路径超出媒体目录安全范围', 400);
    }
    const candidates = [
      join(mediaRoot, stripped),
      join(mediaRoot, 'videos', basename(stripped)),
      join(mediaRoot, basename(stripped)),
    ];
    let sawEscape = false;
    for (const candidate of candidates) {
      try {
        const found = await checkContainedRegularFile(candidate, mediaRoot, signal);
        if (found) return { pathOrUrl: found, isRemote: false };
      } catch (error) {
        if (error instanceof ProjectPathError) sawEscape = true;
        else throw error;
      }
    }
    if (sawEscape) {
      throw new VideoReversePromptError('path-denied', '视频路径超出媒体目录安全范围', 400);
    }
    throw new VideoReversePromptError('video-not-found', '未找到指定视频文件', 404);
  }

  // 4. Plain path: must resolve strictly inside boundRoot, workspaceDir, mediaRoot, or persisted imported video node.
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
      if (found) return { pathOrUrl: found, isRemote: false };
    } catch (error) {
      if (error instanceof ProjectPathError) sawContainmentError = true;
      else throw error;
    }
  }
  if (isAbsolute(cleanPath)) {
    const persisted = await checkPersistedImportedVideo(cleanPath, nodeId, snapshot);
    if (persisted) return { pathOrUrl: persisted, isRemote: false };
    throw new VideoReversePromptError('path-denied', '视频路径超出当前工作区或媒体目录安全范围', 400);
  }
  if (sawContainmentError) {
    throw new VideoReversePromptError('path-denied', '视频路径超出当前工作区或媒体目录安全范围', 400);
  }
  throw new VideoReversePromptError('video-not-found', '未找到指定视频文件', 404);
}

/**
 * Async input fingerprint using `node:fs/promises` `stat` (zero sync fs I/O).
 */
export async function computeAsyncVideoFingerprint(input: {
  workspaceId: string;
  nodeId: string;
  mediaPathOrUrl: string;
  model: string;
  identityMode?: string;
  productOrPropSwap?: string;
}): Promise<string> {
  let fileStat: { size: number; mtimeMs: number } | null = null;
  if (!/^https?:\/\//i.test(input.mediaPathOrUrl)) {
    const info = await regularFileStat(input.mediaPathOrUrl);
    if (info) {
      fileStat = { size: info.size, mtimeMs: Math.trunc(info.mtimeMs) };
    }
  }
  return createHash('sha256')
    .update(
      JSON.stringify({
        operation: 'video-reverse-prompt',
        workspaceId: input.workspaceId,
        nodeId: input.nodeId,
        mediaPathOrUrl: input.mediaPathOrUrl,
        fileStat,
        model: input.model,
        ...(input.identityMode ? { identityMode: input.identityMode } : {}),
        ...(input.productOrPropSwap ? { productOrPropSwap: input.productOrPropSwap } : {}),
      }),
    )
    .digest('hex');
}

export function createVideoReversePromptService(deps: VideoReversePromptServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedReversePromptVideoRequest,
    signal?: AbortSignal,
  ): Promise<ReversePromptVideoResult> => {
    signal?.throwIfAborted();
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoReversePromptError('invalid-id', '工作区标识无效', 400);
    }
    const snapshot = deps.store.get(workspaceId);

    let absVideoPath: string;
    if (deps.resolveVideoPath) {
      const resolved = await deps.resolveVideoPath(workspaceId, input.videoPath);
      if (!resolved) {
        throw new VideoReversePromptError('video-not-found', '未找到指定视频文件', 404);
      }
      if (/^https?:\/\//i.test(resolved) && !isPublicRemoteVideoUrl(resolved)) {
        throw new VideoReversePromptError('path-denied', '不支持内网或回环地址视频链接', 400);
      }
      absVideoPath = resolved;
    } else {
      const ref = await resolveContainedVideoRef(deps, workspaceId, input.nodeId, input.videoPath, snapshot, signal);
      absVideoPath = ref.pathOrUrl;
    }

    const headlessSkill = deps.getSeam?.('headlessSkill') as HeadlessSkillSeam | undefined;
    if (!headlessSkill || typeof headlessSkill.run !== 'function') {
      throw new VideoReversePromptError(
        'analyze-unavailable',
        '视频理解能力不可用，请确认已启用执行中枢无头技能服务后重试',
        502,
      );
    }

    const analyzeModel = resolveVideoAnalyzeModel(deps.getSeam);
    if (!analyzeModel.ok || !analyzeModel.modelId) {
      throw new VideoReversePromptError(
        'analyze-model-unavailable',
        describeVideoAnalyzeModelFailure(analyzeModel),
        502,
      );
    }

    const inputFingerprint = await computeAsyncVideoFingerprint({
      workspaceId,
      nodeId: input.nodeId,
      mediaPathOrUrl: absVideoPath,
      model: analyzeModel.modelId,
      identityMode: input.identityMode,
      productOrPropSwap: input.productOrPropSwap,
    });

    const verifyFingerprint = async () => {
      const latestModel = analyzeModel.deferToHub ? resolveVideoAnalyzeModel(deps.getSeam) : analyzeModel;
      if (!latestModel.ok || !latestModel.modelId) return false;
      return (await computeAsyncVideoFingerprint({
        workspaceId,
        nodeId: input.nodeId,
        mediaPathOrUrl: absVideoPath,
        model: latestModel.modelId,
        identityMode: input.identityMode,
        productOrPropSwap: input.productOrPropSwap,
      })) === inputFingerprint;
    };

    let structuredData: unknown;
    let usedModel = analyzeModel.modelId;
    try {
      const res = await headlessSkill.run({
        skillName: WORKFLOW_VIDEO_DECONSTRUCT_SKILL,
        input: buildVideoReversePromptInput({
          title: input.title,
          locale: input.locale,
          identityMode: input.identityMode,
          productOrPropSwap: input.productOrPropSwap,
        }),
        references: [{ type: 'video', pathOrUrl: absVideoPath }],
        outputSchema: VIDEO_REVERSE_PROMPT_SCHEMA,
        modality: 'video',
        label: `视频提示词反推：${input.title}`,
        ownerPlugin: 'omnimux-workflow',
        targetId: `${workspaceId}:${input.nodeId}:reverse-prompt`,
        inputFingerprint,
        verifyFingerprint,
        ...(analyzeModel.deferToHub ? {} : { model: analyzeModel.modelId }),
        ...(signal ? { signal } : {}),
      });
      const candidateModel = typeof res?.model === 'string' ? res.model.trim() : '';
      if (candidateModel) {
        usedModel = candidateModel;
      }
      if (res && 'mode' in res && res.mode !== undefined && res.mode !== 'live') {
        throw new VideoReversePromptError(
          'analyze-unavailable',
          '视频理解服务未处于实时执行模式，请检查执行中枢配置后重试',
          502,
        );
      }
      if (res?.data && typeof res.data === 'object' && !Array.isArray(res.data)) {
        structuredData = res.data;
      }
    } catch (err) {
      if (err instanceof VideoReversePromptError) throw err;
      const errCode = err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
      if (errCode === 'headless-skill-stale-input') {
        throw new VideoReversePromptError('stale-input', '视频内容在反推过程中发生变化，请重试', 409);
      }
      const failure = describeVideoAnalyzeFailure(err);
      logger.error('headlessSkill video reverse-prompt failed', {
        code: failure.code,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new VideoReversePromptError(failure.code, failure.message, 502);
    }

    if (!(await verifyFingerprint())) {
      throw new VideoReversePromptError('stale-input', '视频内容在反推过程中发生变化，请重试', 409);
    }

    const normalized = normalizeVideoReversePromptResult(structuredData);
    if (!normalized) {
      throw new VideoReversePromptError(
        'analyze-empty',
        '模型未返回有效的视频提示词反推结果，请重试',
        502,
      );
    }

    return {
      prompt: normalized.prompt,
      subject: normalized.subject,
      cameraMotion: normalized.cameraMotion,
      lighting: normalized.lighting,
      styleTags: normalized.styleTags,
      negativeHints: normalized.negativeHints,
      model: usedModel,
    };
  };
}
