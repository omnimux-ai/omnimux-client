/**
 * Structural write / control agent tools.
 * Mutations use the same graph validation as the canvas.
 */

import { resolveTableAbsPath, TablePathError } from '../storage/tablePath.ts';
import { mutateWorkspaceGraph, type GraphMutationError } from '../graph/GraphMutator.ts';
import {
  defaultNonOverlappingPosition,
  estimateNodeSize,
  planNonOverlappingPositions,
} from '../graph/agentLayout.ts';
import { createMaterialNode } from '../../shared/graph/nodeFactory.ts';
import { isValidMaxParallel } from '../../shared/canvasTypes.ts';
import { resolveNodeKind, type MaterialType, type MaterialTool } from '../../shared/graph/materialNode.ts';
import { listActiveVideoLineageOrigins } from '../../shared/videoTools/lineageOrigins.ts';
import type { CanvasInputMutation } from '../../shared/graph/canvasInputMutationGateway.ts';
import type { CapabilityCatalog } from '../../shared/api.ts';
import {
  effectiveVideoAssetFields,
  effectiveVideoOperations,
  resolveEffectiveVideoGroup,
  resolveEffectiveVideoOperation,
  transitionEffectiveVideoParams,
} from '../../shared/validation/lineConstraints.ts';
import { managedVideoLinePricingFingerprint } from '../../shared/validation/managedVideoExecution.ts';
import { mutationContext } from './agentMutationContext.ts';
import { resolveMediaSource } from './mediaSourceResolver.ts';
import { normalizeNodeIds } from '../execution/subgraph.ts';
import { TableStorageService } from '../storage/TableStorageService.ts';
import { isValidSessionBindingId } from '../../projects/SessionPageStore.ts';
import {
  type AgentToolSpec,
  type WorkflowAgentDeps,
  objectParams,
  jsonOut,
  MATERIAL_TYPE_ENUM,
  errorBody,
  readString,
  workspaceSummary,
  resolveTool,
  readPosition,
  defaultNodePosition,
  withWorkspace,
  resolveTargetWorkspaceId,
  WORKSPACE_ID_PARAM_DESC,
  bindCanvasWorkspaceProject,
  extractSessionContext,
} from './agentToolShared.ts';
import type { SerializedCanvasEdge, SerializedCanvasNode } from '../../shared/canvasTypes.ts';
import { normalizeCanvasEdge } from '../../shared/graph/canvasConnectionUtils.ts';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function rejectVideoSelection(reasonCode: string, message: string) {
  return { ...errorBody('mutation-rejected', message), reasonCode };
}

/** Apply explicit Agent choices using the same line and mode transition as the canvas. */
function prepareManagedVideoUpdate(
  catalog: CapabilityCatalog | null | undefined,
  previous: Record<string, unknown>,
  params: Record<string, unknown>,
): { params: Record<string, unknown> } | ReturnType<typeof rejectVideoSelection> | undefined {
  const model = Object.hasOwn(params, 'model') ? params.model : previous.model;
  const managedModel = resolveEffectiveVideoGroup(catalog, model, undefined)?.model;
  const previousModel = resolveEffectiveVideoGroup(catalog, previous.model, undefined)?.model;
  const sameModel = model === previous.model || (managedModel && managedModel.id === previousModel?.id);
  const explicitRoute = Object.hasOwn(params, 'routing');
  const routing = asRecord(explicitRoute ? params.routing : sameModel ? previous.routing : undefined);
  const noRoute = () => rejectVideoSelection('route_plan_required', 'Choose one available group from workflow_snapshot.');
  if (!managedModel && typeof routing?.videoLineQuote !== 'string') return;
  if (!catalog || !routing) return noRoute();
  const { channelGroupId, allowedGroups, sourceType, videoLineQuote } = routing;
  if ((channelGroupId !== undefined && (typeof channelGroupId !== 'string' || !channelGroupId.trim()))
    || (allowedGroups !== undefined && (!Array.isArray(allowedGroups)
      || allowedGroups.some(id => typeof id !== 'string' || !id.trim())))
    || (sourceType !== undefined && sourceType !== 'official' && sourceType !== 'byok')) return noRoute();
  const groupIds = [channelGroupId, ...(Array.isArray(allowedGroups) ? allowedGroups : [])]
    .filter((id): id is string => typeof id === 'string');
  const byok = groupIds.length > 0 && groupIds.every(id => id.trim().startsWith('byok-'));
  if ((sourceType === 'byok' && !byok) || (sourceType === 'official' && byok)) return noRoute();
  if (byok) return; // BYOK keeps its existing provider-specific editing path.

  const selection = resolveEffectiveVideoGroup(catalog, model, routing);
  if (!selection?.group) return noRoute();
  const previousGroup = resolveEffectiveVideoGroup(catalog, previous.model, previous.routing)?.group;
  const quote = managedVideoLinePricingFingerprint(selection.group);
  const reviewedQuote = videoLineQuote === undefined && sameModel && previousGroup?.id === selection.group.id
    ? asRecord(previous.routing)?.videoLineQuote : videoLineQuote;
  if (reviewedQuote !== undefined && quote !== reviewedQuote) {
    return rejectVideoSelection('line_capability_changed', 'Refresh workflow_snapshot and confirm the updated group price.');
  }
  const nextRouting = explicitRoute
    ? { ...routing, channelGroupId: selection.group.id, allowedGroups: [selection.group.id], sourceType: 'official', videoLineQuote: quote }
    : routing;
  const variants = effectiveVideoOperations(selection.group);
  const invalidParams = () => rejectVideoSelection('parameter_unsupported', 'Choose a published operation and parameters from one complete group variant.');
  const { operation, model: _model, routing: _routing, ...overrides } = params;
  const operationId = operation === undefined ? undefined
    : variants.find(variant => variant.id === operation || (typeof operation === 'string' && variant.aliases?.includes(operation)))?.id;
  if (operation !== undefined && !operationId) return invalidParams();
  const previousParams = sameModel && previousGroup ? { ...previous, model: selection.model.id } : {};
  const next = transitionEffectiveVideoParams(catalog, selection, previousParams, nextRouting, { operationId });
  if (!next) return invalidParams();
  const fields = Object.keys(overrides);
  if (fields.length === 0) return { params: next };
  const candidates = variants.filter(variant => {
    const assets = effectiveVideoAssetFields(variant);
    return fields.every(key => assets.some(asset => asset === key)
      ? typeof overrides[key] === 'string'
      : Object.hasOwn(variant.parameters ?? {}, key)
        && overrides[key] !== undefined && overrides[key] !== null && overrides[key] !== '');
  });
  const compatibleGroup = { ...selection.group, effectiveOperations: candidates };
  const variant = resolveEffectiveVideoOperation(compatibleGroup, next.operation, { ...next, ...overrides })
    ?? resolveEffectiveVideoOperation(compatibleGroup, next.operation, overrides);
  if (!variant) return invalidParams();
  const withDefaults = transitionEffectiveVideoParams(
    catalog, { ...selection, group: { ...selection.group, effectiveOperations: [variant] } },
    previousParams, nextRouting, { operationId: variant.id },
  );
  return withDefaults ? { params: { ...withDefaults, ...overrides } } : invalidParams();
}

const MEDIA_SOURCE_SCHEMA = {
  description: 'Media import source: local path string or { path?, url?, assetId?, fileId? }',
  oneOf: [
    { type: 'string' },
    {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute local media file path' },
        url: { type: 'string', description: 'Public http(s) or workspace file URL' },
        assetId: { type: 'string', description: 'Project or library asset id' },
        fileId: { type: 'string', description: 'Specific file id inside a library asset' },
      },
      additionalProperties: false,
    },
  ],
};

const MEDIA_IMPORT_TYPES = new Set<MaterialType>(['image', 'video', 'audio']);

const MEDIA_REPLACE_FIELDS = ['set_media', 'relink'] as const;
const MEDIA_CONFLICT_FIELDS = ['swap_reference_images', 'prompt', 'content', 'tool', 'params', 'origin'] as const;

function resolveValidatedLineageOrigin(
  rawOrigin: unknown,
  materialType: MaterialType | undefined,
  nodeKind: 'generate' | 'import',
  mode: 'add' | 'update' = 'add',
): { origin: string } | { error: string; message: string } {
  if (!materialType) {
    return errorBody('invalid-args', 'origin requires a material node with material_type');
  }
  const allowedForType = materialType === 'document'
    ? []
    : listActiveVideoLineageOrigins(materialType);
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) {
    return errorBody(
      'invalid-args',
      `origin must be a non-empty string (${allowedForType.length > 0 ? `allowed for ${materialType}: ${allowedForType.join(', ')}` : `no active video lineage origins for ${materialType}`})`,
    );
  }
  const origin = rawOrigin.trim();
  if (!allowedForType.includes(origin as (typeof allowedForType)[number])) {
    return errorBody(
      'invalid-args',
      `origin "${origin}" is not an active video lineage origin for material_type="${materialType}" (allowed: ${allowedForType.length > 0 ? allowedForType.join(', ') : 'none'})`,
    );
  }
  if (nodeKind !== 'import') {
    const remediation = mode === 'update'
      ? 'create an import node via workflow_node_add, or run patch.set_media before patch.origin'
      : 'use tool="import" or source for media nodes, or non-empty content for text nodes';
    return errorBody('invalid-args', `origin "${origin}" requires an import node (${remediation})`);
  }
  return { origin };
}

const CLEARED_MEDIA_NODE_DATA: Record<string, unknown> = {
  mediaUrl: undefined,
  realPath: undefined,
  relativePath: undefined,
  relPath: undefined,
  sha256: undefined,
  assetId: undefined,
  fileId: undefined,
  filePath: undefined,
  previewUrl: undefined,
  url: undefined,
  path: undefined,
  real_path: undefined,
  fileName: undefined,
  thumbnailUrl: undefined,
  outputThumbnailUrl: undefined,
  coverUrl: undefined,
  mimeType: undefined,
  sizeBytes: undefined,
  fileSize: undefined,
  durationSec: undefined,
  duration: undefined,
  outputDurationMs: undefined,
  durationMs: undefined,
  mediaAssets: undefined,
  originalName: undefined,
  content: undefined,
  prompt: undefined,
  params: {},
  autoOperationId: undefined,
  generatedContent: undefined,
  documentText: undefined,
  documentError: undefined,
  simulated: undefined,
  taskId: undefined,
  executionStatus: undefined,
  executionProgress: undefined,
  executionProgressMessage: undefined,
  executionPreviewUrl: undefined,
  executionError: undefined,
  executionErrorDetail: undefined,
  errorMessage: undefined,
  outputCapabilityId: undefined,
  capabilityInputs: undefined,
  managedVideoGeneration: undefined,
  inputBindingVersion: undefined,
  slotBindings: undefined,
  slotConflicts: undefined,
  slotStandbyEdgeIds: undefined,
  videoSlotDrafts: undefined,
  videoAssetFieldDrafts: undefined,
  parkedLipSyncInputs: undefined,
  compat: undefined,
  dimensions: undefined,
  aspectRatio: undefined,
  isMissing: false,
  fileMissing: undefined,
  fileCorrupted: undefined,
  isOffline: undefined,
  probeStatus: undefined,
  audioExtractActive: undefined,
  videoExtractActive: undefined,
  sttActive: undefined,
  videoDeconstructActive: undefined,
  videoStoryboardActive: undefined,
};

const CLEARED_MEDIA_PROVENANCE_DATA: Record<string, unknown> = {
  origin: undefined,
  sourceCompositionNodeId: undefined,
  sourceVideoNodeId: undefined,
  sourceVideoPath: undefined,
  mediaHandle: undefined,
  outputMediaHandle: undefined,
  outputRevision: undefined,
};

function parseValidPosition(
  raw: unknown,
  fieldName = 'patch.position',
): { position: { x: number; y: number } } | { error: string; message: string } | undefined {
  if (raw === undefined) return undefined;
  if (
    !raw || typeof raw !== 'object' || Array.isArray(raw)
    || typeof (raw as Record<string, unknown>).x !== 'number'
    || !Number.isFinite((raw as Record<string, unknown>).x)
    || typeof (raw as Record<string, unknown>).y !== 'number'
    || !Number.isFinite((raw as Record<string, unknown>).y)
  ) {
    return errorBody('invalid-args', `${fieldName} must be {x: number, y: number}`);
  }
  return { position: { x: (raw as { x: number }).x, y: (raw as { y: number }).y } };
}

function isNodeBusy(data: Record<string, unknown> | undefined): boolean {
  return data?.status === 'generating' || data?.executionStatus === 'pending' || data?.executionStatus === 'running';
}

function isRelinkEligible(data: Record<string, unknown> | undefined): boolean {
  if (!data) return false;
  const status = typeof data.status === 'string' ? data.status.toLowerCase() : '';
  const probeStatus = typeof data.probeStatus === 'string' ? data.probeStatus.toLowerCase() : '';
  return (
    resolveNodeKind(data) === 'import'
    || data.isMissing === true
    || data.fileMissing === true
    || data.fileCorrupted === true
    || data.isOffline === true
    || status === 'offline' || status === 'missing' || status === 'corrupted'
    || probeStatus === 'missing' || probeStatus === 'corrupted' || probeStatus === 'error'
    || Boolean(
      data.mediaUrl || data.realPath || data.relativePath || data.relPath || data.sha256 || data.assetId
      || data.url || data.path || data.filePath || data.real_path,
    )
    || (Array.isArray(data.mediaAssets) && data.mediaAssets.length > 0)
  );
}

/** Merge partial params onto the freshly read node params (null deletes a key). */
function mergePartialParams(
  existing: Record<string, unknown> | undefined,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(existing ?? {}) };
  for (const [key, value] of Object.entries(override)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (value === null) {
      delete merged[key];
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

const MAX_BATCH_NODES = 100;
const MAX_BATCH_EDGES = 200;
const MEDIA_RESOLVE_CONCURRENCY = 4;

async function resolveWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
  return results;
}

/** Validate and parse patch payload for workflow_node_update. */
function parseNodePatch(
  nodeId: string,
  node: { type?: string; data?: Record<string, unknown> },
  spec: Record<string, unknown>,
): { data: Record<string, unknown>; position?: { x: number; y: number } } | { error: string; message: string } {
  const posResult = parseValidPosition(spec.position);
  if (posResult && 'error' in posResult) return posResult;

  if (spec.params !== undefined) {
    if (!spec.params || typeof spec.params !== 'object' || Array.isArray(spec.params)) {
      return errorBody('invalid-args', 'patch.params must be an object');
    }
  }

  const materialType = (node.data as Record<string, unknown>)?.materialType as MaterialType | undefined;
  const isText = materialType === 'text';
  let selectedTool: MaterialTool | undefined;
  if (spec.tool !== undefined) {
    if (!materialType) return errorBody('invalid-args', `node ${nodeId} has no material_type; cannot set tool`);
    const toolResolved = resolveTool(materialType, spec.tool);
    if ('error' in toolResolved) return toolResolved;
    selectedTool = toolResolved.tool;
  }

  const data: Record<string, unknown> = {};
  if (spec.label !== undefined) {
    if (typeof spec.label !== 'string') return errorBody('invalid-args', 'patch.label must be a string');
    data.label = spec.label;
  }
  if (spec.params !== undefined) data.params = spec.params;
  if (selectedTool !== undefined) data.selectedTool = selectedTool;

  if (spec.content !== undefined) {
    if (typeof spec.content !== 'string') {
      return errorBody('invalid-args', 'patch.content must be a string');
    }
    if (!isText) {
      return errorBody(
        'invalid-args',
        'patch.content is only supported for material_type="text"; use patch.set_media or patch.relink for media nodes',
      );
    }
    const trimmed = spec.content.trim();
    if (trimmed) {
      data.content = spec.content;
      data.status = 'ready';
      data.nodeKind = 'import';
      data.selectedTool = 'text-editor';
      data.prompt = undefined; // 激活手动编辑，关闭模型生成
      data.generatedContent = undefined;
    } else {
      data.content = '';
      data.status = 'empty';
      data.nodeKind = 'generate';
      data.generatedContent = undefined;
      data.origin = undefined;
    }
  }

  if (spec.prompt !== undefined) {
    if (typeof spec.prompt !== 'string') {
      return errorBody('invalid-args', 'patch.prompt must be a string');
    }
    data.prompt = spec.prompt;
    if (isText && spec.prompt.trim()) {
      data.nodeKind = 'generate';
      data.selectedTool = 'text-to-text';
      data.content = undefined; // 激活模型生成，关闭手动编辑
      data.generatedContent = undefined;
      data.status = 'empty';
      data.origin = undefined;
    }
  }

  const effectiveTool = (data.selectedTool ?? node.data?.selectedTool) as string | undefined;
  const existingOrigin = typeof node.data?.origin === 'string' ? node.data.origin.trim() : '';
  const activeOriginsForType = materialType && materialType !== 'document'
    ? listActiveVideoLineageOrigins(materialType)
    : [];
  const existingIsActiveLineage = Boolean(
    existingOrigin && activeOriginsForType.includes(existingOrigin as (typeof activeOriginsForType)[number]),
  );

  if (spec.origin !== undefined) {
    if (node.type !== 'material') {
      return errorBody('invalid-args', 'patch.origin is only supported on material nodes');
    }
    const effectiveKind = resolveNodeKind({ ...(node.data ?? {}), ...data });
    const originResolved = resolveValidatedLineageOrigin(spec.origin, materialType, effectiveKind, 'update');
    if ('error' in originResolved) return originResolved;
    if (materialType && MEDIA_IMPORT_TYPES.has(materialType) && effectiveTool !== 'import') {
      return errorBody(
        'invalid-args',
        `origin "${originResolved.origin}" requires tool="import" on ${materialType} nodes`,
      );
    }
    data.origin = originResolved.origin;
  } else if (
    selectedTool !== undefined
    && materialType
    && MEDIA_IMPORT_TYPES.has(materialType)
    && selectedTool !== 'import'
    && existingIsActiveLineage
  ) {
    return errorBody(
      'invalid-args',
      `cannot switch tool to "${selectedTool}" on a video lineage import node (origin="${existingOrigin}")`,
    );
  }

  if (Object.keys(data).length === 0 && !posResult) {
    return errorBody('invalid-args', 'patch must contain at least one of label / prompt / content / tool / params / position / origin / set_media / relink');
  }

  return {
    data,
    ...(posResult ? { position: posResult.position } : {}),
  };
}

function parseNodeMutation(
  nodeId: string,
  node: { type?: string; data?: Record<string, unknown> },
  spec: Record<string, unknown>,
): CanvasInputMutation | { error: string; message: string } {
  if ('swap_reference_images' in spec) {
    const swap = spec.swap_reference_images;
    if (Object.keys(spec).length !== 1 || !swap || typeof swap !== 'object' || Array.isArray(swap)) {
      return errorBody('invalid-args', 'patch.swap_reference_images must be the only patch field and must be an object');
    }
    const fields = swap as Record<string, unknown>;
    const slot = readString(fields, 'slot');
    const firstEdgeId = readString(fields, 'first_edge_id');
    const secondEdgeId = readString(fields, 'second_edge_id');
    if (Object.keys(fields).length !== 3 || !slot || !firstEdgeId || !secondEdgeId || firstEdgeId === secondEdgeId) {
      return errorBody('invalid-args', 'patch.swap_reference_images requires slot and distinct first_edge_id and second_edge_id');
    }
    return { orderedSlotSwap: { targetNodeId: nodeId, slot, firstEdgeId, secondEdgeId } };
  }

  const parsed = parseNodePatch(nodeId, node, spec);
  if ('error' in parsed) return parsed;
  return {
    nodePatches: [{
      nodeId,
      data: parsed.data,
      ...(parsed.position !== undefined ? { node: { position: parsed.position } } : {}),
    }],
  };
}

export function createWorkflowCreateTool(deps: WorkflowAgentDeps): AgentToolSpec {
  const { store } = deps;
  return {
    name: 'workflow_create',
    description:
      'Create a new empty workflow canvas workspace and return it (id, name, version). Follow up with workflow_node_add / workflow_connect to build the graph, and workflow_run to execute it.',
    parameters: objectParams({
      name: {
        type: 'string',
        description: 'Workspace name (max 200 chars; default 未命名工作流)',
      },
      max_parallel: {
        type: 'integer',
        description: 'Optional max parallel node executions (integer 1-16, default 4)',
      },
      bind: {
        type: 'boolean',
        description: 'Bind this new page to the current session only (default true).',
      },
      open_canvas: {
        type: 'boolean',
        description: 'Open or queue the canvas tab for this session (default true).',
      },
    }),
    output: jsonOut,
    async execute(args, exec?: unknown) {
      if (args.max_parallel !== undefined && !isValidMaxParallel(args.max_parallel)) {
        return errorBody('invalid-args', 'max_parallel must be an integer between 1 and 16');
      }
      try {
        const maxParallel = args.max_parallel as number | undefined;
        const workspace = store.create(
          readString(args, 'name'),
          undefined,
          maxParallel !== undefined ? { maxParallel } : undefined,
        );
        // Issue #2104：画布诞生即登记工作区项目，否则项目页看不到它。
        const sessionContext = extractSessionContext(exec);
        await bindCanvasWorkspaceProject(deps, workspace.id, workspace.name, sessionContext);

        const shouldBind = args.bind !== false
          && Boolean(sessionContext.sessionId)
          && isValidSessionBindingId(sessionContext.sessionId);
        let boundToSession = false;
        let pageInfo: { pageId: string; title: string; workspaceId: string } | undefined;
        if (shouldBind && sessionContext.sessionId) {
          let workspaceDir = sessionContext.workspaceDir;
          if (!workspaceDir && deps.resolveSessionWorkspaceDir) {
            try {
              workspaceDir = deps.resolveSessionWorkspaceDir(sessionContext.sessionId);
            } catch (err) {
              console.debug('[omnimux-workflow] resolveSessionWorkspaceDir failed:', err instanceof Error ? err.message : String(err));
            }
          }
          const project = deps.projectStore && workspaceDir
            ? deps.projectStore.findByRoot(workspaceDir)
            : deps.projectStore?.findByCanvasWorkspaceId(workspace.id) ?? null;
          const page = project?.pages?.find((p) => p.canvasWorkspaceId === workspace.id);
          if (page) {
            pageInfo = { pageId: page.id, title: page.title, workspaceId: page.canvasWorkspaceId };
          }
          if (deps.sessionPageStore) {
            const binding = deps.sessionPageStore.set({
              sessionId: sessionContext.sessionId,
              projectId: project?.id ?? null,
              projectPath: project?.path ?? workspaceDir ?? null,
              pageId: page?.id ?? workspace.id,
              canvasWorkspaceId: workspace.id,
            });
            boundToSession = true;
            deps.emitHubEvent?.({
              type: 'omnimux:workflow:session-page-changed',
              payload: {
                sessionId: sessionContext.sessionId,
                projectId: project?.id ?? null,
                projectPath: project?.path ?? workspaceDir ?? null,
                pageId: binding.pageId,
                pageTitle: page?.title ?? workspace.name,
                canvasWorkspaceId: workspace.id,
                openCanvas: args.open_canvas !== false,
                source: 'agent',
                updatedAt: binding.updatedAt,
              },
            });
          }
        }
        return {
          workspace,
          ...(pageInfo ? { page: pageInfo } : {}),
          boundToSession,
        };
      } catch (error) {
        return errorBody(
          'invalid-args',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  };
}

export function createWorkflowNodeAddTool(deps: WorkflowAgentDeps): AgentToolSpec {
  const { store, getActiveView } = deps;
  return {
    name: 'workflow_node_add',
    description:
      'Add a material node to the workflow canvas (omit workspace_id for ui_context). Valid tools per material_type — text: text-editor|text-to-text|link-extract|audio-transcription, image: import|text-to-image|image-to-image, video: import|video-generation|motion-mimicry|subtitle-render|digital-human, audio: import|text-to-audio|text-to-music|video-to-audio|voice-clone|audio-extract. Pass source (path/url/assetId/fileId) to import image/video/audio; content is for text only. Read workflow_snapshot before editing existing canvases.',
    parameters: objectParams({
      workspace_id: { type: 'string', description: WORKSPACE_ID_PARAM_DESC },
      material_type: { type: 'string', enum: MATERIAL_TYPE_ENUM, required: true, description: 'Node material type' },
      tool: { type: 'string', description: 'Node tool for material_type (defaults to generative tool; auto-set to import when source is given)' },
      position: {
        type: 'object',
        properties: { x: { type: 'number' }, y: { type: 'number' } },
        required: ['x', 'y'],
        additionalProperties: false,
        description: 'Canvas coordinates; default auto-placed right of rightmost node',
      },
      label: { type: 'string', description: 'Display label (empty = localized type name)' },
      prompt: { type: 'string', description: 'Generation prompt for generative tools' },
      content: {
        type: 'string',
        description: 'Direct text content (material_type="text" only; errors on media types). Non-empty text enters manual edit mode.',
      },
      source: MEDIA_SOURCE_SCHEMA,
      origin: {
        type: 'string',
        description: 'Active video lineage origin for import nodes (e.g. video_frame_capture)',
      },
      operation_id: { type: 'string', description: 'Optional idempotency key for safe retries' },
    }),
    output: jsonOut,
    async execute(args, exec?: unknown) {
      const materialType = readString(args, 'material_type') as MaterialType | undefined;
      if (!materialType || !MATERIAL_TYPE_ENUM.includes(materialType)) {
        return errorBody('invalid-args', `material_type must be one of ${MATERIAL_TYPE_ENUM.join(', ')}`);
      }

      if (args.content !== undefined && materialType !== 'text') {
        return errorBody('invalid-args', 'content is only supported for material_type="text"; use source to import media or prompt for generation');
      }
      if (args.content !== undefined && typeof args.content !== 'string') {
        return errorBody('invalid-args', 'content must be a string');
      }

      const hasSource = args.source !== undefined;
      if (hasSource && materialType === 'text') {
        return errorBody('invalid-args', 'source is only supported for media nodes (image/video/audio); use content for text nodes');
      }

      const requestedTool = hasSource && args.tool === undefined ? 'import' : args.tool;
      const toolResolved = resolveTool(materialType, requestedTool);
      if ('error' in toolResolved) return toolResolved;

      if (hasSource && toolResolved.tool !== 'import') {
        return errorBody('invalid-args', 'source requires tool="import" (or omit tool)');
      }
      if (hasSource && args.prompt !== undefined) {
        return errorBody('invalid-args', 'source and prompt are mutually exclusive');
      }
      if (!hasSource && toolResolved.tool === 'import' && args.prompt !== undefined) {
        return errorBody('invalid-args', 'prompt is not supported when tool="import"');
      }

      const sessionContext = extractSessionContext(exec);
      const target = resolveTargetWorkspaceId(store, args, {
        getActiveView,
        projectStore: deps.projectStore,
        sessionPageStore: deps.sessionPageStore,
        resolveSessionWorkspaceDir: deps.resolveSessionWorkspaceDir,
        sessionContext,
      });
      if ('error' in target) return target;
      const { workspaceId } = target;
      const operationId = readString(args, 'operation_id');
      const label = readString(args, 'label');
      const prompt = readString(args, 'prompt');
      const content = readString(args, 'content');
      const explicitPosition = readPosition(args);
      const effectiveNodeKind: 'generate' | 'import' = materialType === 'text'
        ? (content !== undefined && content.trim() ? 'import' : 'generate')
        : (hasSource || toolResolved.tool === 'import' ? 'import' : 'generate');
      let validatedOrigin: string | undefined;
      if (args.origin !== undefined) {
        const originResolved = resolveValidatedLineageOrigin(args.origin, materialType, effectiveNodeKind);
        if ('error' in originResolved) return originResolved;
        validatedOrigin = originResolved.origin;
      }

      const overrides: Record<string, unknown> = {
        selectedTool: toolResolved.tool,
        ...(label !== undefined ? { label } : {}),
        ...(validatedOrigin !== undefined ? { origin: validatedOrigin } : {}),
      };

      if (materialType === 'text') {
        if (content !== undefined && content.trim()) {
          overrides.content = content;
          overrides.status = 'ready';
          overrides.nodeKind = 'import';
          overrides.selectedTool = 'text-editor';
        } else if (prompt !== undefined && prompt.trim()) {
          overrides.prompt = prompt;
          overrides.status = 'empty';
          overrides.nodeKind = 'generate';
          overrides.selectedTool = toolResolved.tool === 'text-editor' ? 'text-to-text' : toolResolved.tool;
        }
      } else if (hasSource) {
        // Resolve media BEFORE acquiring the latest snapshot for placement so
        // concurrent async imports never compute stale overlapping coordinates.
        const resolved = await resolveMediaSource(args.source, {
          workspaceId,
          materialType,
          assetsStore: deps.assetsStore,
          fetchLibraryDetail: deps.fetchLibraryDetail,
          resolveMediaReference: deps.resolveMediaReference,
          resolveProjectRoot: deps.resolveAssetsRoot ?? (deps.projectStore
            ? (id) => deps.projectStore!.findByCanvasWorkspaceId(id)
            : undefined),
        });
        if (!resolved.ok) {
          return errorBody(resolved.error, resolved.message);
        }
        Object.assign(overrides, resolved.data);
        if (label !== undefined) {
          overrides.label = label;
        }
      } else if (toolResolved.tool === 'import') {
        overrides.nodeKind = 'import';
        overrides.selectedTool = 'import';
        overrides.status = 'empty';
      } else {
        if (prompt !== undefined) overrides.prompt = prompt;
      }

      let addedNodeId = '';
      const result = mutateWorkspaceGraph(
        store,
        workspaceId,
        null,
        mutationContext(deps),
        {
          ...(operationId ? { operationId } : {}),
          idempotencyPayload: {
            op: 'workflow_node_add',
            materialType,
            tool: toolResolved.tool,
            label,
            prompt,
            content,
            source: args.source,
            origin: validatedOrigin,
            position: explicitPosition,
          },
          actor: sessionContext.sessionId,
          planOnLatest: (latest) => {
            const estimatedSize = estimateNodeSize({ type: 'material', data: { materialType } });
            const pos = explicitPosition ?? defaultNonOverlappingPosition(latest, { nodeSize: estimatedSize });
            const node = createMaterialNode(materialType, pos, overrides);
            addedNodeId = node.id;
            return { addNodes: [node] };
          },
        },
      );
      if (!result.ok) {
        return {
          ...errorBody(result.error, result.message),
          ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
        };
      }
      // 会话默认画布上首次落内容时也要登记（Issue #2104）；副作用不阻塞写入回执。
      void bindCanvasWorkspaceProject(deps, workspaceId, label ?? null, sessionContext);
      const addedNode = result.replayed && operationId
        ? result.snapshot.nodes.at(-1)
        : result.snapshot.nodes.find((row) => row.id === addedNodeId);
      return {
        workspace: workspaceSummary(result.snapshot),
        node: addedNode,
        workspaceSource: target.source,
        ...(result.replayed ? { replayed: true } : {}),
      };
    },
  };
}

export function createWorkflowNodeUpdateTool(deps: WorkflowAgentDeps): AgentToolSpec {
  const { store, getActiveView } = deps;
  return {
    name: 'workflow_node_update',
    description:
      'Patch one node on the workflow canvas: label / prompt / content / tool / params / position. For media nodes (image/video/audio), pass patch.set_media (import or replace media, setting nodeKind="import") or patch.relink (reconnect offline/existing media) alone with optional label/position. Use swap_reference_images alone to change the ordered start image. For text nodes only, content edits manual text.',
    parameters: objectParams({
      workspace_id: { type: 'string', description: WORKSPACE_ID_PARAM_DESC },
      node_id: { type: 'string', required: true, description: 'Node id (from workflow_snapshot include_nodes=true)' },
      patch: {
        type: 'object',
        required: true,
        properties: {
          label: { type: 'string' },
          prompt: { type: 'string' },
          content: {
            type: 'string',
            description: 'Manual text content (text nodes only; errors on media types). Non-empty text enters manual edit mode.',
          },
          tool: { type: 'string', description: 'New selectedTool; must belong to the node material_type' },
          params: { type: 'object', additionalProperties: true, description: 'Tool params. For gateway video, pass model, routing.{channelGroupId,videoLineQuote}, and valid parameters.' },
          position: {
            type: 'object',
            properties: { x: { type: 'number' }, y: { type: 'number' } },
            required: ['x', 'y'],
            additionalProperties: false,
          },
          set_media: {
            ...MEDIA_SOURCE_SCHEMA,
            description: 'Import or replace image/video/audio on this node (sets nodeKind="import", clears gen params and incoming edges)',
          },
          relink: {
            ...MEDIA_SOURCE_SCHEMA,
            description: 'Relink an existing/offline media node to a local path, URL, assetId, or fileId',
          },
          origin: {
            type: 'string',
            description: 'Active video lineage origin (import nodes; not with set_media/relink)',
          },
          swap_reference_images: {
            type: 'object',
            properties: {
              slot: { type: 'string', description: 'Ordered reference-image slot from the current node' },
              first_edge_id: { type: 'string', description: 'Current start image edge ID' },
              second_edge_id: { type: 'string', description: 'Edge ID of the ready image to swap into the start position' },
            },
            required: ['slot', 'first_edge_id', 'second_edge_id'],
            additionalProperties: false,
            description: 'Swap start image in an ordered reference slot (send as the only patch field).',
          },
        },
        additionalProperties: false,
        description: 'Fields to patch; at least one required',
      },
      operation_id: { type: 'string', description: 'Optional idempotency key for safe retries' },
    }),
    output: jsonOut,
    async execute(args, exec?: unknown) {
      const nodeId = readString(args, 'node_id');
      if (!nodeId) return errorBody('invalid-args', 'node_id is required');

      const patch = args.patch;
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return errorBody('invalid-args', 'patch object is required');
      }

      const sessionContext = extractSessionContext(exec);
      const target = resolveTargetWorkspaceId(store, args, {
        getActiveView,
        projectStore: deps.projectStore,
        sessionPageStore: deps.sessionPageStore,
        resolveSessionWorkspaceDir: deps.resolveSessionWorkspaceDir,
        sessionContext,
      });
      if ('error' in target) return target;
      const { workspaceId } = target;
      const operationId = readString(args, 'operation_id');

      return await withWorkspace(store, workspaceId, async (snapshot) => {
        const node = snapshot.nodes.find((row) => row.id === nodeId);
        if (!node) return errorBody('node-not-found', `node ${nodeId} not found in workspace ${workspaceId}`);

        const spec = patch as Record<string, unknown>;
        const presentMediaOps = MEDIA_REPLACE_FIELDS.filter((key) => spec[key] !== undefined);
        if (presentMediaOps.length > 0) {
          if (presentMediaOps.length > 1) {
            return errorBody('invalid-args', 'patch.set_media and patch.relink are mutually exclusive');
          }
          const mediaOp = presentMediaOps[0]!;
          const conflict = MEDIA_CONFLICT_FIELDS.find((key) => spec[key] !== undefined);
          if (conflict) {
            return errorBody('invalid-args', `patch.${mediaOp} cannot be combined with patch.${conflict}`);
          }
          if (spec.label !== undefined && typeof spec.label !== 'string') {
            return errorBody('invalid-args', 'patch.label must be a string');
          }
          const posResult = parseValidPosition(spec.position);
          if (posResult && 'error' in posResult) return posResult;
          if (node.type !== 'material') {
            return errorBody('invalid-args', `patch.${mediaOp} is only supported on material nodes`);
          }
          const nodeData = asRecord(node.data);
          const materialType = nodeData?.materialType as MaterialType | undefined;
          if (!materialType || !MEDIA_IMPORT_TYPES.has(materialType)) {
            return errorBody('invalid-args', `patch.${mediaOp} is only supported on image/video/audio nodes`);
          }
          if (isNodeBusy(nodeData)) {
            return { ...errorBody('mutation-rejected', 'cannot modify node media while generation is active'), reasonCode: 'node_generating' };
          }
          if (mediaOp === 'relink' && !isRelinkEligible(nodeData)) {
            return errorBody('invalid-args', 'patch.relink requires an existing or offline media node; use patch.set_media for empty nodes');
          }

          const resolved = await resolveMediaSource(spec[mediaOp], {
            workspaceId,
            materialType: materialType as Exclude<MaterialType, 'text' | 'document'>,
            assetsStore: deps.assetsStore,
            fetchLibraryDetail: deps.fetchLibraryDetail,
            resolveMediaReference: deps.resolveMediaReference,
            resolveProjectRoot: deps.resolveAssetsRoot ?? (deps.projectStore
              ? (id) => deps.projectStore!.findByCanvasWorkspaceId(id)
              : undefined),
          });
          if (!resolved.ok) {
            return errorBody(resolved.error, resolved.message);
          }

          const mediaResult = mutateWorkspaceGraph(
            store,
            workspaceId,
            null,
            mutationContext(deps),
            {
              ...(operationId ? { operationId } : {}),
              idempotencyPayload: { op: 'workflow_node_update', nodeId, patch: spec },
              actor: sessionContext.sessionId,
              planOnLatest: (latest) => {
                const latestNode = latest.nodes.find((row) => row.id === nodeId);
                if (!latestNode) {
                  return { ok: false, error: 'node-not-found', message: `node ${nodeId} not found in workspace ${workspaceId}` };
                }
                const latestData = asRecord(latestNode.data);
                if (latestNode.type !== 'material' || latestData?.materialType !== materialType) {
                  return { ok: false, error: 'mutation-rejected', message: 'node material type changed during media resolution', reasonCode: 'input_changed' };
                }
                if (isNodeBusy(latestData)) {
                  return { ok: false, error: 'mutation-rejected', message: 'cannot modify node media while generation is active', reasonCode: 'node_generating' };
                }
                if (mediaOp === 'relink' && !isRelinkEligible(latestData)) {
                  return { ok: false, error: 'invalid-args', message: 'patch.relink requires an existing or offline media node; use patch.set_media for empty nodes' };
                }
                const existingLabel = typeof latestData?.label === 'string' && latestData.label.trim() ? latestData.label : undefined;
                const nextData: Record<string, unknown> = {
                  ...CLEARED_MEDIA_NODE_DATA,
                  ...(mediaOp === 'set_media' ? CLEARED_MEDIA_PROVENANCE_DATA : {}),
                  ...resolved.data,
                  ...(spec.label !== undefined
                    ? { label: spec.label }
                    : existingLabel
                      ? { label: existingLabel }
                      : {}),
                };
                const incomingEdgeIds = latest.edges
                  .filter((edge) => edge.target === nodeId)
                  .map((edge) => edge.id);
                return {
                  nodePatches: [{
                    nodeId,
                    data: nextData,
                    ...(posResult ? { node: { position: posResult.position } } : {}),
                  }],
                  ...(incomingEdgeIds.length > 0 ? { removeEdgeIds: incomingEdgeIds } : {}),
                };
              },
            },
          );
          if (!mediaResult.ok) {
            return {
              ...errorBody(mediaResult.error, mediaResult.message),
              ...(mediaResult.reasonCode ? { reasonCode: mediaResult.reasonCode } : {}),
            };
          }
          return {
            workspace: workspaceSummary(mediaResult.snapshot),
            node: mediaResult.snapshot.nodes.find((row) => row.id === nodeId),
            ...(mediaResult.replayed ? { replayed: true } : {}),
          };
        }

        const context = mutationContext(deps);
        const result = mutateWorkspaceGraph(
          store,
          workspaceId,
          null,
          context,
          {
            ...(operationId ? { operationId } : {}),
            idempotencyPayload: { op: 'workflow_node_update', nodeId, patch: spec },
            actor: sessionContext.sessionId,
            planOnLatest: (latest) => {
              const latestNode = latest.nodes.find((row) => row.id === nodeId);
              if (!latestNode) {
                return { ok: false, error: 'node-not-found', message: `node ${nodeId} not found in workspace ${workspaceId}` };
              }
              const mutation = parseNodeMutation(nodeId, latestNode, spec);
              if ('error' in mutation) {
                return { ok: false, error: mutation.error, message: mutation.message };
              }
              const data = mutation.nodePatches?.[0]?.data;
              const patchParams = asRecord(data?.params);
              if (data && patchParams) {
                const existingParams = asRecord(latestNode.data?.params) ?? {};
                const mergedParams = mergePartialParams(existingParams, patchParams);
                if (latestNode.data?.materialType === 'video' && resolveNodeKind({ ...latestNode.data, ...data }) === 'generate') {
                  const managed = prepareManagedVideoUpdate(context.catalog, existingParams, patchParams);
                  if (managed && 'error' in managed) {
                    return { ok: false, error: managed.error, message: managed.message, reasonCode: (managed as { reasonCode?: string }).reasonCode };
                  }
                  if (managed) {
                    data.params = managed.params;
                    data.autoOperationId = null;
                  } else {
                    data.params = mergedParams;
                  }
                } else {
                  data.params = mergedParams;
                }
              }
              return mutation;
            },
          },
        );
        if (!result.ok) {
          return {
            ...errorBody(result.error, result.message),
            ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
          };
        }
        return {
          workspace: workspaceSummary(result.snapshot),
          node: result.snapshot.nodes.find((row) => row.id === nodeId),
          ...(result.replayed ? { replayed: true } : {}),
        };
      });
    },
  };
}

export function createWorkflowNodeRemoveTool(deps: WorkflowAgentDeps): AgentToolSpec {
  const { store, getActiveView } = deps;
  return {
    name: 'workflow_node_remove',
    description:
      'Remove nodes from the current or specified workflow canvas. Omit workspace_id to use the ui_context current canvas. Edges connected to removed nodes are deleted automatically (same cascade as the Delete key on the canvas). Returns the removed node/edge counts.',
    parameters: objectParams({
      workspace_id: { type: 'string', description: WORKSPACE_ID_PARAM_DESC },
      node_ids: { type: 'array', required: true, items: { type: 'string' }, description: 'Node ids to remove' },
    }),
    output: jsonOut,
    async execute(args, exec?: unknown) {
      const nodeIds = normalizeNodeIds(args.node_ids);
      if (nodeIds.length === 0) return errorBody('invalid-args', 'node_ids must be a non-empty array');

      const sessionContext = extractSessionContext(exec);
      const target = resolveTargetWorkspaceId(store, args, {
        getActiveView,
        projectStore: deps.projectStore,
        sessionPageStore: deps.sessionPageStore,
        resolveSessionWorkspaceDir: deps.resolveSessionWorkspaceDir,
        sessionContext,
      });
      if ('error' in target) return target;
      const { workspaceId } = target;

      return await withWorkspace(store, workspaceId, async (snapshot) => {
        const existing = new Set(snapshot.nodes.map((node) => node.id));
        const toRemove = nodeIds.filter((id) => existing.has(id));
        if (toRemove.length === 0) {
          return errorBody('node-not-found', `none of ${nodeIds.join(', ')} exists in workspace ${workspaceId}`);
        }

        let tablePaths: string[];
        try {
          tablePaths = snapshot.nodes
            .filter((node) => toRemove.includes(node.id) && node.type === 'table')
            .map((node) => resolveTableAbsPath(store, workspaceId, node.id));
        } catch (err) {
          return errorBody(err instanceof TablePathError ? 'invalid-args' : 'table-delete-failed',
            err instanceof Error ? err.message : 'Failed to resolve table path');
        }
        const result = mutateWorkspaceGraph(store, workspaceId, { removeNodeIds: toRemove }, mutationContext(deps));
        if (!result.ok) return errorBody(result.error, result.message);

        // Canonical table cleanup does not remove legacy .hilo files.
        for (const tablePath of tablePaths) {
          try {
            await TableStorageService.deleteTable(tablePath);
          } catch {
            // Keep node removal successful when best-effort file cleanup fails.
          }
        }

        return {
          workspace: workspaceSummary(result.snapshot),
          removedNodes: toRemove.length,
          removedEdges: snapshot.edges.length - result.snapshot.edges.length,
        };
      });
    },
  };
}

interface PreparedBatchNodeAdd {
  refId?: string;
  materialType: MaterialType;
  overrides: Record<string, unknown>;
  position?: { x: number; y: number };
}

export function createWorkflowGraphMutateTool(deps: WorkflowAgentDeps): AgentToolSpec {
  const { store, getActiveView } = deps;
  return {
    name: 'workflow_graph_mutate',
    description:
      'Atomically add/update/remove nodes and edges in one commit with collision-free layout, partial params merge, idempotency, and optional node hash guards. Use ref_id in add_nodes to wire new edges in the same batch.',
    parameters: objectParams({
      workspace_id: { type: 'string', description: WORKSPACE_ID_PARAM_DESC },
      operation_id: { type: 'string', description: 'Idempotency key for safe retries' },
      expected_node_hashes: { type: 'object', additionalProperties: true, description: 'Optional map nodeId->hash' },
      add_nodes: {
        type: 'array',
        description: 'Nodes to add (max 100): {ref_id?, material_type, tool?, label?, prompt?, content?, source?, origin?, params?, position?}',
        items: { type: 'object', additionalProperties: true },
      },
      update_nodes: {
        type: 'array',
        description: 'Patches (max 100): {node_id, patch:{label?, prompt?, content?, tool?, origin?, params?, position?}}',
        items: { type: 'object', additionalProperties: true },
      },
      remove_node_ids: {
        type: 'array',
        description: 'Node ids to delete (max 100)',
        items: { type: 'string' },
      },
      add_edges: {
        type: 'array',
        description: 'Edges (max 200): {source, target, source_handle?, target_handle?}; supports ref_id',
        items: { type: 'object', additionalProperties: true },
      },
      remove_edge_ids: {
        type: 'array',
        description: 'Edge ids to delete (max 200)',
        items: { type: 'string' },
      },
    }),
    output: jsonOut,
    async execute(args, exec?: unknown) {
      const addNodesRaw = args.add_nodes === undefined ? [] : args.add_nodes;
      const updateNodesRaw = args.update_nodes === undefined ? [] : args.update_nodes;
      const removeNodeIdsRaw = args.remove_node_ids === undefined ? [] : args.remove_node_ids;
      const addEdgesRaw = args.add_edges === undefined ? [] : args.add_edges;
      const removeEdgeIdsRaw = args.remove_edge_ids === undefined ? [] : args.remove_edge_ids;

      if (
        !Array.isArray(addNodesRaw) || !Array.isArray(updateNodesRaw)
        || !Array.isArray(removeNodeIdsRaw) || !Array.isArray(addEdgesRaw) || !Array.isArray(removeEdgeIdsRaw)
      ) {
        return errorBody('invalid-args', 'add_nodes, update_nodes, remove_node_ids, add_edges, remove_edge_ids must be arrays');
      }
      if (addNodesRaw.length > MAX_BATCH_NODES || updateNodesRaw.length > MAX_BATCH_NODES || removeNodeIdsRaw.length > MAX_BATCH_NODES) {
        return errorBody('invalid-args', `node operations exceed max batch size (${MAX_BATCH_NODES})`);
      }
      if (addEdgesRaw.length > MAX_BATCH_EDGES || removeEdgeIdsRaw.length > MAX_BATCH_EDGES) {
        return errorBody('invalid-args', `edge operations exceed max batch size (${MAX_BATCH_EDGES})`);
      }
      if (
        addNodesRaw.length === 0 && updateNodesRaw.length === 0
        && removeNodeIdsRaw.length === 0 && addEdgesRaw.length === 0 && removeEdgeIdsRaw.length === 0
      ) {
        return errorBody('invalid-args', 'provide at least one graph mutation operation');
      }

      let expectedNodeFingerprints: Record<string, string> | undefined;
      if (args.expected_node_hashes !== undefined) {
        const rawMap = asRecord(args.expected_node_hashes);
        if (!rawMap) return errorBody('invalid-args', 'expected_node_hashes must be an object');
        expectedNodeFingerprints = {};
        for (const [nodeId, hash] of Object.entries(rawMap)) {
          if (typeof hash !== 'string' || !hash.trim()) {
            return errorBody('invalid-args', `expected_node_hashes.${nodeId} must be a non-empty string`);
          }
          expectedNodeFingerprints[nodeId] = hash.trim();
        }
      }

      const sessionContext = extractSessionContext(exec);
      const target = resolveTargetWorkspaceId(store, args, {
        getActiveView,
        projectStore: deps.projectStore,
        sessionPageStore: deps.sessionPageStore,
        resolveSessionWorkspaceDir: deps.resolveSessionWorkspaceDir,
        sessionContext,
      });
      if ('error' in target) return target;
      const { workspaceId } = target;
      const operationId = readString(args, 'operation_id');

      // Validate and resolve media sources concurrently BEFORE reading latest snapshot.
      const seenRefs = new Set<string>();
      const preparedAdds: Array<PreparedBatchNodeAdd | { error: string; message: string }> = await resolveWithConcurrency(
        addNodesRaw,
        MEDIA_RESOLVE_CONCURRENCY,
        async (entry, idx) => {
          const item = asRecord(entry);
          if (!item) return errorBody('invalid-args', `add_nodes[${idx}] must be an object`);
          const refId = readString(item, 'ref_id');
          if (refId) {
            if (seenRefs.has(refId)) return errorBody('invalid-args', `duplicate ref_id: ${refId}`);
            seenRefs.add(refId);
          }
          const materialType = readString(item, 'material_type') as MaterialType | undefined;
          if (!materialType || !MATERIAL_TYPE_ENUM.includes(materialType)) {
            return errorBody('invalid-args', `add_nodes[${idx}].material_type must be one of ${MATERIAL_TYPE_ENUM.join(', ')}`);
          }
          if (item.content !== undefined && materialType !== 'text') {
            return errorBody('invalid-args', `add_nodes[${idx}].content is only supported for material_type="text"`);
          }
          if (item.content !== undefined && typeof item.content !== 'string') {
            return errorBody('invalid-args', `add_nodes[${idx}].content must be a string`);
          }
          const hasSource = item.source !== undefined;
          if (hasSource && materialType === 'text') {
            return errorBody('invalid-args', `add_nodes[${idx}].source is only supported for media nodes`);
          }
          const requestedTool = hasSource && item.tool === undefined ? 'import' : item.tool;
          const toolResolved = resolveTool(materialType, requestedTool);
          if ('error' in toolResolved) return toolResolved;
          if (hasSource && toolResolved.tool !== 'import') {
            return errorBody('invalid-args', `add_nodes[${idx}].source requires tool="import"`);
          }
          const posParsed = parseValidPosition(item.position, `add_nodes[${idx}].position`);
          if (posParsed && 'error' in posParsed) return posParsed;
          const label = readString(item, 'label');
          const prompt = readString(item, 'prompt');
          const content = readString(item, 'content');
          const effectiveNodeKind: 'generate' | 'import' = materialType === 'text'
            ? (content !== undefined && content.trim() ? 'import' : 'generate')
            : (hasSource || toolResolved.tool === 'import' ? 'import' : 'generate');
          let validatedOrigin: string | undefined;
          if (item.origin !== undefined) {
            const originResolved = resolveValidatedLineageOrigin(item.origin, materialType, effectiveNodeKind);
            if ('error' in originResolved) return originResolved;
            validatedOrigin = originResolved.origin;
          }
          const overrides: Record<string, unknown> = {
            selectedTool: toolResolved.tool,
            ...(label !== undefined ? { label } : {}),
            ...(validatedOrigin !== undefined ? { origin: validatedOrigin } : {}),
            ...(item.params && typeof item.params === 'object' && !Array.isArray(item.params) ? { params: item.params } : {}),
          };
          if (materialType === 'text') {
            if (content !== undefined && content.trim()) {
              overrides.content = content;
              overrides.status = 'ready';
              overrides.nodeKind = 'import';
              overrides.selectedTool = 'text-editor';
            } else if (prompt !== undefined && prompt.trim()) {
              overrides.prompt = prompt;
              overrides.status = 'empty';
              overrides.nodeKind = 'generate';
              overrides.selectedTool = toolResolved.tool === 'text-editor' ? 'text-to-text' : toolResolved.tool;
            }
          } else if (hasSource) {
            const resolved = await resolveMediaSource(item.source, {
              workspaceId,
              materialType,
              assetsStore: deps.assetsStore,
              fetchLibraryDetail: deps.fetchLibraryDetail,
              resolveMediaReference: deps.resolveMediaReference,
              resolveProjectRoot: deps.resolveAssetsRoot ?? (deps.projectStore
                ? (id) => deps.projectStore!.findByCanvasWorkspaceId(id)
                : undefined),
            });
            if (!resolved.ok) return errorBody(resolved.error, resolved.message);
            Object.assign(overrides, resolved.data);
            if (label !== undefined) overrides.label = label;
          } else if (toolResolved.tool === 'import') {
            overrides.nodeKind = 'import';
            overrides.selectedTool = 'import';
            overrides.status = 'empty';
          } else if (prompt !== undefined) {
            overrides.prompt = prompt;
          }
          return {
            ...(refId ? { refId } : {}),
            materialType,
            overrides,
            ...(posParsed ? { position: posParsed.position } : {}),
          };
        },
      );

      const firstAddError = preparedAdds.find((item): item is { error: string; message: string } => 'error' in item);
      if (firstAddError) return firstAddError;
      const validAdds = preparedAdds as PreparedBatchNodeAdd[];

      const removeNodeIds = normalizeNodeIds(removeNodeIdsRaw);
      const removeEdgeIds = normalizeNodeIds(removeEdgeIdsRaw);
      const updateSpecs: Array<{ nodeId: string; patch: Record<string, unknown> }> = [];
      for (let idx = 0; idx < updateNodesRaw.length; idx += 1) {
        const item = asRecord(updateNodesRaw[idx]);
        const nodeId = item ? readString(item, 'node_id') : undefined;
        const patchObj = item ? asRecord(item.patch) : undefined;
        if (!item || !nodeId || !patchObj) {
          return errorBody('invalid-args', `update_nodes[${idx}] requires node_id and patch object`);
        }
        updateSpecs.push({ nodeId, patch: patchObj });
      }
      const edgeSpecs: Array<{ source: string; target: string; sourceHandle?: string; targetHandle?: string }> = [];
      for (let idx = 0; idx < addEdgesRaw.length; idx += 1) {
        const item = asRecord(addEdgesRaw[idx]);
        const source = item ? readString(item, 'source') : undefined;
        const targetId = item ? readString(item, 'target') : undefined;
        if (!item || !source || !targetId) {
          return errorBody('invalid-args', `add_edges[${idx}] requires source and target`);
        }
        edgeSpecs.push({
          source,
          target: targetId,
          sourceHandle: readString(item, 'source_handle'),
          targetHandle: readString(item, 'target_handle'),
        });
      }

      const context = mutationContext(deps);
      let refMap: Record<string, string> = {};
      let createdNodeIds: string[] = [];
      let addedEdgesCount = 0;
      let skippedEdgesCount = 0;

      const result = mutateWorkspaceGraph(
        store,
        workspaceId,
        null,
        context,
        {
          ...(operationId ? { operationId } : {}),
          idempotencyPayload: {
            op: 'workflow_graph_mutate',
            addNodes: addNodesRaw,
            updateNodes: updateNodesRaw,
            removeNodeIds,
            addEdges: addEdgesRaw,
            removeEdgeIds,
            expectedNodeFingerprints,
          },
          expectedNodeFingerprints,
          actor: sessionContext.sessionId,
          buildResultMeta: () => ({
            createdNodeIds,
            refMap,
            addedEdges: addedEdgesCount,
            skippedEdges: skippedEdgesCount,
          }),
          planOnLatest: (latest): CanvasInputMutation | GraphMutationError => {
            refMap = {};
            createdNodeIds = [];
            addedEdgesCount = 0;
            skippedEdgesCount = 0;

            const autoCount = validAdds.filter((item) => !item.position).length;
            const autoSizes = validAdds
              .filter((item) => !item.position)
              .map((item) => estimateNodeSize({ type: 'material', data: { materialType: item.materialType } }));
            const autoPositions = planNonOverlappingPositions(latest.nodes, autoCount, { nodeSizes: autoSizes });
            let autoIdx = 0;

            const addNodes: SerializedCanvasNode[] = validAdds.map((item) => {
              const pos = item.position ?? autoPositions[autoIdx++]!;
              const node = createMaterialNode(item.materialType, pos, item.overrides);
              if (item.refId) refMap[item.refId] = node.id;
              createdNodeIds.push(node.id);
              return node as SerializedCanvasNode;
            });

            const existingById = new Map(latest.nodes.map((node) => [node.id, node]));
            const nodePatches = [];
            for (const spec of updateSpecs) {
              const existingNode = existingById.get(spec.nodeId);
              if (!existingNode) {
                return { ok: false, error: 'node-not-found', message: `node ${spec.nodeId} not found in workspace ${workspaceId}` };
              }
              const parsed = parseNodePatch(spec.nodeId, existingNode, spec.patch);
              if ('error' in parsed) {
                return { ok: false, error: parsed.error, message: parsed.message };
              }
              const patchParams = asRecord(parsed.data.params);
              if (patchParams) {
                const existingParams = asRecord(existingNode.data?.params) ?? {};
                if (existingNode.data?.materialType === 'video' && resolveNodeKind({ ...existingNode.data, ...parsed.data }) === 'generate') {
                  const managed = prepareManagedVideoUpdate(context.catalog, existingParams, patchParams);
                  if (managed && 'error' in managed) {
                    return { ok: false, error: managed.error, message: managed.message, reasonCode: (managed as { reasonCode?: string }).reasonCode };
                  }
                  if (managed) {
                    parsed.data.params = managed.params;
                    parsed.data.autoOperationId = null;
                  } else {
                    parsed.data.params = mergePartialParams(existingParams, patchParams);
                  }
                } else {
                  parsed.data.params = mergePartialParams(existingParams, patchParams);
                }
              }
              nodePatches.push({
                nodeId: spec.nodeId,
                data: parsed.data,
                ...(parsed.position !== undefined ? { node: { position: parsed.position } } : {}),
              });
            }

            const existingEdgePairs = new Set(latest.edges.map((edge) => `${edge.source}\0${edge.target}`));
            const addEdges: SerializedCanvasEdge[] = [];
            for (const edge of edgeSpecs) {
              const resolvedSource = refMap[edge.source] ?? edge.source;
              const resolvedTarget = refMap[edge.target] ?? edge.target;
              const pairKey = `${resolvedSource}\0${resolvedTarget}`;
              if (existingEdgePairs.has(pairKey)) {
                skippedEdgesCount += 1;
                continue;
              }
              existingEdgePairs.add(pairKey);
              addEdges.push(normalizeCanvasEdge({
                source: resolvedSource,
                target: resolvedTarget,
                sourceHandle: edge.sourceHandle,
                targetHandle: edge.targetHandle,
              }) as SerializedCanvasEdge);
              addedEdgesCount += 1;
            }

            return {
              ...(addNodes.length > 0 ? { addNodes } : {}),
              ...(nodePatches.length > 0 ? { nodePatches } : {}),
              ...(removeNodeIds.length > 0 ? { removeNodeIds } : {}),
              ...(addEdges.length > 0 ? { addEdges } : {}),
              ...(removeEdgeIds.length > 0 ? { removeEdgeIds } : {}),
            };
          },
        },
      );

      if (!result.ok) {
        return {
          ...errorBody(result.error, result.message),
          ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
          ...(result.conflicts ? { conflicts: result.conflicts } : {}),
          ...(result.currentVersion !== undefined ? { currentVersion: result.currentVersion } : {}),
        };
      }
      if (addNodesRaw.length > 0) {
        void bindCanvasWorkspaceProject(deps, workspaceId, null, sessionContext);
      }
      const meta = result.meta as {
        createdNodeIds?: string[];
        refMap?: Record<string, string>;
        addedEdges?: number;
        skippedEdges?: number;
      } | undefined;
      return {
        workspace: workspaceSummary(result.snapshot),
        createdNodeIds: meta?.createdNodeIds ?? createdNodeIds,
        refMap: meta?.refMap ?? refMap,
        updatedNodes: updateSpecs.length,
        removedNodes: removeNodeIds.length,
        addedEdges: meta?.addedEdges ?? addedEdgesCount,
        skippedEdges: meta?.skippedEdges ?? skippedEdgesCount,
        removedEdges: removeEdgeIds.length,
        ...(result.replayed ? { replayed: true } : {}),
      };
    },
  };
}
