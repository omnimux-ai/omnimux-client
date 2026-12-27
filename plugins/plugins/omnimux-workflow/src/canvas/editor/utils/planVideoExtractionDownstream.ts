/**
 * 文本节点「提取素材」下游节点规划工具。
 *
 * 契约（统一工具栏派生规范）：
 * - 阶段一 `planVideoExtractionProvisioning`：
 *   - 工具栏点击（未传 existingNodeId）：始终新建独立占位视频节点（running + generating + out->in 连线），
 *     通过 findDerivedDownstreamPosition 在源文本右侧查找无重叠槽位，支持父分组继承与扩张；
 *   - 卡片内重试/重新提取（传入 existingNodeId）：就地将该节点置回 running，不新建重复节点。
 * - 阶段二 `planVideoExtractionSettlement`：
 *   - 失败：就地将 targetNodeId 置为 error + failed，保留 sourceTextNodeId 与 sourceUrl；
 *   - 单视频成功：就地将 targetNodeId 置为 ready + completed 并回填持久化媒体字段；
 *   - 图文轮播成功（1~N 张图 + 可选背景音频）：只移除 [targetNodeId] 占位卡及其关联连线
 *     （绝不误删同源其它提取节点！），在占位卡位置展开轮播图节点网格（≥2 张且不在父分组内时自动打包 GroupNode）。
 * - 保留 `planVideoExtractionDownstream` 兼容直接传结果的一步式规划调用。
 */

import {
  calculateGroupBounds,
  DEFAULT_GROUP_COLOR,
  resolveNodeDimensions,
  toRelativeCoordinates,
} from './nodeVisualMath.ts';
import { findDerivedDownstreamPosition } from './toolbarDerivedTaskContract.ts';

export const VIDEO_EXTRACTION_ORIGIN = 'video_extraction';
export const VIDEO_EXTRACTION_SOURCE_HANDLE = 'out';
export const VIDEO_EXTRACTION_TARGET_HANDLE = 'in';
export const VIDEO_EXTRACTION_DOWNSTREAM_GAP = 120;
export const CAROUSEL_GRID_COLS = 3;
export const CAROUSEL_GRID_COL_GAP = 40;
export const CAROUSEL_GRID_ROW_GAP = 64;

export interface VideoExtractionGraphNode {
  id: string;
  type?: string;
  parentId?: string;
  width?: number;
  height?: number;
  style?: object;
  data?: Record<string, unknown>;
  position?: { x: number; y: number };
  selected?: boolean;
}

export interface VideoExtractionGraphEdge {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface ExtractedCarouselImageData {
  imagePath: string;
  mediaUrl: string;
  previewUrl: string;
  mimeType?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  index?: number;
}

export interface ExtractedCarouselAudioData {
  audioPath: string;
  mediaUrl: string;
  previewUrl: string;
  title?: string;
  duration?: number;
  format?: string;
  mimeType?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
}

export interface ExtractedVideoOutputData {
  mediaKind?: 'video' | 'carousel';
  videoPath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType?: string;
  title?: string;
  duration?: number;
  coverUrl?: string;
  images?: ExtractedCarouselImageData[];
  audio?: ExtractedCarouselAudioData;
}

export interface PlanVideoExtractionProvisioningInput {
  textNodeId: string;
  textPosition: { x: number; y: number };
  textNodeWidth: number;
  parentGroupId?: string;
  sourceUrl?: string;
  label?: string;
  runningMessage?: string;
  existingNodeId?: string;
  currentNodes: VideoExtractionGraphNode[];
  currentEdges: VideoExtractionGraphEdge[];
  createNodeId?: () => string;
  isNodeActive?: (nodeId: string) => boolean;
}

export interface VideoExtractionProvisionPlan {
  mode: 'create' | 'update' | 'noop';
  targetNodeId: string;
  addNodes: VideoExtractionCreatedNode[];
  addEdges: VideoExtractionGraphEdge[];
  nodePatches: VideoExtractionNodePatch[];
}

export interface PlanVideoExtractionSettlementInput {
  targetNodeId: string;
  textNodeId: string;
  textPosition?: { x: number; y: number };
  textNodeWidth?: number;
  placeholderPosition?: { x: number; y: number };
  parentGroupId?: string;
  sourceUrl?: string;
  videoResult?: ExtractedVideoOutputData;
  error?: string;
  label?: string;
  imageLabelPrefix?: string;
  audioLabel?: string;
  groupLabel?: string;
  currentNodes?: VideoExtractionGraphNode[];
  currentEdges?: VideoExtractionGraphEdge[];
  createNodeId?: () => string;
  createGroupId?: () => string;
}

export interface PlanVideoExtractionDownstreamInput {
  textNodeId: string;
  textPosition: { x: number; y: number };
  textNodeWidth: number;
  videoResult: ExtractedVideoOutputData;
  /** 新节点标题（调用方传 i18n 文案），缺省「提取素材」或作品标题。 */
  label?: string;
  imageLabelPrefix?: string;
  audioLabel?: string;
  groupLabel?: string;
  /** 源文本节点所在的分组；新节点必须继承，否则按组执行/发布识别不到。 */
  parentGroupId?: string;
  currentNodes: VideoExtractionGraphNode[];
  currentEdges: VideoExtractionGraphEdge[];
  createNodeId?: () => string;
  createGroupId?: () => string;
}

export interface VideoExtractionNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}

export interface VideoExtractionCreatedNode {
  id: string;
  type: 'material' | 'group';
  position: { x: number; y: number };
  selected: boolean;
  width?: number;
  height?: number;
  style?: Record<string, unknown>;
  parentId?: string;
  extent?: 'parent';
  data: Record<string, unknown>;
}

export interface VideoExtractionDownstreamPlan {
  mode: 'create' | 'update';
  targetNodeId: string;
  addNodes: VideoExtractionCreatedNode[];
  addEdges: VideoExtractionGraphEdge[];
  nodePatches: VideoExtractionNodePatch[];
  removeNodeIds?: string[];
  removeEdgeIds?: string[];
}

function isVideoExtractionDownstreamNode(
  node: VideoExtractionGraphNode,
  textNodeId: string,
): boolean {
  const data = node.data;
  if (!data) return false;
  if (data.origin !== VIDEO_EXTRACTION_ORIGIN) return false;
  if (data.materialType !== undefined && data.materialType !== 'video') return false;
  return data.sourceTextNodeId === textNodeId;
}

function collectExistingExtractionArtifacts(
  currentNodes: VideoExtractionGraphNode[],
  currentEdges: VideoExtractionGraphEdge[],
  textNodeId: string,
): { removeNodeIds: string[]; removeEdgeIds: string[] } {
  const ownedNodes = currentNodes.filter(
    (node) => node.data?.origin === VIDEO_EXTRACTION_ORIGIN && node.data?.sourceTextNodeId === textNodeId,
  );
  if (ownedNodes.length === 0) {
    return { removeNodeIds: [], removeEdgeIds: [] };
  }
  const removeNodeSet = new Set(ownedNodes.map((n) => n.id));
  for (const node of currentNodes) {
    if (node.parentId && removeNodeSet.has(node.parentId)) {
      removeNodeSet.add(node.id);
    }
  }
  const removeEdgeIds = currentEdges
    .filter((edge) => edge.id && (removeNodeSet.has(edge.source) || removeNodeSet.has(edge.target)))
    .map((edge) => edge.id as string);
  return {
    removeNodeIds: Array.from(removeNodeSet),
    removeEdgeIds,
  };
}

function collectSinglePlaceholderRemoval(
  currentEdges: VideoExtractionGraphEdge[],
  placeholderNodeId: string,
): { removeNodeIds: string[]; removeEdgeIds: string[] } {
  const removeEdgeIds = currentEdges
    .filter((edge) => edge.id && (edge.source === placeholderNodeId || edge.target === placeholderNodeId))
    .map((edge) => edge.id as string);
  return {
    removeNodeIds: [placeholderNodeId],
    removeEdgeIds,
  };
}

function edgeBetween(source: string, target: string): VideoExtractionGraphEdge {
  return {
    id: `edge_${source}_${target}`,
    source,
    target,
    sourceHandle: VIDEO_EXTRACTION_SOURCE_HANDLE,
    targetHandle: VIDEO_EXTRACTION_TARGET_HANDLE,
  };
}

function hasDrawableEdge(
  edges: VideoExtractionGraphEdge[],
  source: string,
  target: string,
): boolean {
  return edges.some(
    (edge) =>
      edge.source === source &&
      edge.target === target &&
      (edge.sourceHandle === undefined ||
        edge.sourceHandle === null ||
        edge.sourceHandle === VIDEO_EXTRACTION_SOURCE_HANDLE) &&
      (edge.targetHandle === undefined ||
        edge.targetHandle === null ||
        edge.targetHandle === VIDEO_EXTRACTION_TARGET_HANDLE),
  );
}

/**
 * 源文本已在已有 GroupNode 内时，按组内全部保留子节点（含本次新增子节点）重新计算父组包围盒。
 * 因为父组自身位置保持不变，组内本地原点为 (0, 0)，所需宽高必须覆盖 `bounds.x + bounds.width`
 * 与 `bounds.y + bounds.height`（等价于 `maxX + padding` / `maxY + padding`），不能丢弃偏移量。
 */
export function buildParentGroupExpansionPatch(
  currentNodes: VideoExtractionGraphNode[],
  parentGroupId: string | undefined,
  addedNodes: VideoExtractionCreatedNode[],
  removeNodeIds: string[],
): VideoExtractionNodePatch | null {
  if (!parentGroupId) return null;
  const groupNode = currentNodes.find((node) => node.id === parentGroupId && node.type === 'group');
  if (!groupNode) return null;

  const removedSet = new Set(removeNodeIds);
  const existingChildIds = (
    Array.isArray(groupNode.data?.nodeIds) ? (groupNode.data.nodeIds as string[]) : []
  ).filter((cid) => !removedSet.has(cid));
  const addedGroupChildren = addedNodes.filter(
    (node) => node.parentId === parentGroupId && node.type !== 'group',
  );
  const nextChildIds = Array.from(new Set([
    ...existingChildIds,
    ...addedGroupChildren.map((node) => node.id),
  ]));
  const childNodes = currentNodes.filter((node) => (
    node.parentId === parentGroupId
    && node.type !== 'group'
    && !removedSet.has(node.id)
  ));
  const bounds = calculateGroupBounds(
    [...childNodes, ...addedGroupChildren].map((node) => ({
      ...node,
      position: node.position ?? { x: 0, y: 0 },
    })),
    32,
    { includeHeaderOffset: false },
  );
  const requiredWidth = Math.ceil(bounds.x + bounds.width);
  const requiredHeight = Math.ceil(bounds.y + bounds.height);
  const currentWidth = Number(groupNode.width) || 0;
  const currentHeight = Number(groupNode.height) || 0;
  const nextWidth = Math.max(currentWidth, requiredWidth, bounds.width);
  const nextHeight = Math.max(currentHeight, requiredHeight, bounds.height);
  const isCollapsed = Boolean(groupNode.data?.isCollapsed);

  return {
    nodeId: groupNode.id,
    data: {
      nodeIds: nextChildIds,
      minWidth: nextWidth,
      minHeight: nextHeight,
      expandedBounds: { width: nextWidth, height: nextHeight },
    },
    ...(isCollapsed
      ? {}
      : {
          node: {
            width: nextWidth,
            height: nextHeight,
            style: { ...(groupNode.style || {}), width: nextWidth, height: nextHeight },
          },
        }),
  };
}

function truncateGroupTitle(rawTitle: string, fallback: string): string {
  const clean = rawTitle.trim().replace(/\s+/g, ' ');
  if (!clean) return fallback;
  return clean.length > 24 ? `${clean.slice(0, 23)}…` : clean;
}

function buildCarouselExpansion(input: {
  textNodeId: string;
  startX: number;
  startY: number;
  parentGroupId?: string;
  sourceUrl?: string;
  videoResult: ExtractedVideoOutputData;
  label?: string;
  imageLabelPrefix?: string;
  audioLabel?: string;
  groupLabel?: string;
  currentNodes: VideoExtractionGraphNode[];
  removeNodeIds: string[];
  removeEdgeIds: string[];
  createNodeId?: () => string;
  createGroupId?: () => string;
}): VideoExtractionDownstreamPlan | null {
  const validImages = (input.videoResult.images ?? []).filter((img) => Boolean(img?.mediaUrl));
  if (validImages.length === 0) return null;

  const imgDim = resolveNodeDimensions({ type: 'material', data: { materialType: 'image' }, position: { x: 0, y: 0 } });
  const cols = Math.min(CAROUSEL_GRID_COLS, validImages.length);
  const imageLabelPrefix = input.imageLabelPrefix || '图';
  const audioLabel = input.audioLabel || '背景音频';
  const groupLabel = input.groupLabel || '提取素材';

  const rawChildren: VideoExtractionCreatedNode[] = validImages.map((img, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const id =
      input.createNodeId?.()
      ?? `node_extract_img_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`;
    return {
      id,
      type: 'material',
      position: {
        x: input.startX + col * (imgDim.width + CAROUSEL_GRID_COL_GAP),
        y: input.startY + row * (imgDim.height + CAROUSEL_GRID_ROW_GAP),
      },
      selected: false,
      data: (() => {
        const rel = img.relativePath || img.relPath;
        return {
          materialType: 'image',
          nodeKind: 'import',
          tool: 'import',
          selectedTool: 'import',
          origin: VIDEO_EXTRACTION_ORIGIN,
          extractedRole: 'carousel_image',
          carouselIndex: i,
          sourceTextNodeId: input.textNodeId,
          ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
          label: `${imageLabelPrefix} ${i + 1}`,
          status: 'ready',
          executionStatus: 'completed',
          isMissing: false,
          ...(rel
            ? {
                relativePath: rel,
                relPath: rel,
                ...(img.sha256 ? { sha256: img.sha256 } : {}),
                ...(img.assetId ? { assetId: img.assetId } : {}),
                ...(img.sizeBytes !== undefined ? { sizeBytes: img.sizeBytes } : {}),
                ...(img.mimeType ? { mimeType: img.mimeType } : {}),
              }
            : { realPath: img.imagePath }),
          mediaUrl: img.mediaUrl,
          previewUrl: img.previewUrl || img.mediaUrl,
          mediaAssets: [
            {
              type: 'image',
              url: img.mediaUrl,
              ...(rel ? { relativePath: rel, relPath: rel } : { path: img.imagePath }),
              ...(img.sha256 ? { sha256: img.sha256 } : {}),
              ...(img.assetId ? { assetId: img.assetId } : {}),
              ...(img.mimeType ? { mimeType: img.mimeType } : {}),
              ...(img.sizeBytes !== undefined ? { sizeBytes: img.sizeBytes } : {}),
            },
          ],
          params: {},
        };
      })(),
    };
  });

  if (input.videoResult.audio?.mediaUrl) {
    const audio = input.videoResult.audio;
    const imageRows = Math.ceil(validImages.length / cols);
    const audioY = input.startY + imageRows * (imgDim.height + CAROUSEL_GRID_ROW_GAP);
    const audioId =
      input.createNodeId?.()
      ?? `node_extract_aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    rawChildren.push({
      id: audioId,
      type: 'material',
      position: { x: input.startX, y: audioY },
      selected: false,
      data: (() => {
        const rel = audio.relativePath || audio.relPath;
        return {
          materialType: 'audio',
          nodeKind: 'import',
          tool: 'import',
          selectedTool: 'import',
          origin: VIDEO_EXTRACTION_ORIGIN,
          extractedRole: 'carousel_audio',
          sourceTextNodeId: input.textNodeId,
          ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
          label: audio.title || audioLabel,
          status: 'ready',
          executionStatus: 'completed',
          isMissing: false,
          ...(rel
            ? {
                relativePath: rel,
                relPath: rel,
                ...(audio.sha256 ? { sha256: audio.sha256 } : {}),
                ...(audio.assetId ? { assetId: audio.assetId } : {}),
                ...(audio.sizeBytes !== undefined ? { sizeBytes: audio.sizeBytes } : {}),
                ...(audio.mimeType ? { mimeType: audio.mimeType } : {}),
              }
            : { realPath: audio.audioPath }),
          mediaUrl: audio.mediaUrl,
          previewUrl: audio.previewUrl || audio.mediaUrl,
          mediaAssets: [
            {
              type: 'audio',
              url: audio.mediaUrl,
              ...(rel ? { relativePath: rel, relPath: rel } : { path: audio.audioPath }),
              ...(audio.sha256 ? { sha256: audio.sha256 } : {}),
              ...(audio.assetId ? { assetId: audio.assetId } : {}),
              ...(audio.mimeType ? { mimeType: audio.mimeType } : {}),
              ...(audio.sizeBytes !== undefined ? { sizeBytes: audio.sizeBytes } : {}),
              ...(typeof audio.duration === 'number' ? { durationSec: audio.duration } : {}),
            },
          ],
          duration: audio.duration,
          format: audio.format,
          params: {},
        };
      })(),
    });
  }

  const addEdges = rawChildren.map((child) => edgeBetween(input.textNodeId, child.id));
  let addNodes: VideoExtractionCreatedNode[];
  let targetNodeId: string;

  if (!input.parentGroupId && rawChildren.length >= 2) {
    const bounds = calculateGroupBounds(rawChildren, 32);
    const groupId =
      input.createGroupId?.()
      ?? `group_extract_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const title = truncateGroupTitle(input.videoResult.title || input.label || '', groupLabel);
    const groupNode: VideoExtractionCreatedNode = {
      id: groupId,
      type: 'group',
      position: { x: bounds.x, y: bounds.y },
      width: bounds.width,
      height: bounds.height,
      selected: true,
      style: {
        width: bounds.width,
        height: bounds.height,
        zIndex: 0,
      },
      data: {
        title,
        color: DEFAULT_GROUP_COLOR,
        isCollapsed: false,
        expandedBounds: { width: bounds.width, height: bounds.height },
        minWidth: bounds.minWidth,
        minHeight: bounds.minHeight,
        padding: 32,
        nodeIds: rawChildren.map((c) => c.id),
        origin: VIDEO_EXTRACTION_ORIGIN,
        sourceTextNodeId: input.textNodeId,
        ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
      },
    };
    const groupedChildren = rawChildren.map((child) => ({
      ...child,
      parentId: groupId,
      extent: 'parent' as const,
      selected: false,
      position: toRelativeCoordinates(child.position, { x: bounds.x, y: bounds.y }),
    }));
    // React Flow requires parent group node to appear before its children.
    addNodes = [groupNode, ...groupedChildren];
    targetNodeId = groupId;
  } else if (input.parentGroupId) {
    addNodes = rawChildren.map((child, idx) => ({
      ...child,
      parentId: input.parentGroupId,
      extent: 'parent' as const,
      selected: idx === 0,
    }));
    targetNodeId = addNodes[0]!.id;
  } else {
    addNodes = rawChildren.map((child, idx) => ({
      ...child,
      selected: idx === 0,
    }));
    targetNodeId = addNodes[0]!.id;
  }

  const parentGroupPatch = buildParentGroupExpansionPatch(
    input.currentNodes,
    input.parentGroupId,
    addNodes,
    input.removeNodeIds,
  );

  return {
    mode: 'create',
    targetNodeId,
    addNodes,
    addEdges,
    nodePatches: parentGroupPatch ? [parentGroupPatch] : [],
    ...(input.removeNodeIds.length > 0 ? { removeNodeIds: input.removeNodeIds } : {}),
    ...(input.removeEdgeIds.length > 0 ? { removeEdgeIds: input.removeEdgeIds } : {}),
  };
}

function buildDurableVideoFields(videoResult: ExtractedVideoOutputData): Record<string, unknown> {
  const videoRel = videoResult.relativePath || videoResult.relPath;
  const videoAsset: Record<string, unknown> = {
    type: 'video',
    url: videoResult.mediaUrl,
    ...(videoRel ? { relativePath: videoRel, relPath: videoRel } : {}),
    ...(videoResult.sha256 ? { sha256: videoResult.sha256 } : {}),
    ...(videoResult.assetId ? { assetId: videoResult.assetId } : {}),
    ...(videoResult.mimeType ? { mimeType: videoResult.mimeType } : {}),
    ...(videoResult.sizeBytes !== undefined ? { sizeBytes: videoResult.sizeBytes } : {}),
    ...(typeof videoResult.duration === 'number' ? { durationSec: videoResult.duration } : {}),
  };
  return {
    isMissing: false,
    fileMissing: undefined,
    isOffline: undefined,
    probeStatus: undefined,
    realPath: undefined,
    real_path: undefined,
    ...(videoRel
      ? {
          relativePath: videoRel,
          relPath: videoRel,
          ...(videoResult.sha256 ? { sha256: videoResult.sha256 } : { sha256: undefined }),
          ...(videoResult.assetId ? { assetId: videoResult.assetId } : { assetId: undefined }),
          ...(videoResult.sizeBytes !== undefined ? { sizeBytes: videoResult.sizeBytes } : {}),
          ...(videoResult.mimeType ? { mimeType: videoResult.mimeType } : {}),
        }
      : {}),
    mediaAssets: [videoAsset],
  };
}

/**
 * 阶段一：乐观预建占位规划。
 * - 工具栏点击（未传 existingNodeId）：始终新建独立占位视频节点（running + generating + out->in 连线）；
 * - 卡片内重试（传 existingNodeId）：就地将该节点置回 running，运行中防抖返回 noop。
 */
export function planVideoExtractionProvisioning(
  input: PlanVideoExtractionProvisioningInput,
): VideoExtractionProvisionPlan {
  const nodeLabel = input.label || '提取素材';
  const runningMessage = input.runningMessage || undefined;

  if (input.existingNodeId) {
    const existing = input.currentNodes.find((node) => node.id === input.existingNodeId);
    if (existing) {
      const isRunning = existing.data?.executionStatus === 'running' || existing.data?.status === 'generating';
      const stillActive = input.isNodeActive ? input.isNodeActive(existing.id) : true;
      if (isRunning && stillActive) {
        return {
          mode: 'noop',
          targetNodeId: existing.id,
          addNodes: [],
          addEdges: [],
          nodePatches: [],
        };
      }
      return {
        mode: 'update',
        targetNodeId: existing.id,
        addNodes: [],
        addEdges: input.textNodeId && !hasDrawableEdge(input.currentEdges, input.textNodeId, existing.id)
          ? [edgeBetween(input.textNodeId, existing.id)]
          : [],
        nodePatches: [
          {
            nodeId: existing.id,
            data: {
              label: nodeLabel,
              status: 'generating',
              executionStatus: 'running',
              executionError: undefined,
              executionProgress: undefined,
              executionProgressMessage: runningMessage,
              isOffline: undefined,
              isMissing: undefined,
              fileMissing: undefined,
              probeStatus: undefined,
              origin: VIDEO_EXTRACTION_ORIGIN,
              sourceTextNodeId: input.textNodeId,
              ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
            },
          },
        ],
      };
    }
  }

  const newNodeId =
    input.createNodeId?.()
    ?? `node_extract_vid_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findDerivedDownstreamPosition({
    sourceNodeId: input.textNodeId,
    sourcePosition: input.textPosition,
    sourceNodeWidth: input.textNodeWidth,
    parentGroupId: input.parentGroupId,
    currentNodes: input.currentNodes,
    horizontalGap: VIDEO_EXTRACTION_DOWNSTREAM_GAP,
  });

  const newNode: VideoExtractionCreatedNode = {
    id: newNodeId,
    type: 'material',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      materialType: 'video',
      selectedTool: 'video-extraction',
      outputCapabilityId: 'video-extraction',
      nodeKind: 'generate',
      origin: VIDEO_EXTRACTION_ORIGIN,
      sourceTextNodeId: input.textNodeId,
      ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
      label: nodeLabel,
      status: 'generating',
      executionStatus: 'running',
      executionError: undefined,
      executionProgress: undefined,
      ...(runningMessage ? { executionProgressMessage: runningMessage } : {}),
      params: {},
    },
  };

  const parentGroupPatch = buildParentGroupExpansionPatch(
    input.currentNodes,
    input.parentGroupId,
    [newNode],
    [],
  );

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [edgeBetween(input.textNodeId, newNodeId)],
    nodePatches: parentGroupPatch ? [parentGroupPatch] : [],
  };
}

/**
 * 阶段二：结果结算规划。
 * - 失败：只将 targetNodeId 置为 error + failed，保留重试所需来源信息；
 * - 单视频成功：就地将 targetNodeId 置为 ready + completed 并回填持久化媒体字段；
 * - 轮播成功：只删除 [targetNodeId] 占位卡及其连线，并在占位卡坐标展开新轮播节点/分组，绝不影响其它提取卡。
 */
export function planVideoExtractionSettlement(
  input: PlanVideoExtractionSettlementInput,
): VideoExtractionDownstreamPlan {
  const videoResult = input.videoResult;
  const isCarousel = Boolean(
    videoResult
    && (videoResult.mediaKind === 'carousel'
      || (Array.isArray(videoResult.images) && videoResult.images.length > 0 && !videoResult.videoPath)),
  );
  const hasCarouselImages = Boolean(
    videoResult && Array.isArray(videoResult.images) && videoResult.images.some((img) => Boolean(img?.mediaUrl)),
  );

  if (input.error || !videoResult || (!isCarousel && !videoResult.mediaUrl) || (isCarousel && !hasCarouselImages)) {
    return {
      mode: 'update',
      targetNodeId: input.targetNodeId,
      addNodes: [],
      addEdges: [],
      nodePatches: [
        {
          nodeId: input.targetNodeId,
          data: {
            status: 'failed',
            executionStatus: 'error',
            executionError: input.error || '素材提取失败',
            executionProgress: undefined,
            executionProgressMessage: undefined,
            origin: VIDEO_EXTRACTION_ORIGIN,
            sourceTextNodeId: input.textNodeId,
            ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
          },
        },
      ],
    };
  }

  if (isCarousel) {
    const currentNodes = input.currentNodes ?? [];
    const currentEdges = input.currentEdges ?? [];
    const placeholder = currentNodes.find((n) => n.id === input.targetNodeId);
    const parentGroupId = input.parentGroupId ?? placeholder?.parentId;
    const textWidth =
      typeof input.textNodeWidth === 'number' && Number.isFinite(input.textNodeWidth) && input.textNodeWidth > 0
        ? input.textNodeWidth
        : 350;
    const fallbackX = (input.textPosition?.x ?? 0) + textWidth + VIDEO_EXTRACTION_DOWNSTREAM_GAP;
    const fallbackY = input.textPosition?.y ?? 0;
    const startX = input.placeholderPosition?.x ?? placeholder?.position?.x ?? fallbackX;
    const startY = input.placeholderPosition?.y ?? placeholder?.position?.y ?? fallbackY;
    const removal = collectSinglePlaceholderRemoval(currentEdges, input.targetNodeId);
    const expanded = buildCarouselExpansion({
      textNodeId: input.textNodeId,
      startX,
      startY,
      parentGroupId,
      sourceUrl: input.sourceUrl,
      videoResult,
      label: input.label,
      imageLabelPrefix: input.imageLabelPrefix,
      audioLabel: input.audioLabel,
      groupLabel: input.groupLabel,
      currentNodes,
      removeNodeIds: removal.removeNodeIds,
      removeEdgeIds: removal.removeEdgeIds,
      createNodeId: input.createNodeId,
      createGroupId: input.createGroupId,
    });
    if (expanded) return expanded;
  }

  const nodeLabel = videoResult.title || input.label || '提取素材';
  return {
    mode: 'update',
    targetNodeId: input.targetNodeId,
    addNodes: [],
    addEdges: [],
    nodePatches: [
      {
        nodeId: input.targetNodeId,
        data: {
          materialType: 'video',
          selectedTool: 'video-extraction',
          outputCapabilityId: 'video-extraction',
          nodeKind: 'generate',
          origin: VIDEO_EXTRACTION_ORIGIN,
          sourceTextNodeId: input.textNodeId,
          ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
          label: nodeLabel,
          status: 'ready',
          executionStatus: 'completed',
          executionError: undefined,
          executionProgress: undefined,
          executionProgressMessage: undefined,
          extractedRole: undefined,
          carouselIndex: undefined,
          mediaUrl: videoResult.mediaUrl,
          previewUrl: videoResult.previewUrl,
          duration: videoResult.duration,
          coverUrl: videoResult.coverUrl,
          ...buildDurableVideoFields(videoResult),
        },
      },
    ],
  };
}

export function planVideoExtractionDownstream(
  input: PlanVideoExtractionDownstreamInput,
): VideoExtractionDownstreamPlan | null {
  const videoResult = input.videoResult;
  if (!input.textNodeId || !videoResult) return null;

  const textWidth =
    Number.isFinite(input.textNodeWidth) && input.textNodeWidth > 0
      ? input.textNodeWidth
      : 350;
  const startX = input.textPosition.x + textWidth + VIDEO_EXTRACTION_DOWNSTREAM_GAP;
  const startY = input.textPosition.y;

  const isCarousel =
    videoResult.mediaKind === 'carousel'
    || (Array.isArray(videoResult.images) && videoResult.images.length > 0 && !videoResult.videoPath);

  if (isCarousel) {
    const prior = collectExistingExtractionArtifacts(input.currentNodes, input.currentEdges, input.textNodeId);
    return buildCarouselExpansion({
      textNodeId: input.textNodeId,
      startX,
      startY,
      parentGroupId: input.parentGroupId,
      videoResult,
      label: input.label,
      imageLabelPrefix: input.imageLabelPrefix,
      audioLabel: input.audioLabel,
      groupLabel: input.groupLabel,
      currentNodes: input.currentNodes,
      removeNodeIds: prior.removeNodeIds,
      removeEdgeIds: prior.removeEdgeIds,
      createNodeId: input.createNodeId,
      createGroupId: input.createGroupId,
    });
  }

  if (!videoResult.mediaUrl) return null;

  // 单视频兼容路径：若之前是同源轮播产物则先清理，否则就地更新已有单视频节点
  const priorCarouselNodes = input.currentNodes.filter(
    (node) =>
      node.data?.origin === VIDEO_EXTRACTION_ORIGIN
      && node.data?.sourceTextNodeId === input.textNodeId
      && (node.type === 'group' || node.data?.materialType === 'image' || node.data?.materialType === 'audio'),
  );
  const priorRemoval = priorCarouselNodes.length > 0
    ? collectExistingExtractionArtifacts(input.currentNodes, input.currentEdges, input.textNodeId)
    : { removeNodeIds: [], removeEdgeIds: [] };

  const connectedTargetIds = new Set(
    input.currentEdges
      .filter((edge) => edge.source === input.textNodeId)
      .map((edge) => edge.target),
  );
  const existing = priorCarouselNodes.length === 0
    ? input.currentNodes.find(
      (node) =>
        isVideoExtractionDownstreamNode(node, input.textNodeId) ||
        (connectedTargetIds.has(node.id) &&
          node.data?.origin === VIDEO_EXTRACTION_ORIGIN &&
          (node.data?.materialType === undefined || node.data?.materialType === 'video')),
    )
    : undefined;

  const nodeLabel = videoResult.title || input.label || '提取素材';
  const durableVideoFields = buildDurableVideoFields(videoResult);

  if (existing) {
    const existingPatch: VideoExtractionNodePatch = {
      nodeId: existing.id,
      data: {
        materialType: 'video',
        selectedTool: 'video-extraction',
        outputCapabilityId: 'video-extraction',
        nodeKind: 'generate',
        origin: VIDEO_EXTRACTION_ORIGIN,
        sourceTextNodeId: input.textNodeId,
        label: nodeLabel,
        status: 'ready',
        executionStatus: 'completed',
        executionError: undefined,
        executionProgress: undefined,
        executionProgressMessage: undefined,
        mediaUrl: videoResult.mediaUrl,
        previewUrl: videoResult.previewUrl,
        duration: videoResult.duration,
        coverUrl: videoResult.coverUrl,
        ...durableVideoFields,
      },
    };
    const parentGroupPatch = buildParentGroupExpansionPatch(
      input.currentNodes,
      input.parentGroupId,
      [],
      priorRemoval.removeNodeIds,
    );
    return {
      mode: 'update',
      targetNodeId: existing.id,
      addNodes: [],
      addEdges: hasDrawableEdge(input.currentEdges, input.textNodeId, existing.id)
        ? []
        : [edgeBetween(input.textNodeId, existing.id)],
      nodePatches: parentGroupPatch && parentGroupPatch.nodeId !== existing.id
        ? [existingPatch, parentGroupPatch]
        : [existingPatch],
    };
  }

  const newNodeId =
    input.createNodeId?.() ??
    `node_extract_vid_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  const newNode: VideoExtractionCreatedNode = {
    id: newNodeId,
    type: 'material',
    position: {
      x: startX,
      y: startY,
    },
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      materialType: 'video',
      selectedTool: 'video-extraction',
      outputCapabilityId: 'video-extraction',
      nodeKind: 'generate',
      origin: VIDEO_EXTRACTION_ORIGIN,
      sourceTextNodeId: input.textNodeId,
      label: nodeLabel,
      status: 'ready',
      executionStatus: 'completed',
      mediaUrl: videoResult.mediaUrl,
      previewUrl: videoResult.previewUrl,
      duration: videoResult.duration,
      coverUrl: videoResult.coverUrl,
      ...durableVideoFields,
      params: {},
    },
  };

  const parentGroupPatch = buildParentGroupExpansionPatch(
    input.currentNodes,
    input.parentGroupId,
    [newNode],
    priorRemoval.removeNodeIds,
  );

  return {
    mode: 'create',
    targetNodeId: newNodeId,
    addNodes: [newNode],
    addEdges: [edgeBetween(input.textNodeId, newNodeId)],
    nodePatches: parentGroupPatch ? [parentGroupPatch] : [],
    ...(priorRemoval.removeNodeIds.length > 0 ? { removeNodeIds: priorRemoval.removeNodeIds } : {}),
    ...(priorRemoval.removeEdgeIds.length > 0 ? { removeEdgeIds: priorRemoval.removeEdgeIds } : {}),
  };
}
