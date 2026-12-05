import { ExecutionContext, ExecutionStatus, NodeStatus, settleNodeState } from './ExecutionContext';
import {
  ExecutionScheduler,
  type DagState,
  type NodeExecutorFn,
} from './ExecutionScheduler';
import {
  listPersistedExecutionIds,
  loadDagState,
  loadExecutionRecord,
  saveExecutionRecord,
  type PersistedEventLogEntry,
  type PersistedExecutionRecord,
} from './executionStore';
import {
  ALL_EVENT_NAMES,
  EXECUTION_TIMEOUT_MESSAGE,
  EXECUTION_TIMEOUT_MS,
  TERMINAL_STATUSES,
  type ExecutionEntry,
  type ExecutionEventLogEntry,
  type ExecutionManagerDeps,
} from './executionTypes';
import { createDispatchingNodeExecutor, resolveExecutorKey } from './nodeExecutors';
import { persistDagState, persistRecord } from './executionTimers';
import type { GenerationGateway } from '../seam/gateway';
import type { RunSnapshot } from '../../shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import { createWorkflowLogger } from './logger';

const logger = createWorkflowLogger('ExecutionRecovery');

export interface RecoverExecutionDeps {
  executionsDir: string;
  gateway: GenerationGateway;
  mediaDir: string;
  entries: Map<string, ExecutionEntry>;
  onSetupEntry: (entry: ExecutionEntry) => void;
  persistGenerated?: ExecutionManagerDeps['persistGenerated'];
}

function handleTimedOutExecution(
  executionsDir: string,
  record: PersistedExecutionRecord,
): null {
  // #1386: one wording with the in-process timeout path, which records the same
  // deadline (`EXECUTION_TIMEOUT_MESSAGE`). Before this, the same event read as
  // an English `error` after a restart but as a message-less `cancelled` while
  // the host stayed alive.
  const error = EXECUTION_TIMEOUT_MESSAGE;
  // The crashed run's in-flight nodes must not survive as running in the record
  // a client reads back through the snapshot endpoint.
  const settled = Object.values(record.nodeStates).filter((state) =>
    settleNodeState(state, NodeStatus.ERROR, error),
  ).length;
  logger.warn('recovered execution timed out, marking failed', {
    executionId: record.id,
    settledNodes: settled,
  });
  saveExecutionRecord(executionsDir, {
    ...record,
    status: ExecutionStatus.ERROR,
    error,
    completedAt: Date.now(),
  });
  return null;
}

function filterValidReplayLog(eventLog: PersistedEventLogEntry[]): ExecutionEventLogEntry[] {
  const allowedNames = ALL_EVENT_NAMES as readonly string[];
  const result: ExecutionEventLogEntry[] = [];
  for (const row of eventLog) {
    if (allowedNames.includes(row.event)) {
      result.push(row as ExecutionEventLogEntry);
    }
  }
  return result;
}

function buildRecoveredContext(record: PersistedExecutionRecord): ExecutionContext {
  return ExecutionContext.fromJSON({
    id: record.id,
    workflowId: record.workspaceId,
    status: record.status,
    variables: record.variables,
    nodeOutputs: record.nodeOutputs,
    nodeStates: record.nodeStates,
    mediaAssets: record.mediaAssets,
    breakpoints: record.breakpoints,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    error: record.error,
    totalNodes: record.totalNodes,
    completedNodes: record.completedNodes,
  });
}

function createSchedulerForRecovery(params: {
  dagState: Partial<DagState>;
  record: PersistedExecutionRecord;
  context: ExecutionContext;
  executor: NodeExecutorFn;
  abortController: AbortController;
  executionsDir: string;
}): ExecutionScheduler {
  return ExecutionScheduler.fromPersistedState({
    dagState: params.dagState,
    nodes: params.record.nodes,
    edges: params.record.edges,
    context: params.context,
    nodeExecutor: params.executor,
    maxParallel: params.record.maxParallel,
    persistDagState: (state) => persistDagState(params.executionsDir, params.record.id, state),
    abortInFlight: () => params.abortController.abort(),
  });
}

function restoreDagState(record: PersistedExecutionRecord, context: ExecutionContext, dag: Partial<DagState> | null) {
  // The execution record owns outcomes and outputs. An older DAG may still list
  // a committed node as pending. A legacy newer DAG can prove work happened
  // even when its output never reached the record.
  const checkpointedCompletions = new Set(dag?.completedNodes);
  const dagState: DagState = { completedNodes: [], runningNodes: [], pendingNodes: [] };
  let abortFailure: { nodeId: string; error: string } | undefined;
  let reconcilable = 0;
  context.completedNodes = 0;
  for (const node of record.nodes) {
    const state = context.nodeStates.get(node.id);
    const status = state?.status;
    if (status === NodeStatus.COMPLETED && context.nodeOutputs.get(node.id) != null) {
      dagState.completedNodes.push(node.id);
      context.completedNodes += 1;
      continue;
    }
    if (status === NodeStatus.SKIPPED || (status === NodeStatus.ERROR && node.data?.failStrategy === 'skip')) {
      dagState.completedNodes.push(node.id);
      continue;
    }
    if (status === NodeStatus.ERROR) {
      abortFailure ??= { nodeId: node.id, error: state?.error ?? '节点执行失败' };
      continue;
    }
    const executorKey = resolveExecutorKey(node);
    const canReplay = executorKey === 'material:import' || executorKey === 'video_composition';
    if ((status === NodeStatus.COMPLETED || checkpointedCompletions.has(node.id)) && !state?.upstreamTask && !canReplay) {
      context.nodeStates.set(node.id, {
        status: NodeStatus.ERROR,
        startedAt: state?.startedAt ?? null,
        completedAt: Date.now(),
        error: '原任务已执行，结果未保存且未找到任务回执，无法自动恢复',
      });
      continue;
    }

    dagState.pendingNodes.push(node.id);
    if (state?.upstreamTask) reconcilable += 1;
    if (state) context.nodeStates.set(node.id, {
      status: NodeStatus.PENDING,
      startedAt: null,
      completedAt: null,
      error: null,
      ...(state.upstreamTask ? { upstreamTask: state.upstreamTask } : {}),
    });
  }
  return { dagState, reconcilable, abortFailure };
}

function assembleRecoveredEntry(
  record: PersistedExecutionRecord,
  context: ExecutionContext,
  scheduler: ExecutionScheduler,
  abortController: AbortController,
): ExecutionEntry {
  return {
    context,
    scheduler,
    abortController,
    nodes: record.nodes,
    edges: record.edges,
    maxParallel: record.maxParallel,
    createdAt: record.createdAt,
    syncTimer: null,
    timeoutTimer: null,
    retentionTimer: null,
    loopRunning: false,
    isRecovered: true,
    eventLog: filterValidReplayLog(record.eventLog),
    disposers: [],
  };
}

export async function recoverExecution(
  deps: RecoverExecutionDeps,
  executionId: string,
): Promise<ExecutionEntry | null> {
  const existing = deps.entries.get(executionId);
  if (existing) return existing;

  const record = loadExecutionRecord(deps.executionsDir, executionId);
  if (!record || TERMINAL_STATUSES.has(record.status)) return null;

  if (record.startedAt !== null && Date.now() - record.startedAt > EXECUTION_TIMEOUT_MS) {
    return handleTimedOutExecution(deps.executionsDir, record);
  }

  const context = buildRecoveredContext(record);
  const { dagState, reconcilable, abortFailure } = restoreDagState(record, context, loadDagState(deps.executionsDir, executionId));
  const abortController = new AbortController();

  const persistGenerated = deps.persistGenerated;
  const { executor } = createDispatchingNodeExecutor({
    gateway: deps.gateway,
    mediaRoot: deps.mediaDir,
    executionId: record.id,
    workspaceId: record.workspaceId,
    edges: record.edges,
    runSnapshots: new Map(Object.entries(context.get('executionRunSnapshots') as Record<string, RunSnapshot> | undefined ?? {})),
    abortController,
    persistGenerated: persistGenerated && ((input) => persistGenerated({ workspaceId: record.workspaceId, ...input })),
  });

  const scheduler = createSchedulerForRecovery({
    dagState,
    record,
    context,
    executor,
    abortController,
    executionsDir: deps.executionsDir,
  });

  const entry = assembleRecoveredEntry(record, context, scheduler, abortController);
  // #1382: write a reference change immediately rather than at the next sync.
  entry.context.onPersistRequested = () => persistRecord(deps.executionsDir, entry);
  deps.entries.set(record.id, entry);
  deps.onSetupEntry(entry);
  if (abortFailure) context.fail(new Error(abortFailure.error), abortFailure.nodeId);

  logger.info('execution recovered', {
    executionId: record.id,
    status: record.status,
    pending: scheduler.getProgress().pending,
    completed: scheduler.getProgress().completed,
    // #1382: nodes that came back with an upstream task reference and will
    // therefore reconcile instead of resubmitting.
    reconcilable,
  });
  return entry;
}

interface RecoverAllDeps {
  executionsDir: string;
  recoverOne: (executionId: string) => Promise<ExecutionEntry | null>;
  continueLoop: (entry: ExecutionEntry, opts?: { isRecovery?: boolean }) => void;
}

interface RecoveryStats {
  recovered: number;
  resumed: number;
}

async function tryRecoverSingleId(
  executionId: string,
  params: RecoverAllDeps,
  stats: RecoveryStats,
): Promise<void> {
  try {
    const entry = await params.recoverOne(executionId);
    if (!entry) return;

    stats.recovered += 1;
    if (entry.context.status === ExecutionStatus.RUNNING) {
      params.continueLoop(entry, { isRecovery: true });
      stats.resumed += 1;
    }
  } catch (error) {
    let errorMsg = String(error);
    if (error instanceof Error) {
      errorMsg = error.message;
    }
    logger.error('recovery failed', {
      executionId,
      error: errorMsg,
    });
  }
}

export async function recoverAll(params: RecoverAllDeps): Promise<RecoveryStats> {
  const stats: RecoveryStats = { recovered: 0, resumed: 0 };
  const ids = listPersistedExecutionIds(params.executionsDir);

  for (const executionId of ids) {
    await tryRecoverSingleId(executionId, params, stats);
  }

  if (stats.recovered > 0) {
    logger.info('recovery complete', {
      recovered: stats.recovered,
      resumed: stats.resumed,
    });
  }
  return stats;
}
