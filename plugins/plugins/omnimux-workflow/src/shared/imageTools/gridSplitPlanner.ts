import {
  createImageProvenanceEdge,
  estimateImageNodeHeight,
  IMAGE_TOOL_DEFAULT_WIDTH,
} from './derivedNodeLayout.ts';
import type {
  ImageToolGraphEdge,
  ImageToolGraphNode,
} from './types.ts';

export const GRID_SPLIT_MIN_DIM = 1;
export const GRID_SPLIT_MAX_DIM = 5;
export const GRID_SPLIT_ORIGIN = 'image_grid_split';
const GRID_GROUP_PADDING = 32;
const GRID_MATERIAL_HEADER_OFFSET = 28;

export const GRID_SPLIT_PRESETS: readonly { rows: number; cols: number; labelKey: string }[] = Object.freeze([
  { rows: 2, cols: 2, labelKey: 'imgTool.gridSplit.preset2x2' },
  { rows: 3, cols: 3, labelKey: 'imgTool.gridSplit.preset3x3' },
  { rows: 4, cols: 4, labelKey: 'imgTool.gridSplit.preset4x4' },
  { rows: 5, cols: 5, labelKey: 'imgTool.gridSplit.preset5x5' },
]);

export interface GridSliceRect {
  row: number;
  col: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function normalizeGridDimensions(rows: number, cols: number): { rows: number; cols: number } | null {
  if (!Number.isFinite(rows) || !Number.isFinite(cols)) return null;
  const r = Math.min(GRID_SPLIT_MAX_DIM, Math.max(GRID_SPLIT_MIN_DIM, Math.floor(rows)));
  const c = Math.min(GRID_SPLIT_MAX_DIM, Math.max(GRID_SPLIT_MIN_DIM, Math.floor(cols)));
  if (r * c < 2) return null;
  return { rows: r, cols: c };
}

/**
 * Compute gapless, non-overlapping integer pixel rects covering the entire
 * source image using cumulative rounded boundaries.
 */
export function computeGridSliceRects(
  imageWidth: number,
  imageHeight: number,
  rows: number,
  cols: number,
): GridSliceRect[] {
  const dims = normalizeGridDimensions(rows, cols);
  if (!dims) throw new Error('Grid split requires at least 2 tiles (1-5 rows x 1-5 cols)');
  const w = Math.floor(imageWidth);
  const h = Math.floor(imageHeight);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < dims.cols || h < dims.rows) {
    throw new Error('Image is too small for requested grid split');
  }

  const rects: GridSliceRect[] = [];
  for (let r = 0; r < dims.rows; r += 1) {
    const y0 = Math.round((r * h) / dims.rows);
    const y1 = Math.round(((r + 1) * h) / dims.rows);
    for (let c = 0; c < dims.cols; c += 1) {
      const x0 = Math.round((c * w) / dims.cols);
      const x1 = Math.round(((c + 1) * w) / dims.cols);
      rects.push({
        row: r,
        col: c,
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
      });
    }
  }
  return rects;
}

export interface GridSplitTilePlan {
  index: number;
  nodeId: string;
  row: number;
  col: number;
  label: string;
  width: number;
  height: number;
  node: ImageToolGraphNode;
}

export function normalizeSelectedGridIndices(
  totalTiles: number,
  selectedIndices?: readonly number[],
): number[] {
  if (!selectedIndices) {
    return Array.from({ length: totalTiles }, (_, i) => i);
  }
  const seen = new Set<number>();
  for (const raw of selectedIndices) {
    if (!Number.isInteger(raw) || raw < 0 || raw >= totalTiles) continue;
    seen.add(raw);
  }
  return [...seen].sort((a, b) => a - b);
}

export function planGridSplitDownstream(input: {
  sourceNodeId: string;
  sourcePosition: { x: number; y: number };
  sourceNodeWidth: number;
  parentGroupId?: string;
  baseLabel: string;
  groupTitle?: string;
  createGroup?: boolean;
  selectedIndices?: readonly number[];
  imageWidth: number;
  imageHeight: number;
  rows: number;
  cols: number;
  sourceImageUrl?: string;
  workspaceId?: string;
  currentNodes: readonly ImageToolGraphNode[];
  createNodeId?: (row: number, col: number) => string;
  createGroupId?: () => string;
}): {
  tileWidth: number;
  groupId?: string;
  tiles: GridSplitTilePlan[];
  addNodes: ImageToolGraphNode[];
  addEdges: ImageToolGraphEdge[];
} {
  const dims = normalizeGridDimensions(input.rows, input.cols);
  if (!dims) throw new Error('Grid split requires at least 2 tiles (1-5 rows x 1-5 cols)');
  const allRects = computeGridSliceRects(input.imageWidth, input.imageHeight, dims.rows, dims.cols);
  const chosenIndices = normalizeSelectedGridIndices(allRects.length, input.selectedIndices);
  if (chosenIndices.length === 0) {
    return {
      tileWidth: dims.cols >= 4 ? 220 : dims.cols === 3 ? 250 : 280,
      tiles: [],
      addNodes: [],
      addEdges: [],
    };
  }

  const rects = chosenIndices.map((index) => ({ index, rect: allRects[index]! }));
  const sourceWidth = Number.isFinite(input.sourceNodeWidth) && input.sourceNodeWidth > 0
    ? input.sourceNodeWidth
    : IMAGE_TOOL_DEFAULT_WIDTH;
  const tileWidth = dims.cols >= 4 ? 220 : dims.cols === 3 ? 250 : 280;
  const colGap = 28;
  const rowGap = 44;
  const baseX = input.sourcePosition.x + sourceWidth + 120;
  const avgTileH = estimateImageNodeHeight(
    tileWidth,
    input.imageWidth / dims.cols,
    input.imageHeight / dims.rows,
  );
  const uniqueRows = [...new Set(rects.map((entry) => entry.rect.row))];
  const uniqueCols = [...new Set(rects.map((entry) => entry.rect.col))];
  const rowSlot = new Map(uniqueRows.map((row, i) => [row, i]));
  const colSlot = new Map(uniqueCols.map((col, i) => [col, i]));
  const totalHeight = uniqueRows.length * avgTileH + (uniqueRows.length - 1) * rowGap;
  const totalWidth = uniqueCols.length * tileWidth + (uniqueCols.length - 1) * colGap;

  // Shift matrix vertically below any existing sibling nodes overlapping its footprint.
  let baseY = input.sourcePosition.y;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const collides = input.currentNodes.some((node) => {
      if (!node.position || node.id === input.sourceNodeId) return false;
      if (input.parentGroupId && node.parentId !== input.parentGroupId) return false;
      if (!input.parentGroupId && node.parentId) return false;
      const nw = Number((node.data as Record<string, unknown> | undefined)?.nodeWidth)
        || Number(node.width)
        || IMAGE_TOOL_DEFAULT_WIDTH;
      const nh = Number((node.data as Record<string, unknown> | undefined)?.nodeHeight)
        || Number(node.height)
        || 260;
      const nx = node.position.x;
      const ny = node.position.y;
      return nx < baseX + totalWidth + 20 && nx + nw + 20 > baseX
        && ny < baseY + totalHeight + 20 && ny + nh + 20 > baseY;
    });
    if (!collides) break;
    baseY += totalHeight + 80;
  }

  const stamp = Date.now();
  const tiles: GridSplitTilePlan[] = [];
  const rawNodes: ImageToolGraphNode[] = [];
  const addEdges: ImageToolGraphEdge[] = [];

  for (const { index, rect } of rects) {
    const nodeId = input.createNodeId?.(rect.row, rect.col)
      ?? `node_grid_${stamp}_${rect.row}_${rect.col}_${Math.random().toString(36).slice(2, 5)}`;
    const nodeHeight = estimateImageNodeHeight(tileWidth, rect.width, rect.height);
    const label = `${input.baseLabel} ${rect.row + 1}-${rect.col + 1}`;
    const cIdx = colSlot.get(rect.col) ?? rect.col;
    const rIdx = rowSlot.get(rect.row) ?? rect.row;
    const node: ImageToolGraphNode = {
      id: nodeId,
      type: 'material',
      position: {
        x: baseX + cIdx * (tileWidth + colGap),
        y: baseY + rIdx * (avgTileH + rowGap),
      },
      selected: false,
      ...(input.parentGroupId ? { parentId: input.parentGroupId, extent: 'parent' as const } : {}),
      data: {
        label,
        materialType: 'image',
        nodeKind: 'import',
        tool: 'import',
        selectedTool: 'import',
        status: 'generating',
        executionStatus: 'running',
        executionError: undefined,
        origin: GRID_SPLIT_ORIGIN,
        sourceImageNodeId: input.sourceNodeId,
        ...(input.sourceImageUrl ? { sourceImageUrl: input.sourceImageUrl } : {}),
        ...(input.workspaceId ? { __workspaceId: input.workspaceId } : {}),
        gridRows: dims.rows,
        gridCols: dims.cols,
        gridRow: rect.row,
        gridCol: rect.col,
        nodeWidth: tileWidth,
        nodeHeight,
        params: {},
      },
    };
    tiles.push({ index, nodeId, row: rect.row, col: rect.col, label, width: rect.width, height: rect.height, node });
    rawNodes.push(node);
    addEdges.push(createImageProvenanceEdge(input.sourceNodeId, nodeId));
  }

  if (!input.parentGroupId && input.createGroup && rawNodes.length >= 2) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const node of rawNodes) {
      const x = node.position?.x ?? 0;
      const y = node.position?.y ?? 0;
      const w = Number((node.data as Record<string, unknown> | undefined)?.nodeWidth) || tileWidth;
      const h = Number((node.data as Record<string, unknown> | undefined)?.nodeHeight) || avgTileH;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w);
      maxY = Math.max(maxY, y + h);
    }
    const groupX = minX - GRID_GROUP_PADDING;
    // Account for external 28px NodeHeader above top-row material cards (matches calculateGroupBounds).
    const groupY = minY - GRID_MATERIAL_HEADER_OFFSET - GRID_GROUP_PADDING;
    const groupW = Math.max(240, maxX - minX + GRID_GROUP_PADDING * 2);
    const groupH = Math.max(200, maxY - (minY - GRID_MATERIAL_HEADER_OFFSET) + GRID_GROUP_PADDING * 2);
    const groupId = input.createGroupId?.()
      ?? `group_grid_${stamp}_${Math.random().toString(36).slice(2, 6)}`;
    const groupNode: ImageToolGraphNode = {
      id: groupId,
      type: 'group',
      position: { x: groupX, y: groupY },
      width: groupW,
      height: groupH,
      selected: true,
      style: { width: groupW, height: groupH, zIndex: 0 },
      data: {
        title: (input.groupTitle || input.baseLabel || '分镜组').trim(),
        color: '',
        isCollapsed: false,
        expandedBounds: { width: groupW, height: groupH },
        minWidth: groupW,
        minHeight: groupH,
        padding: GRID_GROUP_PADDING,
        nodeIds: rawNodes.map((n) => n.id),
        origin: GRID_SPLIT_ORIGIN,
        sourceImageNodeId: input.sourceNodeId,
      },
    };
    const groupedChildren = rawNodes.map((child) => ({
      ...child,
      parentId: groupId,
      extent: 'parent' as const,
      selected: false,
      position: {
        x: (child.position?.x ?? 0) - groupX,
        y: (child.position?.y ?? 0) - groupY,
      },
    }));
    // React Flow requires parent group node before its children.
    return {
      tileWidth,
      groupId,
      tiles: tiles.map((t, i) => ({ ...t, node: groupedChildren[i]! })),
      addNodes: [groupNode, ...groupedChildren],
      addEdges,
    };
  }

  return { tileWidth, tiles, addNodes: rawNodes, addEdges };
}
