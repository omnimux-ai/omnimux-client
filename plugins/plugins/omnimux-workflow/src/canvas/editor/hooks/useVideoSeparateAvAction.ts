/**
 * useVideoSeparateAvAction — runs `av`, `vocals`, and `music` separation
 * requests with unified derived-task registration, active guards, and retry.
 */

import { useCallback, useMemo } from 'react';
import { separateVideoAv } from '../../bridge/apiClient.ts';
import type { SeparateAvAudioFormat, SeparateAvMode } from '../../../workflow/videoSeparateAv/schema.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_SEPARATE_AUDIO_ORIGIN,
  VIDEO_SEPARATE_VIDEO_ORIGIN,
  buildSeparateAvNodeLabel,
  planVideoSeparateAvProvisioning,
  planVideoSeparateAvSettlement,
} from '../utils/planVideoSeparateAvDownstream.ts';

export interface UseVideoSeparateAvActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  sourceDurationSeconds?: number;
  savedMode?: SeparateAvMode;
  savedFormat?: SeparateAvAudioFormat;
  sourceVideoNodeId?: string;
  sourceVideoPath?: string;
  origin?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  getWorkspaceId: () => string | null;
  isTargetActive: (workspaceId: string, nodeId: string) => boolean;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  t: (key: string) => string;
}

export function useVideoSeparateAvAction(input: UseVideoSeparateAvActionInput) {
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
    savedFormat,
    sourceVideoNodeId,
    sourceVideoPath,
    origin,
    aspectWidth,
    aspectHeight,
    getWorkspaceId,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  const runSeparate = useCallback(
    async (mode: SeparateAvMode) => {
      const workspaceId = getWorkspaceId() ?? '';
      if (!workspaceId) {
        toast.error(t('separateAv.noWorkspace'));
        return;
      }
      const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
      if (!videoPath) {
        toast.error(t('separateAv.noVideo'));
        return;
      }

      const videoLabel = buildSeparateAvNodeLabel(label, t('separateAv.mutedVideoLabel'));
      const audioSuffix =
        mode === 'vocals'
          ? t('separateAv.vocalsLabel')
          : mode === 'music'
            ? t('separateAv.musicLabel')
            : t('separateAv.audioLabel');
      const audioLabel = buildSeparateAvNodeLabel(label, audioSuffix);
      const runningMessage =
        mode === 'vocals'
          ? t('separateAv.runningVocals')
          : mode === 'music'
            ? t('separateAv.runningMusic')
            : t('separateAv.runningAv');

      const store = useCanvasStore.getState();
      const videoNode = store.nodes.find((n) => n.id === nodeId);
      const provision = planVideoSeparateAvProvisioning({
        videoNodeId: nodeId,
        videoPosition: videoNode?.position ?? { x: 0, y: 0 },
        videoNodeWidth: nodeWidth,
        parentGroupId: videoNode?.parentId,
        mode,
        videoLabel,
        audioLabel,
        runningMessage,
        sourceVideoPath: videoPath,
        sourceDurationSeconds,
        aspectWidth,
        aspectHeight,
        currentNodes: store.nodes as any,
        currentEdges: store.edges as any,
      });

      const videoTargetId = provision.videoNodeId;
      const audioTargetId = provision.audioNodeId;
      if (videoTargetId) registerDerivedTask(VIDEO_SEPARATE_VIDEO_ORIGIN, videoTargetId);
      if (audioTargetId) registerDerivedTask(VIDEO_SEPARATE_AUDIO_ORIGIN, audioTargetId);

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
          toast.error(t('separateAv.toast.failed'));
          return;
        }
        const focusId = videoTargetId || audioTargetId;
        if (focusId) onSelectTarget(focusId);

        const validDuration =
          typeof sourceDurationSeconds === 'number'
          && Number.isFinite(sourceDurationSeconds)
          && sourceDurationSeconds >= 0.01
          && sourceDurationSeconds <= 86400;
        const result = await separateVideoAv(workspaceId, {
          nodeId,
          videoPath,
          mode,
          ...(validDuration ? { durationSeconds: sourceDurationSeconds } : {}),
          title: mode === 'av' ? videoLabel : audioLabel,
        });

        const videoAlive = videoTargetId ? isTargetActive(workspaceId, videoTargetId) : false;
        const audioAlive = audioTargetId ? isTargetActive(workspaceId, audioTargetId) : false;
        if (!videoAlive && !audioAlive) return;

        if (!result.ok || !result.body?.data) {
          const message = result.body?.message || result.body?.error || t('separateAv.toast.failed');
          const patches = [];
          if (videoAlive && videoTargetId) {
            patches.push(...planVideoSeparateAvSettlement({ targetNodeId: videoTargetId, materialType: 'video', error: message }).nodePatches);
          }
          if (audioAlive && audioTargetId) {
            patches.push(...planVideoSeparateAvSettlement({ targetNodeId: audioTargetId, materialType: 'audio', error: message }).nodePatches);
          }
          if (patches.length) applyCanvasInputMutation({ nodePatches: patches as any });
          toast.error(message);
          return;
        }

        const patches = [];
        if (videoAlive && videoTargetId) {
          patches.push(
            ...planVideoSeparateAvSettlement({
              targetNodeId: videoTargetId,
              materialType: 'video',
              label: videoLabel,
              durationSeconds: sourceDurationSeconds,
              asset: result.body.data.video,
              error: result.body.data.video ? undefined : t('separateAv.toast.failed'),
            }).nodePatches,
          );
        }
        if (audioAlive && audioTargetId) {
          patches.push(
            ...planVideoSeparateAvSettlement({
              targetNodeId: audioTargetId,
              materialType: 'audio',
              label: audioLabel,
              durationSeconds: sourceDurationSeconds,
              asset: result.body.data.audio,
              error: result.body.data.audio ? undefined : t('separateAv.toast.failed'),
            }).nodePatches,
          );
        }
        if (patches.length) applyCanvasInputMutation({ nodePatches: patches as any });
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : t('separateAv.toast.failed');
        const patches = [];
        if (videoTargetId && isTargetActive(workspaceId, videoTargetId)) {
          patches.push(...planVideoSeparateAvSettlement({ targetNodeId: videoTargetId, materialType: 'video', error: message }).nodePatches);
        }
        if (audioTargetId && isTargetActive(workspaceId, audioTargetId)) {
          patches.push(...planVideoSeparateAvSettlement({ targetNodeId: audioTargetId, materialType: 'audio', error: message }).nodePatches);
        }
        if (patches.length) applyCanvasInputMutation({ nodePatches: patches as any });
        toast.error(message);
      } finally {
        if (videoTargetId) releaseDerivedTask(VIDEO_SEPARATE_VIDEO_ORIGIN, videoTargetId);
        if (audioTargetId) releaseDerivedTask(VIDEO_SEPARATE_AUDIO_ORIGIN, audioTargetId);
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
      sourceDurationSeconds,
      t,
    ],
  );

  const retrySeparate = useCallback(async () => {
    const isVideo = origin === VIDEO_SEPARATE_VIDEO_ORIGIN;
    const targetOrigin = isVideo ? VIDEO_SEPARATE_VIDEO_ORIGIN : VIDEO_SEPARATE_AUDIO_ORIGIN;
    if (isDerivedTaskActive(targetOrigin, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('separateAv.noWorkspace'));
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
      toast.error(t('separateAv.noVideo'));
      return;
    }

    const mode: SeparateAvMode = savedMode === 'vocals' || savedMode === 'music' ? savedMode : 'av';
    const runningMessage =
      mode === 'vocals'
        ? t('separateAv.runningVocals')
        : mode === 'music'
          ? t('separateAv.runningMusic')
          : t('separateAv.runningAv');
    const nodeLabel = label || (isVideo ? t('separateAv.mutedVideoLabel') : t('separateAv.audioLabel'));
    const provision = planVideoSeparateAvProvisioning({
      videoNodeId: resolvedSourceId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      mode,
      videoLabel: isVideo ? nodeLabel : undefined,
      audioLabel: isVideo ? undefined : nodeLabel,
      runningMessage,
      sourceVideoPath: resolvedVideoPath,
      sourceDurationSeconds,
      outputFormat: savedFormat,
      existingNodeId: nodeId,
      existingOrigin: targetOrigin,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(targetOrigin, id),
    });
    if (provision.mode === 'noop') return;

    registerDerivedTask(targetOrigin, nodeId);
    try {
      applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });

      const validDuration =
        typeof sourceDurationSeconds === 'number'
        && Number.isFinite(sourceDurationSeconds)
        && sourceDurationSeconds >= 0.01
        && sourceDurationSeconds <= 86400;
      const result = await separateVideoAv(workspaceId, {
        nodeId: resolvedSourceId || nodeId,
        videoPath: resolvedVideoPath,
        mode,
        ...(mode === 'av' ? { only: isVideo ? 'video' : 'audio' } : {}),
        ...(savedFormat ? { outputFormat: savedFormat } : {}),
        ...(validDuration ? { durationSeconds: sourceDurationSeconds } : {}),
        title: nodeLabel,
      });
      if (!isTargetActive(workspaceId, nodeId)) return;

      const asset = isVideo ? result.body?.data?.video : result.body?.data?.audio;
      if (!result.ok || !asset) {
        const message = result.body?.message || result.body?.error || t('separateAv.toast.failed');
        const settlement = planVideoSeparateAvSettlement({
          targetNodeId: nodeId,
          materialType: isVideo ? 'video' : 'audio',
          error: message,
        });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const settlement = planVideoSeparateAvSettlement({
        targetNodeId: nodeId,
        materialType: isVideo ? 'video' : 'audio',
        label: nodeLabel,
        durationSeconds: sourceDurationSeconds,
        asset,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, nodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('separateAv.toast.failed');
      const settlement = planVideoSeparateAvSettlement({
        targetNodeId: nodeId,
        materialType: isVideo ? 'video' : 'audio',
        error: message,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(targetOrigin, nodeId);
    }
  }, [
    applyCanvasInputMutation,
    getWorkspaceId,
    isTargetActive,
    label,
    nodeId,
    nodeWidth,
    origin,
    savedFormat,
    savedMode,
    sourceDurationSeconds,
    sourceVideoNodeId,
    sourceVideoPath,
    t,
  ]);

  return useMemo(() => ({ runSeparate, retrySeparate }), [retrySeparate, runSeparate]);
}
