import type {
  ImageToolGraphEdge,
  ImageToolGraphNode,
  ImageToolNodePatch,
} from './types.ts';

export const IMAGE_TOOL_DOWNSTREAM_GAP = 120;
export const IMAGE_TOOL_DEFAULT_WIDTH = 350;

export function estimateImageNodeHeight(
  nodeWidth: number,
  width?: number,
  height?: number,
): number {
  const targetWidth = Number.isFinite(nodeWidth) && nodeWidth > 0 ? nodeWidth : IMAGE_TOOL_DEFAULT_WIDTH;
  if (Number.isFinite(width) && Number.isFinite(height) && (width as number) > 0 && (height as number) > 0) {
    return Math.max(80, Math.min(800, Math.round(targetWidth / ((width as number) / (height as number)))));
  }
  return Math.round(targetWidth * 0.75);
}

/**
 * Find a non-overlapping vertical slot to the right of the source image node
 * inside the same parent group scope.
 */
export function findNextDownstreamSlot(input: {
  sourceNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  estimatedHeight: number;
  nodeWidth?: number;
  currentNodes: readonly ImageToolGraphNode[];
}): { x: number; y: number } {
  const sourceWidth = Number.isFinite(input.sourceNodeWidth) && input.sourceNodeWidth > 0
    ? input.sourceNodeWidth
    : IMAGE_TOOL_DEFAULT_WIDTH;
  const targetX = input.sourcePosition.x + sourceWidth + IMAGE_TOOL_DOWNSTREAM_GAP;
  const cardWidth = input.nodeWidth ?? IMAGE_TOOL_DEFAULT_WIDTH;
  const rowStep = Math.max(input.estimatedHeight + 56, 340);
  const verticalOverlap = Math.max(input.estimatedHeight + 24, 240);

  const overlapsAny = (y: number): boolean =>
    input.currentNodes.some((node) => {
      if (!node.position || node.id === input.sourceNodeId) return false;
      if (input.parentGroupId && node.parentId !== input.parentGroupId) return false;
      if (!input.parentGroupId && node.parentId) return false;
      const existingW = Number((node.data as Record<string, unknown> | undefined)?.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;
      const horizontalOverlap = Math.min(cardWidth, existingW) + 40;
      return Math.abs(node.position.x - targetX) < horizontalOverlap && Math.abs(node.position.y - y) < verticalOverlap;
    });

  let targetY = input.sourcePosition.y;
  for (let step = 0; step < 60 && overlapsAny(targetY); step += 1) {
    targetY += rowStep;
  }
  return { x: targetX, y: targetY };
}

export function createImageProvenanceEdge(
  sourceId: string,
  targetId: string,
  suffix?: string,
): ImageToolGraphEdge {
  return {
    id: `edge_${sourceId}_${targetId}${suffix ? `_${suffix}` : ''}`,
    source: sourceId,
    target: targetId,
    sourceHandle: 'out',
    targetHandle: 'in',
  };
}

/**
 * Pure provisioning plan for a single locally-derived import image node
 * (e.g. rotate, crop, annotate). Source node is never modified.
 */
export function planDerivedImageNode(input: {
  sourceNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  origin: string;
  label: string;
  aspectWidth?: number;
  aspectHeight?: number;
  existingNodeId?: string;
  extraData?: Record<string, unknown>;
  currentNodes: readonly ImageToolGraphNode[];
  createNodeId?: () => string;
}): {
  targetNodeId: string;
  addNodes: ImageToolGraphNode[];
  addEdges: ImageToolGraphEdge[];
  nodePatches: ImageToolNodePatch[];
} {
  if (input.existingNodeId) {
    return {
      targetNodeId: input.existingNodeId,
      addNodes: [],
      addEdges: [],
      nodePatches: [
        {
          nodeId: input.existingNodeId,
          data: {
            label: input.label,
            materialType: 'image',
            nodeKind: 'import',
            tool: 'import',
            selectedTool: 'import',
            status: 'generating',
            executionStatus: 'running',
            executionError: undefined,
            origin: input.origin,
            sourceImageNodeId: input.sourceNodeId,
            ...(input.extraData ? input.extraData : {}),
          },
        },
      ],
    };
  }

  const targetNodeId = input.createNodeId?.()
    ?? `node_img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nodeWidth = IMAGE_TOOL_DEFAULT_WIDTH;
  const nodeHeight = estimateImageNodeHeight(nodeWidth, input.aspectWidth, input.aspectHeight);
  const position = findNextDownstreamSlot({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: input.sourcePosition,
    sourceNodeWidth: input.sourceNodeWidth,
    parentGroupId: input.parentGroupId,
    estimatedHeight: nodeHeight,
    nodeWidth,
    currentNodes: input.currentNodes,
  });

  const newNode: ImageToolGraphNode = {
    id: targetNodeId,
    type: 'material',
    position,
    selected: true,
    ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
    data: {
      label: input.label,
      materialType: 'image',
      nodeKind: 'import',
      tool: 'import',
      selectedTool: 'import',
      status: 'generating',
      executionStatus: 'running',
      executionError: undefined,
      origin: input.origin,
      sourceImageNodeId: input.sourceNodeId,
      nodeWidth,
      nodeHeight,
      params: {},
      ...(input.extraData ? input.extraData : {}),
    },
  };

  return {
    targetNodeId,
    addNodes: [newNode],
    addEdges: [createImageProvenanceEdge(input.sourceNodeId, targetNodeId)],
    nodePatches: [],
  };
}

export function planDerivedImageSettlement(input: {
  targetNodeId: string;
  label?: string;
  error?: string;
  nodeWidth?: number;
  result?: {
    mediaUrl: string;
    relativePath?: string;
    sha256?: string;
    assetId?: string;
    mimeType?: string;
    sizeBytes?: number;
    width?: number;
    height?: number;
  };
}): ImageToolNodePatch[] {
  if (input.error || !input.result?.mediaUrl) {
    return [
      {
        nodeId: input.targetNodeId,
        data: {
          executionStatus: 'error',
          executionError: input.error || 'Image transform failed',
          status: 'failed',
          mediaUrl: undefined,
          previewUrl: undefined,
          mediaAssets: undefined,
        },
      },
    ];
  }
  const r = input.result;
  const hasDims = Number.isFinite(r.width) && Number.isFinite(r.height) && (r.width as number) > 0 && (r.height as number) > 0;
  const targetWidth = Number.isFinite(input.nodeWidth) && (input.nodeWidth as number) > 0
    ? (input.nodeWidth as number)
    : IMAGE_TOOL_DEFAULT_WIDTH;
  const nodeHeight = hasDims
    ? estimateImageNodeHeight(targetWidth, r.width, r.height)
    : undefined;
  return [
    {
      nodeId: input.targetNodeId,
      data: {
        ...(input.label ? { label: input.label } : {}),
        materialType: 'image',
        nodeKind: 'import',
        tool: 'import',
        selectedTool: 'import',
        status: 'ready',
        executionStatus: 'completed',
        executionError: undefined,
        isMissing: false,
        fileMissing: undefined,
        isOffline: undefined,
        mediaUrl: r.mediaUrl,
        previewUrl: r.mediaUrl,
        ...(r.relativePath ? { relativePath: r.relativePath, relPath: r.relativePath } : {}),
        ...(r.sha256 ? { sha256: r.sha256 } : {}),
        ...(r.assetId ? { assetId: r.assetId } : {}),
        mimeType: r.mimeType ?? 'image/png',
        ...(typeof r.sizeBytes === 'number' && r.sizeBytes > 0 ? { sizeBytes: r.sizeBytes } : {}),
        ...(hasDims ? { dimensions: { width: r.width as number, height: r.height as number } } : {}),
        ...(nodeHeight !== undefined ? { nodeHeight } : {}),
        mediaAssets: [
          {
            type: 'image',
            url: r.mediaUrl,
            ...(r.relativePath ? { relativePath: r.relativePath, relPath: r.relativePath } : {}),
            ...(r.sha256 ? { sha256: r.sha256 } : {}),
            ...(r.assetId ? { assetId: r.assetId } : {}),
            mimeType: r.mimeType ?? 'image/png',
            ...(typeof r.sizeBytes === 'number' && r.sizeBytes > 0 ? { sizeBytes: r.sizeBytes } : {}),
          },
        ],
        params: {},
      },
    },
  ];
}
