/**
 * ExecutionManager — M3 port of Gxgen
 * `server/src/services/canvas/ExecutionManager.ts` +
 * `ExecutionRecoveryService.ts` (file-based, strict TypeScript).
 *
 * Tracks in-memory execution instances (context + scheduler), persists each
 * run under $DSH_HOME/omnimux/workflow/executions/<id>/ (execution.json +
 * dag-state.json), exposes pause/resume/cancel/status, and recovers live
 * executions after a host restart (fromPersistedState + continue).
 */

import { ExecutionContext, ExecutionStatus, NodeStatus } from './ExecutionContext';
import { ExecutionScheduler } from './ExecutionScheduler';
import {
  compareExecutionRecency,
  findLatestNodeOutcomesOnDisk,
  loadExecutionRecord,
  listPersistedExecutionIds,
  buildExecutionRecord,
  type PersistedExecutionRecord,
} from './executionStore';
import {
  persistExecutionNodeOutcomesToWorkspace,
  type NodeOutcomeWriteback,
} from './executionCanvasWriteback';
import { readUpstreamTaskRef } from './upstreamTask.ts';
import { lacksPriorProjectDigest, matchesWithPreviousNodePrompt } from './executionIdentity.ts';
import { resolveExecutorKey } from './nodeExecutors.ts';
import { canonicalJson } from '../../shared/validation/compatKernel.ts';
import { readPreparedExecutionInputs, type RunSnapshot } from '../../shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import { compareLegacyExecutionInput, UnverifiedLegacyTask } from './legacyExecutionInput.ts';
import type { UpstreamTaskRef } from '../seam/gateway.ts';
import { createDispatchingNodeExecutor } from './nodeExecutors';
import { createMaterialGatewayExecutor } from './materialGatewayExecutor';
import { createImportExecutor } from './importExecutor';
import { createVideoCompositionExecutor } from './videoCompositionExecutor';
import { createVideoExtractionExecutor } from './videoExtractionExecutor';
import { registerExecutor } from '../executors/registry';
import { createWorkflowLogger } from './logger';
import {
  type ExecutionManagerDeps,
  type CreateExecutionOptions,
  type ExecutionSummary,
  type ExecutionSnapshot,
  type NodeLatestExecutionOutcome,
  type ControlResult,
  type ExecutionEventLogEntry,
  type ExecutionEntry,
  EXECUTION_TIMEOUT_MS,
  executionInputSignatures,
  executionSourceIdentities,
} from './executionTypes';
import {
  persistRecord,
  persistDagState,
  setupExecutionListeners,
  startTimeout,
  cleanupExecution,
  disposeAllExecutions,
} from './executionTimers';
import { recoverExecution, recoverAll } from './executionRecovery';
import {
  pauseExecution,
  resumeExecution,
  cancelExecution,
  openEventStream,
} from './executionControl';

export {
  type ExecutionManagerDeps,
  type CreateExecutionOptions,
  type ExecutionSummary,
  type ExecutionSnapshot,
  type NodeLatestExecutionOutcome,
  type ControlResult,
  type ExecutionEventLogEntry,
  EXECUTION_TIMEOUT_MS,
};

import { DEFAULT_MAX_PARALLEL } from '../../shared/canvasTypes.ts';

const LOG_TAG = 'ExecutionManager';
const logger = createWorkflowLogger(LOG_TAG);

function buildNewExecutionEntry(
  opts: CreateExecutionOptions,
  context: ExecutionContext,
  scheduler: ExecutionScheduler,
  abortController: AbortController,
): ExecutionEntry {
  let maxParallel = DEFAULT_MAX_PARALLEL;
  if (typeof opts.maxParallel === 'number') {
    maxParallel = opts.maxParallel;
  }
  return {
    context,
    scheduler,
    abortController,
    nodes: opts.nodes,
    edges: opts.edges,
    maxParallel,
    createdAt: new Date().toISOString(),
    syncTimer: null,
    timeoutTimer: null,
    retentionTimer: null,
    loopRunning: false,
    isRecovered: false,
    eventLog: [],
    disposers: [],
  };
}

function snapshotOfEntry(entry: ExecutionEntry): ExecutionSnapshot {
  const json = entry.context.toJSON();
  const progress = entry.scheduler.getProgress();
  return {
    id: json.id,
    workspaceId: json.workflowId,
    status: json.status,
    createdAt: entry.createdAt,
    startedAt: json.startedAt,
    completedAt: json.completedAt,
    error: json.error,
    ...(json.errorDetail ? { errorDetail: json.errorDetail } : {}),
    totalNodes: json.totalNodes,
    completedNodes: json.completedNodes,
    progress,
    nodeStates: json.nodeStates,
    nodeOutputs: json.nodeOutputs,
    mediaAssets: json.mediaAssets,
    breakpoints: json.breakpoints,
    ...(json.variables?.executionRequest ? { request: json.variables.executionRequest as any } : {}),
  };
}

function snapshotOfRecord(record: PersistedExecutionRecord): ExecutionSnapshot {
  const remaining = Math.max(0, record.progress.total - record.progress.completed);
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    status: record.status,
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    error: record.error,
    ...(record.errorDetail ? { errorDetail: record.errorDetail } : {}),
    totalNodes: record.totalNodes,
    completedNodes: record.completedNodes,
    progress: {
      total: record.progress.total,
      completed: record.progress.completed,
      running: 0,
      pending: remaining,
      percentage: record.progress.percentage,
    },
    nodeStates: record.nodeStates,
    nodeOutputs: record.nodeOutputs,
    mediaAssets: record.mediaAssets,
    breakpoints: record.breakpoints,
    ...(record.variables?.executionRequest ? { request: record.variables.executionRequest as any } : {}),
  };
}

function continueExecutionLoop(
  entry: ExecutionEntry,
  opts: { isRecovery?: boolean } = {},
): void {
  if (entry.loopRunning) return;
  entry.loopRunning = true;
  let isRecovery = true;
  if (typeof opts.isRecovery === 'boolean') {
    isRecovery = opts.isRecovery;
  }
  void entry.scheduler.execute({ isRecovery }).finally(() => {
    entry.loopRunning = false;
  });
}

function setupAndRunExecution(
  executionsDir: string,
  entries: Map<string, ExecutionEntry>,
  entry: ExecutionEntry,
  onNodeOutcome?: (target: ExecutionEntry, outcomes: NodeOutcomeWriteback[]) => void,
  onExecutionTerminal?: ExecutionManagerDeps['onExecutionTerminal'],
): void {
  entries.set(entry.context.id, entry);
  // #1382: an upstream task reference is written the moment it exists instead of
  // waiting for the periodic sync — that gap is where a crash forces a resubmit
  // of a task the hub is already running.
  entry.context.onPersistRequested = () => persistRecord(executionsDir, entry);
  persistRecord(executionsDir, entry);
  setupExecutionListeners(executionsDir, entry, () => retireEntry(entries, entry), onNodeOutcome, onExecutionTerminal);
  startTimeout(entry, () => cleanupExecution(entries, entry.context.id, 'timed-out'));
  continueExecutionLoop(entry, { isRecovery: false });
}

function findRecoverableTasks(
  deps: ExecutionManagerDeps,
  entries: Map<string, ExecutionEntry>,
  opts: CreateExecutionOptions,
  acceptedTasks: Record<string, UpstreamTaskRef> = {},
): { tasks: Record<string, UpstreamTaskRef>; inputsChanged: Record<string, boolean> } {
  // Keep handles fixed by admission. A different submission may have failed with
  // a recoverable handle while admission awaited the catalog or source files.
  const tasks = { ...acceptedTasks };
  const inputsChanged: Record<string, boolean> = Object.fromEntries(Object.keys(tasks).map(id => [id, false]));
  const candidates = opts.nodes.filter(node => !Object.hasOwn(tasks, node.id) && resolveExecutorKey(node) === 'material:generate');
  if (!candidates.length) return { tasks, inputsChanged };

  const records = new Map<string, PersistedExecutionRecord>();
  for (const id of listPersistedExecutionIds(deps.executionsDir)) {
    const record = loadExecutionRecord(deps.executionsDir, id);
    if (record) records.set(id, record);
  }
  for (const entry of entries.values()) {
    records.set(entry.context.id, buildExecutionRecord({ context: entry.context.toJSON(), nodes: entry.nodes,
      edges: entry.edges, maxParallel: entry.maxParallel, createdAt: entry.createdAt,
      progress: entry.scheduler.getProgress(), eventLog: entry.eventLog }));
  }
  const ordered = [...records.values()].reverse().filter(record => record.workspaceId === opts.workspaceId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const signatures = opts.inputSignatures ?? executionInputSignatures(opts);
  const sourceIdentities = opts.sourceIdentities ?? executionSourceIdentities(opts, undefined, { workspaceId: opts.workspaceId, resolveProjectFile: deps.resolveProjectFile });
  for (const node of candidates) {
    // Re-running a scheduled dependency can change its output after admission.
    if (opts.edges.some(edge => edge.target === node.id && opts.nodes.some(source => source.id === edge.source))) continue;
    const previous = ordered.find(record => record.nodes.some(candidate => candidate.id === node.id));
    if (!previous) continue;
    const saved = previous.variables.executionInputSignatures as Record<string, string> | undefined;
    inputsChanged[node.id] = !saved?.[node.id] || saved[node.id] !== signatures[node.id];
    const savedBytes = previous.variables.executionSourceIdentities as Record<string, Record<string, string>> | undefined;
    const currentBytes = sourceIdentities[node.id] ?? {};
    if (Object.entries(currentBytes).some(([path, digest]) => digest && savedBytes?.[node.id]?.[path] && savedBytes?.[node.id]?.[path] !== digest)) {
      inputsChanged[node.id] = true;
      continue;
    }
    if (previous.status !== 'error') continue;
    const state = previous.nodeStates[node.id];
    const ref = readUpstreamTaskRef(state?.upstreamTask);
    if (state?.status !== 'error' || !ref || ref.owner === 'mock') continue;
    const kind = node.data?.materialType ?? 'text';
    if (ref.capability !== kind) continue;
    const savedSignature = saved?.[node.id];
    if (inputsChanged[node.id] && ref.omittedNodePrompt && opts.rawGraph && savedSignature
      && previous.variables.executionInputSignatureScope === 'workspace') {
      const previousPrompt = previous.nodes.find(candidate => candidate.id === node.id)?.data?.prompt;
      if (matchesWithPreviousNodePrompt(opts.rawGraph, node.id, previousPrompt, savedSignature)) {
        if (lacksPriorProjectDigest(currentBytes, savedBytes?.[node.id])) throw new UnverifiedLegacyTask(node.id, previous.id, ref.taskId, false);
        inputsChanged[node.id] = false;
      }
    }
    if (inputsChanged[node.id]) {
      if (!opts.rawGraph || !savedSignature) continue;
      const match = compareLegacyExecutionInput(opts.rawGraph, previous, node.id, savedSignature, deps, opts.legacyCatalogProjection);
      if (match === 'unverified' || match === 'catalog-needed') throw new UnverifiedLegacyTask(node.id, previous.id, ref.taskId, match === 'catalog-needed');
      if (match === 'changed') continue;
      inputsChanged[node.id] = false;
    }
    // Direct callers additionally prove unchanged pre-seeded outputs.
    if (!opts.inputSignatures && canonicalJson(opts.initialOutputs ?? {}) !== canonicalJson(
      Object.fromEntries(Object.entries(previous.nodeOutputs).filter(([id]) => !previous.nodes.some(candidate => candidate.id === id))),
    )) { inputsChanged[node.id] = true; continue; }
    tasks[node.id] = ref;
  }
  return { tasks, inputsChanged };
}

function createExecutionInstance(
  deps: ExecutionManagerDeps,
  entries: Map<string, ExecutionEntry>,
  opts: CreateExecutionOptions,
  onNodeOutcome?: (target: ExecutionEntry, outcomes: NodeOutcomeWriteback[]) => void,
): ExecutionEntry {
  const runSnapshots = new Map<string, RunSnapshot>();
  const nodes = opts.nodes.map(node => {
    const prepared = readPreparedExecutionInputs(node.data);
    if (!prepared?.snapshot) return structuredClone(node);
    runSnapshots.set(node.id, prepared.snapshot);
    // Retain the normal graph fields alongside the private execution snapshot.
    return structuredClone({ ...node, data: { ...node.data, slotBindings: prepared.assignment.bindings,
      slotStandbyEdgeIds: [...new Set([...(node.data?.slotStandbyEdgeIds as string[] | undefined ?? []), ...prepared.snapshot.unusedEdgeIds])],
      autoOperationId: null,
    } });
  });
  opts = {
    ...opts,
    nodes,
    edges: structuredClone(opts.edges),
    initialOutputs: structuredClone(opts.initialOutputs),
    sourceIdentities: opts.sourceIdentities ?? executionSourceIdentities(opts, undefined, { workspaceId: opts.workspaceId, resolveProjectFile: deps.resolveProjectFile }),
  };
  const recovery = findRecoverableTasks(deps, entries, opts, opts.recoveryTasks);
  const breakpointsList = opts.breakpoints || [];
  const breakpoints = new Set(breakpointsList);
  const context = new ExecutionContext({
    workflowId: opts.workspaceId,
    breakpoints,
    initialOutputs: opts.initialOutputs,
  });
  if (opts.request) context.set('executionRequest', opts.request);
  context.set('executionInputSignatures', opts.inputSignatures ?? executionInputSignatures(opts));
  if (opts.inputSignatures) context.set('executionInputSignatureScope', 'workspace');
  context.set('executionInputsChanged', recovery.inputsChanged);
  context.set('executionSourceIdentities', opts.sourceIdentities);
  if (runSnapshots.size) context.set('executionRunSnapshots', Object.fromEntries(runSnapshots));
  for (const [nodeId, upstreamTask] of Object.entries(recovery.tasks)) {
    context.nodeStates.set(nodeId, { status: 'pending', startedAt: null, completedAt: null, error: null, upstreamTask });
  }
  const abortController = new AbortController();
  const persistGenerated = deps.persistGenerated;
  const { executor } = createDispatchingNodeExecutor({
    gateway: deps.gateway,
    mediaRoot: deps.mediaDir,
    executionId: context.id,
    workspaceId: opts.workspaceId,
    edges: opts.edges,
    runSnapshots,
    abortController,
    persistGenerated: persistGenerated && ((input) => persistGenerated({ workspaceId: opts.workspaceId, ...input })),
  });
  const scheduler = new ExecutionScheduler({
    nodes: opts.nodes,
    edges: opts.edges,
    context,
    nodeExecutor: executor,
    maxParallel: opts.maxParallel,
    persistDagState: (state) => persistDagState(deps.executionsDir, context.id, state),
    abortInFlight: () => abortController.abort(),
  });

  const entry = buildNewExecutionEntry(opts, context, scheduler, abortController);
  logger.info('execution created', {
    executionId: context.id,
    workspaceId: opts.workspaceId,
    nodeCount: opts.nodes.length,
    edgeCount: opts.edges.length,
    maxParallel: entry.maxParallel,
  });

  setupAndRunExecution(deps.executionsDir, entries, entry, onNodeOutcome, deps.onExecutionTerminal);
  return entry;
}

const MAX_NODE_OUTCOME_QUERY = 64;

type OutcomeCandidate = {
  id: string;
  status: ExecutionSnapshot['status'];
  createdAt: string;
  startedAt: number | null;
  completedAt: number | null;
  error: string | null;
  errorDetail?: ExecutionSnapshot['errorDetail'];
  nodeStates: Record<string, import('./ExecutionContext').NodeStateSnapshot>;
  nodeOutputs: Record<string, unknown>;
};

function buildNodeLatestOutcome(
  record: OutcomeCandidate,
  nodeId: string,
): NodeLatestExecutionOutcome {
  const nodeState = Object.hasOwn(record.nodeStates, nodeId)
    ? record.nodeStates[nodeId]
    : undefined;
  const fallbackNodeStatus = record.status === ExecutionStatus.ERROR
    ? NodeStatus.ERROR
    : record.status === ExecutionStatus.CANCELLED
      ? NodeStatus.SKIPPED
      : NodeStatus.PENDING;
  const nodeStatus = nodeState?.status ?? fallbackNodeStatus;
  const error = nodeState?.error ?? (nodeStatus === NodeStatus.ERROR ? record.error : null);
  const errorDetail = nodeState?.errorDetail ?? (nodeStatus === NodeStatus.ERROR ? record.errorDetail : undefined);
  const output = nodeStatus === NodeStatus.COMPLETED && Object.hasOwn(record.nodeOutputs, nodeId)
    ? record.nodeOutputs[nodeId]
    : undefined;
  return {
    executionId: record.id,
    executionStatus: record.status as NodeLatestExecutionOutcome['executionStatus'],
    nodeStatus,
    createdAt: record.createdAt,
    startedAt: nodeState?.startedAt ?? record.startedAt,
    completedAt: nodeState?.completedAt ?? record.completedAt,
    error,
    ...(errorDetail ? { errorDetail } : {}),
    ...(output !== undefined ? { output } : {}),
  };
}

function resolveLatestNodeOutcomesForWorkspace(
  executionsDir: string,
  entries: Map<string, ExecutionEntry>,
  workspaceId: string,
  rawNodeIds: readonly string[],
): Record<string, NodeLatestExecutionOutcome> {
  const requestedIds: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawNodeIds) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    requestedIds.push(trimmed);
    if (requestedIds.length >= MAX_NODE_OUTCOME_QUERY) break;
  }
  if (!workspaceId || requestedIds.length === 0) return {};

  const latestByNode = new Map<string, OutcomeCandidate>();
  for (const entry of entries.values()) {
    if (entry.context.workflowId !== workspaceId) continue;
    const json = entry.context.toJSON();
    const candidate: OutcomeCandidate = {
      id: json.id,
      status: json.status,
      createdAt: entry.createdAt,
      startedAt: json.startedAt,
      completedAt: json.completedAt,
      error: json.error,
      ...(json.errorDetail ? { errorDetail: json.errorDetail } : {}),
      nodeStates: json.nodeStates,
      nodeOutputs: json.nodeOutputs,
    };
    for (const nodeId of requestedIds) {
      const touchesNode = Object.hasOwn(json.nodeStates, nodeId)
        || entry.nodes.some((node) => node.id === nodeId);
      if (!touchesNode) continue;
      const previous = latestByNode.get(nodeId);
      if (!previous || compareExecutionRecency(candidate, previous) > 0) {
        latestByNode.set(nodeId, candidate);
      }
    }
  }

  const diskRecords = findLatestNodeOutcomesOnDisk(
    executionsDir,
    workspaceId,
    requestedIds,
    new Set(entries.keys()),
  );
  for (const [nodeId, record] of Object.entries(diskRecords)) {
    const previous = latestByNode.get(nodeId);
    if (!previous || compareExecutionRecency(record, previous) > 0) {
      latestByNode.set(nodeId, record);
    }
  }

  const outcomes: Record<string, NodeLatestExecutionOutcome> = {};
  for (const [nodeId, record] of latestByNode) {
    outcomes[nodeId] = buildNodeLatestOutcome(record, nodeId);
  }
  return outcomes;
}

function listExecutionSummaries(
  entries: Map<string, ExecutionEntry>,
  workspaceId?: string,
): ExecutionSummary[] {
  const rows: ExecutionSummary[] = [];
  for (const entry of entries.values()) {
    if (workspaceId && entry.context.workflowId !== workspaceId) continue;
    rows.push({
      id: entry.context.id,
      workspaceId: entry.context.workflowId,
      status: entry.context.status,
      createdAt: entry.createdAt,
      progress: entry.scheduler.getProgress(),
    });
  }
  rows.sort((a, b) => {
    if (a.createdAt < b.createdAt) return 1;
    return -1;
  });
  return rows;
}

function readExecutionSnapshot(
  executionsDir: string,
  entries: Map<string, ExecutionEntry>,
  executionId: string,
): ExecutionSnapshot | null {
  const entry = entries.get(executionId);
  if (entry) return snapshotOfEntry(entry);
  const record = loadExecutionRecord(executionsDir, executionId);
  if (!record) return null;
  return snapshotOfRecord(record);
}

function lookupEntryById(
  entries: Map<string, ExecutionEntry>,
  executionId: string,
): ExecutionEntry | null {
  const found = entries.get(executionId);
  if (!found) return null;
  return found;
}

/**
 * #1386 P4: reap a finished entry from the in-memory table.
 *
 * Reached only through the terminal retention timer, i.e. after the run has
 * ended and its replay buffer has been kept long enough for a late SSE
 * subscriber. `cleanupExecution` sees a non-active entry, so this deletes it
 * without restamping anything.
 */
function retireEntry(entries: Map<string, ExecutionEntry>, entry: ExecutionEntry): void {
  cleanupExecution(entries, entry.context.id, 'retired');
}

export function createExecutionManager(deps: ExecutionManagerDeps) {
  const { executionsDir, gateway, mediaDir } = deps;
  const entries = new Map<string, ExecutionEntry>();

  registerExecutor(createMaterialGatewayExecutor({ gateway, resolveProjectFile: deps.resolveProjectFile }));
  registerExecutor(createImportExecutor());
  registerExecutor(createVideoCompositionExecutor());
  if (deps.workspaceStore) {
    registerExecutor(createVideoExtractionExecutor({
      store: deps.workspaceStore,
      getSeam: deps.getSeam,
      fetcher: deps.fetcher,
    }));
  }

  const onNodeOutcome = deps.workspaceStore?.save
    ? (entry: ExecutionEntry, outcomes: NodeOutcomeWriteback[]) => {
        persistExecutionNodeOutcomesToWorkspace(
          { workspaceStore: deps.workspaceStore, executionsDir, entries },
          entry,
          outcomes,
        );
      }
    : undefined;

  const handleEntrySetup = (entry: ExecutionEntry): void => {
    setupExecutionListeners(executionsDir, entry, () => retireEntry(entries, entry), onNodeOutcome, deps.onExecutionTerminal);
    startTimeout(entry, () => cleanupExecution(entries, entry.context.id, 'timed-out'));
  };

  const recoveryDeps = {
    executionsDir,
    gateway,
    mediaDir,
    entries,
    onSetupEntry: handleEntrySetup,
    persistGenerated: deps.persistGenerated,
  };

  const doRecoverExecution = (executionId: string): Promise<ExecutionEntry | null> =>
    recoverExecution(recoveryDeps, executionId);

  const controlDeps = {
    entries,
    recoverExecution: doRecoverExecution,
    continueLoop: continueExecutionLoop,
  };

  return {
    createExecution: (opts: CreateExecutionOptions) => createExecutionInstance(deps, entries, opts, onNodeOutcome),
    findRecoverableTasks: (opts: CreateExecutionOptions) => findRecoverableTasks(deps, entries, opts, opts.recoveryTasks).tasks,
    getEntry: (executionId: string) => lookupEntryById(entries, executionId),
    listExecutions: (workspaceId?: string) => listExecutionSummaries(entries, workspaceId),
    resolveLatestNodeOutcomes: (workspaceId: string, nodeIds: readonly string[]) =>
      resolveLatestNodeOutcomesForWorkspace(executionsDir, entries, workspaceId, nodeIds),
    getSnapshot: (executionId: string) => readExecutionSnapshot(executionsDir, entries, executionId),
    pauseExecution: (executionId: string) => pauseExecution(entries, executionId),
    resumeExecution: (executionId: string) => resumeExecution(controlDeps, executionId),
    cancelExecution: (executionId: string) => cancelExecution(entries, executionId),
    openEventStream: (executionId: string) => openEventStream(controlDeps, executionId),
    recoverExecution: doRecoverExecution,
    recoverAll: () =>
      recoverAll({
        executionsDir,
        recoverOne: doRecoverExecution,
        continueLoop: continueExecutionLoop,
      }),
    cleanupExecution: (executionId: string) => cleanupExecution(entries, executionId),
    disposeAll: () => disposeAllExecutions(executionsDir, entries),
  };
}

export type ExecutionManager = ReturnType<typeof createExecutionManager>;
