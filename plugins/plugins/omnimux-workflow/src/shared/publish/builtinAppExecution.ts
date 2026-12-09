/**
 * Built-in & published AI application execution bridge shared by HTTP routes and HeadlessExecutionSeam.
 *
 * Keeps a single source of truth for:
 * - Validating workspaceId against path traversal / invalid IDs
 * - Resolving executable snapshots & publish plans for built-in official apps from PRESET_WORKFLOW_MAP
 * - Extracting/validating user media inputs (raw URLs & product-picker JSON payloads) fail-closed
 * - Applying form inputs, params.* mappings, and __model__ overrides onto graph nodes
 */

import type {
  FieldMappingEntry,
  PublishInput,
  PublishOutput,
  PublishOutputType,
  PublishPlan,
} from '../../canvas/editor/components/publish/publishTypes.ts';
import type { CapabilityCatalog } from '../api.ts';
import { findDefaultChannelGroup } from '../validation/channelRouting.ts';
import { groupMatchesEffectiveVideoVersion } from '../validation/lineConstraints.ts';
import { PRESET_WORKFLOW_MAP } from './presetWorkflows.ts';
import {
  normalizeWorkflowTopology,
  type PresetWorkflowEdge,
  type PresetWorkflowNode,
} from './topology.ts';

export const BUILTIN_APP_WORKSPACE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
export const STORAGE_WORKSPACE_ID_RE = /^ws_[a-zA-Z0-9_-]{1,128}$/;

export interface ResolvedAppExecutionManifest {
  appId?: string;
  version?: string;
  metadata?: {
    name?: string;
    category?: string;
    [key: string]: unknown;
  };
  workflowBinding?: {
    workspaceId?: string;
    workflowVersion?: number;
    snapshot?: {
      nodes?: PresetWorkflowNode[];
      edges?: PresetWorkflowEdge[];
    };
  };
  fieldMappings?: Record<string, FieldMappingEntry>;
  publishPlan?: PublishPlan;
}

export interface ResolvedAppExecutionRequest {
  ok: true;
  appId?: string;
  workspaceId: string;
  snapshot: {
    nodes: PresetWorkflowNode[];
    edges: PresetWorkflowEdge[];
  };
  publishPlan: PublishPlan;
  fieldMappings?: Record<string, FieldMappingEntry>;
  outputNodeIds: string[];
  isBuiltinPreset: boolean;
}

export interface RejectedAppExecutionRequest {
  ok: false;
  status: number;
  error: string;
  message: string;
}

export class AppExecutionInputError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'AppExecutionInputError';
    this.code = code;
  }
}

export function isValidAppWorkspaceId(workspaceId: unknown): workspaceId is string {
  return typeof workspaceId === 'string' && BUILTIN_APP_WORKSPACE_ID_RE.test(workspaceId);
}

/**
 * Normalize an incoming app workspaceId into the storage-canonical `ws_*` format
 * enforced by WorkspaceStore / ProjectAssetsStore / canvasFiles.
 * Legacy built-in manifests carry `ws-app-creatify-*`; mapping the leading hyphen
 * keeps disk layout 100% aligned with security regexes without relaxing them.
 */
export function toExecutionWorkspaceId(rawWorkspaceId: string): string {
  const trimmed = String(rawWorkspaceId || '').trim();
  if (!trimmed || trimmed === 'ws_' || trimmed === 'ws-') {
    throw new AppExecutionInputError('invalid-workspace-id', '工作区标识格式无效');
  }
  if (STORAGE_WORKSPACE_ID_RE.test(trimmed)) return trimmed;
  const converted = trimmed.startsWith('ws-')
    ? `ws_${trimmed.slice(3)}`
    : `ws_${trimmed}`;
  if (!STORAGE_WORKSPACE_ID_RE.test(converted) || converted === 'ws_') {
    throw new AppExecutionInputError('invalid-workspace-id', '工作区标识格式无效');
  }
  return converted;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

const UNSAFE_PROP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function toSafeMediaUrl(candidate: string): string {
  const trimmed = candidate.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return '';
  if (trimmed.startsWith('/')) {
    if (
      trimmed.startsWith('//') ||
      trimmed.includes('\\') ||
      /%2e/i.test(trimmed) ||
      trimmed.split('/').some((seg) => seg === '..')
    ) {
      return '';
    }
    return trimmed;
  }
  if (
    /^data:(?:image\/(?:png|jpe?g|webp|gif|bmp)|video\/(?:mp4|webm|quicktime)|audio\/(?:mpeg|mp3|wav|ogg|aac));base64,[a-z0-9+/=]+$/i.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.username || parsed.password) return '';
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return trimmed;
      }
    } catch {
      return '';
    }
  }
  return '';
}

/**
 * Extract and validate a media URL from either a plain URL string or the JSON-encoded
 * product-picker / uploader payload produced by `AppTab.jsx`.
 */
export function extractMediaInputUrl(
  raw: unknown,
): { ok: true; url: string } | { ok: false; error: string } {
  let candidate = '';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: false, error: '媒体输入链接不能为空' };
    }
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (isPlainRecord(parsed)) {
          const inner = parsed.url ?? parsed.preview;
          candidate = typeof inner === 'string' ? inner.trim() : '';
        }
      } catch {
        return { ok: false, error: '媒体输入载荷格式无效' };
      }
    } else {
      candidate = trimmed;
    }
  } else if (isPlainRecord(raw)) {
    const inner = raw.url ?? raw.preview;
    candidate = typeof inner === 'string' ? inner.trim() : '';
  }

  if (!candidate) {
    return { ok: false, error: '媒体输入缺少可用的链接地址' };
  }
  const safe = toSafeMediaUrl(candidate);
  if (!safe) {
    return {
      ok: false,
      error: '媒体链接不受支持，仅允许 http(s)://、站内素材路径或 base64 数据，本地临时 blob 链接需先上传',
    };
  }
  return { ok: true, url: safe };
}

function isGenerateNode(node: PresetWorkflowNode): boolean {
  const data = isPlainRecord(node.data) ? node.data : {};
  if (data.isSlot || data.slotRole) return false;
  if (node.id.startsWith('node-slot-')) return false;
  return (
    data.nodeKind === 'generate' ||
    Boolean(data.model) ||
    Boolean(data.outputCapabilityId) ||
    data.selectedTool === 'omnimux_video_submit' ||
    data.selectedTool === 'text-to-text'
  );
}

function toOutputType(node: PresetWorkflowNode): PublishOutputType {
  const data = isPlainRecord(node.data) ? node.data : {};
  const raw = String(data.materialType ?? data.type ?? node.type ?? 'video').toLowerCase();
  if (raw === 'image' || raw === 'video' || raw === 'audio' || raw === 'text' || raw === 'table') {
    return raw;
  }
  return 'video';
}

function mapTargetFieldToSlotId(entry: FieldMappingEntry | undefined): string {
  const target = typeof entry?.targetField === 'string' ? entry.targetField.trim() : '';
  if (target) return target;
  if (entry?.mappingType === 'media') return 'mediaUrl';
  if (entry?.mappingType === 'text') return 'content';
  return 'param';
}

function derivePresetPublishPlan(
  appId: string,
  nodes: PresetWorkflowNode[],
  edges: PresetWorkflowEdge[],
  fieldMappings?: Record<string, FieldMappingEntry>,
): PublishPlan {
  const nonGroupNodes = nodes.filter((node) => node.type !== 'group');
  const nodeIds = nonGroupNodes.map((node) => node.id);
  const incomingTargets = new Set(edges.map((edge) => edge.target));
  const outgoingSources = new Set(edges.map((edge) => edge.source));

  const entryNodeIds = nonGroupNodes
    .filter((node) => !incomingTargets.has(node.id) || Boolean(node.data?.isSlot))
    .map((node) => node.id);

  let outputNodes = nonGroupNodes.filter(
    (node) => !outgoingSources.has(node.id) && isGenerateNode(node),
  );
  if (outputNodes.length === 0) {
    outputNodes = nonGroupNodes.filter(isGenerateNode);
  }
  if (outputNodes.length === 0 && nonGroupNodes.length > 0) {
    outputNodes = [nonGroupNodes[nonGroupNodes.length - 1]!];
  }
  const outputNodeIds = outputNodes.map((node) => node.id);

  const inputs: PublishInput[] = [];
  if (fieldMappings) {
    for (const [key, entry] of Object.entries(fieldMappings)) {
      if (!entry || typeof entry.nodeId !== 'string' || !entry.nodeId.trim()) continue;
      inputs.push({
        key,
        workflowId: 'preset-main',
        nodeId: entry.nodeId,
        capabilityId: typeof entry.mappingType === 'string' ? entry.mappingType : 'slot',
        slotId: mapTargetFieldToSlotId(entry),
        widget: entry.widget,
        required: Boolean(entry.required),
        label: entry.label ?? key,
        ...(entry.defaultValue !== undefined ? { sampleValue: entry.defaultValue } : {}),
      });
    }
  }

  const outputs: PublishOutput[] = outputNodes.map((node) => ({
    workflowId: 'preset-main',
    nodeId: node.id,
    capabilityId:
      typeof node.data?.outputCapabilityId === 'string'
        ? node.data.outputCapabilityId
        : typeof node.data?.selectedTool === 'string'
          ? node.data.selectedTool
          : toOutputType(node),
    outputType: toOutputType(node),
  }));

  return {
    groupId: appId,
    workflows: [
      {
        workflowId: 'preset-main',
        nodeIds,
        entryNodeIds,
        outputNodeIds,
      },
    ],
    inputs,
    outputs,
    graphHash: `preset:${appId}`,
  };
}

/**
 * Resolve execution graph and publishPlan from either a published manifest snapshot
 * or an official built-in preset app manifest (`PRESET_WORKFLOW_MAP`).
 */
export function resolveAppExecutionRequest(
  rawManifest: unknown,
): ResolvedAppExecutionRequest | RejectedAppExecutionRequest {
  if (!isPlainRecord(rawManifest)) {
    return { ok: false, status: 400, error: 'invalid-manifest', message: '应用 manifest 缺少执行所需快照' };
  }
  const manifest = rawManifest as ResolvedAppExecutionManifest;
  const appId = typeof manifest.appId === 'string' ? manifest.appId.trim() : '';
  const workspaceId = typeof manifest.workflowBinding?.workspaceId === 'string'
    ? manifest.workflowBinding.workspaceId.trim()
    : '';

  if (workspaceId && !isValidAppWorkspaceId(workspaceId)) {
    return { ok: false, status: 400, error: 'invalid-workspace-id', message: '工作区标识格式无效' };
  }

  const explicitSnapshot = manifest.workflowBinding?.snapshot;
  const explicitPlan = manifest.publishPlan;

  if (
    workspaceId &&
    explicitSnapshot &&
    Array.isArray(explicitSnapshot.nodes) &&
    explicitSnapshot.nodes.length > 0 &&
    explicitPlan
  ) {
    const normalized = normalizeWorkflowTopology(
      structuredClone(explicitSnapshot.nodes),
      structuredClone(Array.isArray(explicitSnapshot.edges) ? explicitSnapshot.edges : []),
    );
    const outputNodeIds = Array.isArray(explicitPlan.outputs)
      ? explicitPlan.outputs.map((out) => out.nodeId).filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    return {
      ok: true,
      ...(appId ? { appId } : {}),
      workspaceId,
      snapshot: normalized,
      publishPlan: explicitPlan,
      ...(manifest.fieldMappings ? { fieldMappings: manifest.fieldMappings } : {}),
      outputNodeIds,
      isBuiltinPreset: false,
    };
  }

  const preset = appId ? PRESET_WORKFLOW_MAP[appId] : undefined;
  if (workspaceId && preset && Array.isArray(preset.nodes) && preset.nodes.length > 0) {
    let executionWorkspaceId = '';
    try {
      executionWorkspaceId = toExecutionWorkspaceId(workspaceId);
    } catch {
      return { ok: false, status: 400, error: 'invalid-workspace-id', message: '工作区标识格式无效' };
    }
    const normalized = normalizeWorkflowTopology(
      structuredClone(preset.nodes),
      structuredClone(preset.edges),
    );
    const publishPlan = derivePresetPublishPlan(appId, normalized.nodes, normalized.edges, manifest.fieldMappings);
    const outputNodeIds = publishPlan.outputs.map((out) => out.nodeId);
    return {
      ok: true,
      appId,
      workspaceId: executionWorkspaceId,
      snapshot: normalized,
      publishPlan,
      ...(manifest.fieldMappings ? { fieldMappings: manifest.fieldMappings } : {}),
      outputNodeIds,
      isBuiltinPreset: true,
    };
  }

  return { ok: false, status: 400, error: 'invalid-manifest', message: '应用 manifest 缺少执行所需快照' };
}

function assignNodeField(
  node: PresetWorkflowNode,
  targetField: string,
  mappingType: string | undefined,
  value: unknown,
): void {
  const data = (node.data ??= {});
  if (targetField === 'content' || targetField === 'prompt') {
    const text = String(value);
    data.content = text;
    if (targetField === 'prompt' || data.prompt !== undefined || data.materialType === 'text') {
      data.prompt = text;
    }
    return;
  }

  if (targetField === 'mediaUrl' || mappingType === 'media') {
    const extracted = extractMediaInputUrl(value);
    if (!extracted.ok) {
      throw new AppExecutionInputError('invalid-media-url', extracted.error);
    }
    data.mediaUrl = extracted.url;
    delete data.relativePath;
    delete data.relPath;
    delete data.realPath;
    delete data.assetId;
    if (Array.isArray(data.mediaAssets)) {
      delete data.mediaAssets;
    }
    return;
  }

  const paramMatch = /^(?:data\.)?params\.(.+)$/.exec(targetField);
  if (paramMatch && paramMatch[1]) {
    const paramPath = paramMatch[1];
    if (UNSAFE_PROP_KEYS.has(paramPath)) return;
    const params = isPlainRecord(data.params) ? { ...data.params } : {};
    params[paramPath] = value;
    data.params = params;
    return;
  }

  if (UNSAFE_PROP_KEYS.has(targetField)) return;
  const capabilityInputs = isPlainRecord(data.capabilityInputs) ? { ...data.capabilityInputs } : {};
  data.capabilityInputs = { ...capabilityInputs, [targetField]: value };
}

/**
 * Apply app form inputs, fieldMappings (`params.*` / `mediaUrl` / `content`), and `__model__`
 * onto resolved execution graph nodes in-place.
 */
export function applyAppExecutionInputs(
  nodes: PresetWorkflowNode[],
  options: {
    publishPlan?: PublishPlan;
    fieldMappings?: Record<string, FieldMappingEntry>;
    inputs?: Record<string, unknown>;
  },
): void {
  const { publishPlan, fieldMappings, inputs } = options;
  if (!inputs || !isPlainRecord(inputs)) return;

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const handledKeys = new Set<string>();

  if (publishPlan && Array.isArray(publishPlan.inputs)) {
    for (const input of publishPlan.inputs) {
      const value = inputs[input.key];
      if (value === undefined || value === null) continue;
      handledKeys.add(input.key);
      const node = byId.get(input.nodeId);
      if (!node) continue;
      const mapping = fieldMappings?.[input.key];
      assignNodeField(node, input.slotId, mapping?.mappingType, value);
      const data = (node.data ??= {});
      if (!data.outputCapabilityId && input.capabilityId && !input.slotId.startsWith('params.') && !['media', 'text', 'param', 'slot'].includes(input.capabilityId)) {
        data.outputCapabilityId = input.capabilityId;
      }
    }
  }

  if (fieldMappings) {
    for (const [key, mapping] of Object.entries(fieldMappings)) {
      if (handledKeys.has(key)) continue;
      const value = inputs[key];
      if (value === undefined || value === null) continue;
      if (!mapping || typeof mapping.nodeId !== 'string') continue;
      const node = byId.get(mapping.nodeId);
      if (!node) continue;
      assignNodeField(node, mapTargetFieldToSlotId(mapping), mapping.mappingType, value);
    }
  }

  const modelOverride = typeof inputs.__model__ === 'string' ? inputs.__model__.trim() : '';
  if (modelOverride) {
    const genNodes = nodes.filter(isGenerateNode);
    for (const node of genNodes) {
      const data = (node.data ??= {});
      const prevModel = typeof data.model === 'string'
        ? data.model
        : isPlainRecord(data.params) && typeof data.params.model === 'string'
          ? data.params.model
          : '';
      const params = isPlainRecord(data.params) ? { ...data.params } : {};
      data.model = modelOverride;
      params.model = modelOverride;
      if (prevModel && prevModel !== modelOverride && params.routing !== undefined) {
        delete params.routing;
      }
      data.params = params;
    }
  }
}

/**
 * For official built-in presets running against a managed video catalog (`effectiveVideoVersion`),
 * bind the catalog's unambiguous `default: true` channel group when the node has no saved routing.
 * Fails closed (leaves routing unset -> `line_selection_required`) if no unique default exists.
 */
export function applyDefaultManagedLineForPreset(
  nodes: PresetWorkflowNode[],
  catalog: CapabilityCatalog | null | undefined,
): void {
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  if (models.length === 0) return;

  for (const node of nodes) {
    if (!isGenerateNode(node)) continue;
    const data = isPlainRecord(node.data) ? node.data : null;
    if (!data) continue;
    const outputType = String(data.materialType ?? data.type ?? '').toLowerCase();
    if (outputType !== 'video') continue;
    const params = isPlainRecord(data.params) ? data.params : {};
    if (params.routing !== undefined) continue;

    const modelId = typeof params.model === 'string' && params.model.trim()
      ? params.model.trim()
      : typeof data.model === 'string' && data.model.trim()
        ? data.model.trim()
        : catalog?.defaults?.video;
    if (!modelId) continue;

    const model = models.find(
      (candidate) => candidate.id === modelId || candidate.aliases?.includes(modelId),
    );
    if (!model || model.effectiveVideoVersion === undefined) continue;

    const validGroups = (model.channelGroups ?? []).filter((group) =>
      groupMatchesEffectiveVideoVersion(group, model.effectiveVideoVersion!),
    );
    const defaultGroup = findDefaultChannelGroup(validGroups);
    if (!defaultGroup) continue;

    data.params = {
      ...params,
      routing: { channelGroupId: defaultGroup.id },
    };
  }
}
