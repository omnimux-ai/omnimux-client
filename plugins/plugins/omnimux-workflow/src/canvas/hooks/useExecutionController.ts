/**
 * useExecutionController — M3 port of Gxgen `useExecutionSSE` +
 * `useExecutionSync` (island flavor).
 *
 * Owns the execution lifecycle for the canvas:
 *  - startExecution: POST create (full / subset / single) -> subscribe SSE
 *  - pause / resume / cancel control calls
 *  - SSE event handling: control state -> executionStore; per-node states
 *    and mock results -> canvasStore node.data (only the changed node is
 *    updated — the Gxgen performance pattern; result writes also trigger
 *    the M2 autosave layer)
 *  - island reload: restore every still-live execution by executionId
 *    (GET list -> snapshot backfill -> re-subscribe)
 *
 * #2255 — every manual submit owns its own run: its own execution id, its own
 * SSE stream, and its own node statuses. The canvas used to hold one execution
 * slot, so a submit arriving while another run was live was dropped without a
 * word. Events are attributed through the `executionId` every payload carries,
 * which is what keeps concurrent runs from settling each other's nodes.
 *
 * Differences from Gxgen: EventSource instead of fetch-stream (the plugin
 * exposes a dedicated GET /events route), no auth token (local same-origin).
 */

import { useCallback, useEffect, useRef } from 'react';
import { WORKFLOW_API_ROUTES } from '../../shared/api';
import type {
  ExecutionSnapshotDto,
  GenerationErrorDetail,
  NodeExecutionApiStatus,
  NodeLatestExecutionOutcomeDto,
} from '../../shared/api';
import { normalizeGenerationErrorDetail } from '../../shared/validation/generationErrorDetail.ts';
import type { RunSnapshotProof } from '../../shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import {
  createExecution,
  getExecution,
  listExecutions,
} from '../bridge/apiClient';
import { useCanvasStore } from '../store/canvasStore';
import {
  useExecutionStore,
  isLiveExecutionStatus,
  LOCAL_RUN_ID,
  type ExecutionUiStatus,
  type NodeSubmissionResult,
} from '../store/executionStore';
import { t } from '../i18n';
import { sanitizeEdges, sanitizeNodes, signatureOf } from '../bridge/persistSanitize';
import type { SerializedCanvasEdge, SerializedCanvasNode } from '../../shared/canvasTypes';
import {
  buildNodeProgressPatch,
  progressClearPatch,
} from '../editor/components/intermediateFrame.ts';
import {
  buildExecutionNodeOutputPatch,
  buildNodeCompletedPatch,
  buildNodeFailedPatch,
  buildNodeSkippedPatch,
  executionIdFromTaskId,
  type ExecutionNodeOutput,
} from '../../shared/executionOutcomePatch.ts';

export type { ExecutionNodeOutput };

const TERMINAL_STATUSES = new Set<ExecutionUiStatus>(['completed', 'error', 'cancelled']);

interface SseEventData {
  executionId?: string;
  nodeId?: string;
  label?: string;
  type?: string;
  progress?: number;
  message?: string;
  /**
   * 可选中间帧地址（Issue #3625 工作流 3）。
   *
   * 当前生产端（`ExecutionContext.reportProgress`）**不下发**该字段：进度通道的
   * 真实 payload 只有 `{executionId, nodeId, progress, message}`，网关
   * `awaitTask` 也是终态一次性轮询，没有增量帧。这里按前向兼容**防御式**读取：
   * 上游将来下发帧就渲染，没有就保持纯进度态，绝不用占位图伪造。
   */
  previewUrl?: string;
  /** 中间帧地址的别名（兼容上游可能采用的 frame 命名）。 */
  frameUrl?: string;
  error?: string;
  errorDetail?: GenerationErrorDetail;
  reason?: string;
  duration?: number;
  totalNodes?: number;
  completedNodes?: number;
  workflowId?: string;
  failedNode?: string | null;
  output?: {
    mediaAssets?: Array<{
      type: 'image' | 'video' | 'audio';
      url: string;
      relativePath?: string;
      relPath?: string;
      sha256?: string;
      assetId?: string;
      mimeType?: string;
      sizeBytes?: number;
      durationSec?: number;
    }>;
    text?: string;
    relativePath?: string;
    relPath?: string;
    sha256?: string;
    assetId?: string;
    simulated?: boolean;
  };
}

/** Apply transport output to node.data and recompute dependent contracts. */
export function applyExecutionNodeOutput(
  nodeId: string,
  output: ExecutionNodeOutput,
  basePatch: Record<string, unknown> = {},
): void {
  const { patch, hasPrimaryAsset } = buildExecutionNodeOutputPatch(output, basePatch);
  writeNodeData(nodeId, patch, hasPrimaryAsset);
}

/**
 * Merge one node's execution fields into canvasStore node.data.
 *
 * Completed output can change the contract fingerprint seen by downstream
 * generate nodes, so it asks the existing mutation gateway to soft-recompute
 * those targets after the source data has been written.
 */
function writeNodeData(
  nodeId: string,
  patch: Record<string, unknown>,
  recomputeDownstream = false,
): void {
  const store = useCanvasStore.getState();
  const node = store.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return;
  store.setNodes((nodes) =>
    nodes.map((candidate) =>
      candidate.id === nodeId ? { ...candidate, data: { ...candidate.data, ...patch } } : candidate,
    ),
  );
  if (!recomputeDownstream) return;

  const current = useCanvasStore.getState();
  const targetIds = [...new Set(
    current.edges.filter((edge) => edge.source === nodeId).map((edge) => edge.target),
  )];
  const nodePatches = targetIds.flatMap((targetId) => {
    const target = current.nodes.find((candidate) => candidate.id === targetId);
    if (!target) return [];
    const data = target.data as Record<string, unknown>;
    return [{ nodeId: targetId, data: { prompt: typeof data.prompt === 'string' ? data.prompt : '' } }];
  });
  if (nodePatches.length > 0) {
    current.applyCanvasInputMutation({ nodePatches });
  }
}

/** Node statuses owned by a live executor (a terminal run keeps none). */
const IN_FLIGHT_STATUSES = new Set<NodeExecutionApiStatus>(['pending', 'running']);

/**
 * Converge every node still in flight into a terminal status.
 *
 * `node_start` writes `executionStatus: 'running'` into node.data (single-node
 * mode writes `'pending'` first) and the terminal execution events carry no
 * per-node event, so without this the GSC stays on 「生成中…」 — and the stale
 * marker is autosaved with the canvas document, so reloading brings it back.
 * Writes follow the existing `node_error` / `node_skipped` branches.
 *
 * @param status Terminal node status: `skipped` for a cancelled run, `error`
 *   for a failed one, `completed` for one that finished.
 * @param error Error message recorded on the `error` convergence.
 * @param executionId The run whose terminal event triggered the convergence.
 *   Nodes still owned by a **different** live run are left untouched — that is
 *   what stops one run's end from settling another run's in-flight nodes.
 *   Omitted on the reload path, where the question is 「does any live run still
 *   own this node」 rather than 「did this run finish」.
 * @returns The converged node ids (assertions / logging).
 */
export function settleInFlightNodes(
  status: 'skipped' | 'error' | 'completed',
  error?: string,
  executionId?: string,
  excludeNodeIds?: ReadonlySet<string>,
): string[] {
  const exec = useExecutionStore.getState();
  const ownedByOtherLiveRun = (nodeId: string): boolean =>
    exec.runs.some(
      (run) =>
        run.executionId !== executionId
        && isLiveExecutionStatus(run.status)
        && IN_FLIGHT_STATUSES.has(run.nodeStatuses[nodeId] as NodeExecutionApiStatus),
    );

  const nodeIds = new Set<string>();
  for (const [nodeId, nodeStatus] of Object.entries(exec.nodeStatuses)) {
    if (IN_FLIGHT_STATUSES.has(nodeStatus) && !ownedByOtherLiveRun(nodeId) && !excludeNodeIds?.has(nodeId)) {
      nodeIds.add(nodeId);
    }
  }
  for (const node of useCanvasStore.getState().nodes) {
    const executionStatus = (node.data as { executionStatus?: NodeExecutionApiStatus }).executionStatus;
    if (
      executionStatus !== undefined
      && IN_FLIGHT_STATUSES.has(executionStatus)
      && !ownedByOtherLiveRun(node.id)
      && !excludeNodeIds?.has(node.id)
    ) {
      nodeIds.add(node.id);
    }
  }

  const settled = [...nodeIds];
  for (const nodeId of settled) {
    if (executionId !== undefined) exec.setRunNodeStatus(executionId, nodeId, status);
    else exec.setNodeStatus(nodeId, status);
    writeNodeData(nodeId, {
      executionStatus: status,
      executionError: status === 'error' ? (error ?? t('error.nodeExecutionFailed')) : undefined,
      executionErrorDetail: undefined,
      // 运行级终态（完成/失败/取消）收敛时一并抹掉实时进度与中间帧地址：
      // 失败与取消必须正确清理，不能让中间帧留在最终产物位置。
      ...progressClearPatch(),
    });
  }
  return settled;
}

/**
 * Island-reload guard for the 「no live execution」 branch: may the autosaved
 * in-flight markers be converged now?
 *
 * The store status alone is not enough. `startExecution` awaits
 * `createExecution` while its run is not registered yet (the run is created
 * only after the POST returns), so a list call that resolves inside that window
 * looks like 「no surviving run」 and would flash every pending node to
 * `'skipped'` until the SSE `node_start` corrects it.
 *
 * @param startInFlight True while at least one `startExecution` holds a
 *   submission slot: from the save preflight onwards, across the create POST,
 *   until the run is registered and `subscribe` has returned.
 * @returns True when the caller may settle the in-flight nodes.
 */
export function shouldConvergeInFlightOnReload(startInFlight: boolean): boolean {
  if (startInFlight) return false;
  return useExecutionStore.getState().activeRunCount === 0;
}

/** Terminal state for one run: nothing is in flight in it any more. */
function applyTerminalStatus(
  executionId: string,
  status: ExecutionUiStatus,
  error: string | null,
): void {
  const exec = useExecutionStore.getState();
  const run = exec.runs.find((candidate) => candidate.executionId === executionId);
  const progress = run?.progress ?? { total: 0, completed: 0, running: 0, pending: 0, percentage: 0 };
  exec.patchRun(executionId, {
    status,
    error,
    progress: {
      ...progress,
      running: 0,
      percentage: status === 'completed' ? 100 : progress.percentage,
    },
  });
}

/**
 * Parse and apply one SSE execution event.
 *
 * Module-level (the hook only supplies the stream handle) so the island's event
 * handling is exercisable headlessly by tests. The run an event belongs to is
 * the `executionId` in its own payload — every server event carries one, which
 * is what makes concurrent runs separable; payloads without one fall back to
 * the focused run.
 */
export function dispatchExecutionEvent(
  eventType: string,
  raw: string,
  closeStream: () => void,
): void {
  let data: SseEventData;
  try {
    data = JSON.parse(raw) as SseEventData;
  } catch {
    return;
  }
  const exec = useExecutionStore.getState();
  const executionId = typeof data.executionId === 'string' && data.executionId
    ? data.executionId
    : exec.focusExecutionId;
  if (!executionId) return;

  /** The run's own progress — never the canvas-wide projection. */
  const runProgress = () => {
    const run = useExecutionStore.getState().runs.find((c) => c.executionId === executionId);
    return run?.progress ?? { total: 0, completed: 0, running: 0, pending: 0, percentage: 0 };
  };

  switch (eventType) {
    case 'execution_start': {
      exec.patchRun(executionId, {
        status: 'running',
        error: null,
        progress: {
          total: data.totalNodes ?? 0,
          completed: 0,
          running: 0,
          pending: data.totalNodes ?? 0,
          percentage: 0,
        },
      });
      break;
    }
    case 'node_start': {
      if (!data.nodeId) break;
      const progress = runProgress();
      exec.setRunNodeStatus(executionId, data.nodeId, 'running');
      // Issue #3625 工作流 2：队列面板的节点显示名来自这里（`node_start` 是
      // 唯一携带 label/type 的事件）。只增写入：状态仍由 setRunNodeStatus 写，
      // 调度/控制语义不变。
      exec.patchRunNode(executionId, data.nodeId, {
        label: data.label,
        type: data.type,
      });
      exec.patchRun(executionId, {
        progress: {
          ...progress,
          running: progress.running + 1,
          pending: Math.max(0, progress.pending - 1),
        },
      });
      writeNodeData(data.nodeId, {
        executionStatus: 'running',
        executionError: undefined,
        executionErrorDetail: undefined,
        lastExecutionId: executionId,
        // 重跑同一节点时先抹掉上一轮的进度与中间帧，避免旧帧挂在新一轮上。
        ...progressClearPatch(),
      });
      break;
    }
    case 'node_progress': {
      // Issue #3625 工作流 3：该事件此前**没有任何分支**（落到 default: break），
      // 进度被整个丢弃。这里把真实进度接到节点 UI：百分比 + 状态文案（+ 上游若
      // 下发的可选中间帧地址）。不写 run 级进度——run 的 percentage 仍由
      // node_complete 的 completed/total 推导，调度语义不变。
      if (!data.nodeId) break;
      const progressPatch = buildNodeProgressPatch({
        progress: data.progress,
        message: data.message,
        previewUrl: data.previewUrl,
        frameUrl: data.frameUrl,
      });
      if (progressPatch) writeNodeData(data.nodeId, progressPatch);
      // Issue #3625 工作流 2：同一份进度也进队列面板的节点条目（只读视图）。
      if (typeof data.progress === 'number' || typeof data.message === 'string') {
        exec.patchRunNode(executionId, data.nodeId, {
          progress: typeof data.progress === 'number' ? data.progress : undefined,
          message: typeof data.message === 'string' ? data.message : undefined,
        });
      }
      break;
    }
    case 'node_complete': {
      if (!data.nodeId) break;
      const progress = runProgress();
      exec.setRunNodeStatus(executionId, data.nodeId, 'completed');
      // Issue #3625 工作流 2：调度器上报的权威耗时（非 UI 观测值）。
      exec.patchRunNode(executionId, data.nodeId, {
        durationMs: typeof data.duration === 'number' ? data.duration : undefined,
        progress: 100,
      });
      exec.patchRun(executionId, {
        progress: {
          ...progress,
          completed: progress.completed + 1,
          running: Math.max(0, progress.running - 1),
          percentage: data.progress ?? progress.percentage,
        },
      });
      // Result backfill also marks the workspace dirty and triggers autosave.
      // progressClearPatch 与最终产物同一次写入：中间帧地址在同一 patch 里被清空，
      // 因此最终产物落定后不可能被中间帧覆盖。
      const completed = buildNodeCompletedPatch(executionId, data.output ?? {});
      writeNodeData(data.nodeId, completed.patch, completed.hasPrimaryAsset);
      break;
    }
    case 'node_error': {
      if (!data.nodeId) break;
      const progress = runProgress();
      exec.setRunNodeStatus(executionId, data.nodeId, 'error');
      exec.patchRunNode(executionId, data.nodeId, {
        durationMs: typeof data.duration === 'number' ? data.duration : undefined,
        error: data.error ?? undefined,
      });
      exec.patchRun(executionId, {
        progress: { ...progress, running: Math.max(0, progress.running - 1) },
      });
      const errorDetail = normalizeGenerationErrorDetail(data.errorDetail);
      writeNodeData(
        data.nodeId,
        buildNodeFailedPatch(executionId, data.error ?? t('error.nodeExecutionFailed'), { errorDetail }),
      );
      break;
    }
    case 'node_skipped': {
      if (!data.nodeId) break;
      exec.setRunNodeStatus(executionId, data.nodeId, 'skipped');
      exec.patchRunNode(executionId, data.nodeId, {
        message: typeof data.reason === 'string' ? data.reason : undefined,
      });
      writeNodeData(data.nodeId, {
        executionStatus: 'skipped',
        executionError: undefined,
        executionErrorDetail: undefined,
        ...progressClearPatch(),
      });
      break;
    }
    case 'execution_paused': {
      exec.patchRun(executionId, { status: 'paused' });
      const targetNodeId = (data as { pausedAtNode?: string; nodeId?: string })?.pausedAtNode
        || (data as { pausedAtNode?: string; nodeId?: string })?.nodeId;
      if (typeof targetNodeId === 'string' && targetNodeId) {
        const run = exec.runs.find((r) => r.executionId === executionId);
        const currentStatus = run?.nodeStatuses?.[targetNodeId];
        // 仅当节点处于进行中（running / pending）时才置为 paused，避免单步步后刚完成或已出错的节点被覆盖
        if (currentStatus === 'running' || currentStatus === 'pending') {
          writeNodeData(targetNodeId, { executionStatus: 'paused' });
        }
      }
      break;
    }
    case 'execution_resumed': {
      exec.patchRun(executionId, { status: 'running' });
      const targetNodeId = (data as { pausedAtNode?: string; nodeId?: string })?.pausedAtNode
        || (data as { pausedAtNode?: string; nodeId?: string })?.nodeId;
      if (typeof targetNodeId === 'string' && targetNodeId) {
        const run = exec.runs.find((r) => r.executionId === executionId);
        const currentStatus = run?.nodeStatuses?.[targetNodeId];
        if (currentStatus === 'running' || currentStatus === 'pending') {
          writeNodeData(targetNodeId, { executionStatus: 'running' });
        }
      }
      break;
    }
    case 'execution_complete': {
      applyTerminalStatus(executionId, 'completed', null);
      // #1386: symmetric with the error / cancelled branches. A node still marked
      // in flight when the run completed has no executor left (the run is over),
      // so leaving the marker is the same permanent 「生成中…」 those branches
      // already prevent — just through a narrower window (a lost `node_complete`).
      settleInFlightNodes('completed', undefined, executionId);
      closeStream();
      break;
    }
    case 'execution_error': {
      const message = data.error ?? t('error.executionFailed');
      applyTerminalStatus(executionId, 'error', message);
      settleInFlightNodes('error', message, executionId);
      closeStream();
      break;
    }
    case 'execution_cancelled': {
      applyTerminalStatus(executionId, 'cancelled', null);
      settleInFlightNodes('skipped', undefined, executionId);
      closeStream();
      break;
    }
    default:
      break;
  }
}

export interface ExecutionRunTerminalInfo {
  executionId: string;
  groupId?: string;
  graphHash?: string;
  status: ExecutionUiStatus;
}

export interface ExecutionControllerOptions {
  /** Optional pre-flight hook (e.g. flush canvas persistence before creating run). */
  onBeforeStart?: () => Promise<number | void> | number | void;
  /** Called once when a group run reaches a terminal state. */
  onRunTerminal?: (info: ExecutionRunTerminalInfo) => void;
  /** Background save-barrier failure during an immediate single-node submit. */
  onPreflightError?: (message: string) => void;
}

export interface ExecutionController {
  startExecution: (opts?: {
    mode?: 'full' | 'subset' | 'single';
    nodeIds?: string[];
    groupId?: string;
    graphHash?: string;
    /** Single-node submit: start the create request without waiting for the save barrier. */
    immediate?: boolean;
  }) => Promise<NodeSubmissionResult>;
}

function buildOutcomeFromSnapshot(
  snapshot: ExecutionSnapshotDto,
  nodeId: string,
): NodeLatestExecutionOutcomeDto | null {
  const nodeState = Object.hasOwn(snapshot.nodeStates ?? {}, nodeId)
    ? snapshot.nodeStates[nodeId]
    : undefined;
  if (!nodeState) {
    if (snapshot.status === 'error') {
      return {
        executionId: snapshot.id,
        executionStatus: snapshot.status,
        nodeStatus: 'error',
        createdAt: snapshot.createdAt,
        startedAt: snapshot.startedAt,
        completedAt: snapshot.completedAt,
        error: snapshot.error,
        ...(snapshot.errorDetail ? { errorDetail: snapshot.errorDetail } : {}),
      };
    }
    if (snapshot.status === 'cancelled') {
      return {
        executionId: snapshot.id,
        executionStatus: snapshot.status,
        nodeStatus: 'skipped',
        createdAt: snapshot.createdAt,
        startedAt: snapshot.startedAt,
        completedAt: snapshot.completedAt,
        error: null,
      };
    }
    return null;
  }
  const output = nodeState.status === 'completed' && Object.hasOwn(snapshot.nodeOutputs ?? {}, nodeId)
    ? (snapshot.nodeOutputs[nodeId] as ExecutionNodeOutput | undefined)
    : undefined;
  return {
    executionId: snapshot.id,
    executionStatus: snapshot.status,
    nodeStatus: nodeState.status,
    createdAt: snapshot.createdAt,
    startedAt: nodeState.startedAt,
    completedAt: nodeState.completedAt,
    error: nodeState.error,
    ...(nodeState.errorDetail ? { errorDetail: nodeState.errorDetail } : {}),
    ...(output !== undefined ? { output } : {}),
  };
}

function applyResolvedNodeOutcome(
  nodeId: string,
  outcome: NodeLatestExecutionOutcomeDto,
): void {
  if (outcome.nodeStatus === 'completed') {
    const completed = buildNodeCompletedPatch(outcome.executionId, outcome.output ?? {});
    writeNodeData(nodeId, completed.patch, completed.hasPrimaryAsset);
    return;
  }
  if (outcome.nodeStatus === 'error') {
    const errorDetail = normalizeGenerationErrorDetail(outcome.errorDetail);
    writeNodeData(
      nodeId,
      buildNodeFailedPatch(outcome.executionId, outcome.error ?? t('error.nodeExecutionFailed'), { errorDetail }),
    );
    return;
  }
  writeNodeData(nodeId, buildNodeSkippedPatch(outcome.executionId));
}

function collectLiveOwnedNodeIds(): Set<string> {
  const owned = new Set<string>();
  for (const run of useExecutionStore.getState().runs) {
    if (!isLiveExecutionStatus(run.status)) continue;
    for (const [nodeId, status] of Object.entries(run.nodeStatuses)) {
      if (IN_FLIGHT_STATUSES.has(status)) owned.add(nodeId);
    }
  }
  return owned;
}

export type ReloadSnapshotLookup =
  | { kind: 'found'; snapshot: ExecutionSnapshotDto }
  | { kind: 'not-found' }
  | { kind: 'unavailable' };

/**
 * Reconcile in-flight nodes that are not owned by any live run after a reload
 * or reopen. Prefers the node's own `lastExecutionId` when present (never
 * pulling an unrelated older run if that id is gone); only settles an explicit
 * `lastExecutionId` to `skipped` on a confirmed 404 (`not-found`), preserving
 * in-flight state on transient lookup failures and for nodes matched to a live
 * run whose `nodeStates` has not yet listed the node.
 */
export async function reconcileReloadNodeOutcomes(opts: {
  workspaceId: string;
  nodeOutcomes?: Record<string, NodeLatestExecutionOutcomeDto>;
  allLiveHydrated: boolean;
  startInFlight: () => boolean;
  isCancelled: () => boolean;
  fetchSnapshot: (executionId: string) => Promise<ReloadSnapshotLookup>;
  hydrateLiveSnapshot: (snapshot: ExecutionSnapshotDto) => void;
}): Promise<void> {
  if (opts.isCancelled() || opts.startInFlight()) return;
  const liveOwned = collectLiveOwnedNodeIds();
  const protectedNodeIds = new Set<string>(liveOwned);
  const candidates = useCanvasStore.getState().nodes.filter((node) => {
    const data = node.data as { executionStatus?: NodeExecutionApiStatus };
    return data.executionStatus !== undefined
      && IN_FLIGHT_STATUSES.has(data.executionStatus)
      && !liveOwned.has(node.id);
  });

  if (candidates.length > 0) {
    const snapshotCache = new Map<string, ReloadSnapshotLookup>();
    const loadSnapshot = async (executionId: string): Promise<ReloadSnapshotLookup> => {
      const cached = snapshotCache.get(executionId);
      if (cached) return cached;
      let loaded: ReloadSnapshotLookup;
      try {
        loaded = await opts.fetchSnapshot(executionId);
      } catch (error) {
        console.debug?.('[useExecutionController] reload snapshot fetch failed:', error instanceof Error ? error.message : String(error));
        loaded = { kind: 'unavailable' };
      }
      snapshotCache.set(executionId, loaded);
      return loaded;
    };

    for (const node of candidates) {
      if (opts.isCancelled() || opts.startInFlight()) return;
      const latestOwned = collectLiveOwnedNodeIds();
      if (latestOwned.has(node.id)) {
        protectedNodeIds.add(node.id);
        continue;
      }
      const liveNode = useCanvasStore.getState().nodes.find((c) => c.id === node.id);
      if (!liveNode) continue;
      const data = liveNode.data as {
        executionStatus?: NodeExecutionApiStatus;
        lastExecutionId?: unknown;
        taskId?: unknown;
      };
      if (data.executionStatus === undefined || !IN_FLIGHT_STATUSES.has(data.executionStatus)) continue;

      const explicitExecId = typeof data.lastExecutionId === 'string' && data.lastExecutionId
        ? data.lastExecutionId
        : undefined;
      const hint = opts.nodeOutcomes && Object.hasOwn(opts.nodeOutcomes, node.id)
        ? opts.nodeOutcomes[node.id]
        : undefined;

      if (explicitExecId) {
        let outcome: NodeLatestExecutionOutcomeDto | null = null;
        let confirmedNotFound = false;
        if (hint && hint.executionId === explicitExecId) {
          outcome = hint;
        } else {
          const lookup = await loadSnapshot(explicitExecId);
          if (opts.isCancelled() || opts.startInFlight()) return;
          if (lookup.kind === 'unavailable') {
            // Keep in-flight state on transient errors; never overwrite a live run to skipped.
            protectedNodeIds.add(node.id);
            continue;
          }
          if (lookup.kind === 'not-found') {
            confirmedNotFound = true;
          } else {
            if (isLiveExecutionStatus(lookup.snapshot.status)) {
              protectedNodeIds.add(node.id);
              opts.hydrateLiveSnapshot(lookup.snapshot);
              continue;
            }
            outcome = buildOutcomeFromSnapshot(lookup.snapshot, node.id);
          }
        }
        if (outcome) {
          if (isLiveExecutionStatus(outcome.executionStatus)) {
            protectedNodeIds.add(node.id);
            const lookup = await loadSnapshot(outcome.executionId);
            if (opts.isCancelled() || opts.startInFlight()) return;
            if (lookup.kind === 'found') {
              opts.hydrateLiveSnapshot(lookup.snapshot);
            }
            continue;
          }
          if (outcome.nodeStatus === 'completed' || outcome.nodeStatus === 'error' || outcome.nodeStatus === 'skipped') {
            applyResolvedNodeOutcome(node.id, outcome);
            continue;
          }
        }
        if (confirmedNotFound && opts.allLiveHydrated) {
          writeNodeData(node.id, buildNodeSkippedPatch(explicitExecId));
        } else if (!confirmedNotFound) {
          writeNodeData(node.id, buildNodeSkippedPatch(explicitExecId));
        } else {
          protectedNodeIds.add(node.id);
        }
        continue;
      }

      if (hint && executionIdFromTaskId(data.taskId) !== hint.executionId) {
        if (isLiveExecutionStatus(hint.executionStatus)) {
          protectedNodeIds.add(node.id);
          const lookup = await loadSnapshot(hint.executionId);
          if (opts.isCancelled() || opts.startInFlight()) return;
          if (lookup.kind === 'found') {
            opts.hydrateLiveSnapshot(lookup.snapshot);
          }
          continue;
        }
        if (hint.nodeStatus === 'completed' || hint.nodeStatus === 'error' || hint.nodeStatus === 'skipped') {
          applyResolvedNodeOutcome(node.id, hint);
          continue;
        }
      }
    }
  }

  if (opts.isCancelled() || !opts.allLiveHydrated) return;
  if (opts.startInFlight()) return;
  if (shouldConvergeInFlightOnReload(false) || collectLiveOwnedNodeIds().size > 0) {
    settleInFlightNodes('skipped', undefined, undefined, protectedNodeIds);
  }
}

export function useExecutionController(
  workspaceId: string | null,
  opts?: ExecutionControllerOptions,
): ExecutionController {
  /** executionId -> its own event stream (one stream per concurrent run). */
  const streamsRef = useRef(new Map<string, EventSource>());
  /** Submission keys whose create POST is in flight (double-submit guard). */
  const startingRef = useRef(new Set<string>());
  /**
   * Bumped by `reset()`. A create POST that resolves after the user cleared the
   * canvas must not resurrect a run and open a stream nobody is watching, so
   * every post-await write re-checks the generation it started under.
   */
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const workspaceIdRef = useRef<string | null>(workspaceId);
  workspaceIdRef.current = workspaceId;
  const onBeforeStartRef = useRef(opts?.onBeforeStart);
  onBeforeStartRef.current = opts?.onBeforeStart;
  const onPreflightErrorRef = useRef(opts?.onPreflightError);
  onPreflightErrorRef.current = opts?.onPreflightError;
  const onRunTerminalRef = useRef(opts?.onRunTerminal);
  onRunTerminalRef.current = opts?.onRunTerminal;
  /** executionId -> group metadata needed by the publish gate. */
  const runMetaRef = useRef(new Map<string, { groupId?: string; graphHash?: string }>());

  /** Close one run's stream, or every stream when no id is given. */
  const closeStream = useCallback((executionId?: string) => {
    const streams = streamsRef.current;
    if (executionId === undefined) {
      for (const source of streams.values()) source.close();
      streams.clear();
      return;
    }
    const source = streams.get(executionId);
    if (source) {
      source.close();
      streams.delete(executionId);
    }
  }, []);

  const handleEvent = useCallback((executionId: string, eventType: string, raw: string) => {
    dispatchExecutionEvent(eventType, raw, () => closeStream(executionId));
    if (eventType === 'execution_complete' || eventType === 'execution_error' || eventType === 'execution_cancelled') {
      const meta = runMetaRef.current.get(executionId);
      if (meta?.groupId) {
        const run = useExecutionStore.getState().runs.find((candidate) => candidate.executionId === executionId);
        onRunTerminalRef.current?.({
          executionId,
          groupId: meta.groupId,
          graphHash: meta.graphHash,
          status: run?.status ?? (eventType === 'execution_complete' ? 'completed' : 'error'),
        });
        runMetaRef.current.delete(executionId);
      }
    }
  }, [closeStream]);

  const subscribe = useCallback((executionId: string) => {
    closeStream(executionId);
    const workspace = workspaceIdRef.current;
    if (!workspace) return;

    const source = new EventSource(
      WORKFLOW_API_ROUTES.executionEvents(encodeURIComponent(workspace), encodeURIComponent(executionId)),
    );
    streamsRef.current.set(executionId, source);

    const events = [
      'execution_start',
      'node_start',
      'node_progress',
      'node_complete',
      'node_error',
      'node_skipped',
      'execution_paused',
      'execution_resumed',
      'execution_complete',
      'execution_error',
      'execution_cancelled',
    ];
    for (const event of events) {
      source.addEventListener(event, (message) => {
        handleEvent(executionId, event, (message as MessageEvent<string>).data);
      });
    }
    // EventSource auto-reconnects on transient drops; on hard errors the
    // status snapshot GET is the fallback (see the reload effect).
    source.onerror = () => {
      const run = useExecutionStore.getState().runs.find((c) => c.executionId === executionId);
      if (!run || TERMINAL_STATUSES.has(run.status)) {
        closeStream(executionId);
      }
    };
  }, [closeStream, handleEvent]);

  /** Backfill one run's node badges/results from a status snapshot. */
  const applySnapshot = useCallback((snapshot: ExecutionSnapshotDto) => {
    const exec = useExecutionStore.getState();
    exec.ensureRun(snapshot.id, { createdAt: snapshot.createdAt, restored: true });
    exec.patchRun(snapshot.id, {
      status: snapshot.status,
      error: snapshot.error,
      progress: {
        total: snapshot.progress.total,
        completed: snapshot.progress.completed,
        running: snapshot.progress.running,
        pending: snapshot.progress.pending,
        percentage: snapshot.progress.percentage,
      },
    });
    for (const [nodeId, state] of Object.entries(snapshot.nodeStates ?? {})) {
      exec.setRunNodeStatus(snapshot.id, nodeId, state.status);
      // Issue #3625 工作流 2：快照携带的节点级耗时（host 时间戳差值）进队列面板。
      // `startedAt`/`completedAt` 是 host 时钟，不冒充 UI 观测时间，只换算成耗时。
      const hostDurationMs =
        typeof state.startedAt === 'number' && typeof state.completedAt === 'number'
          ? Math.max(0, state.completedAt - state.startedAt)
          : undefined;
      exec.patchRunNode(snapshot.id, nodeId, {
        error: state.error ?? undefined,
        durationMs: hostDurationMs,
      });
      if (state.status === 'completed') {
        const output = (snapshot.nodeOutputs?.[nodeId] ?? {}) as ExecutionNodeOutput;
        const completed = buildNodeCompletedPatch(snapshot.id, output);
        writeNodeData(nodeId, completed.patch, completed.hasPrimaryAsset);
        continue;
      }
      if (state.status === 'error') {
        const errorDetail = normalizeGenerationErrorDetail(state.errorDetail);
        writeNodeData(
          nodeId,
          buildNodeFailedPatch(snapshot.id, state.error ?? t('error.nodeExecutionFailed'), { errorDetail }),
        );
        continue;
      }
      if (state.status === 'skipped') {
        writeNodeData(nodeId, buildNodeSkippedPatch(snapshot.id));
        continue;
      }
      writeNodeData(nodeId, {
        executionStatus: state.status,
        executionErrorDetail: undefined,
        lastExecutionId: snapshot.id,
      });
    }
  }, []);

  const startExecution = useCallback(
    async (opts: { mode?: 'full' | 'subset' | 'single'; nodeIds?: string[]; groupId?: string; graphHash?: string; immediate?: boolean; expectedInput?: RunSnapshotProof } = {}): Promise<NodeSubmissionResult> => {
      const workspace = workspaceIdRef.current;
      const submitError = (error: string): NodeSubmissionResult => ({ ok: false, error });
      if (!workspace) return submitError(t('error.createExecutionFailed'));
      if (opts.mode === 'full') {
        return submitError('创作画布不支持全画布一键运行，请选择指定节点执行');
      }
      // #2255: a submit is no longer refused while another run is live. Only a
      // repeat of the *same* submission is guarded, so double-clicking one node
      // cannot fire two runs while clicks on other nodes go straight through.
      // Ids are sorted and NUL-joined: `['a','b']` and `['b','a']` are the same
      // node set, and a comma inside an id must not forge another key.
      const submissionKey = `${opts.mode ?? 'full'}:${[...(opts.nodeIds ?? [])].sort().join('\u0000')}`;
      if (startingRef.current.has(submissionKey)) return submitError('');
      startingRef.current.add(submissionKey);
      const generation = generationRef.current;
      const graph = useCanvasStore.getState();
      const signature = signatureOf(graph.nodes, graph.edges, { workspaceId: workspace });
      // Single-node submit carries the current graph in the create request, so
      // it does not depend on the save barrier or its version. Group / subset
      // runs keep the old preflight and expectedVersion contract.
      const graphSnapshot = opts.immediate
        ? {
            nodes: sanitizeNodes(graph.nodes as unknown as SerializedCanvasNode[], { workspaceId: workspace }),
            edges: sanitizeEdges(graph.edges as unknown as SerializedCanvasEdge[]),
          }
        : undefined;
      try {
        const preflight = onBeforeStartRef.current?.();
        let expectedVersion: number | void = undefined;
        if (opts.immediate) {
          // The graph snapshot is the execution source, but the background save
          // still runs; a save failure must be visible rather than swallowed.
          void Promise.resolve(preflight).catch((error) => {
            onPreflightErrorRef.current?.(error instanceof Error ? error.message : t('error.createExecutionFailed'));
          });
        } else {
          expectedVersion = await preflight;
        }
        if (!mountedRef.current || workspaceIdRef.current !== workspace) return submitError('');
        const current = useCanvasStore.getState();
        if (signatureOf(current.nodes, current.edges, { workspaceId: workspace }) !== signature) {
          throw new Error('保存期间输入已变化，请确认内容后重新生成');
        }
        const result = await createExecution(workspace, {
          mode: opts.mode ?? 'full',
          nodeIds: opts.nodeIds,
          ...(opts.groupId ? { groupId: opts.groupId } : {}),
          ...(opts.graphHash ? { graphHash: opts.graphHash } : {}),
          ...(graphSnapshot ? { graph: graphSnapshot } : {}),
          ...(opts.expectedInput ? { expectedInput: opts.expectedInput } : {}),
          ...(typeof expectedVersion === 'number' ? { expectedVersion } : {}),
        });
        if (!mountedRef.current || workspaceIdRef.current !== workspace) return submitError('');
        if (generationRef.current !== generation) return submitError('');
        if (!result.ok || !result.body.execution) {
          throw new Error(result.body.error === 'project-required'
            ? t('error.projectRequired')
            : (result.body.message ?? t('error.createExecutionFailed')));
        }
        const exec = useExecutionStore.getState();
        exec.ensureRun(result.body.execution.id, { createdAt: result.body.execution.createdAt });
        runMetaRef.current.set(result.body.execution.id, {
          ...(opts.groupId ? { groupId: opts.groupId } : {}),
          ...(opts.graphHash ? { graphHash: opts.graphHash } : {}),
        });
        if (opts.mode === 'single' && opts.nodeIds?.[0]) {
          exec.setRunNodeStatus(result.body.execution.id, opts.nodeIds[0], 'pending');
          writeNodeData(opts.nodeIds[0], {
            executionStatus: 'pending',
            executionError: undefined,
            executionErrorDetail: undefined,
            lastExecutionId: result.body.execution.id,
          });
        }
        subscribe(result.body.execution.id);
        return { ok: true };
      } catch (error) {
        if (!mountedRef.current || workspaceIdRef.current !== workspace) return submitError('');
        const message = error instanceof Error ? error.message : t('error.createExecutionFailed');
        // A rejected submit belongs to the canvas, not to any live run: writing
        // it onto the focused run would flip a healthy run to `error`.
        useExecutionStore.getState().setExecution({
          executionId: LOCAL_RUN_ID,
          status: 'error',
          error: message,
        });
        return submitError(message);
      } finally {
        startingRef.current.delete(submissionKey);
      }
    },
    [subscribe],
  );

  const resetScope = useCallback(() => {
    generationRef.current += 1;
    closeStream();
    runMetaRef.current.clear();
    startingRef.current.clear();
    useExecutionStore.getState().resetExecution();
  }, [closeStream]);

  /** Island reload: restore every live run and backfill terminal outcomes for orphaned in-flight nodes. */
  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    const runsAtRestoreStart = new Map(useExecutionStore.getState().runs.map((run) => [run.executionId, run]));
    (async () => {
      try {
        const inFlightNodeIds = useCanvasStore.getState().nodes
          .filter((node) => {
            const status = (node.data as { executionStatus?: NodeExecutionApiStatus }).executionStatus;
            return status !== undefined && IN_FLIGHT_STATUSES.has(status);
          })
          .map((node) => node.id);
        const list = await listExecutions(
          workspaceId,
          inFlightNodeIds.length > 0 ? { nodeIds: inFlightNodeIds } : undefined,
        );
        if (cancelled || !list.ok) return;
        const live = (list.body.executions ?? []).filter((row) => isLiveExecutionStatus(row.status));
        let allLiveHydrated = true;
        if (live.length > 0) {
          // Independent, idempotent GETs: restore them together so the canvas
          // does not wait one round trip per live run.
          const snapshots = await Promise.all(live.map(async (row) => ({
            row,
            snapshot: await getExecution(workspaceId, row.id),
          })));
          if (cancelled) return;
          // The host lists newest first. Hydrate runs carried across a remount,
          // but leave runs registered or updated by this mount's stream alone.
          for (const { row, snapshot } of snapshots) {
            if (!snapshot.ok || !snapshot.body.execution) {
              allLiveHydrated = false;
              continue;
            }
            const current = useExecutionStore.getState().runs.find((run) => run.executionId === row.id);
            if (current !== runsAtRestoreStart.get(row.id)) continue;
            applySnapshot(snapshot.body.execution);
            if (isLiveExecutionStatus(snapshot.body.execution.status)) subscribe(row.id);
          }
        }
        await reconcileReloadNodeOutcomes({
          workspaceId,
          nodeOutcomes: list.body.nodeOutcomes,
          allLiveHydrated,
          startInFlight: () => startingRef.current.size > 0,
          isCancelled: () => cancelled,
          fetchSnapshot: async (executionId) => {
            const res = await getExecution(workspaceId, executionId);
            if (res.ok && res.body.execution) return { kind: 'found', snapshot: res.body.execution };
            if (res.status === 404) return { kind: 'not-found' };
            return { kind: 'unavailable' };
          },
          hydrateLiveSnapshot: (snapshot) => {
            applySnapshot(snapshot);
            if (isLiveExecutionStatus(snapshot.status)) subscribe(snapshot.id);
          },
        });
      } catch {
        // Offline / no backend: stay idle.
      }
    })();
    return () => {
      cancelled = true;
      resetScope();
    };
  }, [workspaceId, applySnapshot, subscribe, resetScope]);

  // Single-node execution bridge for MaterialNode (in-place generation).
  useEffect(() => {
    const exec = useExecutionStore.getState();
    exec.setStartNodeExecution((nodeId, expectedInput) => startExecution({
      expectedInput,
      mode: 'single',
      nodeIds: [nodeId],
      immediate: true,
    }));
    return () => {
      useExecutionStore.getState().setStartNodeExecution(null);
    };
  }, [startExecution]);

  return { startExecution };
}
