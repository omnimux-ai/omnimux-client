/**
 * Pure async orchestration runner for video-to-text transcription tasks.
 * Zero React/Zustand/DOM imports so lifecycle invariants run directly under node --test.
 */

import {
  resolveVideoTranscribeErrorKey,
  type VideoTranscribeFormat,
} from '../../../shared/videoTools/videoTranscribeContract.ts';
import {
  registerDerivedTask,
  releaseDerivedTask,
} from './derivedTaskActivity.ts';
import {
  VIDEO_TRANSCRIBE_ORIGIN,
  planVideoTranscribeSettlement,
  type VideoTranscribeProvisionPlan,
} from './planVideoTranscribeDownstream.ts';

export function firstTrimmedString(...candidates: unknown[]): string {
  for (const item of candidates) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

export interface VideoTranscribeTaskApiResponse {
  ok: boolean;
  body?: {
    data?: {
      text?: unknown;
      format?: unknown;
      model?: unknown;
      language?: unknown;
      duration?: unknown;
    } | null;
    error?: string;
    code?: string | number;
    message?: string;
  } | null;
}

export interface ExecuteVideoTranscribeTaskInput {
  workspaceId: string;
  sourceNodeId: string;
  videoPath: string;
  format: VideoTranscribeFormat;
  title?: string;
  nodeLabel: string;
  provision: VideoTranscribeProvisionPlan;
  t: (key: string) => string;
  fallbackError: string;
  applyCanvasInputMutation: (
    mutation: Record<string, unknown>,
    opts?: { undoStep?: boolean },
  ) => { status: string };
  onSelectTarget?: (targetNodeId: string) => void;
  isTargetActive: (workspaceId: string, targetNodeId: string) => boolean;
  subscribeNodes?: (listener: () => void) => () => void;
  requestTranscribe: (
    workspaceId: string,
    payload: { nodeId: string; videoPath: string; format: VideoTranscribeFormat; title?: string },
    opts: { signal: AbortSignal },
  ) => Promise<VideoTranscribeTaskApiResponse>;
  onError: (message: string) => void;
  undoStep?: boolean;
}

function resolveLocalizedTranscribeError(
  body: VideoTranscribeTaskApiResponse['body'],
  t: (key: string) => string,
  fallbackError: string,
): string {
  const codeCandidate =
    typeof body?.code === 'string' && body.code.trim()
      ? body.code.trim()
      : typeof body?.error === 'string' && body.error.trim()
        ? body.error.trim()
        : undefined;
  const key = resolveVideoTranscribeErrorKey(codeCandidate);
  if (key) {
    const localized = t(key);
    if (localized && localized !== key) return localized;
  }
  return fallbackError;
}

export async function executeVideoTranscribeTask(
  input: ExecuteVideoTranscribeTaskInput,
): Promise<boolean> {
  const { workspaceId, provision, isTargetActive, applyCanvasInputMutation, onError, fallbackError, t } = input;
  const targetNodeId = provision.targetNodeId;
  if (provision.mode === 'noop') return false;

  registerDerivedTask(VIDEO_TRANSCRIBE_ORIGIN, targetNodeId);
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

    const res = await input.requestTranscribe(
      workspaceId,
      {
        nodeId: input.sourceNodeId,
        videoPath: input.videoPath,
        format: input.format,
        ...(input.title ? { title: input.title } : {}),
      },
      { signal: controller.signal },
    );
    if (controller.signal.aborted || !checkAlive()) return false;

    const rawData = res.body?.data;
    const text = typeof rawData?.text === 'string' ? rawData.text.trim() : '';
    if (!res.ok || !text) {
      const message = resolveLocalizedTranscribeError(res.body, t, fallbackError);
      const settlement = planVideoTranscribeSettlement({
        targetNodeId,
        format: input.format,
        error: message,
      });
      const settled = applyCanvasInputMutation({ nodePatches: settlement.nodePatches });
      if (settled.status !== 'allowed') {
        onError(fallbackError);
        return false;
      }
      onError(message);
      return false;
    }

    const model = typeof rawData?.model === 'string' && rawData.model.trim() ? rawData.model.trim() : undefined;
    const language = typeof rawData?.language === 'string' && rawData.language.trim() ? rawData.language.trim() : undefined;
    const duration = typeof rawData?.duration === 'number' && Number.isFinite(rawData.duration) && rawData.duration >= 0
      ? rawData.duration
      : undefined;

    const settlement = planVideoTranscribeSettlement({
      targetNodeId,
      format: input.format,
      label: input.nodeLabel,
      text,
      ...(model ? { model } : {}),
      ...(language ? { language } : {}),
      ...(duration !== undefined ? { duration } : {}),
    });
    const settled = applyCanvasInputMutation({ nodePatches: settlement.nodePatches });
    if (settled.status !== 'allowed') {
      onError(fallbackError);
      return false;
    }
    return true;
  } catch (error) {
    if (controller?.signal.aborted || !isTargetActive(workspaceId, targetNodeId)) {
      return false;
    }
    if (!provisioned) {
      onError(fallbackError);
      return false;
    }
    const errCode =
      error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : undefined;
    const key = resolveVideoTranscribeErrorKey(errCode);
    const localized = key ? t(key) : '';
    const message = localized && localized !== key ? localized : fallbackError;
    const settlement = planVideoTranscribeSettlement({
      targetNodeId,
      format: input.format,
      error: message,
    });
    applyCanvasInputMutation({ nodePatches: settlement.nodePatches });
    onError(message);
    return false;
  } finally {
    unsubscribe?.();
    releaseDerivedTask(VIDEO_TRANSCRIBE_ORIGIN, targetNodeId);
  }
}
