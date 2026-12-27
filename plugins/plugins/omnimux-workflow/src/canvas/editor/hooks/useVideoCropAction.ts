/**
 * useVideoCropAction — manages inline video crop state, downstream node
 * provisioning, API invocation, settlement, workspace-switch guards, and retry.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type React from 'react';
import { cropVideo } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_CROP_ORIGIN,
  buildCropNodeLabel,
  planVideoCropProvisioning,
  planVideoCropSettlement,
  type CropNormalizedRect,
} from '../utils/planVideoCropDownstream.ts';
import {
  DEFAULT_CROP_RECT,
  applyAspectPreset,
  computeEvenDisplayDims,
  type CropAspectPresetId,
} from '../components/VideoTools/videoCropGeometry';

export interface UseVideoCropActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  sourceDurationSeconds?: number;
  cropRect?: CropNormalizedRect;
  cropKeepAudio?: boolean;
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

export function useVideoCropAction(input: UseVideoCropActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    sourceDurationSeconds,
    cropRect: savedCropRect,
    cropKeepAudio: savedKeepAudio,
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

  const [draftCrop, setDraftCrop] = useState<CropNormalizedRect>(DEFAULT_CROP_RECT);
  const [preset, setPreset] = useState<CropAspectPresetId>('free');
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

  const resetDraft = useCallback(() => {
    setDraftCrop(DEFAULT_CROP_RECT);
    setPreset('free');
    setKeepAudio(true);
  }, []);

  const selectPreset = useCallback(
    (nextPreset: CropAspectPresetId, ratio: number | null) => {
      setPreset(nextPreset);
      if (ratio === null) return;
      const srcW = resolvedSourceWidth ?? 16;
      const srcH = resolvedSourceHeight ?? 9;
      setDraftCrop((prev) => applyAspectPreset(ratio, srcW, srcH, prev));
    },
    [resolvedSourceHeight, resolvedSourceWidth],
  );

  const runCrop = useCallback(
    async (crop: CropNormalizedRect, audioFlag: boolean) => {
      const workspaceId = getWorkspaceId() ?? '';
      if (!workspaceId) {
        toast.error(t('videoCrop.noWorkspace'));
        return;
      }
      const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
      if (!videoPath) {
        toast.error(t('videoCrop.noVideo'));
        return;
      }

      const estDims = computeEvenDisplayDims(crop, resolvedSourceWidth, resolvedSourceHeight);
      const cropLabel = buildCropNodeLabel(
        label,
        estDims?.width,
        estDims?.height,
        t('videoCrop.nodeLabel'),
      );
      const store = useCanvasStore.getState();
      const videoNode = store.nodes.find((n) => n.id === nodeId);
      const provision = planVideoCropProvisioning({
        videoNodeId: nodeId,
        videoPosition: videoNode?.position ?? { x: 0, y: 0 },
        videoNodeWidth: nodeWidth,
        parentGroupId: videoNode?.parentId,
        crop,
        keepAudio: audioFlag,
        label: cropLabel,
        runningMessage: t('videoCrop.running'),
        sourceVideoPath: videoPath,
        sourceDurationSeconds,
        aspectWidth: estDims?.width ?? resolvedSourceWidth,
        aspectHeight: estDims?.height ?? resolvedSourceHeight,
        currentNodes: store.nodes as any,
        currentEdges: store.edges as any,
      });

      const targetNodeId = provision.targetNodeId;
      registerDerivedTask(VIDEO_CROP_ORIGIN, targetNodeId);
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
          toast.error(t('videoCrop.toast.failed'));
          return;
        }
        onSelectTarget(targetNodeId);

        const result = await cropVideo(workspaceId, {
          nodeId,
          videoPath,
          crop,
          normalized: true,
          keepAudio: audioFlag,
          ...(sourceDurationSeconds !== undefined && sourceDurationSeconds > 0
            ? { durationSeconds: sourceDurationSeconds }
            : {}),
          title: cropLabel,
        });
        if (!isTargetActive(workspaceId, targetNodeId)) return;

        if (!result.ok || !result.body?.data) {
          const message = result.body?.message || result.body?.error || t('videoCrop.toast.failed');
          const settlement = planVideoCropSettlement({ targetNodeId, error: message });
          applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
          toast.error(message);
          return;
        }

        const settlement = planVideoCropSettlement({
          targetNodeId,
          label: cropLabel,
          durationSeconds: sourceDurationSeconds,
          cropResult: result.body.data,
        });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      } catch (error) {
        if (!isTargetActive(workspaceId, targetNodeId)) return;
        const message = error instanceof Error && error.message ? error.message : t('videoCrop.toast.failed');
        const settlement = planVideoCropSettlement({ targetNodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
      } finally {
        releaseDerivedTask(VIDEO_CROP_ORIGIN, targetNodeId);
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

  const retryCrop = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_CROP_ORIGIN, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoCrop.noWorkspace'));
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
      toast.error(t('videoCrop.noVideo'));
      return;
    }

    const crop = savedCropRect ?? DEFAULT_CROP_RECT;
    const audioFlag = typeof savedKeepAudio === 'boolean' ? savedKeepAudio : true;
    const cropLabel = label || t('videoCrop.nodeLabel');
    const provision = planVideoCropProvisioning({
      videoNodeId: resolvedSourceId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      crop,
      keepAudio: audioFlag,
      label: cropLabel,
      runningMessage: t('videoCrop.running'),
      sourceVideoPath: resolvedVideoPath,
      sourceDurationSeconds,
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_CROP_ORIGIN, id),
    });
    if (provision.mode === 'noop') return;

    registerDerivedTask(VIDEO_CROP_ORIGIN, nodeId);
    try {
      applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
      const result = await cropVideo(workspaceId, {
        nodeId: resolvedSourceId || nodeId,
        videoPath: resolvedVideoPath,
        crop,
        normalized: true,
        keepAudio: audioFlag,
        ...(sourceDurationSeconds !== undefined && sourceDurationSeconds > 0
          ? { durationSeconds: sourceDurationSeconds }
          : {}),
        title: cropLabel,
      });
      if (!isTargetActive(workspaceId, nodeId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('videoCrop.toast.failed');
        const settlement = planVideoCropSettlement({ targetNodeId: nodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const settlement = planVideoCropSettlement({
        targetNodeId: nodeId,
        label: cropLabel,
        durationSeconds: sourceDurationSeconds,
        cropResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, nodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('videoCrop.toast.failed');
      const settlement = planVideoCropSettlement({ targetNodeId: nodeId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_CROP_ORIGIN, nodeId);
    }
  }, [
    applyCanvasInputMutation,
    getWorkspaceId,
    isTargetActive,
    label,
    nodeId,
    nodeWidth,
    savedCropRect,
    savedKeepAudio,
    sourceDurationSeconds,
    sourceVideoNodeId,
    sourceVideoPath,
    t,
  ]);

  return useMemo(
    () => ({
      draftCrop,
      setDraftCrop,
      preset,
      setPreset,
      keepAudio,
      setKeepAudio,
      resolvedSourceWidth,
      resolvedSourceHeight,
      syncLiveDims,
      resetDraft,
      selectPreset,
      runCrop,
      retryCrop,
    }),
    [
      draftCrop,
      keepAudio,
      preset,
      resetDraft,
      resolvedSourceHeight,
      resolvedSourceWidth,
      retryCrop,
      runCrop,
      selectPreset,
      syncLiveDims,
    ],
  );
}
