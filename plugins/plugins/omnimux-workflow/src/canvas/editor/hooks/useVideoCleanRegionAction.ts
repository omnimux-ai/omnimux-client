/**
 * useVideoCleanRegionAction — manages subtitle removal box history
 * (undo/redo/reset), live video dimensions sync, API calls, settlement, and retry.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type React from 'react';
import { removeVideoSubtitle } from '../../bridge/apiClient.ts';
import type { CleanRegionBox, SubtitleRemoveMode } from '../../../workflow/videoCleanRegion/schema.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_REMOVE_SUBTITLE_ORIGIN,
  buildCleanSubtitleNodeLabel,
  planVideoCleanRegionProvisioning,
  planVideoCleanRegionSettlement,
} from '../utils/planVideoCleanRegionDownstream.ts';

export interface UseVideoCleanRegionActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  sourceDurationSeconds?: number;
  savedMode?: SubtitleRemoveMode;
  savedRegions?: CleanRegionBox[];
  savedKeepAudio?: boolean;
  sourceVideoNodeId?: string;
  sourceVideoPath?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  getWorkspaceId: () => string | null;
  isTargetActive: (workspaceId: string, nodeId: string) => boolean;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  t: (key: string) => string;
}

export function useVideoCleanRegionAction(input: UseVideoCleanRegionActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    sourceDurationSeconds,
    savedMode,
    savedRegions,
    savedKeepAudio,
    sourceVideoNodeId,
    sourceVideoPath,
    aspectWidth,
    aspectHeight,
    videoRef,
    getWorkspaceId,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  const [history, setHistory] = useState<CleanRegionBox[][]>([[]]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const [keepAudio, setKeepAudio] = useState(true);
  const [liveDims, setLiveDims] = useState<{ width: number; height: number } | null>(() => {
    const el = videoRef?.current;
    if (el && el.videoWidth >= 2 && el.videoHeight >= 2) {
      return { width: el.videoWidth, height: el.videoHeight };
    }
    return null;
  });

  const syncLiveDims = useCallback(() => {
    const el = videoRef?.current;
    if (el && el.videoWidth >= 2 && el.videoHeight >= 2) {
      setLiveDims((prev) =>
        prev && prev.width === el.videoWidth && prev.height === el.videoHeight
          ? prev
          : { width: el.videoWidth, height: el.videoHeight },
      );
    }
  }, [videoRef]);

  useEffect(() => {
    const el = videoRef?.current;
    if (!el) return;
    syncLiveDims();
    el.addEventListener('loadedmetadata', syncLiveDims);
    el.addEventListener('durationchange', syncLiveDims);
    return () => {
      el.removeEventListener('loadedmetadata', syncLiveDims);
      el.removeEventListener('durationchange', syncLiveDims);
    };
  }, [mediaUrl, previewUrl, syncLiveDims, videoRef]);

  const resolvedSourceWidth =
    typeof aspectWidth === 'number' && Number.isFinite(aspectWidth) && aspectWidth >= 2
      ? aspectWidth
      : liveDims?.width;
  const resolvedSourceHeight =
    typeof aspectHeight === 'number' && Number.isFinite(aspectHeight) && aspectHeight >= 2
      ? aspectHeight
      : liveDims?.height;

  const regions = history[historyIdx] ?? [];
  const canUndo = historyIdx > 0;
  const canRedo = historyIdx < history.length - 1;

  const commitRegions = useCallback((next: CleanRegionBox[]) => {
    const nextIdx = historyIdx + 1;
    setHistory((prev) => [...prev.slice(0, historyIdx + 1), next]);
    setHistoryIdx(nextIdx);
  }, [historyIdx]);

  const undo = useCallback(() => {
    setHistoryIdx((idx) => (idx > 0 ? idx - 1 : 0));
  }, []);

  const redo = useCallback(() => {
    setHistoryIdx((idx) => (idx < history.length - 1 ? idx + 1 : idx));
  }, [history.length]);

  const clearRegions = useCallback(() => {
    if ((history[historyIdx] ?? []).length === 0) return;
    commitRegions([]);
  }, [commitRegions, history, historyIdx]);

  const resetDraft = useCallback(() => {
    setHistory([[]]);
    setHistoryIdx(0);
    setKeepAudio(true);
  }, []);

  const runClean = useCallback(
    async (mode: SubtitleRemoveMode, boxList: CleanRegionBox[], audioFlag: boolean) => {
      const workspaceId = getWorkspaceId() ?? '';
      if (!workspaceId) {
        toast.error(t('removeSubtitle.noWorkspace'));
        return;
      }
      const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
      if (!videoPath) {
        toast.error(t('removeSubtitle.noVideo'));
        return;
      }
      if (mode === 'box' && boxList.length === 0) return;

      const suffix = mode === 'auto' ? t('removeSubtitle.autoTitle') : t('removeSubtitle.boxTitle');
      const nodeLabel = buildCleanSubtitleNodeLabel(label, suffix);
      const store = useCanvasStore.getState();
      const videoNode = store.nodes.find((n) => n.id === nodeId);
      const provision = planVideoCleanRegionProvisioning({
        videoNodeId: nodeId,
        videoPosition: videoNode?.position ?? { x: 0, y: 0 },
        videoNodeWidth: nodeWidth,
        parentGroupId: videoNode?.parentId,
        mode,
        ...(mode === 'box' ? { regions: boxList } : {}),
        keepAudio: audioFlag,
        label: nodeLabel,
        runningMessage: t('removeSubtitle.running'),
        sourceVideoPath: videoPath,
        sourceDurationSeconds,
        aspectWidth: resolvedSourceWidth,
        aspectHeight: resolvedSourceHeight,
        currentNodes: store.nodes as any,
        currentEdges: store.edges as any,
      });

      const targetNodeId = provision.targetNodeId;
      registerDerivedTask(VIDEO_REMOVE_SUBTITLE_ORIGIN, targetNodeId);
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
          toast.error(t('removeSubtitle.toast.failed'));
          return;
        }
        onSelectTarget(targetNodeId);

        const result = await removeVideoSubtitle(workspaceId, {
          nodeId,
          videoPath,
          mode,
          ...(mode === 'box' ? { regions: boxList } : {}),
          method: 'auto',
          keepAudio: audioFlag,
          ...(sourceDurationSeconds !== undefined && sourceDurationSeconds > 0
            ? { durationSeconds: sourceDurationSeconds }
            : {}),
          title: nodeLabel,
        });
        if (!isTargetActive(workspaceId, targetNodeId)) return;

        if (!result.ok || !result.body?.data) {
          const message = result.body?.message || result.body?.error || t('removeSubtitle.toast.failed');
          const settlement = planVideoCleanRegionSettlement({ targetNodeId, error: message });
          applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
          toast.error(message);
          return;
        }

        const settlement = planVideoCleanRegionSettlement({
          targetNodeId,
          label: nodeLabel,
          durationSeconds: sourceDurationSeconds,
          cleanResult: result.body.data,
        });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      } catch (error) {
        if (!isTargetActive(workspaceId, targetNodeId)) return;
        const message = error instanceof Error && error.message ? error.message : t('removeSubtitle.toast.failed');
        const settlement = planVideoCleanRegionSettlement({ targetNodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
      } finally {
        releaseDerivedTask(VIDEO_REMOVE_SUBTITLE_ORIGIN, targetNodeId);
      }
    },
    [
      applyCanvasInputMutation,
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
      resolvedSourceHeight,
      resolvedSourceWidth,
      sourceDurationSeconds,
      t,
    ],
  );

  const retryClean = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_REMOVE_SUBTITLE_ORIGIN, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('removeSubtitle.noWorkspace'));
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
      toast.error(t('removeSubtitle.noVideo'));
      return;
    }
    const mode: SubtitleRemoveMode = savedMode === 'box' && Array.isArray(savedRegions) && savedRegions.length > 0 ? 'box' : 'auto';
    const audioFlag = typeof savedKeepAudio === 'boolean' ? savedKeepAudio : true;
    const nodeLabel = label || (mode === 'auto' ? t('removeSubtitle.autoTitle') : t('removeSubtitle.boxTitle'));
    const provision = planVideoCleanRegionProvisioning({
      videoNodeId: resolvedSourceId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      mode,
      ...(mode === 'box' && savedRegions ? { regions: savedRegions } : {}),
      keepAudio: audioFlag,
      label: nodeLabel,
      runningMessage: t('removeSubtitle.running'),
      sourceVideoPath: resolvedVideoPath,
      sourceDurationSeconds,
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_REMOVE_SUBTITLE_ORIGIN, id),
    });
    if (provision.mode === 'noop') return;

    registerDerivedTask(VIDEO_REMOVE_SUBTITLE_ORIGIN, nodeId);
    try {
      applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
      const result = await removeVideoSubtitle(workspaceId, {
        nodeId: resolvedSourceId || nodeId,
        videoPath: resolvedVideoPath,
        mode,
        ...(mode === 'box' && savedRegions ? { regions: savedRegions } : {}),
        method: 'auto',
        keepAudio: audioFlag,
        ...(sourceDurationSeconds !== undefined && sourceDurationSeconds > 0
          ? { durationSeconds: sourceDurationSeconds }
          : {}),
        title: nodeLabel,
      });
      if (!isTargetActive(workspaceId, nodeId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('removeSubtitle.toast.failed');
        const settlement = planVideoCleanRegionSettlement({ targetNodeId: nodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const settlement = planVideoCleanRegionSettlement({
        targetNodeId: nodeId,
        label: nodeLabel,
        durationSeconds: sourceDurationSeconds,
        cleanResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, nodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('removeSubtitle.toast.failed');
      const settlement = planVideoCleanRegionSettlement({ targetNodeId: nodeId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_REMOVE_SUBTITLE_ORIGIN, nodeId);
    }
  }, [
    applyCanvasInputMutation,
    getWorkspaceId,
    isTargetActive,
    label,
    nodeId,
    nodeWidth,
    savedKeepAudio,
    savedMode,
    savedRegions,
    sourceDurationSeconds,
    sourceVideoNodeId,
    sourceVideoPath,
    t,
  ]);

  return useMemo(
    () => ({
      regions,
      canUndo,
      canRedo,
      keepAudio,
      setKeepAudio,
      resolvedSourceWidth,
      resolvedSourceHeight,
      syncLiveDims,
      commitRegions,
      undo,
      redo,
      clearRegions,
      resetDraft,
      runClean,
      retryClean,
    }),
    [
      canRedo,
      canUndo,
      clearRegions,
      commitRegions,
      keepAudio,
      redo,
      regions,
      resetDraft,
      resolvedSourceHeight,
      resolvedSourceWidth,
      retryClean,
      runClean,
      syncLiveDims,
      undo,
    ],
  );
}
