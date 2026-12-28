/**
 * useVideoRetimeAction — runs local video speed adjustment via host route,
 * manages downstream node provisioning, settlement, workspace guards, and retry.
 */

import { useCallback, useMemo } from 'react';
import { runVideoRetime } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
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
  planVideoRetimeProvisioning,
  planVideoRetimeSettlement,
} from '../utils/planVideoRetimeDownstream.ts';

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
      applyCanvasInputMutation({
        ...(provision.addNodes.length ? { addNodes: provision.addNodes as any } : {}),
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches as any } : {}),
      });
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
    const resolvedSourceId =
      sourceVideoNodeId || store.edges.find((e) => e.target === nodeId)?.source || '';
    const sourceNode = resolvedSourceId ? store.nodes.find((n) => n.id === resolvedSourceId) : undefined;
    const sourceData = sourceNode?.data as Record<string, unknown> | undefined;
    const resolvedVideoPath =
      sourceVideoPath
      || (typeof sourceData?.realPath === 'string' ? sourceData.realPath : '')
      || (typeof sourceData?.relativePath === 'string' ? sourceData.relativePath : '')
      || (typeof sourceData?.mediaUrl === 'string' ? sourceData.mediaUrl : '')
      || (typeof sourceData?.previewUrl === 'string' ? sourceData.previewUrl : '');
    if (!resolvedVideoPath) {
      toast.error(t('videoRetime.noVideo'));
      return;
    }
    const draft = normalizeVideoRetimeDraft(savedDraft);
    const nodeLabel = label || t('videoRetime.title');
    const retryDuration =
      retrySourceDurationSeconds
      ?? (typeof sourceData?.duration === 'number' ? sourceData.duration : undefined)
      ?? sourceDurationSeconds;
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
      applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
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

  return useMemo(() => ({ runRetime, retryRetime }), [runRetime, retryRetime]);
}
