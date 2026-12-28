/**
 * Pure async runner for video frame-by-frame breakdown tasks.
 * Zero React/Zustand/DOM imports so lifecycle invariants run under node --test.
 */

import type { VideoBreakdownDimension } from '../../../shared/videoTools/breakdownContract.ts';
import { registerDerivedTask, releaseDerivedTask } from './derivedTaskActivity.ts';
import {
  VIDEO_FRAME_BREAKDOWN_ORIGIN,
  planVideoBreakdownSettlement,
  type BreakdownTableOutputData,
  type VideoBreakdownProvisionPlan,
} from './planVideoBreakdownDownstream.ts';

export interface BreakdownApiResponse {
  ok: boolean;
  body?: {
    data?: BreakdownTableOutputData | null;
    error?: string;
    message?: string;
  } | null;
}

function firstTrimmedRunner(...values: unknown[]): string {
  for (const val of values) {
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

export interface BreakdownRetryContextInput {
  nodeId: string;
  nodeData: Record<string, unknown>;
  edges: ReadonlyArray<{ source?: string; target?: string }>;
  fallbackWorkspaceId?: string | null;
  getCanvasWorkspaceId?: () => string | null;
}

export function resolveBreakdownRetryContext(input: BreakdownRetryContextInput): {
  workspaceId: string;
  sourceVideoNodeId: string;
} | null {
  const workspaceId = input.getCanvasWorkspaceId
    ? firstTrimmedRunner(input.getCanvasWorkspaceId())
    : firstTrimmedRunner(input.fallbackWorkspaceId, input.nodeData.__workspaceId, input.nodeData.workspaceId);
  if (!workspaceId) return null;
  const edgeSourceId = input.edges.find(
    (e) => e.target === input.nodeId && e.source && e.source !== input.nodeId,
  )?.source;
  const rawSourceVideoNodeId = firstTrimmedRunner(input.nodeData.sourceVideoNodeId, edgeSourceId);
  const sourceVideoNodeId = rawSourceVideoNodeId && rawSourceVideoNodeId !== input.nodeId
    ? rawSourceVideoNodeId
    : '';
  return { workspaceId, sourceVideoNodeId };
}

export interface ExecuteVideoBreakdownTaskInput {
  workspaceId: string;
  sourceNodeId: string;
  videoPath: string;
  dimensions: readonly VideoBreakdownDimension[];
  title?: string;
  nodeLabel: string;
  locale: 'zh' | 'en';
  provision: VideoBreakdownProvisionPlan;
  fallbackError: string;
  applyCanvasInputMutation: (
    mutation: Record<string, unknown>,
    opts?: { undoStep?: boolean },
  ) => { status: string };
  onSelectTarget?: (targetNodeId: string) => void;
  onRefreshTable?: (workspaceId: string, tableId: string) => void;
  isTargetActive: (workspaceId: string, targetNodeId: string) => boolean;
  subscribeNodes?: (listener: () => void) => () => void;
  requestBreakdown: (
    workspaceId: string,
    payload: {
      nodeId: string;
      videoPath: string;
      dimensions: VideoBreakdownDimension[];
      title?: string;
      targetNodeId: string;
      locale: 'zh' | 'en';
    },
    opts: { signal: AbortSignal },
  ) => Promise<BreakdownApiResponse>;
  onError: (message: string) => void;
  undoStep?: boolean;
}

export async function executeVideoBreakdownTask(
  input: ExecuteVideoBreakdownTaskInput,
): Promise<boolean> {
  const { workspaceId, provision, isTargetActive, applyCanvasInputMutation, onError, fallbackError } = input;
  const targetNodeId = provision.targetNodeId;
  if (provision.mode === 'noop') return false;

  registerDerivedTask(VIDEO_FRAME_BREAKDOWN_ORIGIN, targetNodeId);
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
      unsubscribe = input.subscribeNodes(() => { checkAlive(); });
    }

    const res = await input.requestBreakdown(
      workspaceId,
      {
        nodeId: input.sourceNodeId,
        videoPath: input.videoPath,
        dimensions: [...input.dimensions],
        ...(input.title ? { title: input.title } : {}),
        targetNodeId,
        locale: input.locale,
      },
      { signal: controller.signal },
    );
    if (controller.signal.aborted || !checkAlive()) return false;

    const data = res.body?.data;
    if (!res.ok || !data?.tableId || !data.tablePath) {
      const message = res.body?.message || res.body?.error || fallbackError;
      const settlement = planVideoBreakdownSettlement({ targetNodeId, error: message });
      const settled = applyCanvasInputMutation({ nodePatches: settlement.nodePatches });
      if (settled.status !== 'allowed') {
        onError(fallbackError);
        return false;
      }
      onError(message);
      return false;
    }

    input.onRefreshTable?.(workspaceId, data.tableId);
    const settlement = planVideoBreakdownSettlement({
      targetNodeId,
      label: input.nodeLabel,
      tableResult: data,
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
    const settlement = planVideoBreakdownSettlement({ targetNodeId, error: message });
    applyCanvasInputMutation({ nodePatches: settlement.nodePatches });
    onError(message);
    return false;
  } finally {
    unsubscribe?.();
    releaseDerivedTask(VIDEO_FRAME_BREAKDOWN_ORIGIN, targetNodeId);
  }
}
