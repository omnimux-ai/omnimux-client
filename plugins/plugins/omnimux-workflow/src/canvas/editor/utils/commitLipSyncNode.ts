/**
 * Shared mutation helper to spawn an unsubmitted lip-sync (`digital_human`)
 * video generation node from image, audio, or multi-select entry points.
 */

import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import type { ResolvedCloudVideoModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
import { isReadyLipSyncMediaNode } from '../../../shared/videoTools/lipSyncContract.ts';
import { planLipSyncDownstreamNode, type LipSyncSourceRef } from './planLipSyncDownstream.ts';

export interface CommitLipSyncNodeInput {
  workspaceId: string | null;
  imageNodeId?: string;
  audioNodeId?: string;
  label: string;
  model?: ResolvedCloudVideoModel | null;
  validatedParams: Readonly<Record<string, string | number>>;
  noWorkspaceMessage: string;
  createFailedMessage: string;
  onCreated?: (nodeId: string) => void;
}

function toSourceRef(
  node: { id: string; parentId?: string; position?: { x: number; y: number }; data?: Record<string, unknown> },
): LipSyncSourceRef {
  const rawW = Number(node.data?.nodeWidth);
  return {
    nodeId: node.id,
    position: node.position ?? { x: 0, y: 0 },
    ...(Number.isFinite(rawW) && rawW > 0 ? { width: rawW } : {}),
    ...(node.parentId ? { parentId: node.parentId } : {}),
  };
}

export function commitLipSyncNode(input: CommitLipSyncNodeInput): boolean {
  if (!input.workspaceId) {
    toast.error(input.noWorkspaceMessage);
    return false;
  }
  const store = useCanvasStore.getState();
  const imageNode = input.imageNodeId ? store.nodes.find((n) => n.id === input.imageNodeId) : undefined;
  const audioNode = input.audioNodeId ? store.nodes.find((n) => n.id === input.audioNodeId) : undefined;
  if (input.imageNodeId && (!imageNode || !isReadyLipSyncMediaNode(imageNode as never, 'image'))) {
    toast.error(input.createFailedMessage);
    return false;
  }
  if (input.audioNodeId && (!audioNode || !isReadyLipSyncMediaNode(audioNode as never, 'audio'))) {
    toast.error(input.createFailedMessage);
    return false;
  }
  if (!imageNode && !audioNode) {
    toast.error(input.createFailedMessage);
    return false;
  }

  const plan = planLipSyncDownstreamNode({
    ...(imageNode ? { imageSource: toSourceRef(imageNode as never) } : {}),
    ...(audioNode ? { audioSource: toSourceRef(audioNode as never) } : {}),
    label: input.label,
    model: input.model,
    catalog: store.catalogRuntime,
    validatedParams: input.validatedParams,
    currentNodes: store.nodes as never[],
  });
  if (!plan) {
    toast.error(input.createFailedMessage);
    return false;
  }

  const nodesWithWs = plan.addNodes.map((n) => ({
    ...n,
    data: { ...(n.data ?? {}), __workspaceId: input.workspaceId },
  }));

  const applied = store.applyCanvasInputMutation(
    {
      addNodes: nodesWithWs as never[],
      addEdges: plan.addEdges as never[],
      ...(plan.nodePatches.length ? { nodePatches: plan.nodePatches as never[] } : {}),
    },
    { undoStep: true },
  );
  if (applied.status !== 'allowed') {
    toast.error(input.createFailedMessage);
    return false;
  }

  store.setNodes((nodes) => nodes.map((n) => ({ ...n, selected: n.id === plan.targetNodeId })));
  store.setSelectedElement('node', plan.targetNodeId);
  input.onCreated?.(plan.targetNodeId);
  return true;
}
