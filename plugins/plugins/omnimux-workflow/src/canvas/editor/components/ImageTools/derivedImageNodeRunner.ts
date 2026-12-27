import { importMediaBytes } from '../../../bridge/apiClient.ts';
import { useCanvasStore } from '../../../store/canvasStore';
import { useExecutionStore } from '../../../store/executionStore';
import { buildParentGroupExpansionPatch } from '../../utils/planVideoExtractionDownstream.ts';
import {
  createImageProvenanceEdge,
  findNextDownstreamSlot,
  IMAGE_TOOL_DEFAULT_WIDTH,
  planDerivedImageNode,
  planDerivedImageSettlement,
} from '../../../../shared/imageTools/derivedNodeLayout.ts';
import {
  computeGridSliceRects,
  planGridSplitDownstream,
} from '../../../../shared/imageTools/gridSplitPlanner.ts';
import { sliceImageToGridBlobs } from './imageCanvasProcessor.ts';
import type { ImageToolGraphNode, ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';

function computeGroupExpansionPatches(
  currentNodes: readonly unknown[],
  parentGroupId: string | undefined,
  addedNodes: readonly ImageToolGraphNode[],
): unknown[] {
  if (!parentGroupId || addedNodes.length === 0) return [];
  const patch = buildParentGroupExpansionPatch(
    currentNodes as never[],
    parentGroupId,
    addedNodes as never[],
    [],
  );
  return patch ? [patch] : [];
}

function selectNodeById(nodeId: string): void {
  const store = useCanvasStore.getState();
  store.setNodes((nodes) => nodes.map((n) => ({ ...n, selected: n.id === nodeId })));
  store.setSelectedElement('node', nodeId);
}

/**
 * Provision a connected downstream import image node, execute a local Canvas 2D
 * producer, persist bytes through importMediaBytes, and settle in place.
 * Source image node is never modified.
 */
export async function runLocalDerivedImageTool(input: {
  sourceNodeId: string;
  workspaceId: string;
  origin: string;
  label: string;
  filename: string;
  aspectWidth?: number;
  aspectHeight?: number;
  produce: () => Promise<{ blob: Blob; width: number; height: number }>;
  onError: (message: string) => void;
}): Promise<string | null> {
  const store = useCanvasStore.getState();
  const source = store.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!source) return null;

  const sourceWidth = Number((source.data as Record<string, unknown> | undefined)?.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;
  const plan = planDerivedImageNode({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: source.position ?? { x: 0, y: 0 },
    sourceNodeWidth: sourceWidth,
    parentGroupId: source.parentId,
    origin: input.origin,
    label: input.label,
    aspectWidth: input.aspectWidth,
    aspectHeight: input.aspectHeight,
    currentNodes: store.nodes as unknown as ImageToolGraphNode[],
  });

  const groupPatches = computeGroupExpansionPatches(
    store.nodes,
    source.parentId,
    plan.addNodes,
  );
  store.applyCanvasInputMutation(
    {
      addNodes: plan.addNodes as never[],
      addEdges: plan.addEdges as never[],
      nodePatches: [...plan.nodePatches, ...groupPatches] as never[],
    },
    { undoStep: true },
  );
  selectNodeById(plan.targetNodeId);

  try {
    const { blob, width, height } = await input.produce();
    const controller = new AbortController();
    const uploaded = await importMediaBytes(input.workspaceId, blob, {
      signal: controller.signal,
      originalName: input.filename,
    });
    const relPath = uploaded.item.relative_path;
    const mediaUrl = `/omnimux-workflow/api/workspaces/${encodeURIComponent(input.workspaceId)}/file?rel=${encodeURIComponent(relPath)}`;

    const patches = planDerivedImageSettlement({
      targetNodeId: plan.targetNodeId,
      label: input.label,
      result: {
        mediaUrl,
        relativePath: relPath,
        ...(uploaded.item.sha256 ? { sha256: uploaded.item.sha256 } : {}),
        assetId: uploaded.item.id,
        mimeType: uploaded.item.mimeType || 'image/png',
        sizeBytes: uploaded.item.sizeBytes || blob.size,
        width,
        height,
      },
    });
    useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: patches as never[] });
    return plan.targetNodeId;
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : 'Image processing failed';
    const patches = planDerivedImageSettlement({ targetNodeId: plan.targetNodeId, error: message });
    useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: patches as never[] });
    input.onError(message);
    return null;
  }
}

/**
 * Provision a connected downstream image-generation node wired from the source
 * image (and optional guide image), and optionally start execution immediately.
 */
export function spawnCloudImageEditNode(input: {
  sourceNodeId: string;
  extraSourceNodeId?: string;
  model: ResolvedImageEditModel;
  prompt: string;
  label: string;
  aspectRatio?: string;
  resolution?: string;
  origin: string;
  autoRun: boolean;
  onError?: (message: string) => void;
}): string | null {
  const store = useCanvasStore.getState();
  const source = store.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!source) return null;

  const sourceWidth = Number((source.data as Record<string, unknown> | undefined)?.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;
  const targetNodeId = `node_imgedit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findNextDownstreamSlot({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: source.position ?? { x: 0, y: 0 },
    sourceNodeWidth: sourceWidth,
    parentGroupId: source.parentId,
    estimatedHeight: IMAGE_TOOL_DEFAULT_WIDTH,
    nodeWidth: IMAGE_TOOL_DEFAULT_WIDTH,
    currentNodes: store.nodes as unknown as ImageToolGraphNode[],
  });

  const params: Record<string, unknown> = {
    model: input.model.modelId,
    operation: input.model.operationId,
  };
  if (input.aspectRatio) params.aspectRatio = input.aspectRatio;
  if (input.resolution) params.resolution = input.resolution;

  const newNode: ImageToolGraphNode = {
    id: targetNodeId,
    type: 'material',
    position,
    selected: true,
    ...(source.parentId ? { parentId: source.parentId, extent: 'parent' as const } : {}),
    data: {
      label: input.label,
      materialType: 'image',
      nodeKind: 'generate',
      tool: 'image-to-image',
      selectedTool: 'image-to-image',
      prompt: input.prompt,
      status: 'empty',
      origin: input.origin,
      sourceImageNodeId: input.sourceNodeId,
      nodeWidth: IMAGE_TOOL_DEFAULT_WIDTH,
      nodeHeight: IMAGE_TOOL_DEFAULT_WIDTH,
      params,
    },
  };

  const addEdges = [createImageProvenanceEdge(input.sourceNodeId, targetNodeId)];
  if (input.extraSourceNodeId) {
    addEdges.push(createImageProvenanceEdge(input.extraSourceNodeId, targetNodeId, 'guide'));
  }

  store.applyCanvasInputMutation(
    {
      addNodes: [newNode] as never[],
      addEdges: addEdges as never[],
      nodePatches: computeGroupExpansionPatches(
        store.nodes,
        source.parentId,
        [newNode],
      ) as never[],
    },
    { undoStep: true },
  );
  selectNodeById(targetNodeId);

  if (input.autoRun) {
    const start = useExecutionStore.getState().startNodeExecution;
    if (typeof start === 'function') {
      void Promise.resolve(start(targetNodeId))
        .then((res) => {
          if (res && res.ok === false && res.error) {
            input.onError?.(res.error);
          }
        })
        .catch((error: unknown) => {
          const message = error instanceof Error && error.message ? error.message : 'Execution failed';
          input.onError?.(message);
        });
    }
  }
  return targetNodeId;
}

const GRID_UPLOAD_CONCURRENCY = 4;

/**
 * Slice a source image locally into R x C PNG tiles, atomically provision
 * connected downstream nodes, and persist bytes with bounded concurrency.
 */
export async function runLocalGridSplitTool(input: {
  sourceNodeId: string;
  workspaceId: string;
  imageUrl: string;
  baseLabel: string;
  rows: number;
  cols: number;
  onError: (message: string) => void;
}): Promise<string[]> {
  const store = useCanvasStore.getState();
  const source = store.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!source) return [];

  let sliced: Awaited<ReturnType<typeof sliceImageToGridBlobs>>;
  try {
    sliced = await sliceImageToGridBlobs(
      input.imageUrl,
      (w, h) => computeGridSliceRects(w, h, input.rows, input.cols),
    );
  } catch (error) {
    input.onError(error instanceof Error && error.message ? error.message : 'Grid split failed');
    return [];
  }

  // Re-read fresh canvas snapshot after async image decode/slice so concurrent
  // node moves, deletions, or sibling additions are never overwritten.
  const latestStore = useCanvasStore.getState();
  const latestSource = latestStore.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!latestSource) return [];

  const sourceWidth = Number((latestSource.data as Record<string, unknown> | undefined)?.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;
  const plan = planGridSplitDownstream({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: latestSource.position ?? { x: 0, y: 0 },
    sourceNodeWidth: sourceWidth,
    parentGroupId: latestSource.parentId,
    baseLabel: input.baseLabel,
    imageWidth: sliced.width,
    imageHeight: sliced.height,
    rows: input.rows,
    cols: input.cols,
    currentNodes: latestStore.nodes as unknown as ImageToolGraphNode[],
  });

  latestStore.applyCanvasInputMutation(
    {
      addNodes: plan.addNodes as never[],
      addEdges: plan.addEdges as never[],
      nodePatches: computeGroupExpansionPatches(
        latestStore.nodes,
        latestSource.parentId,
        plan.addNodes,
      ) as never[],
    },
    { undoStep: true },
  );

  const sliceByKey = new Map(sliced.slices.map((s) => [`${s.row}:${s.col}`, s]));
  const succeededIds: string[] = [];
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < plan.tiles.length) {
      const idx = cursor;
      cursor += 1;
      const tile = plan.tiles[idx]!;
      const item = sliceByKey.get(`${tile.row}:${tile.col}`);
      if (!item) continue;
      try {
        const controller = new AbortController();
        const uploaded = await importMediaBytes(input.workspaceId, item.blob, {
          signal: controller.signal,
          originalName: `grid_${input.rows}x${input.cols}_${tile.row + 1}_${tile.col + 1}_${Date.now()}.png`,
        });
        const relPath = uploaded.item.relative_path;
        const mediaUrl = `/omnimux-workflow/api/workspaces/${encodeURIComponent(input.workspaceId)}/file?rel=${encodeURIComponent(relPath)}`;
        const patches = planDerivedImageSettlement({
          targetNodeId: tile.nodeId,
          label: tile.label,
          nodeWidth: plan.tileWidth,
          result: {
            mediaUrl,
            relativePath: relPath,
            ...(uploaded.item.sha256 ? { sha256: uploaded.item.sha256 } : {}),
            assetId: uploaded.item.id,
            mimeType: uploaded.item.mimeType || 'image/png',
            sizeBytes: uploaded.item.sizeBytes || item.blob.size,
            width: item.width,
            height: item.height,
          },
        });
        useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: patches as never[] });
        succeededIds.push(tile.nodeId);
      } catch (error) {
        const msg = error instanceof Error && error.message ? error.message : 'Tile save failed';
        const patches = planDerivedImageSettlement({ targetNodeId: tile.nodeId, error: msg });
        useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: patches as never[] });
        input.onError(msg);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(GRID_UPLOAD_CONCURRENCY, plan.tiles.length) }, () => worker()),
  );
  return succeededIds;
}
