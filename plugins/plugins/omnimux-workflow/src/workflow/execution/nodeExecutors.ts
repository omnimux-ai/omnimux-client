/**
 * Node executor bridge: connects the M1 executor registry to the M3
 * ExecutionScheduler.
 *
 * The scheduler calls a plain `(node, context) => Promise<output>` function;
 * this module builds that function per execution:
 *  - resolves upstream outputs from the graph edges + context output cache,
 *  - looks the executor up in the registry (extension point ②) — unknown
 *    node types fail fast with a clear error,
 *  - threads cooperative cancellation (one AbortController per execution),
 *  - rewrites artifact paths into project-file URLs when bound.
 */

import { assertProjectWriteSafe } from '../../projects/paths.ts';
import { isAbsolute, relative, resolve } from 'node:path';
import type { ExecutionContext } from './ExecutionContext.ts';
import type {
  ExecutableEdge,
  ExecutableNode,
  NodeExecutorFn,
} from './ExecutionScheduler.ts';
import {
  getExecutor,
  type ExecutionContext as ExecutorContext,
  type NodeOutput,
} from '../executors/registry.ts';
import { createWorkflowLogger } from './logger.ts';
import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { resolveNodeKind } from '../../shared/graph/materialNode.ts';
import { materialTools } from '../../shared/specs/nodes/materialNodeSpec.ts';
import { openWorkflowSubmission } from '../seam/submitGuard.ts';
import {
  buildExecutionReadinessErrorDetail,
  findExecutionReadinessFailure,
} from '../../shared/validation/executionReadiness.ts';
import { narrowCatalogByRouting, resolveEffectiveImageGroup, resolveEffectiveVideoGroup } from '../../shared/validation/lineConstraints.ts';
import { readExplicitTargetSlot } from '../../shared/validation/compatKernel.ts';
import { deriveImageGenerationLayout, deriveSlotLayout, type SlotBindings, type SlotConflict } from '../../shared/graph/feedSlot/index.ts';
import { effectiveInputDisplay } from '../../shared/graph/feedSlot/effectiveInputDisplay.ts';
import { readPreparedExecutionInputs, type RunSnapshot } from '../../shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import type { CapabilityCatalog } from '../../shared/api.ts';

const LOG_TAG = 'nodeExecutors';

const logger = createWorkflowLogger(LOG_TAG);

export function resolveExecutorKey(node: { type: string; data?: Record<string, unknown> }): string {
  if (node.type !== 'material') return node.type;
  const outputCapabilityId = typeof node.data?.outputCapabilityId === 'string'
    ? node.data.outputCapabilityId.trim()
    : '';
  const capability = outputCapabilityId ? materialTools[outputCapabilityId] : undefined;
  if (capability?.executorKey) return capability.executorKey;
  try {
    const kind = resolveNodeKind(node.data ?? {});
    return kind === 'import' ? 'material:import' : 'material:generate';
  } catch (err) {
    logger.warn('failed to resolve material node kind, falling back to generate', {
      nodeId: (node as { id?: string }).id,
      error: err instanceof Error ? err.message : String(err),
    });
    return 'material:generate';
  }
}

export interface DispatchingExecutorOptions {
  gateway: import('../seam/gateway').GenerationGateway;
  /** Plugin media root (absolute) — tmp artifacts land under <root>/executions/<id>/. */
  mediaRoot: string;
  executionId: string;
  workspaceId?: string;
  edges: ExecutableEdge[];
  runSnapshots?: ReadonlyMap<string, RunSnapshot>;
  /** AbortController shared by the execution (cancel aborts in-flight nodes). */
  abortController: AbortController;
  persistGenerated?: ExecutorContext['persistGenerated'];
}

export interface DispatchingNodeExecutor {
  /** Scheduler-facing executor function. */
  executor: NodeExecutorFn;
  /** Per-execution media dir (absolute), also used by the URL rewriter. */
  mediaDir: string;
}

export function createDispatchingNodeExecutor(
  opts: DispatchingExecutorOptions,
): DispatchingNodeExecutor {
  const mediaDir = resolve(opts.mediaRoot, 'executions', opts.executionId);

  /** Absolute artifact path -> /omnimux-workflow/media/executions/<id>/<file>. */
  const toPublicUrl = (absolutePath: string): string => {
    if (!isAbsolute(absolutePath)) return absolutePath;
    const rel = relative(opts.mediaRoot, resolve(absolutePath));
    const normalized = rel.split('\\').join('/');
    if (normalized.startsWith('..')) {
      // Path outside the media root: refuse to expose.
      logger.warn('artifact path escapes media root', { executionId: opts.executionId, absolutePath });
      return absolutePath;
    }
    return `${WORKFLOW_ROUTE_PREFIX}/media/${normalized}`;
  };

  const executor: NodeExecutorFn = async (node, context) => {
    const executorKey = resolveExecutorKey(node);
    const registryExecutor = getExecutor(executorKey);
    if (!registryExecutor) {
      throw new Error(`节点类型 ${node.type} 没有注册执行器（registry key: ${executorKey}）`);
    }

    const prepared = readPreparedExecutionInputs(node.data);
    const collecting = executorKey === 'material:generate' && Boolean(context.readNodeUpstreamTask?.(node.id));
    const runSnapshot = collecting ? undefined : opts.runSnapshots?.get(node.id) ?? prepared?.snapshot;
    if (runSnapshot?.blockingInput) {
      throw Object.assign(new Error(runSnapshot.blockingInput.message), { code: runSnapshot.blockingInput.reasonCode });
    }
    node = structuredClone(node);
    const inputEdgeIds = runSnapshot && new Set([...runSnapshot.assigned, ...runSnapshot.deferred].map(input => input.edgeId));
    const edges = structuredClone(inputEdgeIds ? opts.edges.filter(edge => edge.id && inputEdgeIds.has(edge.id)) : opts.edges);
    const upstreamOutputs = collecting ? new Map<string, NodeOutput>() : structuredClone(resolveUpstreamOutputs(node, edges, context));
    const submission = executorKey === 'material:generate' && !collecting ? await openWorkflowSubmission(opts.gateway) : undefined;
    const catalog = submission?.catalog;
    const upstreamBindings = collecting ? [] : resolveUpstreamBindings(node, edges, { getNodeOutput: (id) => upstreamOutputs.get(id) }, catalog, runSnapshot);

    if (executorKey === 'material:generate' && !collecting && !runSnapshot) {
      const resolvedInputs = new Map([...upstreamOutputs].map(([id, output]) => {
        const media = (output.mediaAssets ?? []).map((asset) => ({
          nodeId: id, materialType: asset.type,
          // A document with an explicit read/parse error is unusable, not "ready".
          availability: (asset.type === 'document' && output.documentError ? 'unavailable' : 'ready') as 'ready' | 'unavailable',
          ...(asset.type === 'document' && output.documentError ? { availabilityMessage: output.documentError } : {}),
          outputId: asset.assetId ?? asset.relativePath ?? asset.path ?? asset.url,
          url: asset.url || asset.relativePath || asset.path, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes, durationSec: asset.durationSec,
          // Document slots are prompt/parameter sources: keep the parsed text and
          // raw JSON text on the same snapshot so readiness sees what execution will read.
          ...(asset.type === 'document' ? {
            textContent: output.text,
            ...(output.documentText !== undefined ? { documentText: output.documentText } : {}),
          } : {}),
        }));
        const declaredType = edges.find((edge) => edge.target === node.id && edge.source === id)?.data?.feedType;
        // A pending media output is not a text source just because it has no asset yet.
        return [id, media.length ? media : [{
          nodeId: id, materialType: typeof declaredType === 'string' ? declaredType : 'text',
          textContent: output.text,
          ...(output.documentText !== undefined ? { documentText: output.documentText } : {}),
          ...(output.documentError ? { availabilityMessage: output.documentError } : {}),
          availability: (output.text?.trim() || output.documentText !== undefined) && !output.documentError ? 'ready' as const : 'waiting' as const,
        }]];
      }));
      const failure = findExecutionReadinessFailure([node], catalog, {
        nodes: [], edges, workspaceId: opts.workspaceId, resolvedInputs,
      });
      if (failure) {
        const errorDetail = buildExecutionReadinessErrorDetail(failure, [node], catalog, {
          nodes: [], edges, workspaceId: opts.workspaceId, resolvedInputs,
        });
        throw errorDetail
          ? Object.assign(new Error(failure.message), { details: errorDetail })
          : new Error(failure.message);
      }
    }

    const signal = opts.abortController.signal;
    signal.throwIfAborted();
    assertProjectWriteSafe(mediaDir, opts.mediaRoot);
    const persistGenerated = opts.persistGenerated;
    const ctx: ExecutorContext = {
      catalog,
      submission,
      runSnapshot,
      gateway: opts.gateway,
      upstreamOutputs,
      upstreamBindings,
      signal,
      mediaDir,
      mediaRoot: opts.mediaRoot,
      workspaceId: opts.workspaceId,
      toPublicUrl,
      persistGenerated: persistGenerated && ((input) => {
        signal.throwIfAborted();
        return persistGenerated({ ...input, signal });
      }),
      // #1382: the executor reports the upstream task it just created and reads
      // back any reference a recovered node was re-pended with. Both are thin
      // closures over the execution context, which owns the persisted state.
      //
      // Guarded on purpose: a context double (tests, embedding code) need not
      // implement a bookkeeping channel that only affects post-restart behavior.
      // Losing it means "resubmit after a restart", never a failed generation.
      recordUpstreamTask: (ref) => context.setNodeUpstreamTask?.(node.id, ref),
      readUpstreamTask: () => context.readNodeUpstreamTask?.(node.id),
      clearUpstreamTask: (outcome) => {
        if (outcome !== 'completed' && !signal.aborted) context.clearNodeUpstreamTask?.(node.id);
      },
      reportProgress: (progress, message) => {
        if (!signal.aborted) context.reportProgress(node.id, progress, message ?? '');
      },
    };

    const output = await registryExecutor.execute(
      { id: node.id, type: node.type, data: node.data ?? {} },
      ctx,
    );
    signal.throwIfAborted();

    // Cache media assets on the context (Gxgen behavior: asset bookkeeping).
    for (const asset of output.mediaAssets ?? []) {
      context.addMediaAsset(node.id, { ...asset });
    }
    return output as unknown;
  };

  return { executor, mediaDir };
}

export function resolveUpstreamBindings(
  node: ExecutableNode,
  edges: ExecutableEdge[],
  context: Pick<ExecutionContext, 'getNodeOutput'>,
  catalog?: CapabilityCatalog,
  snapshot = readPreparedExecutionInputs(node.data)?.snapshot,
): NonNullable<ExecutorContext['upstreamBindings']> {
  if (snapshot) {
    return [...snapshot.assigned, ...snapshot.deferred].flatMap(({ edgeId, sourceNodeId, ordinal, role, targetSlot }) => {
      if (!edges.some(edge => edge.target === node.id && edge.id === edgeId && edge.source === sourceNodeId)) return [];
      return [{ edgeId, sourceNodeId, ordinal, role, targetSlot, output: normalizeOutput(context.getNodeOutput(sourceNodeId)) }];
    });
  }
  const bindings: NonNullable<ExecutorContext['upstreamBindings']> = [];
  const saved = node.data?.slotBindings as SlotBindings | undefined;
  if (saved !== undefined && catalog) {
    const params = (node.data?.params ?? {}) as Record<string, unknown>;
    const kind = (node.data?.materialType ?? 'text') as keyof NonNullable<CapabilityCatalog['defaults']>;
    const modelId = (params.model ?? catalog.defaults?.[kind]) as string | undefined;
    const effectiveCatalog = (kind === 'video' && resolveEffectiveVideoGroup(catalog, modelId, params.routing))
      || (kind === 'image' && resolveEffectiveImageGroup(catalog, modelId, params.routing))
      ? narrowCatalogByRouting(catalog, modelId, params.routing, params)
      : catalog;
    const layout = kind === 'image'
      ? (deriveImageGenerationLayout(effectiveCatalog, modelId, params.operation as string | undefined)
        ?? deriveSlotLayout(effectiveCatalog, modelId, params.operation as string | undefined))
      : deriveSlotLayout(effectiveCatalog, modelId, params.operation as string | undefined);
    const incoming = edges.filter((edge) => edge.target === node.id);
    const standby = new Set((node.data?.slotStandbyEdgeIds ?? []) as string[]);
    if (node.data?.inputBindingVersion === 1) {
      const feed = incoming.map((edge, ordinal) => {
        const rawOutput = context.getNodeOutput(edge.source);
        const output = normalizeOutput(rawOutput);
        const asset = output.mediaAssets?.[0];
        const slot = layout.slots.find((item) => saved[item.slot]?.some((occupant) => occupant.edgeId === edge.id
          && occupant.sourceNodeId === edge.source));
        const type = asset?.type ?? (output.text !== undefined ? 'text' : undefined)
          ?? String(edge.data?.feedType ?? slot?.type ?? 'text');
        return { edgeId: edge.id ?? `feed-${edge.source}-${ordinal}`, sourceNodeId: edge.source, ordinal, type,
          outputId: asset?.assetId ?? asset?.relativePath ?? asset?.path ?? asset?.url ?? output.assetId,
          ...(type === 'text' || type === 'document' ? { textContent: output.text } : {}),
          ...(type === 'document' && output.documentText !== undefined ? { documentText: output.documentText } : {}),
          url: asset?.url, pathOrUrl: asset?.relativePath || asset?.path, mimeType: asset?.mimeType,
          sizeBytes: asset?.sizeBytes, durationSec: asset?.durationSec,
          availability: rawOutput === undefined ? 'unavailable' as const
            : asset || ((type === 'text' || type === 'document') && output.text?.trim()) ? 'ready' as const : 'waiting' as const };
      });
      const loaded = effectiveInputDisplay(layout, feed, saved, (node.data?.slotConflicts ?? []) as SlotConflict[], [],
        (node.data?.slotStandbyEdgeIds ?? []) as string[], 1);
      for (const { slot, occupant, state, asset } of loaded.records) {
        if (state !== 'ready' && state !== 'pending') continue;
        const edge = incoming.find((item) => item.id === occupant.edgeId && item.source === occupant.sourceNodeId);
        if (!edge) continue;
        bindings.push({ edgeId: edge.id, sourceNodeId: edge.source, ordinal: asset?.ordinal, role: slot.role, targetSlot: slot.slot,
          output: structuredClone(normalizeOutput(context.getNodeOutput(edge.source))) });
      }
      // Unbound connected edges still flow: the free-text contract consumes ready
      // upstream text that occupies no slot (effectiveFingerprint parity). A
      // standby edge is the user's explicit exclusion and never flows.
      const bound = new Set(bindings.map((item) => `${item.edgeId}:${item.sourceNodeId}`));
      for (const item of feed) {
        if (standby.has(item.edgeId) || bound.has(`${item.edgeId}:${item.sourceNodeId}`)) continue;
        bindings.push({ edgeId: item.edgeId, sourceNodeId: item.sourceNodeId, ordinal: item.ordinal,
          output: structuredClone(normalizeOutput(context.getNodeOutput(item.sourceNodeId))) });
      }
      return bindings;
    }
    for (const edge of incoming) {
      if (edge.id && standby.has(edge.id)) continue;
      const output = normalizeOutput(context.getNodeOutput(edge.source));
      const isMedia = output.mediaAssets?.length || ['image', 'video', 'audio'].includes(String(edge.data?.feedType))
        || Object.values(saved).flat().some((item) => item.edgeId === edge.id);
      if (!isMedia) bindings.push({ edgeId: edge.id, sourceNodeId: edge.source, output: structuredClone(output) });
    }
    const feed = incoming.map((edge, ordinal) => {
      const output = normalizeOutput(context.getNodeOutput(edge.source));
      const asset = output.mediaAssets?.[0];
      const slot = layout.slots.find((item) => saved[item.slot]?.some((occupant) => occupant.edgeId === edge.id));
      return { edgeId: edge.id ?? `feed-${edge.source}-${ordinal}`, sourceNodeId: edge.source, ordinal,
        type: asset?.type ?? String(edge.data?.feedType ?? slot?.type ?? 'text'),
        url: asset?.url, pathOrUrl: asset?.relativePath || asset?.path, mimeType: asset?.mimeType, sizeBytes: asset?.sizeBytes, durationSec: asset?.durationSec,
        availability: asset ? 'ready' as const : 'waiting' as const };
    });
    for (const { slot, occupant } of effectiveInputDisplay(layout, feed, saved, (node.data?.slotConflicts ?? []) as SlotConflict[], [],
      (node.data?.slotStandbyEdgeIds ?? []) as string[]).selected) {
      bindings.push({ edgeId: occupant.edgeId, sourceNodeId: occupant.sourceNodeId, role: slot.role,
        targetSlot: slot.slot, output: structuredClone(normalizeOutput(context.getNodeOutput(occupant.sourceNodeId))) });
    }
    return bindings;
  }
  for (const edge of edges) {
    if (edge.target !== node.id) continue;
    const rawOutput = context.getNodeOutput(edge.source);
    if (rawOutput === undefined) continue;
    const edgeData = edge.data && typeof edge.data === 'object' ? edge.data : {};
    const slotBinding = edgeData.slotBinding && typeof edgeData.slotBinding === 'object'
      ? edgeData.slotBinding as { role?: unknown }
      : undefined;
    const role = typeof edgeData.role === 'string' && edgeData.role.trim()
      ? edgeData.role.trim()
      : typeof slotBinding?.role === 'string' && slotBinding.role.trim()
        ? slotBinding.role.trim()
        : undefined;
    const targetSlot = readExplicitTargetSlot(edgeData, edge.targetHandle);
    bindings.push({
      ...(edge.id ? { edgeId: edge.id } : {}),
      sourceNodeId: edge.source,
      ...(edge.sourceHandle !== undefined ? { sourceHandle: edge.sourceHandle } : {}),
      ...(edge.targetHandle !== undefined ? { targetHandle: edge.targetHandle } : {}),
      ...(role ? { role } : {}),
      ...(targetSlot ? { targetSlot } : {}),
      output: normalizeOutput(rawOutput),
    });
  }
  return bindings;
}

function resolveUpstreamOutputs(
  node: ExecutableNode,
  edges: ExecutableEdge[],
  context: ExecutionContext,
): Map<string, NodeOutput> {
  const upstream = new Map<string, NodeOutput>();
  for (const edge of edges) {
    if (edge.target !== node.id) continue;
    const output = context.getNodeOutput(edge.source);
    if (output === undefined) continue;
    upstream.set(edge.source, normalizeOutput(output));
  }
  return upstream;
}

function normalizeOutput(output: unknown): NodeOutput {
  if (output && typeof output === 'object' && ('text' in output || 'mediaAssets' in output)) {
    return output as NodeOutput;
  }
  return typeof output === 'string' ? { text: output } : {};
}
