/**
 * Read/run agent tools: workflow_list / workflow_run / workflow_snapshot.
 * Names, descriptions and JSON schemas are unchanged from the monolith.
 */

import { buildInitialOutputs } from '../execution/executionInputs.ts';
import { prepareExecutionAdmission } from '../execution/prepareExecutionAdmission.ts';
import { estimateSubgraphCost } from './costEstimate.ts';
import { diagnoseWorkflowWorkspace } from './workflowDiagnostics.ts';
import type { CapabilityCatalog } from '../../shared/api.ts';
import { isValidMaxParallel } from '../../shared/canvasTypes.ts';
import { readCanvasParams } from '../../shared/graph/canvasInputSources.ts';
import { resolveNodeKind } from '../../shared/graph/materialNode.ts';
import { effectiveVideoOperations, groupMatchesEffectiveVideoVersion, resolveEffectiveVideoGroup } from '../../shared/validation/lineConstraints.ts';
import { managedVideoLinePricingFingerprint } from '../../shared/validation/managedVideoExecution.ts';
import {
  normalizeNodeIds,
  resolveExecutionSubgraph,
  subgraphContainsMediaGenerate,
  toExecutionMode,
} from '../execution/subgraph.ts';
import {
  type AgentToolSpec,
  type WorkflowAgentDeps,
  objectParams,
  jsonOut,
  DEFAULT_RUN_WAIT_TIMEOUT_MS,
  LIST_EXECUTIONS_LIMIT,
  errorBody,
  readString,
  readBoolean,
  readUiContextWorkspaceId,
  resolveWorkspace,
  withWorkspace,
  waitForTerminal,
  summarizeNodes,
  WORKSPACE_ID_PARAM_DESC,
  extractSessionContext,
} from './agentToolShared.ts';
import { sessionToWorkspaceId } from '../../shared/sessionWorkspaceId.ts';
import type { CanvasWorkspaceSnapshot, WorkspaceSummary } from '../../shared/canvasTypes.ts';

export function createWorkflowListTool(deps: WorkflowAgentDeps): AgentToolSpec {
  const { store, executionManager, projectStore, sessionPageStore, getActiveView, resolveSessionWorkspaceDir } = deps;
  return {
    name: 'workflow_list',
    description:
      'List the workflow creative-canvas workspaces of the omnimux-workflow plugin (id, name, version, nodeCount, updatedAt), newest first. Set include_executions=true to also get the 5 most recent executions (current process) with status and progress. Read-only. Use workflow_snapshot to inspect one workspace and workflow_run to execute it.',
    parameters: objectParams({
      include_executions: {
        type: 'boolean',
        description: 'Also include the 5 most recent executions (status + progress overview)',
      },
    }),
    output: jsonOut,
    async execute(args, exec?: unknown) {
      const sessionContext = extractSessionContext(exec);
      let workspaceDir = sessionContext.workspaceDir;
      if (!workspaceDir && sessionContext.sessionId && resolveSessionWorkspaceDir) {
        try {
          workspaceDir = resolveSessionWorkspaceDir(sessionContext.sessionId);
        } catch (err) {
          console.debug('[omnimux-workflow] resolveSessionWorkspaceDir failed:', err instanceof Error ? err.message : String(err));
        }
      }

      let workspaces: Array<WorkspaceSummary & {
        pageId?: string;
        isCurrentSession?: boolean;
        otherSessionIds?: string[];
        otherSessionCount?: number;
      }> = [];
      let projectMeta: { id: string; title: string } | undefined;
      let currentSessionPage: { pageId: string; title: string; workspaceId: string; source: string } | undefined;

      if (projectStore && workspaceDir) {
        const project = projectStore.findByRoot(workspaceDir);
        if (project) {
          projectMeta = { id: project.id, title: project.title };
          const pages = project.pages || [];
          const pageByCanvas = new Map(pages.map((p) => [p.canvasWorkspaceId, p]));
          const projectCanvasIds = new Set(pageByCanvas.keys());

          const bound = sessionPageStore?.resolveForProject(sessionContext.sessionId, project);
          let currentPage = bound?.source === 'session' ? bound.page : null;
          let currentSource = bound?.source === 'session' ? 'session-binding' : 'project-default';
          if (!currentPage) {
            const fromUi = readUiContextWorkspaceId(getActiveView, sessionContext.sessionId);
            if (fromUi && pageByCanvas.has(fromUi)) {
              currentPage = pageByCanvas.get(fromUi) ?? null;
              currentSource = 'ui-context';
            }
          }
          if (!currentPage) {
            currentPage = pages.find((p) => p.id === project.activePageId) ?? pages[0] ?? null;
          }
          if (currentPage) {
            currentSessionPage = {
              pageId: currentPage.id,
              title: currentPage.title,
              workspaceId: currentPage.canvasWorkspaceId,
              source: currentSource,
            };
          }

          const allWorkspaces = store.list();
          const byId = new Map(allWorkspaces.map((w) => [w.id, w]));
          workspaces = pages
            .filter((page) => Boolean(page.canvasWorkspaceId) && projectCanvasIds.has(page.canvasWorkspaceId))
            .map((page) => {
              const row = byId.get(page.canvasWorkspaceId) ?? {
                id: page.canvasWorkspaceId,
                name: page.title || '创作页',
                version: 0,
                nodeCount: 0,
                updatedAt: page.updatedAt || page.createdAt || new Date().toISOString(),
              };
              const otherSessionIds = sessionPageStore
                ? sessionPageStore
                  .listSessionsForCanvas(page.canvasWorkspaceId, { excludeSessionId: sessionContext.sessionId })
                  .map((b) => b.sessionId)
                : [];
              return {
                ...row,
                pageId: page.id,
                isCurrentSession: currentPage?.canvasWorkspaceId === page.canvasWorkspaceId,
                otherSessionIds,
                otherSessionCount: otherSessionIds.length,
              };
            });
        } else if (sessionContext.sessionId) {
          const boundCanvasId = sessionPageStore?.get(sessionContext.sessionId)?.canvasWorkspaceId;
          const defWsId = boundCanvasId || sessionToWorkspaceId(sessionContext.sessionId);
          if (defWsId) {
            workspaces = store.list().filter((w) => w.id === defWsId);
          }
        }
      } else {
        workspaces = store.list();
      }

      const payload: Record<string, unknown> = { workspaces };
      if (projectMeta) payload.project = projectMeta;
      if (currentSessionPage) payload.currentSessionPage = currentSessionPage;
      if (!readBoolean(args, 'include_executions')) {
        return payload;
      }
      const executions = executionManager
        .listExecutions()
        .slice(0, LIST_EXECUTIONS_LIMIT);
      return { ...payload, executions };
    },
  };
}

export interface WorkflowRunCostQuote {
  status: 'exempt' | 'invalid' | 'free' | 'quoted' | 'unknown';
  reason?: string;
  workspaceId?: string;
  workspaceName?: string;
  executionMode?: 'full' | 'subset' | 'single';
  totalNodes?: number;
  mediaNodeCount?: number;
  mediaUnitCount?: number;
  billedMediaNodeCount?: number;
  byokNodeCount?: number;
  totalKnownPoints?: number;
  unknownCostNodes?: string[];
  priceStatus?: 'free' | 'quoted' | 'unknown' | 'byok';
  items?: ReturnType<typeof estimateSubgraphCost>['items'];
}

export function createWorkflowRunCostEstimator(
  deps: Pick<
    WorkflowAgentDeps,
    | 'store'
    | 'executionManager'
    | 'getActiveView'
    | 'projectStore'
    | 'sessionPageStore'
    | 'resolveSessionWorkspaceDir'
    | 'resolveProjectFile'
    | 'resolveAssetsRoot'
    | 'getCatalog'
    | 'getExecutionCatalog'
  >,
) {
  const { store, executionManager, getActiveView } = deps;
  return async function estimateRunCost(
    args: Record<string, unknown>,
    exec?: unknown,
  ): Promise<WorkflowRunCostQuote> {
    const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    if (safeArgs.dry_run === true) {
      return { status: 'exempt', reason: 'dry-run' };
    }
    if (safeArgs.execution_id !== undefined) {
      return { status: 'exempt', reason: 'execution-id' };
    }
    if (safeArgs.max_parallel !== undefined && !isValidMaxParallel(safeArgs.max_parallel)) {
      return { status: 'invalid', reason: 'invalid-max-parallel' };
    }

    const workspaceId = readString(safeArgs, 'workspace_id');
    const workspaceName = readString(safeArgs, 'workspace_name');
    const sessionContext = extractSessionContext(exec);
    const resolved = resolveWorkspace(store, workspaceId, workspaceName, {
      getActiveView,
      projectStore: deps.projectStore,
      sessionPageStore: deps.sessionPageStore,
      resolveSessionWorkspaceDir: deps.resolveSessionWorkspaceDir,
      sessionContext,
    });
    if ('error' in resolved) {
      return { status: 'invalid', reason: 'workspace-unresolved' };
    }
    const workspace = resolved.snapshot;

    let mode: 'full' | 'subset' | 'single';
    let selected;
    try {
      mode = toExecutionMode(safeArgs.mode);
      const nodeIds = normalizeNodeIds(safeArgs.node_ids);
      selected = resolveExecutionSubgraph({
        nodes: workspace.nodes,
        edges: workspace.edges,
        executionMode: mode,
        nodeIds,
      });
    } catch (error) {
      console.debug('[workflow_run:cost-guard] invalid subgraph or mode:', error instanceof Error ? error.message : String(error));
      return { status: 'invalid', reason: 'invalid-subgraph-or-empty' };
    }
    if (selected.nodes.length === 0) {
      return { status: 'invalid', reason: 'invalid-subgraph-or-empty' };
    }

    const readCatalog = deps.getExecutionCatalog ?? deps.getCatalog;
    let loadedCatalog: CapabilityCatalog | null = null;
    const cachedReadCatalog = readCatalog
      ? async () => {
        if (!loadedCatalog) {
          loadedCatalog = (await readCatalog()) as CapabilityCatalog | null;
        }
        return loadedCatalog;
      }
      : undefined;

    const { subgraph, readiness, sourceGraph } = await prepareExecutionAdmission(
      workspace.id,
      workspace,
      selected,
      mode,
      executionManager,
      cachedReadCatalog,
      deps.resolveProjectFile,
    );
    if (readiness) {
      return { status: 'invalid', reason: 'configuration-error' };
    }
    if (
      subgraphContainsMediaGenerate(subgraph.nodes as Array<{ type?: string; data?: Record<string, unknown> }>)
      && !store.resolveProjectRoot(workspace.id)
      && !deps.resolveAssetsRoot?.(workspace.id)
    ) {
      return { status: 'invalid', reason: 'project-required' };
    }

    let catalogForEstimate = loadedCatalog ?? (sourceGraph as { catalog?: CapabilityCatalog | null }).catalog ?? null;
    if (!catalogForEstimate && cachedReadCatalog) {
      catalogForEstimate = await cachedReadCatalog().catch((err) => {
        console.warn('[workflow_run:cost-guard] failed to load catalog:', err instanceof Error ? err.message : String(err));
        return null;
      });
    }
    const costEstimate = estimateSubgraphCost(
      subgraph.nodes as Array<{ id: string; type?: string; data?: Record<string, unknown> }>,
      catalogForEstimate,
    );
    if (costEstimate.items.length === 0) {
      return {
        status: 'free',
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        executionMode: mode,
        totalNodes: subgraph.nodes.length,
        mediaNodeCount: 0,
        mediaUnitCount: 0,
        billedMediaNodeCount: 0,
        byokNodeCount: 0,
        totalKnownPoints: 0,
        unknownCostNodes: [],
        priceStatus: 'free',
        items: [],
      };
    }

    const nodesById = new Map(
      (subgraph.nodes as Array<{ id: string; type?: string; data?: Record<string, unknown> }>).map((n) => [n.id, n]),
    );
    let mediaUnitCount = 0;
    for (const item of costEstimate.items) {
      if (item.type === 'image') {
        const node = nodesById.get(item.nodeId);
        const params = node ? readCanvasParams(node) : {};
        const rawN = Number(params.n ?? node?.data?.n);
        mediaUnitCount += Number.isFinite(rawN) && rawN > 1 ? Math.floor(rawN) : 1;
      } else {
        mediaUnitCount += 1;
      }
    }
    const byokNodeCount = costEstimate.items.filter((i) => i.priceStatus === 'byok').length;
    const billedMediaNodeCount = costEstimate.items.length - byokNodeCount;
    const priceStatus = costEstimate.unknownCostNodes.length > 0
      ? 'unknown'
      : (billedMediaNodeCount === 0 ? 'byok' : 'quoted');

    return {
      status: priceStatus === 'unknown' ? 'unknown' : 'quoted',
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      executionMode: mode,
      totalNodes: subgraph.nodes.length,
      mediaNodeCount: costEstimate.items.length,
      mediaUnitCount,
      billedMediaNodeCount,
      byokNodeCount,
      totalKnownPoints: costEstimate.totalKnownPoints,
      unknownCostNodes: costEstimate.unknownCostNodes,
      priceStatus,
      items: costEstimate.items,
    };
  };
}

export function createWorkflowRunTool(deps: WorkflowAgentDeps): AgentToolSpec {
  const { store, executionManager, mediaDir, getActiveView } = deps;
  async function report(executionId: string, workspace: CanvasWorkspaceSnapshot, args: Record<string, unknown>) {
    const timeoutMs = typeof args.timeout_ms === 'number' && args.timeout_ms > 0
      ? Math.floor(args.timeout_ms) : DEFAULT_RUN_WAIT_TIMEOUT_MS;
    const { snapshot: final, timedOut } = readBoolean(args, 'wait')
      ? await waitForTerminal(executionManager, executionId, timeoutMs)
      : { snapshot: executionManager.getSnapshot(executionId), timedOut: false };
    if (!final || final.workspaceId !== workspace.id) {
      return errorBody('execution-not-found', `execution ${executionId} does not belong to workspace ${workspace.id}`);
    }
    const durationMs = final.completedAt !== null && final.startedAt !== null
      ? final.completedAt - final.startedAt : null;
    return {
      executionId,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      totalNodes: final.totalNodes,
      status: final.status,
      timedOut,
      error: final.error,
      ...(final.errorDetail ? { errorDetail: final.errorDetail } : {}),
      progress: final.progress,
      ...(durationMs !== null ? { durationMs } : {}),
      nodes: summarizeNodes(workspace, new Set(Object.keys(final.nodeStates)), final, mediaDir),
      ...(timedOut ? { hint: 'Execution is still running. Call workflow_run with this execution_id to check it again.' } : {}),
    };
  }
  return {
    name: 'workflow_run',
    description:
      'Run a workflow canvas, or check an existing execution by execution_id without creating another run. Prefer the current canvas from ui_context when workspace_id is omitted. mode "full" runs every node; mode "subset" runs the given node IDs and the inputs they use; mode "single" runs the given node IDs using existing outputs. wait=false returns immediately. wait=true polls until terminal or the timeout (default 120s) and returns per-node results. After a timeout pass the returned executionId as execution_id.',
    parameters: objectParams({
      workspace_id: {
        type: 'string',
        description: WORKSPACE_ID_PARAM_DESC,
      },
      workspace_name: {
        type: 'string',
        description: 'Exact workspace name (fallback when the id is unknown; must be unique)',
      },
      execution_id: {
        type: 'string',
        description: 'Existing executionId to read or wait for. Omit to create a new execution.',
      },
      mode: {
        type: 'string',
        enum: ['full', 'subset', 'single'],
        description: 'Execution scope: full (default), subset (nodeIds + upstream closure), or single (target nodeIds only)',
      },
      node_ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'Required for subset and single modes: node ids to execute',
      },
      wait: {
        type: 'boolean',
        description: 'Wait for a terminal status (bounded by timeout_ms) and return the result summary',
      },
      timeout_ms: {
        type: 'number',
        description: 'wait=true polling budget in milliseconds (default 120000)',
      },
      max_parallel: {
        type: 'integer',
        description: 'Optional max parallel node executions for this run (integer 1-16; defaults to workspace setting, default 4). Cannot be combined with execution_id.',
      },
      dry_run: {
        type: 'boolean',
        description: 'When true, validate graph admission and return estimated points without creating an execution. Cannot be combined with execution_id.',
      },
      max_points: {
        type: 'number',
        description: 'Optional hard ceiling on estimated points for the subgraph. Rejects before starting if estimated points exceed this limit. Cannot be combined with execution_id.',
      },
      allow_unknown_cost: {
        type: 'boolean',
        description: 'Allow workflow_run with max_points even when some media nodes have unknown catalog pricing.',
      },
    }),
    output: jsonOut,
    async execute(args, exec?: unknown) {
      const workspaceId = readString(args, 'workspace_id');
      const workspaceName = readString(args, 'workspace_name');
      const existingId = readString(args, 'execution_id');
      const dryRun = args.dry_run === true;
      const allowUnknownCost = args.allow_unknown_cost === true;
      const maxPointsRaw = args.max_points;
      if (maxPointsRaw !== undefined) {
        if (typeof maxPointsRaw !== 'number' || !Number.isFinite(maxPointsRaw) || maxPointsRaw < 0) {
          return errorBody('invalid-args', 'max_points must be a finite non-negative number');
        }
      }
      if (args.execution_id !== undefined && (!existingId || !/^[A-Za-z0-9_-]{1,128}$/.test(existingId))) {
        return errorBody('invalid-args', 'execution_id must be a valid execution identifier');
      }
      if (existingId) {
        if (
          args.mode !== undefined
          || args.node_ids !== undefined
          || args.max_parallel !== undefined
          || args.dry_run !== undefined
          || args.max_points !== undefined
          || args.allow_unknown_cost !== undefined
        ) {
          return errorBody('invalid-args', 'execution_id cannot be combined with mode, node_ids, max_parallel, dry_run, max_points, or allow_unknown_cost');
        }
        const snapshot = executionManager.getSnapshot(existingId);
        if (!snapshot || (workspaceId && snapshot.workspaceId !== workspaceId)) {
          return errorBody('execution-not-found', `execution ${existingId} not found in this workspace`);
        }
        return withWorkspace(store, snapshot.workspaceId, async (workspace) =>
          workspaceName && workspace.name !== workspaceName
            ? errorBody('execution-not-found', `execution ${existingId} not found in this workspace`)
            : report(existingId, workspace, args));
      }
      let requestedMaxParallel: number | undefined;
      if (args.max_parallel !== undefined) {
        if (!isValidMaxParallel(args.max_parallel)) {
          return errorBody('invalid-args', 'max_parallel must be an integer between 1 and 16');
        }
        requestedMaxParallel = args.max_parallel;
      }
      const sessionContext = extractSessionContext(exec);
      const resolved = resolveWorkspace(store, workspaceId, workspaceName, {
        getActiveView,
        projectStore: deps.projectStore,
        sessionPageStore: deps.sessionPageStore,
        resolveSessionWorkspaceDir: deps.resolveSessionWorkspaceDir,
        sessionContext,
      });
      if ('error' in resolved) return resolved;
      const workspace = resolved.snapshot;

      let mode: 'full' | 'subset' | 'single';
      try {
        mode = toExecutionMode(args.mode);
      } catch (error) {
        return errorBody(
          'invalid-args',
          error instanceof Error ? error.message : String(error),
        );
      }

      const nodeIds = normalizeNodeIds(args.node_ids);
      let selected;
      try {
        selected = resolveExecutionSubgraph({
          nodes: workspace.nodes,
          edges: workspace.edges,
          executionMode: mode,
          nodeIds,
        });
      } catch (error) {
        return errorBody(
          'invalid-subgraph',
          error instanceof Error ? error.message : String(error),
        );
      }
      if (selected.nodes.length === 0) {
        return errorBody('empty-graph', `workspace ${workspace.id} has no nodes to execute`);
      }
      const readCatalog = deps.getExecutionCatalog ?? deps.getCatalog;
      let loadedCatalog: CapabilityCatalog | null = null;
      const cachedReadCatalog = readCatalog
        ? async () => {
          if (!loadedCatalog) {
            loadedCatalog = (await readCatalog()) as CapabilityCatalog | null;
          }
          return loadedCatalog;
        }
        : undefined;
      const { subgraph, readiness, sourceGraph, recovery } = await prepareExecutionAdmission(
        workspace.id, workspace, selected, mode, executionManager,
        cachedReadCatalog, deps.resolveProjectFile,
      );
      if (readiness) {
        return {
          error: 'configuration_error',
          reasonCode: readiness.reasonCode,
          nodeId: readiness.nodeId,
          message: readiness.message,
          ...(readiness.errorDetail ? { errorDetail: readiness.errorDetail } : {}),
        };
      }
      let catalogForEstimate = loadedCatalog ?? (sourceGraph as { catalog?: CapabilityCatalog | null }).catalog ?? null;
      if ((dryRun || maxPointsRaw !== undefined) && !catalogForEstimate && cachedReadCatalog) {
        catalogForEstimate = await cachedReadCatalog().catch((err) => {
          console.warn('[workflow_run] failed to load catalog for cost estimate:', err instanceof Error ? err.message : String(err));
          return null;
        });
      }
      const costEstimate = dryRun || maxPointsRaw !== undefined
        ? estimateSubgraphCost(
          subgraph.nodes as Array<{ id: string; type?: string; data?: Record<string, unknown> }>,
          catalogForEstimate,
        )
        : undefined;
      if (dryRun && costEstimate) {
        const withinBudget = maxPointsRaw === undefined
          ? undefined
          : (costEstimate.totalKnownPoints <= maxPointsRaw
            && (allowUnknownCost || costEstimate.unknownCostNodes.length === 0));
        return {
          mode: 'dry_run',
          charged: false,
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          executionMode: mode,
          totalNodes: subgraph.nodes.length,
          maxParallel: requestedMaxParallel ?? workspace.settings.maxParallel,
          costEstimate,
          ...(maxPointsRaw !== undefined ? { maxPoints: maxPointsRaw, withinBudget } : {}),
        };
      }
      if (maxPointsRaw !== undefined && costEstimate) {
        if (costEstimate.unknownCostNodes.length > 0 && !allowUnknownCost) {
          return {
            error: 'budget_unknown',
            message: `节点 ${costEstimate.unknownCostNodes.join(', ')} 缺少可比点数报价，若确认放行请设置 allow_unknown_cost=true`,
            maxPoints: maxPointsRaw,
            costEstimate,
          };
        }
        if (costEstimate.totalKnownPoints > maxPointsRaw) {
          return {
            error: 'budget_exceeded',
            message: `子图预估消耗 ${costEstimate.totalKnownPoints} 点超过上限 ${maxPointsRaw} 点，已拦截本次运行`,
            maxPoints: maxPointsRaw,
            costEstimate,
          };
        }
      }
      if (
        subgraphContainsMediaGenerate(subgraph.nodes as Array<{ type?: string; data?: Record<string, unknown> }>)
        && !store.resolveProjectRoot(workspace.id)
        && !deps.resolveAssetsRoot?.(workspace.id)
      ) {
        return errorBody(
          'project-required',
          `workspace ${workspace.id} is not bound to a local project`,
        );
      }

      if (store.get(workspace.id).version !== workspace.version) {
        return errorBody('version_conflict', '输入已更新，请确认当前内容后重新生成');
      }
      let initialOutputs;
      try {
        initialOutputs = buildInitialOutputs(sourceGraph, subgraph.nodeIdSet, { mediaDir, resolveProjectFile: deps.resolveProjectFile });
      } catch (error) {
        return errorBody((error as { code?: string }).code ?? 'invalid-input', error instanceof Error ? error.message : String(error));
      }

      const effectiveMaxParallel = requestedMaxParallel ?? workspace.settings.maxParallel;
      const entry = executionManager.createExecution({
        workspaceId: workspace.id,
        nodes: subgraph.nodes as unknown as Array<{ id: string; type: string; data?: Record<string, unknown> }>,
        edges: subgraph.edges as unknown as Array<{ source: string; target: string }>,
        maxParallel: effectiveMaxParallel,
        initialOutputs,
        ...recovery,
      });
      const executionId = entry.context.id;

      if (!readBoolean(args, 'wait')) {
        return {
          executionId,
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          mode,
          totalNodes: subgraph.nodes.length,
          maxParallel: effectiveMaxParallel,
          status: entry.context.status,
          hint:
            'Execution started in the background. Call workflow_run with this execution_id to check the same run.',
        };
      }

      const result = await report(executionId, workspace, args);
      return 'status' in result
        ? { ...result, mode, ...(requestedMaxParallel !== undefined ? { maxParallel: effectiveMaxParallel } : {}) }
        : result;
    },
  };
}

export function createWorkflowSnapshotTool(deps: WorkflowAgentDeps): AgentToolSpec {
  const { store, getActiveView } = deps;
  return {
    name: 'workflow_snapshot',
    description:
      'Inspect one workflow canvas. Default: compact summary. include_nodes=true returns the full graph. For the groups, modes and parameters currently available to a video generation node, pass node_id.',
    parameters: objectParams({
      workspace_id: {
        type: 'string',
        description: WORKSPACE_ID_PARAM_DESC,
      },
      workspace_name: {
        type: 'string',
        description: 'Optional workspace name when workspace_id is omitted.',
      },
      include_nodes: {
        type: 'boolean',
        description: 'Return the full nodes/edges structure instead of the compact summary',
      },
      node_id: {
        type: 'string',
        description: 'Read the published group choices for this video generation node.',
      },
      include_diagnostics: {
        type: 'boolean',
        description: 'Include deterministic pre-delivery graph diagnostics (cycles, dangling edges, orphan/missing-input generate nodes). Zero LLM calls.',
      },
    }),
    output: jsonOut,
    async execute(args, exec?: unknown) {
      const sessionContext = extractSessionContext(exec);
      const resolved = resolveWorkspace(
        store,
        readString(args, 'workspace_id'),
        readString(args, 'workspace_name'),
        {
          getActiveView,
          projectStore: deps.projectStore,
          sessionPageStore: deps.sessionPageStore,
          resolveSessionWorkspaceDir: deps.resolveSessionWorkspaceDir,
          sessionContext,
        },
      );
      if ('error' in resolved) return resolved;
      const workspaceId = resolved.snapshot.id;

      return withWorkspace(store, workspaceId, async (workspace) => {
        const nodeId = readString(args, 'node_id');
        if (args.node_id !== undefined && !nodeId) return errorBody('invalid-args', 'node_id must be a non-empty string');
        if (nodeId) {
          const node = workspace.nodes.find(candidate => candidate.id === nodeId);
          if (!node) return errorBody('node-not-found', `node ${nodeId} not found in workspace ${workspaceId}`);
          if (node.type !== 'material' || node.data?.materialType !== 'video' || resolveNodeKind(node.data) !== 'generate') {
            return errorBody('invalid-args', 'node_id must identify a video generation node');
          }
          const catalog = await (deps.getExecutionCatalog ?? deps.getCatalog)?.() as CapabilityCatalog | null | undefined;
          if (!catalog) return errorBody('catalog_unavailable', '模型目录不可用，请稍后重试');
          const params = readCanvasParams(node);
          const selected = resolveEffectiveVideoGroup(catalog, params.model, params.routing);
          return {
            workspaceId, version: workspace.version, nodeId, catalogFingerprint: catalog.fingerprint,
            selected: { modelId: params.model, groupId: selected?.group?.id, operationId: params.operation },
            models: (catalog.models ?? []).flatMap(model => {
              const version = model.effectiveVideoVersion;
              if (!version || model.selectable === false || model.visible === false) return [];
              const groups = (model.channelGroups ?? []).filter(group => groupMatchesEffectiveVideoVersion(group, version)).map(group => ({
                id: group.id, label: group.label, wireGroup: group.wireGroup, version: group.effectiveVersion,
                pricing: group.pricing, defaultOperationId: group.defaultOperationId,
                videoLineQuote: managedVideoLinePricingFingerprint(group),
                operations: effectiveVideoOperations(group),
              }));
              return groups.length ? [{ id: model.id, label: model.label, version, groups }] : [];
            }),
          };
        }
        const includeDiagnostics = readBoolean(args, 'include_diagnostics');
        if (readBoolean(args, 'include_nodes')) {
          return includeDiagnostics
            ? { workspace, diagnostics: diagnoseWorkflowWorkspace(workspace) }
            : { workspace };
        }

        const nodeTypeCounts: Record<string, number> = {};
        const materialCounts: Record<string, number> = {};
        for (const node of workspace.nodes) {
          const data = (node.data ?? {}) as Record<string, unknown>;
          const type = typeof node.type === 'string' ? node.type : 'unknown';
          nodeTypeCounts[type] = (nodeTypeCounts[type] ?? 0) + 1;
          const material = typeof data.materialType === 'string' ? data.materialType : 'unknown';
          materialCounts[material] = (materialCounts[material] ?? 0) + 1;
        }
        return {
          summary: {
            id: workspace.id,
            name: workspace.name,
            version: workspace.version,
            nodeCount: workspace.nodes.length,
            edgeCount: workspace.edges.length,
            nodeTypeCounts,
            materialCounts,
            settings: workspace.settings,
            metadata: workspace.metadata,
          },
          ...(includeDiagnostics ? { diagnostics: diagnoseWorkflowWorkspace(workspace) } : {}),
          hint: 'Pass include_nodes=true for the full node/edge structure.',
        };
      });
    },
  };
}
