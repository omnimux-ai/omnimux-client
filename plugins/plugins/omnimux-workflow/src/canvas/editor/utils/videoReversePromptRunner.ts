/**
 * Pure async orchestration runner for video reverse-prompt tasks.
 * Zero React/Zustand/DOM/UI imports so lifecycle invariants run directly under node --test.
 */

import {
  formatVideoReversePromptNodeText,
  normalizeVideoReversePromptResult,
  type VideoReversePromptIdentityMode,
} from '../../../shared/videoTools/reversePromptContract.ts';
import {
  registerDerivedTask,
  releaseDerivedTask,
} from './derivedTaskActivity.ts';
import {
  VIDEO_REVERSE_PROMPT_ORIGIN,
  planVideoReversePromptSettlement,
  type VideoReversePromptProvisionPlan,
} from './planVideoReversePromptDownstream.ts';

export function firstTrimmedString(...candidates: unknown[]): string {
  for (const item of candidates) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

export interface ReversePromptTaskApiResponse {
  ok: boolean;
  body?: {
    data?: {
      prompt?: unknown;
      subject?: unknown;
      cameraMotion?: unknown;
      lighting?: unknown;
      styleTags?: unknown;
      negativeHints?: unknown;
      model?: unknown;
    } | null;
    error?: string;
    message?: string;
  } | null;
}

export interface ExecuteVideoReversePromptTaskInput {
  workspaceId: string;
  sourceNodeId: string;
  videoPath: string;
  title?: string;
  nodeLabel: string;
  locale: 'zh' | 'en';
  identityMode?: VideoReversePromptIdentityMode;
  productOrPropSwap?: string;
  provision: VideoReversePromptProvisionPlan;
  fallbackError: string;
  applyCanvasInputMutation: (
    mutation: Record<string, unknown>,
    opts?: { undoStep?: boolean },
  ) => { status: string };
  onSelectTarget?: (targetNodeId: string) => void;
  isTargetActive: (workspaceId: string, targetNodeId: string) => boolean;
  subscribeNodes?: (listener: () => void) => () => void;
  requestReversePrompt: (
    workspaceId: string,
    payload: {
      nodeId: string;
      videoPath: string;
      title?: string;
      locale: 'zh' | 'en';
      identityMode?: VideoReversePromptIdentityMode;
      productOrPropSwap?: string;
    },
    opts: { signal: AbortSignal },
  ) => Promise<ReversePromptTaskApiResponse>;
  onError: (message: string) => void;
  undoStep?: boolean;
}

/**
 * Execute a create or in-place retry video reverse-prompt task without binding
 * settlement lifetime to the source video node's mount ref.
 */
export async function executeVideoReversePromptTask(
  input: ExecuteVideoReversePromptTaskInput,
): Promise<boolean> {
  const { workspaceId, provision, isTargetActive, applyCanvasInputMutation, onError, fallbackError } = input;
  const targetNodeId = provision.targetNodeId;
  if (provision.mode === 'noop') return false;

  registerDerivedTask(VIDEO_REVERSE_PROMPT_ORIGIN, targetNodeId);
  let controller: AbortController | null = null;
  let unsubscribe: (() => void) | null = null;
  let provisioned = false;

  try {
    const nodesToAdd = provision.addNodes.map((n) => ({
      ...n,
      data: { ...n.data, __workspaceId: workspaceId },
    }));
    const applied = applyCanvasInputMutation(
      {
        ...(nodesToAdd.length ? { addNodes: nodesToAdd } : {}),
        ...(provision.addEdges.length ? { addEdges: provision.addEdges } : {}),
        ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches } : {}),
      },
      input.undoStep ? { undoStep: true } : undefined,
    );
    if (applied.status !== 'allowed') {
      onError(fallbackError);
      return false;
    }
    provisioned = true;
    input.onSelectTarget?.(targetNodeId);

    controller = new AbortController();
    const checkAlive = () => {
      if (!isTargetActive(workspaceId, targetNodeId)) {
        controller?.abort();
        return false;
      }
      return true;
    };
    if (input.subscribeNodes) {
      unsubscribe = input.subscribeNodes(() => {
        checkAlive();
      });
    }

    const res = await input.requestReversePrompt(
      workspaceId,
      {
        nodeId: input.sourceNodeId,
        videoPath: input.videoPath,
        ...(input.title ? { title: input.title } : {}),
        locale: input.locale,
        ...(input.identityMode ? { identityMode: input.identityMode } : {}),
        ...(input.productOrPropSwap ? { productOrPropSwap: input.productOrPropSwap } : {}),
      },
      { signal: controller.signal },
    );
    if (controller.signal.aborted || !checkAlive()) return false;

    const rawData = res.body?.data;
    const normalized = rawData
      ? normalizeVideoReversePromptResult({
          prompt: rawData.prompt,
          subject: rawData.subject,
          camera_motion: rawData.cameraMotion,
          lighting: rawData.lighting,
          style_tags: Array.isArray(rawData.styleTags) ? rawData.styleTags : [],
          negative_hints: rawData.negativeHints,
        })
      : null;

    if (!res.ok || !normalized) {
      const message = res.body?.message || res.body?.error || fallbackError;
      const settlement = planVideoReversePromptSettlement({ targetNodeId, error: message });
      const settled = applyCanvasInputMutation({ nodePatches: settlement.nodePatches });
      if (settled.status !== 'allowed') {
        onError(fallbackError);
        return false;
      }
      onError(message);
      return false;
    }

    const content = formatVideoReversePromptNodeText(normalized, input.locale);
    const model = typeof rawData?.model === 'string' && rawData.model.trim() ? rawData.model.trim() : undefined;
    const settlement = planVideoReversePromptSettlement({
      targetNodeId,
      label: input.nodeLabel,
      content,
      model,
    });
    const settled = applyCanvasInputMutation({ nodePatches: settlement.nodePatches });
    if (settled.status !== 'allowed') {
      onError(fallbackError);
      return false;
    }
    return true;
  } catch (error) {
    if (!provisioned) {
      onError(error instanceof Error && error.message ? error.message : fallbackError);
      return false;
    }
    if (controller?.signal.aborted || !isTargetActive(workspaceId, targetNodeId)) {
      return false;
    }
    const message = error instanceof Error && error.message ? error.message : fallbackError;
    const settlement = planVideoReversePromptSettlement({ targetNodeId, error: message });
    applyCanvasInputMutation({ nodePatches: settlement.nodePatches });
    onError(message);
    return false;
  } finally {
    unsubscribe?.();
    releaseDerivedTask(VIDEO_REVERSE_PROMPT_ORIGIN, targetNodeId);
  }
}
