/**
 * Structural write / control agent tools.
 * Mutations use the same graph validation as the canvas.
 */

import { resolveTableAbsPath, TablePathError } from '../storage/tablePath.ts';
import { mutateWorkspaceGraph } from '../graph/GraphMutator.ts';
import { createMaterialNode } from '../../shared/graph/nodeFactory.ts';
import { isValidMaxParallel } from '../../shared/canvasTypes.ts';
import { resolveNodeKind, type MaterialType, type MaterialTool } from '../../shared/graph/materialNode.ts';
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
const MEDIA_CONFLICT_FIELDS = ['swap_reference_images', 'prompt', 'content', 'tool', 'params'] as const;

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

/** Validate and parse patch payload for workflow_node_update. */
function parseNodePatch(
  nodeId: string,
  node: { data?: Record<string, unknown> },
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
    }
  }

  if (Object.keys(data).length === 0 && !posResult) {
    return errorBody('invalid-args', 'patch must contain at least one of label / prompt / content / tool / params / position / set_media / relink');
  }

  return {
    data,
    ...(posResult ? { position: posResult.position } : {}),
  };
}

function parseNodeMutation(
  nodeId: string,
  node: { data?: Record<string, unknown> },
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

      return await withWorkspace(store, workspaceId, async (snapshot) => {
        const label = readString(args, 'label');
        const prompt = readString(args, 'prompt');
        const content = readString(args, 'content');

        const overrides: Record<string, unknown> = {
          selectedTool: toolResolved.tool,
          ...(label !== undefined ? { label } : {}),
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

        const node = createMaterialNode(materialType, readPosition(args) ?? defaultNodePosition(snapshot), overrides);

        const result = mutateWorkspaceGraph(store, workspaceId, { addNodes: [node] }, mutationContext(deps));
        if (!result.ok) return errorBody(result.error, result.message);
        // 会话默认画布上首次落内容时也要登记（Issue #2104）；副作用不阻塞写入回执。
        void bindCanvasWorkspaceProject(deps, workspaceId, label ?? null, sessionContext);
        return { workspace: workspaceSummary(result.snapshot), node: result.snapshot.nodes.find((row) => row.id === node.id), workspaceSource: target.source };
      });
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

          return withWorkspace(store, workspaceId, (latest) => {
            const latestNode = latest.nodes.find((row) => row.id === nodeId);
            if (!latestNode) {
              return errorBody('node-not-found', `node ${nodeId} not found in workspace ${workspaceId}`);
            }
            const latestData = asRecord(latestNode.data);
            if (latestNode.type !== 'material' || latestData?.materialType !== materialType) {
              return { ...errorBody('mutation-rejected', 'node material type changed during media resolution'), reasonCode: 'input_changed' };
            }
            if (isNodeBusy(latestData)) {
              return { ...errorBody('mutation-rejected', 'cannot modify node media while generation is active'), reasonCode: 'node_generating' };
            }
            if (mediaOp === 'relink' && !isRelinkEligible(latestData)) {
              return errorBody('invalid-args', 'patch.relink requires an existing or offline media node; use patch.set_media for empty nodes');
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

            const result = mutateWorkspaceGraph(
              store,
              workspaceId,
              {
                nodePatches: [{
                  nodeId,
                  data: nextData,
                  ...(posResult ? { node: { position: posResult.position } } : {}),
                }],
                ...(incomingEdgeIds.length > 0 ? { removeEdgeIds: incomingEdgeIds } : {}),
              },
              mutationContext(deps),
            );
            if (!result.ok) {
              return errorBody(result.error, result.message);
            }
            return {
              workspace: workspaceSummary(result.snapshot),
              node: result.snapshot.nodes.find((row) => row.id === nodeId),
            };
          });
        }

        const mutation = parseNodeMutation(nodeId, node, spec);
        if ('error' in mutation) return mutation;
        const context = mutationContext(deps);
        const data = mutation.nodePatches?.[0]?.data;
        const params = asRecord(data?.params);
        if (data && params && node.data?.materialType === 'video' && resolveNodeKind({ ...node.data, ...data }) === 'generate') {
          const managed = prepareManagedVideoUpdate(context.catalog, asRecord(node.data.params) ?? {}, params);
          if (managed && 'error' in managed) return managed;
          if (managed) {
            data.params = managed.params;
            data.autoOperationId = null;
          }
        }
        const result = mutateWorkspaceGraph(store, workspaceId, mutation, context);
        if (!result.ok) {
          return {
            ...errorBody(result.error, result.message),
            ...(mutation.orderedSlotSwap && result.reasonCode ? { reasonCode: result.reasonCode } : {}),
          };
        }
        return {
          workspace: workspaceSummary(result.snapshot),
          node: result.snapshot.nodes.find((row) => row.id === nodeId),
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
