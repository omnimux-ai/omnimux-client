/**
 * 文本节点「提取素材」下游节点规划工具。
 *
 * 纯函数、无 React 依赖（对齐 planSpeechToTextDownstream / planClipExportDownstream 先例）：
 * - 单视频结果：
 *   - 若画布中已存在与本节点关联的 `origin === 'video_extraction'` 单视频节点
 *     → 就地补丁视频路径及媒体信息（多次提取不产生重复冗余节点），缺连线时补线；
 *   - 若此前曾提取过轮播图集（或尚无关联视频节点）
 *     → 清理旧同源提取产物（如有），在文本节点右侧创建视频节点与 out→in 连线。
 * - 图文轮播结果（1~N 张图 + 可选 1 段独立背景音频）：
 *   - 清理此前同源提取的旧节点/分组与连线；
 *   - 为每张轮播图创建独立 `image` 导入节点（最多 3 列网格排布），如有背景音频则在图片网格下方另起一行创建独立 `audio` 导入节点；
 *   - 源文本节点未在分组内且产出 ≥ 2 个节点时自动包装为 `GroupNode`（组节点排在子节点之前）；
 *   - 源文本节点已在分组内时平铺放入同一父分组（不嵌套分组）。
 *
 * Handle id 必须沿用 CanvasNodeHandle 的 `in` / `out`，使 React Flow 正确渲染连线。
 */

import {
  calculateGroupBounds,
  DEFAULT_GROUP_COLOR,
  resolveNodeDimensions,
  toRelativeCoordinates,
} from './nodeVisualMath.ts';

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
    const validImages = (videoResult.images ?? []).filter((img) => Boolean(img?.mediaUrl));
    if (validImages.length === 0) return null;

    const prior = collectExistingExtractionArtifacts(input.currentNodes, input.currentEdges, input.textNodeId);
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
          x: startX + col * (imgDim.width + CAROUSEL_GRID_COL_GAP),
          y: startY + row * (imgDim.height + CAROUSEL_GRID_ROW_GAP),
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

    if (videoResult.audio?.mediaUrl) {
      const audio = videoResult.audio;
      const imageRows = Math.ceil(validImages.length / cols);
      const audioY = startY + imageRows * (imgDim.height + CAROUSEL_GRID_ROW_GAP);
      const audioId =
        input.createNodeId?.()
        ?? `node_extract_aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      rawChildren.push({
        id: audioId,
        type: 'material',
        position: { x: startX, y: audioY },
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
      const title = truncateGroupTitle(videoResult.title || input.label || '', groupLabel);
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
      prior.removeNodeIds,
    );

    return {
      mode: 'create',
      targetNodeId,
      addNodes,
      addEdges,
      nodePatches: parentGroupPatch ? [parentGroupPatch] : [],
      ...(prior.removeNodeIds.length > 0 ? { removeNodeIds: prior.removeNodeIds } : {}),
      ...(prior.removeEdgeIds.length > 0 ? { removeEdgeIds: prior.removeEdgeIds } : {}),
    };
  }

  if (!videoResult.mediaUrl) return null;

  // 单视频路径：若之前是同源轮播产物则先清理，否则就地更新已有单视频节点
  const priorCarouselNodes = input.currentNodes.filter(
    (node) =>
      node.data?.origin === VIDEO_EXTRACTION_ORIGIN
      && node.data?.sourceTextNodeId === input.textNodeId
      && (node.type === 'group' || node.data?.materialType === 'image' || node.data?.materialType === 'audio'),
  );
  const priorRemoval = priorCarouselNodes.length > 0
    ? collectExistingExtractionArtifacts(input.currentNodes, input.currentEdges, input.textNodeId)
    : { removeNodeIds: [], removeEdgeIds: [] };

  // 复用候选：显式标记来源，或当前已从该文本节点连出的 video_extraction 视频节点。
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
  const durableVideoFields: Record<string, unknown> = {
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
