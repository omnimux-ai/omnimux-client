/**
 * Pure async runner for `片段重拍` (clip reshoot).
 *
 * Keeps zero React/store/UI imports so lifecycle & cancellation tests run
 * directly under `node --test`. Never triggers paid video generation.
 */

import type { ResolvedCloudVideoModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  buildReshootNodeLabel,
  isFullRangeReshoot,
  planVideoReshootNode,
} from './planVideoReshootDownstream.ts';
import {
  VIDEO_TRIM_ORIGIN,
  buildTrimNodeLabel,
  planVideoTrimProvisioning,
  planVideoTrimSettlement,
} from './planVideoTrimDownstream.ts';
import type { DownstreamEdge, DownstreamGraphNode } from './videoToolDownstreamPlanner.ts';

export interface ExecuteVideoReshootInput {
  workspaceId: string;
  sourceVideoNodeId: string;
  sourceVideoPath: string;
  sourceLabel?: string;
  sourceNodeWidth: number;
  sourceAspectWidth?: number;
  sourceAspectHeight?: number;
  durationSeconds: number;
  startSeconds: number;
  endSeconds: number;
  prompt: string;
  model: ResolvedCloudVideoModel;
  reshootSuffix: string;
  trimSuffix: string;
  trimRunningMessage: string;
  trimFailedMessage: string;
  reshootFailedMessage?: string;
  getNodes: () => readonly DownstreamGraphNode[];
  getEdges: () => readonly DownstreamEdge[];
  getLiveWorkspaceId: () => string | null;
  applyMutation: (
    mutation: { addNodes?: unknown[]; addEdges?: unknown[]; nodePatches?: unknown[] },
    options?: { undoStep?: boolean },
  ) => { status: string };
  onSelectTarget: (nodeId: string) => void;
  registerTrimTask: (nodeId: string) => void;
  releaseTrimTask: (nodeId: string) => void;
  trimVideo: (
    workspaceId: string,
    payload: {
      nodeId: string;
      videoPath: string;
      startSeconds: number;
      endSeconds: number;
      keepAudio: boolean;
      precise: boolean;
      title: string;
    },
  ) => Promise<{
    ok: boolean;
    body?: {
      data?: {
        videoPath: string;
        mediaUrl: string;
        previewUrl: string;
        relativePath?: string;
        relPath?: string;
        durationSeconds?: number;
        width?: number;
        height?: number;
        mimeType?: string;
        sizeBytes?: number;
      };
      message?: string;
      error?: string;
    };
  }>;
  onError: (message: string) => void;
  signal?: AbortSignal;
}

export async function executeVideoReshootTask(
  input: ExecuteVideoReshootInput,
): Promise<{ ok: boolean; targetNodeId?: string; trimNodeId?: string; error?: string }> {
  if (input.getLiveWorkspaceId() !== input.workspaceId) {
    return { ok: false, error: 'workspace-changed' };
  }
  const nodesNow = input.getNodes();
  const sourceNode = nodesNow.find((n) => n.id === input.sourceVideoNodeId);
  if (!sourceNode) {
    return { ok: false, error: 'source-missing' };
  }

  const reshootLabel = buildReshootNodeLabel(input.sourceLabel, input.reshootSuffix);

  if (isFullRangeReshoot(input.startSeconds, input.endSeconds, input.durationSeconds)) {
    const plan = planVideoReshootNode({
      sourceVideoNodeId: input.sourceVideoNodeId,
      sourcePosition: sourceNode.position ?? { x: 0, y: 0 },
      sourceNodeWidth: input.sourceNodeWidth,
      parentGroupId: sourceNode.parentId,
      label: reshootLabel,
      prompt: input.prompt,
      model: input.model,
      aspectWidth: input.sourceAspectWidth,
      aspectHeight: input.sourceAspectHeight,
      currentNodes: nodesNow,
      currentEdges: input.getEdges(),
    });
    const nodesWithWs = plan.addNodes.map((node) => ({
      ...node,
      data: { ...node.data, __workspaceId: input.workspaceId },
    }));
    const applied = input.applyMutation(
      { addNodes: nodesWithWs, addEdges: plan.addEdges, nodePatches: plan.nodePatches },
      { undoStep: true },
    );
    if (applied.status !== 'allowed') {
      input.onError(input.reshootFailedMessage || input.trimFailedMessage);
      return { ok: false, error: 'mutation-blocked' };
    }
    input.onSelectTarget(plan.targetNodeId);
    return { ok: true, targetNodeId: plan.targetNodeId };
  }

  const trimLabel = buildTrimNodeLabel(
    input.sourceLabel,
    input.startSeconds,
    input.endSeconds,
    input.trimSuffix,
  );
  const trimProvision = planVideoTrimProvisioning({
    videoNodeId: input.sourceVideoNodeId,
    videoPosition: sourceNode.position ?? { x: 0, y: 0 },
    videoNodeWidth: input.sourceNodeWidth,
    parentGroupId: sourceNode.parentId,
    startSeconds: input.startSeconds,
    endSeconds: input.endSeconds,
    keepAudio: true,
    label: trimLabel,
    runningMessage: input.trimRunningMessage,
    sourceVideoPath: input.sourceVideoPath,
    aspectWidth: input.sourceAspectWidth,
    aspectHeight: input.sourceAspectHeight,
    currentNodes: nodesNow,
    currentEdges: input.getEdges(),
  });
  const trimNodeId = trimProvision.targetNodeId;
  input.registerTrimTask(trimNodeId);

  try {
    const trimNodesWithWs = trimProvision.addNodes.map((node) => ({
      ...node,
      data: { ...node.data, __workspaceId: input.workspaceId },
    }));
    const appliedTrim = input.applyMutation(
      {
        addNodes: trimNodesWithWs,
        addEdges: trimProvision.addEdges,
        nodePatches: trimProvision.nodePatches,
      },
      { undoStep: true },
    );
    if (appliedTrim.status !== 'allowed') {
      input.onError(input.trimFailedMessage);
      return { ok: false, error: 'mutation-blocked' };
    }

    const res = await input.trimVideo(input.workspaceId, {
      nodeId: input.sourceVideoNodeId,
      videoPath: input.sourceVideoPath,
      startSeconds: input.startSeconds,
      endSeconds: input.endSeconds,
      keepAudio: true,
      precise: true,
      title: trimLabel,
    });

    if (input.signal?.aborted || input.getLiveWorkspaceId() !== input.workspaceId) {
      return { ok: false, trimNodeId, error: 'aborted' };
    }
    const afterTrimNodes = input.getNodes();
    const trimNode = afterTrimNodes.find((n) => n.id === trimNodeId);
    if (!trimNode) {
      return { ok: false, trimNodeId, error: 'trim-node-deleted' };
    }

    if (!res.ok || !res.body?.data) {
      const msg = res.body?.message || res.body?.error || input.trimFailedMessage;
      const settlement = planVideoTrimSettlement({ targetNodeId: trimNodeId, error: msg });
      input.applyMutation({ nodePatches: settlement.nodePatches });
      input.onError(msg);
      return { ok: false, trimNodeId, error: msg };
    }

    const trimSettlement = planVideoTrimSettlement({
      targetNodeId: trimNodeId,
      label: trimLabel,
      trimResult: res.body.data as any,
    });
    // Settle the completed trim node independently first so a blocked reshoot
    // mutation never strands the trim placeholder in `running`.
    input.applyMutation({ nodePatches: trimSettlement.nodePatches }, { undoStep: false });

    const reshootPlan = planVideoReshootNode({
      sourceVideoNodeId: trimNodeId,
      sourcePosition: trimNode.position ?? { x: 0, y: 0 },
      sourceNodeWidth: Number((trimNode.data as Record<string, unknown> | undefined)?.nodeWidth) || input.sourceNodeWidth,
      parentGroupId: trimNode.parentId,
      label: reshootLabel,
      prompt: input.prompt,
      model: input.model,
      aspectWidth: res.body.data.width ?? input.sourceAspectWidth,
      aspectHeight: res.body.data.height ?? input.sourceAspectHeight,
      currentNodes: afterTrimNodes,
      currentEdges: input.getEdges(),
    });
    const reshootNodesWithWs = reshootPlan.addNodes.map((node) => ({
      ...node,
      data: { ...node.data, __workspaceId: input.workspaceId },
    }));
    const appliedReshoot = input.applyMutation(
      {
        addNodes: reshootNodesWithWs,
        addEdges: reshootPlan.addEdges,
        nodePatches: reshootPlan.nodePatches,
      },
      { undoStep: true },
    );
    if (appliedReshoot.status !== 'allowed') {
      input.onError(input.reshootFailedMessage || input.trimFailedMessage);
      return { ok: false, trimNodeId, error: 'mutation-blocked' };
    }
    input.onSelectTarget(reshootPlan.targetNodeId);
    return { ok: true, trimNodeId, targetNodeId: reshootPlan.targetNodeId };
  } catch (error) {
    if (input.signal?.aborted || input.getLiveWorkspaceId() !== input.workspaceId) {
      return { ok: false, trimNodeId, error: 'aborted' };
    }
    if (!input.getNodes().some((n) => n.id === trimNodeId)) {
      return { ok: false, trimNodeId, error: 'trim-node-deleted' };
    }
    const msg = error instanceof Error && error.message ? error.message : input.trimFailedMessage;
    const settlement = planVideoTrimSettlement({ targetNodeId: trimNodeId, error: msg });
    input.applyMutation({ nodePatches: settlement.nodePatches });
    input.onError(msg);
    return { ok: false, trimNodeId, error: msg };
  } finally {
    input.releaseTrimTask(trimNodeId);
  }
}

export { VIDEO_TRIM_ORIGIN };
