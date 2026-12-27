/**
 * Pure async runner for `创意片头` (captures frame via `/capture-frame`, then
 * atomically spawns the 2-node or 3-node configure-before-run chain).
 */

import type { ResolvedImageEditModel } from '../../../shared/imageTools/types.ts';
import type { ResolvedCloudVideoModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  buildCreativeIntroImagePrompt,
  buildCreativeIntroMotionPrompt,
  type CreativeIntroPresetId,
} from '../../../shared/videoTools/creativeIntroPresets.ts';
import {
  planCreativeIntroChain,
  type CapturedIntroFrameData,
} from './planVideoCreativeIntroDownstream.ts';
import type { DownstreamGraphNode } from './videoToolDownstreamPlanner.ts';

export interface ExecuteVideoCreativeIntroInput {
  workspaceId: string;
  sourceVideoNodeId: string;
  sourceVideoPath: string;
  sourceNodeWidth: number;
  timeSeconds: number;
  title: string;
  presetId: CreativeIntroPresetId;
  customStyle: string;
  includeMotionVideo: boolean;
  locale: 'zh' | 'en';
  frameLabel: string;
  posterLabel: string;
  motionLabel: string;
  captureFailedMessage: string;
  createFailedMessage: string;
  imageModel: ResolvedImageEditModel;
  videoModel: ResolvedCloudVideoModel | null;
  getNodes: () => readonly DownstreamGraphNode[];
  getLiveWorkspaceId: () => string | null;
  applyMutation: (
    mutation: { addNodes?: unknown[]; addEdges?: unknown[]; nodePatches?: unknown[] },
    options?: { undoStep?: boolean },
  ) => { status: string };
  onSelectTarget: (nodeId: string) => void;
  captureFrame: (
    workspaceId: string,
    payload: { nodeId: string; videoPath: string; mode: 'current'; timeSeconds: number; title: string },
  ) => Promise<{
    ok: boolean;
    body?: {
      data?: CapturedIntroFrameData;
      message?: string;
      error?: string;
    };
  }>;
}

export async function executeVideoCreativeIntroTask(
  input: ExecuteVideoCreativeIntroInput,
): Promise<{ ok: boolean; error?: string; posterNodeId?: string; motionNodeId?: string }> {
  if (input.getLiveWorkspaceId() !== input.workspaceId) {
    return { ok: false, error: 'workspace-changed' };
  }

  let captured: CapturedIntroFrameData;
  try {
    const res = await input.captureFrame(input.workspaceId, {
      nodeId: input.sourceVideoNodeId,
      videoPath: input.sourceVideoPath,
      mode: 'current',
      timeSeconds: input.timeSeconds,
      title: input.frameLabel,
    });
    if (input.getLiveWorkspaceId() !== input.workspaceId) {
      return { ok: false, error: 'workspace-changed' };
    }
    if (!res.ok || !res.body?.data?.mediaUrl || !res.body?.data?.imagePath) {
      return { ok: false, error: res.body?.message || res.body?.error || input.captureFailedMessage };
    }
    captured = {
      ...res.body.data,
      previewUrl: res.body.data.previewUrl || res.body.data.mediaUrl,
    };
  } catch (error) {
    if (input.getLiveWorkspaceId() !== input.workspaceId) {
      return { ok: false, error: 'workspace-changed' };
    }
    const msg = error instanceof Error && error.message ? error.message : input.captureFailedMessage;
    return { ok: false, error: msg };
  }

  const nodesNow = input.getNodes();
  const sourceNode = nodesNow.find((n) => n.id === input.sourceVideoNodeId);
  if (!sourceNode) {
    return { ok: false, error: input.createFailedMessage };
  }

  const plan = planCreativeIntroChain({
    sourceVideoNodeId: input.sourceVideoNodeId,
    sourcePosition: sourceNode.position ?? { x: 0, y: 0 },
    sourceNodeWidth: input.sourceNodeWidth,
    parentGroupId: sourceNode.parentId,
    frame: captured,
    frameLabel: input.frameLabel,
    posterLabel: input.posterLabel,
    motionLabel: input.motionLabel,
    imagePrompt: buildCreativeIntroImagePrompt({
      title: input.title,
      presetId: input.presetId,
      customStyle: input.customStyle,
      locale: input.locale,
    }),
    motionPrompt: buildCreativeIntroMotionPrompt({
      title: input.title,
      presetId: input.presetId,
      locale: input.locale,
    }),
    imageModel: input.imageModel,
    videoModel: input.videoModel,
    includeMotionVideo: input.includeMotionVideo,
    currentNodes: nodesNow,
  });

  const nodesWithWs = plan.addNodes.map((n) => ({
    ...n,
    data: { ...n.data, __workspaceId: input.workspaceId },
  }));
  const applied = input.applyMutation(
    { addNodes: nodesWithWs, addEdges: plan.addEdges, nodePatches: plan.nodePatches },
    { undoStep: true },
  );
  if (applied.status !== 'allowed') {
    return { ok: false, error: input.createFailedMessage };
  }
  input.onSelectTarget(plan.posterNodeId);
  return { ok: true, posterNodeId: plan.posterNodeId, motionNodeId: plan.motionNodeId };
}
