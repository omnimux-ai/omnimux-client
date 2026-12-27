/**
 * ResourcePicker 基础类型、常量、展示格式化与纯校验/连线辅助原语（L0 叶模块）。
 */

import type { Edge } from '@xyflow/react';
import type { MaterialType } from '../../types/materialNode.ts';
import { isNodeConnectionValid } from '../../../shared/graph/connectionConfig.ts';
import { readNodeInputSource, type NodeInputSource } from '../../../shared/graph/nodeInputSource.ts';
import type {
  CanvasInputMutation,
  CanvasInputSelectionRequest,
  CanvasMutationRuntimeContext,
  CanvasNode,
} from '../../../shared/graph/canvasInputMutationGateway.ts';
import { resolveMediaPreviewUrl, type MediaAssetLike } from './mediaUrl.ts';
import { materialTypeFromFilename } from '../../../shared/localMedia.ts';
import type { NodeSlotEngineState } from '../../../shared/graph/slotContractTypes.ts';

export type ResourceTypeFilter = 'all' | 'text' | 'image' | 'video' | 'audio' | 'document';
export type ResourcePickerTab = 'canvas' | 'local';
export type ResourcePickerView = 'grid' | 'list';
export type ResourcePickerMode = 'add' | 'replace';

export const MEDIA_TYPES: readonly MaterialType[] = ['image', 'video', 'audio'];
export const IMPORTABLE_TYPES: readonly MaterialType[] = ['image', 'video', 'audio', 'document'];
export const UPSTREAM_GAP_X = 80;
export const UPSTREAM_STACK_Y = 40;
export const IMPORT_STACK_Y = 40;

export interface CanvasResourceItem {
  nodeId: string;
  outputId?: string;
  textContent?: string;
  inUse?: boolean;
  selectable?: boolean;
  reasonCode?: string;
  materialType: MaterialType;
  title: string;
  titleKey?: string;
  previewUrl?: string;
  alreadyConnected: boolean;
  subtitle: string;
  width?: number;
  height?: number;
}

export function pickerCandidateAvailability(item: Pick<CanvasResourceItem, 'inUse' | 'alreadyConnected' | 'selectable'>,
  mode: ResourcePickerMode, allowConnectedSelection: boolean): { isAssigned: boolean; disabled: boolean } {
  const isAssigned = item.inUse === true || (mode === 'add' && item.alreadyConnected && !allowConnectedSelection);
  return { isAssigned, disabled: isAssigned || item.selectable === false };
}

/** Source-selection intent: a cancelled file choice leaves the current selection intact. */
export function updatePickerLocalDrafts(mode: ResourcePickerMode, selectedIds: string[], localFiles: ImportFileDraft[], incoming: ImportFileDraft[]) {
  if (!incoming.length) return { selectedIds, localFiles };
  return mode === 'replace' ? { selectedIds: [], localFiles: [incoming[incoming.length - 1]!] }
    : { selectedIds, localFiles: [...localFiles, ...incoming] };
}

export interface LocalFileDraft {
  id: string;
  name: string;
  mime: string;
  size: number;
  durationSec?: number | null;
  realPath: string;
  relPath?: string;
  sha256?: string;
  materialType: MaterialType;
  documentText?: string;
  /** Transient picker-only metadata. */
  previewUrl?: string;
  fileRevision?: string;
}

/** Project assets carry their owning workspace; they never become native disk paths. */
export interface ProjectFileDraft extends Omit<LocalFileDraft, 'realPath' | 'size' | 'sha256'> {
  relativePath: string;
  workspaceId: string;
  assetId?: string;
  sha256?: string | null;
  size: number | null;
  durationSec?: number | null;
}

export type ImportFileDraft = LocalFileDraft | ProjectFileDraft;

export type PickerSelections = NonNullable<CanvasInputSelectionRequest['selections']>;

export interface ResourcePickerCommitInput {
  nodes: CanvasNode[];
  edges: Edge[];
  catalog?: CanvasMutationRuntimeContext['catalog'];
  targetNodeId: string;
  selectedCanvasNodeIds: string[];
  localFiles: ImportFileDraft[];
  /** T03：装填目标 slot；选中后 pinned 进该槽位而非仅连线。 */
  targetSlot?: string;
  /** Replace this occupant in the current named slot, never an index from a stale view. */
  replaceEdgeId?: string;
  /** 目标 slot 接受的素材类型；不匹配的选中项按 unsupported 预筛。 */
  acceptedTypes?: readonly string[];
  /** 目标 slot 上限（max 1 → 替换；null → 官方未公布上限，追加）。 */
  slotMax?: number | null;
  mode?: 'add' | 'replace';
  targetSlotIndex?: number;
  slotState?: NodeSlotEngineState;
}

export interface ResourcePickerReplaceCommitInput {
  nodes: CanvasNode[];
  edges: Edge[];
  targetNodeId: string;
  targetSlotIndex: number;
  slotState?: NodeSlotEngineState;
  selectedCanvasNodeId?: string;
  localFile?: ImportFileDraft;
}

/**
 * 防重锁判定纯函数：
 * - 如果 item.nodeId 已经被当前节点的某个活跃卡槽占用：
 *   - 若 mode === 'replace' 且正是当前正在被替换的槽位（slotIndex === targetSlotIndex）：标为 isCurrentSlot: true，显示「当前使用中」，置灰不可重选。
 *   - 若被其他槽位占用：标为 isAssigned: true，显示「✓ 已添加」，覆盖半透明遮罩，置灰禁用不可点击。
 * - 如果在当前节点的溢出候选池中：标为可选，显示标签「候选池中」。
 * - 画布上其他未连线节点与本地上传：正常可选。
 */
export function evaluateResourcePickerAvailability(args: {
  item: { nodeId: string; mediaUrl?: string };
  mode: 'add' | 'replace';
  targetSlotIndex?: number;
  slotState?: NodeSlotEngineState;
}): { isAssigned: boolean; isCurrentSlot: boolean; disabled: boolean; badgeLabel?: string } {
  const { item, mode, targetSlotIndex, slotState } = args;

  if (!slotState) {
    return {
      isAssigned: false,
      isCurrentSlot: false,
      disabled: false,
    };
  }

  const activeSlot = slotState.activeSlots.find((s) => s.sourceNodeId === item.nodeId);
  if (activeSlot) {
    if (mode === 'replace' && typeof targetSlotIndex === 'number' && activeSlot.slotIndex === targetSlotIndex) {
      return {
        isAssigned: false,
        isCurrentSlot: true,
        disabled: true,
        badgeLabel: '当前使用中',
      };
    }
    return {
      isAssigned: true,
      isCurrentSlot: false,
      disabled: true,
      badgeLabel: '✓ 已添加',
    };
  }

  const inOverflow = slotState.overflowPool.some((o) => o.sourceNodeId === item.nodeId);
  if (inOverflow) {
    return {
      isAssigned: false,
      isCurrentSlot: false,
      disabled: false,
      badgeLabel: '候选池中',
    };
  }

  return {
    isAssigned: false,
    isCurrentSlot: false,
    disabled: false,
  };
}

export interface ResourcePickerRejection {
  id: string;
  reason: 'already_connected' | 'self' | 'missing' | 'type_contract' | 'unsupported' | 'slot_capacity';
}

export interface ResourcePickerCommitPlan extends CanvasInputMutation {
  hasWork: boolean;
  rejected: ResourcePickerRejection[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

export function nodeData(node: CanvasNode): Record<string, unknown> {
  return isRecord(node.data) ? node.data : {};
}

export function asMaterialType(value: unknown): MaterialType | null {
  if (value === 'text' || value === 'image' || value === 'video' || value === 'audio' || value === 'document') {
    return value;
  }
  return null;
}

export function mimeToMaterialType(mime: string, filename = ''): MaterialType | null {
  const type = materialTypeFromFilename(filename, mime);
  return type && MEDIA_TYPES.includes(type) ? type : null;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function dimensionPair(data: Record<string, unknown>): { width?: number; height?: number } {
  const dims = data.dimensions;
  if (isRecord(dims) && typeof dims.width === 'number' && typeof dims.height === 'number') {
    return { width: dims.width, height: dims.height };
  }
  const width = typeof data.nodeWidth === 'number' ? data.nodeWidth : undefined;
  const height = typeof data.nodeHeight === 'number' ? data.nodeHeight : undefined;
  return { width, height };
}

export function resourceTitle(data: Record<string, unknown>, nodeId: string): string {
  const label = typeof data.label === 'string' ? data.label.trim() : '';
  if (label) return label;
  const content = typeof data.content === 'string' ? data.content.trim() : '';
  if (content) return content;
  return nodeId;
}

export function incomingSourceIds(edges: Edge[], targetNodeId: string): Set<string> {
  const ids = new Set<string>();
  for (const edge of edges) {
    if (edge.target === targetNodeId && edge.source) ids.add(edge.source);
  }
  return ids;
}

/** PM display projection of this current output; never persisted as source metadata. */
export function canvasResourceDisplayName(node: CanvasNode, source = readNodeInputSource(node)): { title: string; titleKey?: string } {
  const data = nodeData(node);
  const currentAsset = Array.isArray(data.mediaAssets)
    ? data.mediaAssets.find(asset => isRecord(asset) && asset.type === source.materialType) as Record<string, unknown> | undefined : undefined;
  const nodeOwnsCurrent = !currentAsset || Boolean(currentAsset.url && currentAsset.url === data.mediaUrl)
    || Boolean(currentAsset.assetId && currentAsset.assetId === data.assetId)
    || Boolean(currentAsset.relativePath && currentAsset.relativePath === data.relativePath)
    || Boolean(currentAsset.path && currentAsset.path === data.realPath);
  const identities = new Set([node.id, source.outputId, data.assetId, data.taskId, currentAsset?.assetId, currentAsset?.outputId]);
  const candidates = [data.label, currentAsset?.title, nodeOwnsCurrent ? data.title : undefined,
    currentAsset?.originalName, nodeOwnsCurrent ? data.originalName : undefined,
    currentAsset?.name, nodeOwnsCurrent ? data.name : undefined];
  const title = candidates.find(value => typeof value === 'string' && value.trim() && !identities.has(value.trim())
    && !/^(?:[a-z][a-z\d+.-]*:\/\/|data:|blob:|\/|[a-z]:[\\/])/i.test(value.trim())) as string | undefined;
  if (title) return { title: title.trim() };
  if (source.materialType === 'text' && source.output.text?.trim()) return { title: source.output.text.trim() };
  return { title: '', titleKey: source.materialType === 'text' ? 'node.type.text' : `panel.slot.${source.materialType}` };
}

export function toCanvasResourceItem(node: CanvasNode, source: NodeInputSource, type: MaterialType, alreadyConnected: boolean,
  availability: Pick<CanvasResourceItem, 'inUse' | 'selectable' | 'reasonCode'> = {}): CanvasResourceItem {
  const data = nodeData(node);
  const size = dimensionPair(data);
  return {
    nodeId: node.id, outputId: source.outputId, textContent: source.output.text,
    materialType: type, ...canvasResourceDisplayName(node, source), ...availability, alreadyConnected,
    previewUrl: resolveMediaPreviewUrl(type, data.mediaAssets as MediaAssetLike[] | undefined,
      typeof data.mediaUrl === 'string' ? data.mediaUrl : undefined),
    subtitle: type === 'text' ? source.output.text ?? '' : size.width && size.height ? `${size.width} × ${size.height}` : '',
    ...size,
  };
}

export function pickerReasonKey(reasonCode?: string): string {
  switch (reasonCode) {
    case 'catalog_unavailable': case 'unknown_model': case 'not_listed': return 'input.reason.catalog';
    case 'input_waiting': return 'input.reason.waiting';
    case 'input_unavailable': case 'missing_node': case 'input_changed': return 'input.reason.unavailable';
    case 'slot_capacity': return 'input.reason.capacity';
    case 'mime_unsupported': return 'input.reason.format';
    case 'size_exceeded': return 'input.reason.size';
    case 'duration_exceeded': return 'input.reason.duration';
    case 'prompt_required': return 'input.reason.body';
    case 'min_unsatisfied': return 'input.reason.required';
    case 'mime_unknown': return 'input.reason.unknownFormat';
    case 'route_plan_required': case 'operation_confirmation_required': return 'input.reason.sameMethod';
    default: return 'input.reason.incompatible';
  }
}

export function filterCanvasResources(
  items: CanvasResourceItem[],
  query: string,
  typeFilter: ResourceTypeFilter,
): CanvasResourceItem[] {
  const needle = query.trim().toLowerCase();
  return items.filter((item) => {
    if (typeFilter !== 'all' && item.materialType !== typeFilter) return false;
    if (!needle) return true;
    return (
      item.title.toLowerCase().includes(needle)
      || item.nodeId.toLowerCase().includes(needle)
      || item.subtitle.toLowerCase().includes(needle)
    );
  });
}

export function edgeDraft(source: string, target: string, targetSlot?: string) {
  return {
    source,
    sourceHandle: 'out',
    target,
    targetHandle: 'in',
    ...(targetSlot ? { data: { targetSlot } } : {}),
  };
}

export function canConnect(source: CanvasNode, target: CanvasNode): boolean {
  return isNodeConnectionValid(source, target);
}
