/**
 * useVideoRetimeAction — runs local video speed adjustment via host route,
 * manages downstream node provisioning, settlement, workspace guards, and retry.
 */

import { useCallback, useMemo } from 'react';
import { runVideoRetime } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  DEFAULT_VIDEO_RETIME_DRAFT,
  buildVideoRetimeNodeLabel,
  normalizeVideoRetimeDraft,
  validateVideoRetimeDraft,
  type VideoRetimeDraft,
} from '../../../shared/videoTools/videoRetimeContract.ts';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_RETIME_ORIGIN,
  planVideoRetimeDraft,
  planVideoRetimeProvisioning,
  planVideoRetimeSettlement,
} from '../utils/planVideoRetimeDownstream.ts';

function readRetimeErrorKey(reason: string): string {
  return ({
    invalid_speed: 'videoRetime.err.invalidSpeed',
    noop: 'videoRetime.err.noop',
    too_short: 'videoRetime.err.tooShort',
    too_long: 'videoRetime.err.tooLong',
    too_many_frames: 'videoRetime.err.tooManyFrames',
  } as Record<string, string>)[reason] ?? 'videoRetime.toast.invalidParams';
}

export interface UseVideoRetimeActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  sourceDurationSeconds?: number;
  retrySourceDurationSeconds?: number;
  savedDraft?: Partial<VideoRetimeDraft>;
  sourceVideoNodeId?: string;
  sourceVideoPath?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  getWorkspaceId: () => string | null;
  isTargetActive: (workspaceId: string, nodeId: string) => boolean;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  t: (key: string) => string;
}

export function useVideoRetimeAction(input: UseVideoRetimeActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    sourceDurationSeconds,
    retrySourceDurationSeconds,
    savedDraft,
    sourceVideoNodeId,
    sourceVideoPath,
    aspectWidth,
    aspectHeight,
    getWorkspaceId,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  const spawnRetimeDraft = useCallback((): boolean => {
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoRetime.noWorkspace'));
      return false;
    }
    const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
    if (!videoPath) {
      toast.error(t('videoRetime.noVideo'));
      return false;
    }
    const store = useCanvasStore.getState();
    const sourceNode = store.nodes.find((n) => n.id === nodeId);
    const sourceData = sourceNode?.data as Record<string, unknown> | undefined;
    const rawFps = typeof sourceData?.fps === 'number' && Number.isFinite(sourceData.fps) && sourceData.fps > 0
      ? sourceData.fps
      : undefined;
    const baseLabel = typeof sourceData?.label === 'string' && sourceData.label.trim()
      ? sourceData.label.trim()
      : label;
    const draft = { ...DEFAULT_VIDEO_RETIME_DRAFT };
    const nodeLabel = buildVideoRetimeNodeLabel(baseLabel, draft.speed, t('videoRetime.nodeSuffix'));
    const plan = planVideoRetimeDraft({
      videoNodeId: nodeId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      parentGroupId: sourceNode?.parentId,
      label: nodeLabel,
      sourceBaseLabel: baseLabel,
      sourceVideoPath: videoPath,
      sourceDurationSeconds,
      sourceFps: rawFps,
      aspectWidth,
      aspectHeight,
      draft,
      currentNodes: store.nodes as any,
    });
    const applied = applyCanvasInputMutation({
      ...(plan.addNodes.length ? { addNodes: plan.addNodes as any } : {}),
      ...(plan.addEdges.length ? { addEdges: plan.addEdges as any } : {}),
      ...(plan.nodePatches.length ? { nodePatches: plan.nodePatches as any } : {}),
    });
    if (applied && applied.status !== 'allowed') {
      toast.error(t('videoRetime.toast.failed'));
      return false;
    }
    onSelectTarget(plan.targetNodeId);
    return true;
  }, [
    applyCanvasInputMutation,
    aspectHeight,
    aspectWidth,
    getWorkspaceId,
    label,
    mediaUrl,
    nodeId,
    nodeWidth,
    onSelectTarget,
    previewUrl,
    realPath,
    relativePath,
    sourceDurationSeconds,
    t,
  ]);

  const runRetime = useCallback(async (rawDraft: VideoRetimeDraft): Promise<boolean> => {
    const validated = validateVideoRetimeDraft(rawDraft, sourceDurationSeconds);
    if (!validated.ok) {
      toast.error(validated.message || t('videoRetime.toast.invalidParams'));
      return false;
    }
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoRetime.noWorkspace'));
      return false;
    }
    const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
    if (!videoPath) {
      toast.error(t('videoRetime.noVideo'));
      return false;
    }
    const draft = validated.draft;
    const store = useCanvasStore.getState();
    const sourceNode = store.nodes.find((n) => n.id === nodeId);
    const nodeLabel = buildVideoRetimeNodeLabel(label, draft.speed, t('videoRetime.nodeSuffix'));

    const provision = planVideoRetimeProvisioning({
      videoNodeId: nodeId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      parentGroupId: sourceNode?.parentId,
      draft,
      label: nodeLabel,
      runningMessage: t('videoRetime.running'),
      sourceVideoPath: videoPath,
      sourceDurationSeconds,
      aspectWidth,
      aspectHeight,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_RETIME_ORIGIN, id),
    });
    if (provision.mode === 'noop') return false;

    const targetId = provision.targetNodeId;
    registerDerivedTask(VIDEO_RETIME_ORIGIN, targetId);
    try {
      const applied = applyCanvasInputMutation({
        ...(provision.addNodes.length ? { addNodes: provision.addNodes as any } : {}),
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches as any } : {}),
      });
      if (applied && applied.status !== 'allowed') {
        toast.error(t('videoRetime.toast.failed'));
        return false;
      }
      onSelectTarget(targetId);

      const result = await runVideoRetime(workspaceId, {
        nodeId,
        videoPath,
        speed: draft.speed,
        mode: draft.mode,
        keepAudio: draft.keepAudio,
        title: nodeLabel,
      });
      if (!isTargetActive(workspaceId, targetId)) return true;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('videoRetime.toast.failed');
        const settlement = planVideoRetimeSettlement({ targetNodeId: targetId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return true;
      }

      const settlement = planVideoRetimeSettlement({
        targetNodeId: targetId,
        label: nodeLabel,
        retimeResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      return true;
    } catch (error) {
      if (!isTargetActive(workspaceId, targetId)) return true;
      const message = error instanceof Error && error.message ? error.message : t('videoRetime.toast.failed');
      const settlement = planVideoRetimeSettlement({ targetNodeId: targetId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
      return true;
    } finally {
      releaseDerivedTask(VIDEO_RETIME_ORIGIN, targetId);
    }
  }, [
    applyCanvasInputMutation,
    aspectHeight,
    aspectWidth,
    getWorkspaceId,
    isTargetActive,
    label,
    mediaUrl,
    nodeId,
    nodeWidth,
    onSelectTarget,
    previewUrl,
    realPath,
    relativePath,
    sourceDurationSeconds,
    t,
  ]);

  const retryRetime = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_RETIME_ORIGIN, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoRetime.noWorkspace'));
      return;
    }
    const store = useCanvasStore.getState();
    const liveSelfData = store.nodes.find((n) => n.id === nodeId)?.data as Record<string, unknown> | undefined;
    const resolvedSourceId =
      (typeof liveSelfData?.sourceVideoNodeId === 'string' && liveSelfData.sourceVideoNodeId)
      || sourceVideoNodeId
      || store.edges.find((e) => e.target === nodeId)?.source
      || '';
    const sourceNode = resolvedSourceId ? store.nodes.find((n) => n.id === resolvedSourceId) : undefined;
    const sourceData = sourceNode?.data as Record<string, unknown> | undefined;
    const resolvedVideoPath =
      (typeof liveSelfData?.sourceVideoPath === 'string' && liveSelfData.sourceVideoPath)
      || sourceVideoPath
      || (typeof sourceData?.realPath === 'string' ? sourceData.realPath : '')
      || (typeof sourceData?.relativePath === 'string' ? sourceData.relativePath : '')
      || (typeof sourceData?.mediaUrl === 'string' ? sourceData.mediaUrl : '')
      || (typeof sourceData?.previewUrl === 'string' ? sourceData.previewUrl : '');
    if (!resolvedVideoPath) {
      toast.error(t('videoRetime.noVideo'));
      return;
    }
    const rawDraft = (liveSelfData?.retimeDraft && typeof liveSelfData.retimeDraft === 'object')
      ? (liveSelfData.retimeDraft as Partial<VideoRetimeDraft>)
      : savedDraft;
    const retryDuration =
      (typeof liveSelfData?.sourceVideoDuration === 'number' ? liveSelfData.sourceVideoDuration : undefined)
      ?? retrySourceDurationSeconds
      ?? (typeof sourceData?.duration === 'number' ? sourceData.duration : undefined)
      ?? sourceDurationSeconds;
    const retryFps =
      (typeof liveSelfData?.sourceVideoFps === 'number' && liveSelfData.sourceVideoFps > 0 ? liveSelfData.sourceVideoFps : undefined)
      ?? (typeof sourceData?.fps === 'number' && sourceData.fps > 0 ? sourceData.fps : undefined);
    const validated = validateVideoRetimeDraft(rawDraft ?? normalizeVideoRetimeDraft(undefined), retryDuration, retryFps);
    if (!validated.ok) {
      toast.error(t(readRetimeErrorKey(validated.reason)));
      return;
    }
    const draft = validated.draft;
    const sourceBaseLabel =
      (typeof liveSelfData?.sourceVideoLabel === 'string' && liveSelfData.sourceVideoLabel.trim())
      || (typeof sourceData?.label === 'string' && sourceData.label.trim())
      || undefined;
    const nodeLabel = sourceBaseLabel
      ? buildVideoRetimeNodeLabel(sourceBaseLabel, draft.speed, t('videoRetime.nodeSuffix'))
      : (typeof liveSelfData?.label === 'string' && liveSelfData.label.trim())
        || label
        || buildVideoRetimeNodeLabel(undefined, draft.speed, t('videoRetime.nodeSuffix'));
    const provision = planVideoRetimeProvisioning({
      videoNodeId: resolvedSourceId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      draft,
      label: nodeLabel,
      runningMessage: t('videoRetime.running'),
      sourceVideoPath: resolvedVideoPath,
      sourceDurationSeconds: retryDuration,
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_RETIME_ORIGIN, id),
    });
    if (provision.mode !== 'update') return;

    registerDerivedTask(VIDEO_RETIME_ORIGIN, nodeId);
    try {
      const applied = applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
      if (applied && applied.status !== 'allowed') {
        toast.error(t('videoRetime.toast.failed'));
        return;
      }
      const result = await runVideoRetime(workspaceId, {
        nodeId: resolvedSourceId || nodeId,
        videoPath: resolvedVideoPath,
        speed: draft.speed,
        mode: draft.mode,
        keepAudio: draft.keepAudio,
        title: nodeLabel,
      });
      if (!isTargetActive(workspaceId, nodeId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('videoRetime.toast.failed');
        const settlement = planVideoRetimeSettlement({ targetNodeId: nodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const settlement = planVideoRetimeSettlement({
        targetNodeId: nodeId,
        label: nodeLabel,
        retimeResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, nodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('videoRetime.toast.failed');
      const settlement = planVideoRetimeSettlement({ targetNodeId: nodeId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_RETIME_ORIGIN, nodeId);
    }
  }, [
    applyCanvasInputMutation,
    getWorkspaceId,
    isTargetActive,
    label,
    nodeId,
    nodeWidth,
    retrySourceDurationSeconds,
    savedDraft,
    sourceDurationSeconds,
    sourceVideoNodeId,
    sourceVideoPath,
    t,
  ]);

  return useMemo(() => ({ spawnRetimeDraft, runRetime, retryRetime }), [spawnRetimeDraft, runRetime, retryRetime]);
}
