import { importMediaBytes } from '../../../bridge/apiClient.ts';
import { useCanvasStore } from '../../../store/canvasStore';
import { buildParentGroupExpansionPatch } from '../../utils/planVideoExtractionDownstream.ts';
import {
  planDerivedImageNode,
  planDerivedImageSettlement,
} from '../../../../shared/imageTools/derivedNodeLayout.ts';
import type { ImageToolGraphNode, ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';
import { spawnCloudImageEditNode } from './derivedImageNodeRunner.ts';

export interface GuidedCloudImageEditInput {
  sourceNodeId: string;
  workspaceId: string;
  guideOrigin: string;
  guideLabel: string;
  guideFilename: string;
  guideBlob: Blob;
  guideWidth: number;
  guideHeight: number;
  resultOrigin: string;
  resultLabel: string;
  prompt: string;
  model: ResolvedImageEditModel;
  useDualRef: boolean;
  aspectRatio?: string;
  resolution?: string;
  autoRun: boolean;
  getCurrentWorkspaceId?: () => string | null;
  onError: (message: string) => void;
}

/**
 * Upload a locally-composited guide PNG first, then atomically commit it as a
 * settled 'ready' reference node (avoiding orphan 'generating' placeholders or
 * expanding DERIVED_TASK_ORIGINS) before spawning the downstream cloud edit node.
 */
export async function runGuidedCloudImageEdit(
  input: GuidedCloudImageEditInput,
): Promise<string | null> {
  if (!input.workspaceId) return null;
  let uploaded: Awaited<ReturnType<typeof importMediaBytes>>;
  try {
    const controller = new AbortController();
    uploaded = await importMediaBytes(input.workspaceId, input.guideBlob, {
      signal: controller.signal,
      originalName: input.guideFilename,
    });
  } catch (error) {
    if (input.getCurrentWorkspaceId && input.getCurrentWorkspaceId() !== input.workspaceId) {
      return null;
    }
    const message = error instanceof Error && error.message ? error.message : 'Guide image upload failed';
    input.onError(message);
    return null;
  }

  if (input.getCurrentWorkspaceId && input.getCurrentWorkspaceId() !== input.workspaceId) {
    return null;
  }

  const store = useCanvasStore.getState();
  const source = store.nodes.find((n) => n.id === input.sourceNodeId) as ImageToolGraphNode | undefined;
  if (!source) return null;

  const relPath = uploaded.item.relative_path;
  const mediaUrl = `/omnimux-workflow/api/workspaces/${encodeURIComponent(input.workspaceId)}/file?rel=${encodeURIComponent(relPath)}`;
  const sourceWidth = Number((source.data as Record<string, unknown> | undefined)?.nodeWidth) || 350;

  const plan = planDerivedImageNode({
    sourceNodeId: input.sourceNodeId,
    sourcePosition: source.position ?? { x: 0, y: 0 },
    sourceNodeWidth: sourceWidth,
    parentGroupId: source.parentId,
    origin: input.guideOrigin,
    label: input.guideLabel,
    aspectWidth: input.guideWidth,
    aspectHeight: input.guideHeight,
    extraData: { __workspaceId: input.workspaceId },
    currentNodes: store.nodes as unknown as ImageToolGraphNode[],
  });

  const settlement = planDerivedImageSettlement({
    targetNodeId: plan.targetNodeId,
    label: input.guideLabel,
    result: {
      mediaUrl,
      relativePath: relPath,
      ...(uploaded.item.sha256 ? { sha256: uploaded.item.sha256 } : {}),
      assetId: uploaded.item.id,
      mimeType: uploaded.item.mimeType || 'image/png',
      sizeBytes: uploaded.item.sizeBytes || input.guideBlob.size,
      width: input.guideWidth,
      height: input.guideHeight,
    },
  });

  const guideDraft = plan.addNodes[0]!;
  const readyGuideNode: ImageToolGraphNode = {
    ...guideDraft,
    selected: false,
    data: {
      ...(guideDraft.data ?? {}),
      ...(settlement[0]?.data ?? {}),
      __workspaceId: input.workspaceId,
    },
  };

  const groupPatch = source.parentId
    ? buildParentGroupExpansionPatch(
        store.nodes as never[],
        source.parentId,
        [readyGuideNode] as never[],
        [],
      )
    : null;

  store.applyCanvasInputMutation(
    {
      addNodes: [readyGuideNode] as never[],
      addEdges: plan.addEdges as never[],
      nodePatches: (groupPatch ? [groupPatch] : []) as never[],
    },
    { undoStep: true },
  );

  return spawnCloudImageEditNode({
    sourceNodeId: input.useDualRef ? input.sourceNodeId : plan.targetNodeId,
    extraSourceNodeId: input.useDualRef ? plan.targetNodeId : undefined,
    model: input.model,
    prompt: input.prompt,
    label: input.resultLabel,
    aspectRatio: input.aspectRatio,
    resolution: input.resolution,
    origin: input.resultOrigin,
    autoRun: input.autoRun,
    onError: input.onError,
  });
}
