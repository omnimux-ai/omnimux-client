import { separateImageLayers } from '../../../bridge/apiClient.ts';
import { useCanvasStore } from '../../../store/canvasStore';
import { buildParentGroupExpansionPatch } from '../../utils/planVideoExtractionDownstream.ts';
import {
  type LayerSeparationBox,
  type ResolvedLayerSeparationModel,
} from '../../../../shared/imageTools/layerSeparationContract.ts';
import { planLayerSeparationDownstream } from '../../../../shared/imageTools/planLayerSeparationDownstream.ts';
import { IMAGE_TOOL_DEFAULT_WIDTH } from '../../../../shared/imageTools/derivedNodeLayout.ts';
import type { ImageToolGraphNode } from '../../../../shared/imageTools/types.ts';

export async function runLayerSeparationTool(input: {
  sourceNodeId: string;
  workspaceId: string;
  imagePath: string;
  sourceLabel?: string;
  groupTitle: string;
  layerLabelPrefix: string;
  model: ResolvedLayerSeparationModel;
  resolution?: string;
  prompt?: string;
  boxes: LayerSeparationBox[];
  fallbackError: string;
  createFailedError: string;
  partialFailedMessage: (count: number) => string;
  getCurrentWorkspaceId?: () => string | null;
  onError: (message: string) => void;
}): Promise<string[]> {
  const store = useCanvasStore.getState();
  const source = store.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!source) return [];

  try {
    const res = await separateImageLayers(input.workspaceId, {
      nodeId: input.sourceNodeId,
      imagePath: input.imagePath,
      model: input.model.modelId,
      ...(input.resolution ? { resolution: input.resolution } : {}),
      ...(input.prompt?.trim() ? { prompt: input.prompt.trim() } : {}),
      ...(input.boxes.length > 0 ? { boxes: input.boxes } : {}),
      ...(input.model.routing ? { routing: input.model.routing as unknown as Record<string, unknown> } : {}),
      ...(input.sourceLabel ? { title: input.sourceLabel } : {}),
    });

    if (input.getCurrentWorkspaceId && input.getCurrentWorkspaceId() !== input.workspaceId) {
      return [];
    }
    if (!res.ok || !res.body?.data?.layers || res.body.data.layers.length === 0) {
      input.onError(res.body?.message || res.body?.error || input.fallbackError);
      return [];
    }

    const liveStore = useCanvasStore.getState();
    const liveSource = liveStore.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
    if (!liveSource) return [];
    const liveSourceData = (liveSource.data as Record<string, unknown> | undefined) ?? {};
    const liveDims = liveSourceData.dimensions as { width?: number; height?: number } | undefined;
    const liveSourceWidth = Number(liveSourceData.nodeWidth) || IMAGE_TOOL_DEFAULT_WIDTH;

    const plan = planLayerSeparationDownstream({
      sourceNodeId: input.sourceNodeId,
      sourcePosition: liveSource.position ?? { x: 0, y: 0 },
      sourceNodeWidth: liveSourceWidth,
      parentGroupId: liveSource.parentId,
      groupTitle: input.groupTitle,
      workspaceId: input.workspaceId,
      aspectWidth: liveDims?.width,
      aspectHeight: liveDims?.height,
      defaultLayerError: input.fallbackError,
      layers: res.body.data.layers.map((layer) => ({
        ...layer,
        label: `${input.layerLabelPrefix} ${layer.index + 1}`,
      })),
      currentNodes: liveStore.nodes as unknown as ImageToolGraphNode[],
    });
    if (plan.addNodes.length === 0) return [];

    const groupPatch = liveSource.parentId
      ? buildParentGroupExpansionPatch(liveStore.nodes as never[], liveSource.parentId, plan.addNodes as never[], [])
      : null;
    const applied = liveStore.applyCanvasInputMutation(
      {
        addNodes: plan.addNodes as never[],
        addEdges: plan.addEdges as never[],
        nodePatches: (groupPatch ? [groupPatch] : []) as never[],
      },
      { undoStep: true },
    );
    if (applied.status !== 'allowed') {
      input.onError(input.createFailedError);
      return [];
    }

    const firstNodeId = plan.layerNodeIds[0];
    if (firstNodeId) {
      liveStore.setNodes((nodes) => nodes.map((n) => ({ ...n, selected: n.id === firstNodeId })));
      liveStore.setSelectedElement('node', firstNodeId);
    }
    const failedCount = res.body.data.layers.filter((item) => !item.ok).length;
    if (failedCount > 0) {
      const firstErr = res.body.data.layers.find((item) => !item.ok)?.error;
      const summary = input.partialFailedMessage(failedCount);
      input.onError(firstErr ? `${summary}: ${firstErr}` : summary);
    }
    return plan.layerNodeIds;
  } catch (error) {
    if (input.getCurrentWorkspaceId && input.getCurrentWorkspaceId() !== input.workspaceId) {
      return [];
    }
    const message = error instanceof Error && error.message ? error.message : input.fallbackError;
    input.onError(message);
    return [];
  }
}
