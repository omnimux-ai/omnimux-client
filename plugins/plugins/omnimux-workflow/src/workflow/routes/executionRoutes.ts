/**
 * Execution collection, item, control, and SSE event stream.
 */
import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api';
import { isValidMaxParallel } from '../../shared/canvasTypes.ts';
import type { ResolveExecutionProjectFile } from '../execution/executionMediaSource.ts';
import type { RunSnapshotProof } from '../../shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import { buildInitialOutputs } from '../execution/executionInputs.ts';
import { prepareExecutionAdmission } from '../execution/prepareExecutionAdmission.ts';
import { jsonBodyProblem, messageOf } from '../../http/helpers';
import { WorkflowStoreError } from '../workspace/WorkspaceStore';
import { executionGraphSchema } from '../workspace/snapshotSchema.ts';
import type { WorkspaceStore } from '../workspace/WorkspaceStore';
import type { ExecutionManager } from '../execution/ExecutionManager';
import {
  resolveExecutionSubgraph,
  toExecutionMode,
  normalizeNodeIds,
  subgraphContainsMediaGenerate,
  type ExecutionMode,
} from '../execution/subgraph';
import { notFound, type RouteTry, type WorkflowDispatchRequest } from './dispatch';
import type { CapabilityCatalog } from '../../shared/api';

function isRunSnapshotProof(value: unknown): value is RunSnapshotProof {
  if (!value || typeof value !== 'object') return false;
  const { fingerprint, contractFingerprint } = value as Partial<RunSnapshotProof>;
  return [fingerprint, contractFingerprint].every(hash => typeof hash === 'string' && /^[a-f0-9]{16,128}$/.test(hash));
}

const STATUS_BY_CODE: Record<string, number> = {
  'invalid-json': 400,
  'invalid-id': 400,
  'invalid-max-parallel': 400,
  'invalid-snapshot': 400,
  'name-required': 400,
  'name-too-long': 400,
  'body-too-large': 413,
  'version_conflict': 409,
  'workspace-not-found': 404,
  'not-found': 404,
  'not-local': 403,
  'path-denied': 400,
  'project-required': 400,
  'internal': 500,
};

export function createExecutionRoutes(opts: {
  store: WorkspaceStore;
  mediaDir?: string;
  resolveProjectFile?: ResolveExecutionProjectFile;
  executionManager: ExecutionManager;
  resolveAssetsRoot?: (workspaceId: string) => { path: string } | null;
  getCatalog?: () => Promise<CapabilityCatalog | null>;
}): { tryHandle: RouteTry } {
  const { store, executionManager, resolveAssetsRoot, getCatalog } = opts;
  const executionsRouteRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/executions$`);
  const executionItemRouteRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/executions/([^/]+)$`);
  const executionActionRouteRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/executions/([^/]+)/(pause|resume|cancel)$`);
  const executionEventsRouteRe = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/executions/([^/]+)/events$`);

  const tryHandle: RouteTry = async (method, path, req: WorkflowDispatchRequest) => {
    const eventsMatch = executionEventsRouteRe.exec(path);
    if (eventsMatch && method === 'GET') {
      const executionId = eventsMatch[2] ?? '';
      const stream = await executionManager.openEventStream(executionId);
      if (!stream) {
        return { status: 404, body: { error: 'execution-not-found', message: `execution ${executionId} not found` } };
      }
      return { status: 200, sse: stream };
    }

    const actionMatch = executionActionRouteRe.exec(path);
    if (actionMatch) {
      if (method !== 'POST') return notFound();
      const executionId = actionMatch[2] ?? '';
      const action = actionMatch[3] ?? 'pause';
      const result =
        action === 'pause'
          ? await executionManager.pauseExecution(executionId)
          : action === 'resume'
            ? await executionManager.resumeExecution(executionId)
            : await executionManager.cancelExecution(executionId);
      if (!result.ok) {
        return { status: 409, body: { error: 'invalid-execution-state', message: result.message ?? '无法执行该操作' } };
      }
      return { status: 200, body: { ok: true } };
    }

    const executionMatch = executionItemRouteRe.exec(path);
    if (executionMatch) {
      const executionId = executionMatch[2] ?? '';
      if (method === 'GET') {
        const snapshot = executionManager.getSnapshot(executionId);
        if (!snapshot) {
          return { status: 404, body: { error: 'execution-not-found', message: `execution ${executionId} not found` } };
        }
        return { status: 200, body: { execution: snapshot } };
      }
      return notFound();
    }

    const executionsMatch = executionsRouteRe.exec(path);
    if (executionsMatch) {
      const workspaceId = executionsMatch[1] ?? '';
      if (method === 'GET') {
        const parsedUrl = new URL(req.url || path, 'http://localhost');
        const rawNodeIds = parsedUrl.searchParams.get('nodeIds');
        const nodeIds: string[] = [];
        if (rawNodeIds) {
          const seen = new Set<string>();
          for (const part of rawNodeIds.split(',')) {
            const trimmed = part.trim();
            if (!trimmed || seen.has(trimmed)) continue;
            seen.add(trimmed);
            nodeIds.push(trimmed);
            if (nodeIds.length >= 64) break;
          }
        }
        const executions = executionManager.listExecutions(workspaceId);
        if (nodeIds.length > 0 && typeof executionManager.resolveLatestNodeOutcomes === 'function') {
          return {
            status: 200,
            body: {
              executions,
              nodeOutcomes: executionManager.resolveLatestNodeOutcomes(workspaceId, nodeIds),
            },
          };
        }
        return { status: 200, body: { executions } };
      }
      if (method === 'POST') {
        const problem = jsonBodyProblem(req.body);
        if (problem) return problem;
        const body = req.body as { mode?: unknown; nodeIds?: unknown; expectedVersion?: unknown; groupId?: unknown; graphHash?: unknown;
          graph?: unknown; expectedInput?: unknown; maxParallel?: unknown; max_parallel?: unknown };
        if (body.expectedVersion !== undefined && (!Number.isSafeInteger(body.expectedVersion) || (body.expectedVersion as number) < 0)) {
          return { status: 400, body: { error: 'invalid-version', message: 'expectedVersion 必须是非负整数' } };
        }
        if (body.maxParallel !== undefined && body.max_parallel !== undefined && body.maxParallel !== body.max_parallel) {
          return { status: 400, body: { error: 'invalid-max-parallel', message: 'maxParallel 与 max_parallel 参数冲突' } };
        }
        const rawMaxParallel = body.maxParallel !== undefined ? body.maxParallel : body.max_parallel;
        if (rawMaxParallel !== undefined && !isValidMaxParallel(rawMaxParallel)) {
          return { status: 400, body: { error: 'invalid-max-parallel', message: 'maxParallel 必须是 1 到 16 之间的整数' } };
        }
        const requestedMaxParallel = rawMaxParallel;
        const parsedGraph = body.graph === undefined ? null : executionGraphSchema.safeParse(body.graph);
        if (parsedGraph && !parsedGraph.success) {
          return { status: 400, body: { error: 'invalid-graph', message: 'graph snapshot 不合法' } };
        }
        let mode: ExecutionMode;
        try {
          mode = toExecutionMode(body.mode);
        } catch (error) {
          return { status: 400, body: { error: 'invalid-mode', message: messageOf(error) } };
        }
        const requestedNodeIds = normalizeNodeIds(body.nodeIds);
        const expectedInput = isRunSnapshotProof(body.expectedInput) ? body.expectedInput : undefined;
        if (body.expectedInput !== undefined && (!expectedInput || mode !== 'single' || requestedNodeIds.length !== 1)) {
          return { status: 400, body: { error: 'invalid-input-snapshot', message: 'expectedInput 必须对应一个单节点执行' } };
        }
        const groupId = typeof body.groupId === 'string' && body.groupId.trim() ? body.groupId.trim() : undefined;
        const graphHash = typeof body.graphHash === 'string' && body.graphHash.trim() ? body.graphHash.trim() : undefined;
        let snapshot: ReturnType<WorkspaceStore['get']>;
        try {
          snapshot = store.get(workspaceId);
          if (body.expectedVersion !== undefined && body.expectedVersion !== snapshot.version) {
            return { status: 409, body: { error: 'version_conflict', message: '输入已更新，请确认当前内容后重新生成' } };
          }
          // A single-node submit may carry the graph captured at click time. It
          // must not wait for saveNow; execute the request snapshot while the
          // regular autosave continues in the background.
          if (parsedGraph?.success) {
            snapshot = {
              ...snapshot,
              nodes: parsedGraph.data.nodes as typeof snapshot.nodes,
              edges: parsedGraph.data.edges as typeof snapshot.edges,
            };
          }
        } catch (error) {
          if (error instanceof WorkflowStoreError) {
            return {
              status: STATUS_BY_CODE[error.code] ?? 400,
              body: { error: error.code, message: error.message },
            };
          }
          throw error;
        }
        try {
          const rawSubgraph = resolveExecutionSubgraph({
            nodes: snapshot.nodes, edges: snapshot.edges, executionMode: mode, nodeIds: requestedNodeIds,
          });
          const { subgraph, readiness, sourceGraph, recovery } = await prepareExecutionAdmission(
            workspaceId, snapshot, rawSubgraph, mode, executionManager, getCatalog, opts.resolveProjectFile, expectedInput,
          );
          if (readiness) {
            return {
              status: 400,
              body: {
                error: 'configuration_error',
                reasonCode: readiness.reasonCode,
                nodeId: readiness.nodeId,
                message: readiness.message,
                ...(readiness.errorDetail ? { errorDetail: readiness.errorDetail } : {}),
              },
            };
          }

          if (
            subgraphContainsMediaGenerate(subgraph.nodes as Array<{ type?: string; data?: Record<string, unknown> }>)
            && !store.resolveProjectRoot(workspaceId)
            && !resolveAssetsRoot?.(workspaceId)
          ) {
            throw new WorkflowStoreError(
              'project-required',
              `workspace ${workspaceId} is not bound to a local project`,
            );
          }

          // Async catalog/project preparation must not hide a concurrent graph edit.
          // A client-supplied graph is the optimistic snapshot for this request;
          // the background save may advance the workspace version independently.
          if (!parsedGraph?.success && store.get(workspaceId).version !== snapshot.version) {
            return { status: 409, body: { error: 'version_conflict', message: '输入已更新，请确认当前内容后重新生成' } };
          }
          const initialOutputs = buildInitialOutputs(sourceGraph, subgraph.nodeIdSet, { mediaDir: opts.mediaDir ?? '', resolveProjectFile: opts.resolveProjectFile });

          const effectiveMaxParallel = requestedMaxParallel ?? snapshot.settings.maxParallel;
          const entry = executionManager.createExecution({
            workspaceId: snapshot.id,
            nodes: subgraph.nodes as unknown as Array<{ id: string; type: string; data?: Record<string, unknown> }>,
            edges: subgraph.edges as unknown as Array<{ source: string; target: string }>,
            ...(groupId || graphHash
              ? { request: { mode, nodeIds: normalizeNodeIds(body.nodeIds), ...(groupId ? { groupId } : {}), ...(graphHash ? { graphHash } : {}) } }
              : {}),
            maxParallel: effectiveMaxParallel,
            initialOutputs,
            ...recovery,
          });
          return {
            status: 200,
            body: {
              execution: {
                id: entry.context.id,
                workspaceId: entry.context.workflowId,
                status: entry.context.status,
                totalNodes: subgraph.nodes.length,
                maxParallel: effectiveMaxParallel,
                createdAt: entry.createdAt,
              },
            },
          };
        } catch (error) {
          if (error instanceof WorkflowStoreError) {
            return {
              status: STATUS_BY_CODE[error.code] ?? 400,
              body: { error: error.code, message: error.message },
            };
          }
          return { status: 400, body: { error: 'invalid-subgraph', message: messageOf(error) } };
        }
      }
      return notFound();
    }

    return null;
  };

  return { tryHandle };
}
