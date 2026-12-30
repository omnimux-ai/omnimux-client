import { cleanImageRegion, importMediaBytes } from '../../../bridge/apiClient.ts';
import { useCanvasStore } from '../../../store/canvasStore';
import { useExecutionStore } from '../../../store/executionStore';
import { buildParentGroupExpansionPatch } from '../../utils/planVideoExtractionDownstream.ts';
import {
  IMAGE_ANNOTATE_ORIGIN,
  IMAGE_CROP_ORIGIN,
  IMAGE_GRID_SPLIT_ORIGIN,
  IMAGE_REMOVE_WATERMARK_ORIGIN,
  IMAGE_ROTATE_ORIGIN,
  isDerivedTargetStillActive,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
  type DerivedTaskOrigin,
} from '../../utils/derivedTaskActivity.ts';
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
import type { ResolvedImageUpscaleModel } from '../../../../shared/imageTools/imageUpscaleContract.ts';
import { planImageUpscaleNode } from '../../../../shared/imageTools/planImageUpscaleDownstream.ts';
import { normalizedCropToPixels, type CropRect } from '../../../../shared/imageTools/cropMath.ts';
import type { AnnotationItem } from '../../../../shared/imageTools/annotateModel.ts';
import type { ImageWatermarkBox, ImageWatermarkMethod } from '../../../../shared/imageTools/imageWatermarkContract.ts';
import type { PresetNodeMeta } from '../../../../shared/imageTools/presetWorkflows.ts';
import {
  compositeAnnotationsToBlob,
  cropImageToBlob,
  rotateImage90Blob,
  sliceImageToGridBlobs,
} from './imageCanvasProcessor.ts';
import type { ImageToolGraphNode, ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';

const activeImageControllers = new Map<string, AbortController>();

function controllerKey(origin: string, nodeId: string): string {
  return `${origin}:${nodeId}`;
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError');
}

export function abortDerivedImageTask(origin: string, nodeId: string): void {
  const key = controllerKey(origin, nodeId);
  const controller = activeImageControllers.get(key);
  if (controller) {
    activeImageControllers.delete(key);
    controller.abort();
  }
}

function isImageTaskTargetLive(
  workspaceId: string,
  targetNodeId: string,
  getCurrentWorkspaceId?: () => string | null,
): boolean {
  const store = useCanvasStore.getState();
  return isDerivedTargetStillActive({
    workspaceId,
    targetNodeId,
    currentWorkspaceId: getCurrentWorkspaceId ? getCurrentWorkspaceId() : workspaceId,
    currentNodes: store.nodes as unknown as Array<{ id: string; data?: Record<string, unknown> }>,
  });
}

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
  origin: DerivedTaskOrigin;
  label: string;
  filename: string;
  aspectWidth?: number;
  aspectHeight?: number;
  existingNodeId?: string;
  extraData?: Record<string, unknown>;
  getCurrentWorkspaceId?: () => string | null;
  produce: (signal: AbortSignal) => Promise<{ blob: Blob; width: number; height: number }>;
  onError: (message: string) => void;
}): Promise<string | null> {
  if (input.existingNodeId && isDerivedTaskActive(input.origin, input.existingNodeId)) {
    return input.existingNodeId;
  }
  const store = useCanvasStore.getState();
  const source = store.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!source && !input.existingNodeId) return null;

  const sourceWidth = Number((source?.data as Record<string, unknown> | undefined)?.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;
  const plan = planDerivedImageNode({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: source?.position ?? { x: 0, y: 0 },
    sourceNodeWidth: sourceWidth,
    parentGroupId: source?.parentId,
    origin: input.origin,
    label: input.label,
    aspectWidth: input.aspectWidth,
    aspectHeight: input.aspectHeight,
    existingNodeId: input.existingNodeId,
    extraData: {
      ...(input.extraData ?? {}),
      __workspaceId: input.workspaceId,
    },
    currentNodes: store.nodes as unknown as ImageToolGraphNode[],
  });

  const groupPatches = input.existingNodeId
    ? []
    : computeGroupExpansionPatches(store.nodes, source?.parentId, plan.addNodes);
  store.applyCanvasInputMutation(
    {
      addNodes: plan.addNodes as never[],
      addEdges: plan.addEdges as never[],
      nodePatches: [...plan.nodePatches, ...groupPatches] as never[],
    },
    { undoStep: !input.existingNodeId },
  );
  if (!input.existingNodeId) {
    selectNodeById(plan.targetNodeId);
  }

  const controller = new AbortController();
  const key = controllerKey(input.origin, plan.targetNodeId);
  activeImageControllers.set(key, controller);
  registerDerivedTask(input.origin, plan.targetNodeId);

  try {
    const { blob, width, height } = await input.produce(controller.signal);
    if (controller.signal.aborted || !isImageTaskTargetLive(input.workspaceId, plan.targetNodeId, input.getCurrentWorkspaceId)) {
      return null;
    }
    const uploaded = await importMediaBytes(input.workspaceId, blob, {
      signal: controller.signal,
      originalName: input.filename,
    });
    if (controller.signal.aborted || !isImageTaskTargetLive(input.workspaceId, plan.targetNodeId, input.getCurrentWorkspaceId)) {
      return null;
    }
    const relPath = uploaded.item.relative_path;
    const mediaUrl = `/omnimux-workflow/api/workspaces/${encodeURIComponent(input.workspaceId)}/file?rel=${encodeURIComponent(relPath)}`;

    const currentNode = useCanvasStore.getState().nodes.find((n) => n.id === plan.targetNodeId);
    const existingWidth = Number((currentNode?.data as Record<string, unknown> | undefined)?.nodeWidth);
    const patches = planDerivedImageSettlement({
      targetNodeId: plan.targetNodeId,
      label: input.label,
      ...(Number.isFinite(existingWidth) && existingWidth > 0 ? { nodeWidth: existingWidth } : {}),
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
    if (controller.signal.aborted || isAbortError(error) || !isImageTaskTargetLive(input.workspaceId, plan.targetNodeId, input.getCurrentWorkspaceId)) {
      return null;
    }
    const message = error instanceof Error && error.message ? error.message : 'Image processing failed';
    const patches = planDerivedImageSettlement({ targetNodeId: plan.targetNodeId, error: message });
    useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: patches as never[] });
    input.onError(message);
    return null;
  } finally {
    if (activeImageControllers.get(key) === controller) {
      activeImageControllers.delete(key);
    }
    releaseDerivedTask(input.origin, plan.targetNodeId);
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
  preferredAspectRatio?: string;
  resolution?: string;
  nodeWidth?: number;
  nodeHeight?: number;
  presetMeta?: PresetNodeMeta;
  origin: string;
  autoRun: boolean;
  onError?: (message: string) => void;
}): string | null {
  const store = useCanvasStore.getState();
  const source = store.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!source) return null;

  const sourceWidth = Number((source.data as Record<string, unknown> | undefined)?.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;
  const targetWidth = typeof input.nodeWidth === 'number' && Number.isFinite(input.nodeWidth) && input.nodeWidth > 0
    ? Math.round(input.nodeWidth)
    : IMAGE_TOOL_DEFAULT_WIDTH;
  const targetHeight = typeof input.nodeHeight === 'number' && Number.isFinite(input.nodeHeight) && input.nodeHeight > 0
    ? Math.round(input.nodeHeight)
    : IMAGE_TOOL_DEFAULT_WIDTH;
  const targetNodeId = `node_imgedit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const position = findNextDownstreamSlot({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: source.position ?? { x: 0, y: 0 },
    sourceNodeWidth: sourceWidth,
    parentGroupId: source.parentId,
    estimatedHeight: targetHeight,
    nodeWidth: targetWidth,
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
      nodeWidth: targetWidth,
      nodeHeight: targetHeight,
      ...(input.preferredAspectRatio ? { preferredAspectRatio: input.preferredAspectRatio } : {}),
      ...(input.presetMeta ? { presetMeta: input.presetMeta } : {}),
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
  selectedIndices?: readonly number[];
  createGroup?: boolean;
  groupTitle?: string;
  upscale?: {
    model: ResolvedImageUpscaleModel;
    validatedParams: Readonly<Record<string, string>>;
    labelSuffix: string;
  };
  getCurrentWorkspaceId?: () => string | null;
  onError: (message: string) => void;
}): Promise<string[]> {
  const store = useCanvasStore.getState();
  const source = store.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!source) return [];

  const sourceData = (source.data as Record<string, unknown> | undefined) ?? {};
  const dims = sourceData.dimensions as { width?: number; height?: number } | undefined;
  const estimatedWidth = Number(dims?.width) || Number(sourceData.nodeWidth) || 1024;
  const estimatedHeight = Number(dims?.height) || Number(sourceData.nodeHeight) || 1024;
  const sourceWidth = Number(sourceData.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;

  const plan = planGridSplitDownstream({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: source.position ?? { x: 0, y: 0 },
    sourceNodeWidth: sourceWidth,
    parentGroupId: source.parentId,
    baseLabel: input.baseLabel,
    groupTitle: input.groupTitle,
    createGroup: input.createGroup,
    selectedIndices: input.selectedIndices,
    imageWidth: Math.max(input.cols, Math.round(estimatedWidth)),
    imageHeight: Math.max(input.rows, Math.round(estimatedHeight)),
    rows: input.rows,
    cols: input.cols,
    sourceImageUrl: input.imageUrl,
    workspaceId: input.workspaceId,
    currentNodes: store.nodes as unknown as ImageToolGraphNode[],
  });
  if (plan.tiles.length === 0) return [];

  // Provision placeholder task cards immediately before asynchronous slicing begins.
  store.applyCanvasInputMutation(
    {
      addNodes: plan.addNodes as never[],
      addEdges: plan.addEdges as never[],
      nodePatches: computeGroupExpansionPatches(
        store.nodes,
        source.parentId,
        plan.addNodes,
      ) as never[],
    },
    { undoStep: true },
  );

  const controller = new AbortController();
  for (const tile of plan.tiles) {
    activeImageControllers.set(controllerKey(IMAGE_GRID_SPLIT_ORIGIN, tile.nodeId), controller);
    registerDerivedTask(IMAGE_GRID_SPLIT_ORIGIN, tile.nodeId);
  }

  const releaseAllTiles = () => {
    for (const tile of plan.tiles) {
      const key = controllerKey(IMAGE_GRID_SPLIT_ORIGIN, tile.nodeId);
      if (activeImageControllers.get(key) === controller) {
        activeImageControllers.delete(key);
      }
      releaseDerivedTask(IMAGE_GRID_SPLIT_ORIGIN, tile.nodeId);
    }
  };

  let sliced: Awaited<ReturnType<typeof sliceImageToGridBlobs>>;
  try {
    sliced = await sliceImageToGridBlobs(
      input.imageUrl,
      (w, h) => computeGridSliceRects(w, h, input.rows, input.cols),
      controller.signal,
    );
  } catch (error) {
    const isAborted = controller.signal.aborted || isAbortError(error);
    if (!isAborted) {
      const msg = error instanceof Error && error.message ? error.message : 'Grid split failed';
      const errorPatches = plan.tiles
        .filter((tile) => isImageTaskTargetLive(input.workspaceId, tile.nodeId, input.getCurrentWorkspaceId))
        .flatMap((tile) => planDerivedImageSettlement({ targetNodeId: tile.nodeId, error: msg }));
      if (errorPatches.length > 0) {
        useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: errorPatches as never[] });
      }
      input.onError(msg);
    }
    releaseAllTiles();
    return [];
  }

  if (controller.signal.aborted) {
    releaseAllTiles();
    return [];
  }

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
      if (controller.signal.aborted || !isImageTaskTargetLive(input.workspaceId, tile.nodeId, input.getCurrentWorkspaceId)) {
        continue;
      }
      try {
        const uploaded = await importMediaBytes(input.workspaceId, item.blob, {
          signal: controller.signal,
          originalName: `grid_${input.rows}x${input.cols}_${tile.row + 1}_${tile.col + 1}_${Date.now()}.png`,
        });
        if (controller.signal.aborted || !isImageTaskTargetLive(input.workspaceId, tile.nodeId, input.getCurrentWorkspaceId)) {
          continue;
        }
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
        if (input.upscale) {
          try {
            const liveStore = useCanvasStore.getState();
            const tileNode = liveStore.nodes.find((n) => n.id === tile.nodeId);
            if (tileNode) {
              const tilePos = tileNode.position ?? { x: 0, y: 0 };
              const upPlan = planImageUpscaleNode({
                sourceImageNodeId: tile.nodeId,
                sourcePosition: tilePos,
                sourceNodeWidth: plan.tileWidth,
                parentGroupId: tileNode.parentId,
                label: `${tile.label} ${input.upscale.labelSuffix}`,
                model: input.upscale.model,
                validatedParams: input.upscale.validatedParams,
                aspectWidth: item.width,
                aspectHeight: item.height,
                currentNodes: liveStore.nodes as unknown as ImageToolGraphNode[],
              });
              const upNodes = upPlan.addNodes.map((n) => ({
                ...n,
                selected: false,
                data: { ...(n.data ?? {}), __workspaceId: input.workspaceId },
              }));
              const upGroupPatches = computeGroupExpansionPatches(
                liveStore.nodes,
                tileNode.parentId,
                upNodes,
              );
              const upApplied = liveStore.applyCanvasInputMutation({
                addNodes: upNodes as never[],
                addEdges: upPlan.addEdges as never[],
                nodePatches: upGroupPatches as never[],
              });
              if (upApplied.status !== 'allowed') {
                input.onError('Upscale node creation skipped');
              }
            }
          } catch (upErr) {
            const upMsg = upErr instanceof Error && upErr.message ? upErr.message : 'Upscale node creation failed';
            input.onError(upMsg);
          }
        }
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error) || !isImageTaskTargetLive(input.workspaceId, tile.nodeId, input.getCurrentWorkspaceId)) {
          continue;
        }
        const msg = error instanceof Error && error.message ? error.message : 'Tile save failed';
        const patches = planDerivedImageSettlement({ targetNodeId: tile.nodeId, error: msg });
        useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: patches as never[] });
        input.onError(msg);
      }
    }
  };

  try {
    await Promise.all(
      Array.from({ length: Math.min(GRID_UPLOAD_CONCURRENCY, plan.tiles.length) }, () => worker()),
    );
    return succeededIds;
  } finally {
    releaseAllTiles();
  }
}

export async function runLocalWatermarkRemoveTool(input: {
  sourceNodeId: string;
  workspaceId: string;
  imagePath: string;
  label: string;
  regions: ImageWatermarkBox[];
  method: ImageWatermarkMethod;
  existingNodeId?: string;
  getCurrentWorkspaceId?: () => string | null;
  onError: (message: string) => void;
}): Promise<string | null> {
  if (input.existingNodeId && isDerivedTaskActive(IMAGE_REMOVE_WATERMARK_ORIGIN, input.existingNodeId)) {
    return input.existingNodeId;
  }
  const store = useCanvasStore.getState();
  const source = store.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!source && !input.existingNodeId) return null;

  const sourceWidth = Number((source?.data as Record<string, unknown> | undefined)?.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;
  const plan = planDerivedImageNode({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: source?.position ?? { x: 0, y: 0 },
    sourceNodeWidth: sourceWidth,
    parentGroupId: source?.parentId,
    origin: IMAGE_REMOVE_WATERMARK_ORIGIN,
    label: input.label,
    existingNodeId: input.existingNodeId,
    extraData: {
      sourceImageUrl: input.imagePath,
      watermarkRegions: input.regions,
      watermarkMethod: input.method,
      __workspaceId: input.workspaceId,
    },
    currentNodes: store.nodes as unknown as ImageToolGraphNode[],
  });

  const groupPatches = input.existingNodeId
    ? []
    : computeGroupExpansionPatches(store.nodes, source?.parentId, plan.addNodes);
  store.applyCanvasInputMutation(
    {
      addNodes: plan.addNodes as never[],
      addEdges: plan.addEdges as never[],
      nodePatches: [...plan.nodePatches, ...groupPatches] as never[],
    },
    { undoStep: !input.existingNodeId },
  );
  if (!input.existingNodeId) {
    selectNodeById(plan.targetNodeId);
  }

  const controller = new AbortController();
  const key = controllerKey(IMAGE_REMOVE_WATERMARK_ORIGIN, plan.targetNodeId);
  activeImageControllers.set(key, controller);
  registerDerivedTask(IMAGE_REMOVE_WATERMARK_ORIGIN, plan.targetNodeId);

  try {
    const res = await cleanImageRegion(
      input.workspaceId,
      {
        nodeId: input.sourceNodeId || plan.targetNodeId,
        imagePath: input.imagePath,
        regions: input.regions,
        method: input.method,
        title: input.label,
      },
      controller.signal,
    );
    if (controller.signal.aborted || !isImageTaskTargetLive(input.workspaceId, plan.targetNodeId, input.getCurrentWorkspaceId)) {
      return null;
    }
    if (!res.ok || !res.body?.data) {
      const msg = res.body?.message || res.body?.error || 'Local watermark removal failed';
      const patches = planDerivedImageSettlement({ targetNodeId: plan.targetNodeId, error: msg });
      useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: patches as never[] });
      input.onError(msg);
      return null;
    }
    const out = res.body.data;
    const currentNode = useCanvasStore.getState().nodes.find((n) => n.id === plan.targetNodeId);
    const existingWidth = Number((currentNode?.data as Record<string, unknown> | undefined)?.nodeWidth);
    const patches = planDerivedImageSettlement({
      targetNodeId: plan.targetNodeId,
      label: input.label,
      ...(Number.isFinite(existingWidth) && existingWidth > 0 ? { nodeWidth: existingWidth } : {}),
      result: {
        mediaUrl: out.mediaUrl || out.previewUrl,
        ...(out.relativePath ? { relativePath: out.relativePath } : {}),
        ...(out.sha256 ? { sha256: out.sha256 } : {}),
        ...(out.assetId ? { assetId: out.assetId } : {}),
        mimeType: out.mimeType || 'image/png',
        sizeBytes: out.sizeBytes,
        ...(out.width ? { width: out.width } : {}),
        ...(out.height ? { height: out.height } : {}),
      },
    });
    useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: patches as never[] });
    return plan.targetNodeId;
  } catch (error) {
    if (controller.signal.aborted || isAbortError(error) || !isImageTaskTargetLive(input.workspaceId, plan.targetNodeId, input.getCurrentWorkspaceId)) {
      return null;
    }
    const message = error instanceof Error && error.message ? error.message : 'Local watermark removal failed';
    const patches = planDerivedImageSettlement({ targetNodeId: plan.targetNodeId, error: message });
    useCanvasStore.getState().applyCanvasInputMutation({ nodePatches: patches as never[] });
    input.onError(message);
    return null;
  } finally {
    if (activeImageControllers.get(key) === controller) {
      activeImageControllers.delete(key);
    }
    releaseDerivedTask(IMAGE_REMOVE_WATERMARK_ORIGIN, plan.targetNodeId);
  }
}

export async function retryLocalDerivedImageNode(input: {
  targetNodeId: string;
  workspaceId: string;
  nodeData: Record<string, unknown>;
  label?: string;
  sourceUnavailableMessage: string;
  getCurrentWorkspaceId?: () => string | null;
  onError: (message: string) => void;
}): Promise<string | null> {
  const origin = typeof input.nodeData.origin === 'string' ? input.nodeData.origin : '';
  if (
    origin !== IMAGE_ROTATE_ORIGIN
    && origin !== IMAGE_CROP_ORIGIN
    && origin !== IMAGE_GRID_SPLIT_ORIGIN
    && origin !== IMAGE_ANNOTATE_ORIGIN
    && origin !== IMAGE_REMOVE_WATERMARK_ORIGIN
  ) {
    return null;
  }
  const store = useCanvasStore.getState();
  const rawSourceId = input.nodeData.sourceImageNodeId;
  const sourceNodeId = typeof rawSourceId === 'string' && rawSourceId
    ? rawSourceId
    : store.edges.find((e) => e.target === input.targetNodeId)?.source ?? '';
  const sourceNode = sourceNodeId ? store.nodes.find((n) => n.id === sourceNodeId) : undefined;
  const sourceData = (sourceNode?.data as Record<string, unknown> | undefined) ?? {};
  const sourceUrl = (typeof sourceData.previewUrl === 'string' && sourceData.previewUrl)
    || (typeof sourceData.mediaUrl === 'string' && sourceData.mediaUrl)
    || (typeof input.nodeData.sourceImageUrl === 'string' && input.nodeData.sourceImageUrl)
    || '';

  if (!sourceUrl) {
    input.onError(input.sourceUnavailableMessage);
    return null;
  }

  const label = input.label || (typeof input.nodeData.label === 'string' ? input.nodeData.label : origin);
  if (origin === IMAGE_ROTATE_ORIGIN) {
    return runLocalDerivedImageTool({
      sourceNodeId,
      existingNodeId: input.targetNodeId,
      workspaceId: input.workspaceId,
      origin: IMAGE_ROTATE_ORIGIN,
      label,
      filename: `rotated_${Date.now()}.png`,
      extraData: { sourceImageUrl: sourceUrl },
      getCurrentWorkspaceId: input.getCurrentWorkspaceId,
      produce: (signal) => rotateImage90Blob(sourceUrl, signal),
      onError: input.onError,
    });
  }
  if (origin === IMAGE_CROP_ORIGIN) {
    const cropRect = input.nodeData.cropRect as CropRect | undefined;
    if (!cropRect || !Number.isFinite(cropRect.width) || !Number.isFinite(cropRect.height)) {
      input.onError(input.sourceUnavailableMessage);
      return null;
    }
    return runLocalDerivedImageTool({
      sourceNodeId,
      existingNodeId: input.targetNodeId,
      workspaceId: input.workspaceId,
      origin: IMAGE_CROP_ORIGIN,
      label,
      filename: `cropped_${Date.now()}.png`,
      extraData: { sourceImageUrl: sourceUrl, cropRect },
      getCurrentWorkspaceId: input.getCurrentWorkspaceId,
      produce: (signal) => cropImageToBlob(sourceUrl, (w, h) => normalizedCropToPixels(cropRect, w, h), signal),
      onError: input.onError,
    });
  }
  if (origin === IMAGE_ANNOTATE_ORIGIN) {
    const annotateItems = Array.isArray(input.nodeData.annotateItems)
      ? (input.nodeData.annotateItems as AnnotationItem[])
      : [];
    if (annotateItems.length === 0) {
      input.onError(input.sourceUnavailableMessage);
      return null;
    }
    return runLocalDerivedImageTool({
      sourceNodeId,
      existingNodeId: input.targetNodeId,
      workspaceId: input.workspaceId,
      origin: IMAGE_ANNOTATE_ORIGIN,
      label,
      filename: `annotated_${Date.now()}.png`,
      extraData: { sourceImageUrl: sourceUrl, annotateItems },
      getCurrentWorkspaceId: input.getCurrentWorkspaceId,
      produce: (signal) => compositeAnnotationsToBlob(sourceUrl, annotateItems, signal),
      onError: input.onError,
    });
  }
  if (origin === IMAGE_REMOVE_WATERMARK_ORIGIN) {
    const regions = Array.isArray(input.nodeData.watermarkRegions)
      ? (input.nodeData.watermarkRegions as ImageWatermarkBox[])
      : [];
    const method = (input.nodeData.watermarkMethod as ImageWatermarkMethod | undefined) ?? 'auto';
    const localSourcePath =
      (typeof sourceData.relativePath === 'string' && sourceData.relativePath)
      || (typeof sourceData.mediaUrl === 'string' && sourceData.mediaUrl)
      || (typeof sourceData.realPath === 'string' && sourceData.realPath)
      || sourceUrl;
    if (regions.length === 0 || !localSourcePath) {
      input.onError(input.sourceUnavailableMessage);
      return null;
    }
    return runLocalWatermarkRemoveTool({
      sourceNodeId,
      existingNodeId: input.targetNodeId,
      workspaceId: input.workspaceId,
      imagePath: localSourcePath,
      label,
      regions,
      method,
      getCurrentWorkspaceId: input.getCurrentWorkspaceId,
      onError: input.onError,
    });
  }
  // IMAGE_GRID_SPLIT_ORIGIN: re-slice only this tile in place.
  const gridRows = Number(input.nodeData.gridRows);
  const gridCols = Number(input.nodeData.gridCols);
  const gridRow = Number(input.nodeData.gridRow);
  const gridCol = Number(input.nodeData.gridCol);
  if (
    !Number.isInteger(gridRows) || !Number.isInteger(gridCols)
    || !Number.isInteger(gridRow) || !Number.isInteger(gridCol)
  ) {
    input.onError(input.sourceUnavailableMessage);
    return null;
  }
  return runLocalDerivedImageTool({
    sourceNodeId,
    existingNodeId: input.targetNodeId,
    workspaceId: input.workspaceId,
    origin: IMAGE_GRID_SPLIT_ORIGIN,
    label,
    filename: `grid_${gridRows}x${gridCols}_${gridRow + 1}_${gridCol + 1}_${Date.now()}.png`,
    extraData: { sourceImageUrl: sourceUrl, gridRows, gridCols, gridRow, gridCol },
    getCurrentWorkspaceId: input.getCurrentWorkspaceId,
    produce: (signal) => cropImageToBlob(sourceUrl, (w, h) => {
      const targetRect = computeGridSliceRects(w, h, gridRows, gridCols)
        .find((r) => r.row === gridRow && r.col === gridCol);
      if (!targetRect) {
        throw new Error('Grid tile bounds not found');
      }
      return { x: targetRect.x, y: targetRect.y, width: targetRect.width, height: targetRect.height };
    }, signal),
    onError: input.onError,
  });
}
