import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { resolveSafeVideoSource } from '../media/resolveSafeVideoSource.ts';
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
    if (host.startsWith('::') || host.includes(':ffff:') || host.startsWith('0:')) return true;
    if (/^(?:fc|fd|fe[89ab]|ff)/i.test(host)) return true;
    return false;
  }
  return !host.includes('.');
}

function isPublicRemoteVideoUrl(raw: string): boolean {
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
 * Async input fingerprint using `node:fs/promises` `stat` (zero sync fs I/O).
 */
export async function computeAsyncVideoFingerprint(input: {
  workspaceId: string;
  nodeId: string;
  mediaPathOrUrl: string;
  model: string;
}): Promise<string> {
  let fileStat: { size: number; mtimeMs: number } | null = null;
  if (!/^https?:\/\//i.test(input.mediaPathOrUrl)) {
    try {
      const info = await stat(input.mediaPathOrUrl);
      if (info.isFile()) {
        fileStat = { size: info.size, mtimeMs: Math.trunc(info.mtimeMs) };
      }
    } catch {
      fileStat = null;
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
    deps.store.get(workspaceId);

    const absVideoPath = deps.resolveVideoPath
      ? await deps.resolveVideoPath(workspaceId, input.videoPath)
      : await resolveSafeVideoSource(deps, workspaceId, input.videoPath, signal);
    if (!absVideoPath) {
      throw new VideoReversePromptError('video-not-found', '未找到指定视频文件', 404);
    }
    if (/^https?:\/\//i.test(absVideoPath) && !isPublicRemoteVideoUrl(absVideoPath)) {
      throw new VideoReversePromptError('path-denied', '不支持内网或回环地址视频链接', 400);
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
    });

    const verifyFingerprint = async () =>
      (await computeAsyncVideoFingerprint({
        workspaceId,
        nodeId: input.nodeId,
        mediaPathOrUrl: absVideoPath,
        model: analyzeModel.modelId,
      })) === inputFingerprint;

    let structuredData: unknown;
    let usedModel = analyzeModel.modelId;
    try {
      const res = await headlessSkill.run({
        skillName: WORKFLOW_VIDEO_DECONSTRUCT_SKILL,
        input: buildVideoReversePromptInput({ title: input.title, locale: input.locale }),
        references: [{ type: 'video', pathOrUrl: absVideoPath }],
        outputSchema: VIDEO_REVERSE_PROMPT_SCHEMA,
        modality: 'video',
        label: `视频提示词反推：${input.title}`,
        ownerPlugin: 'omnimux-workflow',
        targetId: `${workspaceId}:${input.nodeId}:reverse-prompt`,
        inputFingerprint,
        verifyFingerprint,
        model: analyzeModel.modelId,
        ...(signal ? { signal } : {}),
      });
      if (res?.model && typeof res.model === 'string') {
        usedModel = res.model;
      }
      if (res && 'mode' in res && res.mode !== undefined && res.mode !== 'live') {
        throw new VideoReversePromptError(
          'analyze-unavailable',
          '视频理解服务未处于实时执行模式，请检查执行中枢配置后重试',
          502,
        );
      }
      if (res?.mode === 'live' && res.data && typeof res.data === 'object' && !Array.isArray(res.data)) {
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
