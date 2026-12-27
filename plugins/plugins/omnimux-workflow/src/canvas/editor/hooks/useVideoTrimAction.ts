/**
 * useVideoTrimAction — orchestrates clip trim provisioning, API call,
 * settlement, workspace-switch guards, and in-place retry without bloating
 * `MaterialNode/index.tsx`.
 */

import { useCallback } from 'react';
import { trimVideo } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_TRIM_ORIGIN,
  buildTrimNodeLabel,
  planVideoTrimProvisioning,
  planVideoTrimSettlement,
} from '../utils/planVideoTrimDownstream.ts';
import type { VideoTrimParams } from '../components/VideoTools/VideoTrimBar';

export interface UseVideoTrimActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  trimStartSeconds?: number;
  trimEndSeconds?: number;
  trimKeepAudio?: boolean;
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

export function useVideoTrimAction(input: UseVideoTrimActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    trimStartSeconds,
    trimEndSeconds,
    trimKeepAudio,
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

  const runTrim = useCallback(
    async (params: VideoTrimParams) => {
      const workspaceId = getWorkspaceId() ?? '';
      if (!workspaceId) {
        toast.error(t('clipTrim.noWorkspace'));
        return;
      }
      const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
      if (!videoPath) {
        toast.error(t('clipTrim.noVideo'));
        return;
      }

      const trimLabel = buildTrimNodeLabel(label, params.startSeconds, params.endSeconds, t('clipTrim.nodeLabel'));
      const store = useCanvasStore.getState();
      const videoNode = store.nodes.find((n) => n.id === nodeId);
      const provision = planVideoTrimProvisioning({
        videoNodeId: nodeId,
        videoPosition: videoNode?.position ?? { x: 0, y: 0 },
        videoNodeWidth: nodeWidth,
        parentGroupId: videoNode?.parentId,
        startSeconds: params.startSeconds,
        endSeconds: params.endSeconds,
        keepAudio: params.keepAudio,
        label: trimLabel,
        runningMessage: t('clipTrim.running'),
        sourceVideoPath: videoPath,
        aspectWidth,
        aspectHeight,
        currentNodes: store.nodes as any,
        currentEdges: store.edges as any,
      });

      const targetNodeId = provision.targetNodeId;
      registerDerivedTask(VIDEO_TRIM_ORIGIN, targetNodeId);
      try {
        const nodesToAdd = provision.addNodes.map((n) => ({
          ...n,
          data: { ...n.data, __workspaceId: workspaceId },
        }));
        const applied = applyCanvasInputMutation(
          {
            addNodes: nodesToAdd as any,
            addEdges: provision.addEdges as any,
            nodePatches: provision.nodePatches as any,
          },
          { undoStep: true },
        );
        if (applied.status !== 'allowed') {
          toast.error(t('clipTrim.toast.failed'));
          return;
        }
        onSelectTarget(targetNodeId);

        const result = await trimVideo(workspaceId, {
          nodeId,
          videoPath,
          startSeconds: params.startSeconds,
          endSeconds: params.endSeconds,
          keepAudio: params.keepAudio,
          precise: true,
          title: trimLabel,
        });
        if (!isTargetActive(workspaceId, targetNodeId)) return;

        if (!result.ok || !result.body?.data) {
          const message = result.body?.message || result.body?.error || t('clipTrim.toast.failed');
          const settlement = planVideoTrimSettlement({ targetNodeId, error: message });
          applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
          toast.error(message);
          return;
        }

        const settlement = planVideoTrimSettlement({
          targetNodeId,
          label: trimLabel,
          trimResult: result.body.data,
        });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      } catch (error) {
        if (!isTargetActive(workspaceId, targetNodeId)) return;
        const message = error instanceof Error && error.message ? error.message : t('clipTrim.toast.failed');
        const settlement = planVideoTrimSettlement({ targetNodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
      } finally {
        releaseDerivedTask(VIDEO_TRIM_ORIGIN, targetNodeId);
      }
    },
    [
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
      t,
    ],
  );

  const retryTrim = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_TRIM_ORIGIN, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('clipTrim.noWorkspace'));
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
      || (typeof sourceData?.mediaUrl === 'string' ? sourceData.mediaUrl : '');
    if (!resolvedVideoPath) {
      toast.error(t('clipTrim.noVideo'));
      return;
    }
    const startSeconds = typeof trimStartSeconds === 'number' && Number.isFinite(trimStartSeconds) ? trimStartSeconds : 0;
    const endSeconds = typeof trimEndSeconds === 'number' && Number.isFinite(trimEndSeconds) ? trimEndSeconds : Math.max(startSeconds + 0.1, 1);
    const keepAudio = typeof trimKeepAudio === 'boolean' ? trimKeepAudio : true;
    const trimLabel = label || t('clipTrim.nodeLabel');

    const provision = planVideoTrimProvisioning({
      videoNodeId: resolvedSourceId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      startSeconds,
      endSeconds,
      keepAudio,
      label: trimLabel,
      runningMessage: t('clipTrim.running'),
      sourceVideoPath: resolvedVideoPath,
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_TRIM_ORIGIN, id),
    });
    if (provision.mode === 'noop') return;

    registerDerivedTask(VIDEO_TRIM_ORIGIN, nodeId);
    try {
      applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
      const result = await trimVideo(workspaceId, {
        nodeId: resolvedSourceId || nodeId,
        videoPath: resolvedVideoPath,
        startSeconds,
        endSeconds,
        keepAudio,
        precise: true,
        title: trimLabel,
      });
      if (!isTargetActive(workspaceId, nodeId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('clipTrim.toast.failed');
        const settlement = planVideoTrimSettlement({ targetNodeId: nodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const settlement = planVideoTrimSettlement({
        targetNodeId: nodeId,
        label: trimLabel,
        trimResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, nodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('clipTrim.toast.failed');
      const settlement = planVideoTrimSettlement({ targetNodeId: nodeId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_TRIM_ORIGIN, nodeId);
    }
  }, [
    applyCanvasInputMutation,
    getWorkspaceId,
    isTargetActive,
    label,
    nodeId,
    nodeWidth,
    sourceVideoNodeId,
    sourceVideoPath,
    t,
    trimEndSeconds,
    trimKeepAudio,
    trimStartSeconds,
  ]);

  return { runTrim, retryTrim };
}
