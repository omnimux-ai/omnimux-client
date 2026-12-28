/**
 * useVideoMattingAction — runs local portrait / chroma-key matting via host route,
 * manages downstream node provisioning, settlement, workspace guards, and retry.
 */

import { useCallback, useMemo } from 'react';
import { runVideoMatting } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  buildVideoMattingNodeLabel,
  normalizeVideoMattingDraft,
  validateVideoMattingDraft,
  type VideoMattingDraft,
} from '../../../shared/videoTools/videoMattingContract.ts';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_MATTING_ORIGIN,
  planVideoMattingProvisioning,
  planVideoMattingSettlement,
} from '../utils/planVideoMattingDownstream.ts';

export interface UseVideoMattingActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  sourceDurationSeconds?: number;
  savedDraft?: Partial<VideoMattingDraft>;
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

export function useVideoMattingAction(input: UseVideoMattingActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    sourceDurationSeconds,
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

  const runMatting = useCallback(async (rawDraft: VideoMattingDraft): Promise<boolean> => {
    const validated = validateVideoMattingDraft(rawDraft);
    if (!validated.ok) {
      toast.error(t('videoMatting.toast.invalidParams'));
      return false;
    }
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoMatting.noWorkspace'));
      return false;
    }
    const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
    if (!videoPath) {
      toast.error(t('videoMatting.noVideo'));
      return false;
    }
    const draft = validated.draft;
    const store = useCanvasStore.getState();
    const sourceNode = store.nodes.find((n) => n.id === nodeId);
    const suffix = t(`videoMatting.bg.${draft.background}`);
    const nodeLabel = buildVideoMattingNodeLabel(label, `${suffix}${t('videoMatting.nodeSuffix')}`);

    const provision = planVideoMattingProvisioning({
      videoNodeId: nodeId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      parentGroupId: sourceNode?.parentId,
      draft,
      label: nodeLabel,
      runningMessage: t('videoMatting.running'),
      sourceVideoPath: videoPath,
      sourceDurationSeconds,
      aspectWidth,
      aspectHeight,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_MATTING_ORIGIN, id),
    });
    if (provision.mode === 'noop') return false;

    const targetId = provision.targetNodeId;
    registerDerivedTask(VIDEO_MATTING_ORIGIN, targetId);
    try {
      applyCanvasInputMutation({
        ...(provision.addNodes.length ? { addNodes: provision.addNodes as any } : {}),
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches as any } : {}),
      });
      onSelectTarget(targetId);

      const result = await runVideoMatting(workspaceId, {
        nodeId,
        videoPath,
        engine: draft.engine,
        mode: draft.mode,
        background: draft.background,
        backgroundColor: draft.backgroundColor,
        blurAmount: draft.blurAmount,
        edgeBlur: draft.edgeBlur,
        keyColor: draft.keyColor,
        similarity: draft.similarity,
        blend: draft.blend,
        despill: draft.despill,
        keepAudio: draft.keepAudio,
        title: nodeLabel,
      });
      if (!isTargetActive(workspaceId, targetId)) return true;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('videoMatting.toast.failed');
        const settlement = planVideoMattingSettlement({ targetNodeId: targetId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return true;
      }

      const settlement = planVideoMattingSettlement({
        targetNodeId: targetId,
        label: nodeLabel,
        durationSeconds: sourceDurationSeconds,
        mattingResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      return true;
    } catch (error) {
      if (!isTargetActive(workspaceId, targetId)) return true;
      const message = error instanceof Error && error.message ? error.message : t('videoMatting.toast.failed');
      const settlement = planVideoMattingSettlement({ targetNodeId: targetId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
      return true;
    } finally {
      releaseDerivedTask(VIDEO_MATTING_ORIGIN, targetId);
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

  const retryMatting = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_MATTING_ORIGIN, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoMatting.noWorkspace'));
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
      toast.error(t('videoMatting.noVideo'));
      return;
    }
    const draft = normalizeVideoMattingDraft(savedDraft);
    const nodeLabel = label || t('videoMatting.title');
    const provision = planVideoMattingProvisioning({
      videoNodeId: resolvedSourceId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      draft,
      label: nodeLabel,
      runningMessage: t('videoMatting.running'),
      sourceVideoPath: resolvedVideoPath,
      sourceDurationSeconds,
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_MATTING_ORIGIN, id),
    });
    if (provision.mode !== 'update') return;

    registerDerivedTask(VIDEO_MATTING_ORIGIN, nodeId);
    try {
      applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
      const result = await runVideoMatting(workspaceId, {
        nodeId: resolvedSourceId || nodeId,
        videoPath: resolvedVideoPath,
        engine: draft.engine,
        mode: draft.mode,
        background: draft.background,
        backgroundColor: draft.backgroundColor,
        blurAmount: draft.blurAmount,
        edgeBlur: draft.edgeBlur,
        keyColor: draft.keyColor,
        similarity: draft.similarity,
        blend: draft.blend,
        despill: draft.despill,
        keepAudio: draft.keepAudio,
        title: nodeLabel,
      });
      if (!isTargetActive(workspaceId, nodeId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('videoMatting.toast.failed');
        const settlement = planVideoMattingSettlement({ targetNodeId: nodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const settlement = planVideoMattingSettlement({
        targetNodeId: nodeId,
        label: nodeLabel,
        durationSeconds: sourceDurationSeconds,
        mattingResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, nodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('videoMatting.toast.failed');
      const settlement = planVideoMattingSettlement({ targetNodeId: nodeId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_MATTING_ORIGIN, nodeId);
    }
  }, [
    applyCanvasInputMutation,
    getWorkspaceId,
    isTargetActive,
    label,
    nodeId,
    nodeWidth,
    savedDraft,
    sourceDurationSeconds,
    sourceVideoNodeId,
    sourceVideoPath,
    t,
  ]);

  return useMemo(() => ({ runMatting, retryMatting }), [runMatting, retryMatting]);
}
