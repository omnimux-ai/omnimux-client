/**
 * useVideoSceneSplitAction — runs batch shot splitting and single-shot retry
 * via host routes, keeping source node untouched and guarding stale settlements.
 */

import { useCallback, useMemo } from 'react';
import { executeVideoSceneSplit } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  pickLocalVideoPath,
  resolveSceneSplitErrorKey,
  validateSceneSplitSelection,
  type VideoSceneSplitSegment,
} from '../../../shared/videoTools/videoSceneSplitContract.ts';
import {
  isDerivedTargetStillActive,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_SCENE_SPLIT_ORIGIN,
  planVideoSceneSplitBatchSettlement,
  planVideoSceneSplitDraft,
  planVideoSceneSplitProvisioning,
  type SceneSplitSavedSegment,
} from '../utils/planVideoSceneSplitDownstream.ts';

export interface UseVideoSceneSplitActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  sourceDurationSeconds?: number;
  sourceVideoNodeId?: string;
  sourceVideoPath?: string;
  savedSegment?: Partial<SceneSplitSavedSegment>;
  aspectWidth?: number;
  aspectHeight?: number;
  getWorkspaceId: () => string | null;
  getLiveWorkspaceId?: () => string | null;
  isTargetActive: (workspaceId: string, nodeId: string) => boolean;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  t: (key: string) => string;
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function readSceneSplitErrorKey(reason: string): string {
  return reason === 'too_many_clips'
    ? 'videoSceneSplit.err.tooManyClips'
    : reason === 'source_too_long'
      ? 'videoSceneSplit.err.sourceTooLong'
      : reason === 'invalid_segment'
        ? 'videoSceneSplit.err.invalidSegment'
        : 'videoSceneSplit.err.emptySelection';
}

export function useVideoSceneSplitAction(input: UseVideoSceneSplitActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    sourceDurationSeconds,
    sourceVideoNodeId,
    sourceVideoPath,
    savedSegment,
    aspectWidth,
    aspectHeight,
    getWorkspaceId,
    getLiveWorkspaceId,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  const spawnSceneSplitDraft = useCallback((): boolean => {
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoSceneSplit.noWorkspace'));
      return false;
    }
    const store = useCanvasStore.getState();
    const sourceNode = store.nodes.find((n) => n.id === nodeId);
    if (!sourceNode) {
      toast.error(t('videoSceneSplit.noVideo'));
      return false;
    }
    const sourceData = sourceNode.data as Record<string, unknown> | undefined;
    const localVideoPath =
      pickLocalVideoPath(sourceData)
      || pickLocalVideoPath({ realPath, relativePath, mediaUrl, previewUrl });
    if (!localVideoPath) {
      toast.error(t('videoSceneSplit.noVideo'));
      return false;
    }
    const baseLabel =
      (typeof sourceData?.label === 'string' && sourceData.label.trim())
      || (typeof label === 'string' && label.trim())
      || undefined;
    const liveDuration = readPositiveNumber(sourceData?.duration) ?? readPositiveNumber(sourceDurationSeconds);
    const liveDims = (sourceData?.dimensions && typeof sourceData.dimensions === 'object')
      ? (sourceData.dimensions as { width?: unknown; height?: unknown })
      : undefined;
    const liveWidth = readPositiveNumber(liveDims?.width) ?? readPositiveNumber(aspectWidth);
    const liveHeight = readPositiveNumber(liveDims?.height) ?? readPositiveNumber(aspectHeight);
    const draftLabel = baseLabel ? `${baseLabel} ${t('videoSceneSplit.title')}` : t('videoSceneSplit.title');
    const provision = planVideoSceneSplitDraft({
      videoNodeId: nodeId,
      videoPosition: sourceNode.position ?? { x: 0, y: 0 },
      videoNodeWidth: readPositiveNumber(sourceData?.nodeWidth) ?? nodeWidth,
      parentGroupId: sourceNode.parentId,
      workspaceId,
      label: draftLabel,
      sourceBaseLabel: baseLabel,
      sourceVideoPath: localVideoPath,
      sourceDurationSeconds: liveDuration,
      aspectWidth: liveWidth,
      aspectHeight: liveHeight,
      currentNodes: store.nodes as any,
    });
    const targetId = provision.targetNodeIds[0];
    if (provision.mode !== 'create' || !targetId) return false;

    const applied = applyCanvasInputMutation(
      {
        addNodes: provision.addNodes as any,
        addEdges: provision.addEdges as any,
        ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches as any } : {}),
      },
      { undoStep: true },
    );
    if (applied && applied.status !== 'allowed') {
      toast.error(t('videoSceneSplit.toast.failed'));
      return false;
    }
    onSelectTarget(targetId);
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

  const executeSceneSplitFromDraft = useCallback(async (): Promise<boolean> => {
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoSceneSplit.noWorkspace'));
      return false;
    }
    const store = useCanvasStore.getState();
    const draftNode = store.nodes.find((n) => n.id === nodeId);
    const draftData = draftNode?.data as Record<string, unknown> | undefined;
    if (!draftNode || !draftData) return false;

    const resolvedSourceId =
      (typeof draftData.sourceVideoNodeId === 'string' && draftData.sourceVideoNodeId)
      || sourceVideoNodeId
      || store.edges.find((e) => e.target === nodeId)?.source
      || '';
    const sourceNode = resolvedSourceId ? store.nodes.find((n) => n.id === resolvedSourceId) : undefined;
    const sourceData = sourceNode?.data as Record<string, unknown> | undefined;
    const localVideoPath =
      pickLocalVideoPath(sourceData)
      || pickLocalVideoPath({ realPath: typeof draftData.sourceVideoPath === 'string' ? draftData.sourceVideoPath : sourceVideoPath });
    if (!localVideoPath) {
      toast.error(t('videoSceneSplit.noVideo'));
      return false;
    }

    const rawSegments = Array.isArray(draftData.sceneSplitSelectedSegments)
      ? (draftData.sceneSplitSelectedSegments as VideoSceneSplitSegment[])
      : [];
    const durationLimit =
      readPositiveNumber(draftData.sourceVideoDuration)
      ?? readPositiveNumber(sourceData?.duration);
    const check = validateSceneSplitSelection(rawSegments, durationLimit);
    if (!check.ok) {
      toast.error(t(readSceneSplitErrorKey(check.reason)));
      return false;
    }
    const keepAudio = draftData.sceneSplitKeepAudio !== false;
    const baseLabel =
      (typeof draftData.sourceVideoLabel === 'string' && draftData.sourceVideoLabel.trim())
      || (typeof sourceData?.label === 'string' && sourceData.label.trim())
      || undefined;
    const dims = (draftData.sourceVideoDimensions && typeof draftData.sourceVideoDimensions === 'object')
      ? (draftData.sourceVideoDimensions as { width?: unknown; height?: unknown })
      : (sourceData?.dimensions && typeof sourceData.dimensions === 'object')
        ? (sourceData.dimensions as { width?: unknown; height?: unknown })
        : undefined;
    const nodesWithoutDraft = store.nodes.filter((n) => n.id !== nodeId);
    const edgesWithoutDraft = store.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);

    const provision = planVideoSceneSplitProvisioning({
      videoNodeId: sourceNode ? resolvedSourceId : '',
      videoPosition: sourceNode?.position ?? draftNode.position ?? { x: 0, y: 0 },
      videoNodeWidth: readPositiveNumber(sourceData?.nodeWidth) ?? nodeWidth,
      parentGroupId: sourceNode?.parentId ?? draftNode.parentId,
      baseLabel,
      shotPrefix: t('videoSceneSplit.shotPrefix'),
      runningMessage: t('videoSceneSplit.running'),
      sourceVideoPath: localVideoPath,
      segments: rawSegments.map((s) => ({
        index: s.index,
        startSeconds: s.startSeconds,
        endSeconds: s.endSeconds,
      })),
      keepAudio,
      aspectWidth: readPositiveNumber(dims?.width) ?? readPositiveNumber(aspectWidth),
      aspectHeight: readPositiveNumber(dims?.height) ?? readPositiveNumber(aspectHeight),
      currentNodes: nodesWithoutDraft as any,
      currentEdges: edgesWithoutDraft as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_SCENE_SPLIT_ORIGIN, id),
    });
    if (provision.mode !== 'create' || provision.targetNodeIds.length === 0) return false;

    const targetIds = provision.targetNodeIds;
    const addNodesWithWs = provision.addNodes.map((n) => ({
      ...n,
      data: { ...(n.data ?? {}), __workspaceId: workspaceId },
    }));
    const detachEdgeIds = store.edges.filter((e) => e.source === nodeId || e.target === nodeId).map((e) => e.id);
    for (const id of targetIds) registerDerivedTask(VIDEO_SCENE_SPLIT_ORIGIN, id);
    try {
      const applied = applyCanvasInputMutation(
        {
          removeNodeIds: [nodeId],
          ...(detachEdgeIds.length ? { removeEdgeIds: detachEdgeIds } : {}),
          addNodes: addNodesWithWs as any,
          addEdges: provision.addEdges as any,
          ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches as any } : {}),
        },
        { undoStep: true },
      );
      if (applied && applied.status !== 'allowed') {
        toast.error(t('videoSceneSplit.toast.failed'));
        return false;
      }
      onSelectTarget(targetIds[0]!);

      const res = await executeVideoSceneSplit(workspaceId, {
        nodeId: resolvedSourceId || nodeId,
        videoPath: localVideoPath,
        segments: rawSegments.map((s) => ({
          index: s.index,
          startSeconds: s.startSeconds,
          endSeconds: s.endSeconds,
        })),
        keepAudio,
      });

      const isClipStillActive = (clipId: string) => isDerivedTargetStillActive({
        workspaceId,
        targetNodeId: clipId,
        currentWorkspaceId: (getLiveWorkspaceId ?? getWorkspaceId)() ?? null,
        currentNodes: useCanvasStore.getState().nodes as Array<{ id: string; data?: Record<string, unknown> }>,
      });

      if (!res.ok || !res.body?.data?.segments) {
        const errKey = resolveSceneSplitErrorKey(res.body?.error);
        const message = errKey ? t(errKey) : t('videoSceneSplit.toast.failed');
        const patches = planVideoSceneSplitBatchSettlement({
          targetNodeIds: targetIds,
          error: message,
          fallbackError: t('videoSceneSplit.toast.failed'),
          isNodeStillActive: isClipStillActive,
        });
        if (patches.length) {
          applyCanvasInputMutation({ nodePatches: patches as any });
          toast.error(message);
        }
        return true;
      }

      const patches = planVideoSceneSplitBatchSettlement({
        targetNodeIds: targetIds,
        clips: res.body.data.segments,
        fallbackError: t('videoSceneSplit.toast.failed'),
        isNodeStillActive: isClipStillActive,
      });
      if (patches.length) {
        applyCanvasInputMutation({ nodePatches: patches as any });
        if (res.body.data.segments.length < targetIds.length) {
          toast.error(t('videoSceneSplit.toast.failed'));
        }
      }
      return true;
    } catch {
      const message = t('videoSceneSplit.toast.failed');
      const isClipStillActive = (clipId: string) => isDerivedTargetStillActive({
        workspaceId,
        targetNodeId: clipId,
        currentWorkspaceId: (getLiveWorkspaceId ?? getWorkspaceId)() ?? null,
        currentNodes: useCanvasStore.getState().nodes as Array<{ id: string; data?: Record<string, unknown> }>,
      });
      const patches = planVideoSceneSplitBatchSettlement({
        targetNodeIds: targetIds,
        error: message,
        fallbackError: message,
        isNodeStillActive: isClipStillActive,
      });
      if (patches.length) {
        applyCanvasInputMutation({ nodePatches: patches as any });
        toast.error(message);
      }
      return true;
    } finally {
      for (const id of targetIds) releaseDerivedTask(VIDEO_SCENE_SPLIT_ORIGIN, id);
    }
  }, [
    applyCanvasInputMutation,
    aspectHeight,
    aspectWidth,
    getLiveWorkspaceId,
    getWorkspaceId,
    nodeId,
    nodeWidth,
    onSelectTarget,
    sourceVideoNodeId,
    sourceVideoPath,
    t,
  ]);

  const runSceneSplit = useCallback(async (
    selectedSegments: readonly VideoSceneSplitSegment[],
    keepAudio: boolean,
  ): Promise<boolean> => {
    const check = validateSceneSplitSelection(selectedSegments, sourceDurationSeconds);
    if (!check.ok) {
      const key =
        check.reason === 'too_many_clips'
          ? 'videoSceneSplit.err.tooManyClips'
          : check.reason === 'source_too_long'
            ? 'videoSceneSplit.err.sourceTooLong'
            : check.reason === 'invalid_segment'
              ? 'videoSceneSplit.err.invalidSegment'
              : 'videoSceneSplit.err.emptySelection';
      toast.error(t(key));
      return false;
    }
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoSceneSplit.noWorkspace'));
      return false;
    }
    const localVideoPath = pickLocalVideoPath({ realPath, relativePath, mediaUrl, previewUrl });
    if (!localVideoPath) {
      toast.error(t('videoSceneSplit.noVideo'));
      return false;
    }

    const store = useCanvasStore.getState();
    const sourceNode = store.nodes.find((n) => n.id === nodeId);
    const provision = planVideoSceneSplitProvisioning({
      videoNodeId: nodeId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      parentGroupId: sourceNode?.parentId,
      baseLabel: label,
      shotPrefix: t('videoSceneSplit.shotPrefix'),
      runningMessage: t('videoSceneSplit.running'),
      sourceVideoPath: localVideoPath,
      segments: selectedSegments.map((s) => ({
        index: s.index,
        startSeconds: s.startSeconds,
        endSeconds: s.endSeconds,
      })),
      keepAudio,
      aspectWidth,
      aspectHeight,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_SCENE_SPLIT_ORIGIN, id),
    });
    if (provision.mode !== 'create' || provision.targetNodeIds.length === 0) return false;

    const targetIds = provision.targetNodeIds;
    for (const id of targetIds) registerDerivedTask(VIDEO_SCENE_SPLIT_ORIGIN, id);
    try {
      applyCanvasInputMutation({
        addNodes: provision.addNodes as any,
        addEdges: provision.addEdges as any,
        ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches as any } : {}),
      });
      onSelectTarget(targetIds[0]!);

      const res = await executeVideoSceneSplit(workspaceId, {
        nodeId,
        videoPath: localVideoPath,
        segments: selectedSegments.map((s) => ({
          index: s.index,
          startSeconds: s.startSeconds,
          endSeconds: s.endSeconds,
        })),
        keepAudio,
      });

      if (!res.ok || !res.body?.data?.segments) {
        const errKey = resolveSceneSplitErrorKey(res.body?.error);
        const message = errKey ? t(errKey) : t('videoSceneSplit.toast.failed');
        const patches = planVideoSceneSplitBatchSettlement({
          targetNodeIds: targetIds,
          error: message,
          fallbackError: t('videoSceneSplit.toast.failed'),
          isNodeStillActive: (id) => isTargetActive(workspaceId, id),
        });
        if (patches.length) applyCanvasInputMutation({ nodePatches: patches as any });
        if (patches.length) toast.error(message);
        return true;
      }

      const patches = planVideoSceneSplitBatchSettlement({
        targetNodeIds: targetIds,
        clips: res.body.data.segments,
        fallbackError: t('videoSceneSplit.toast.failed'),
        isNodeStillActive: (id) => isTargetActive(workspaceId, id),
      });
      if (patches.length) {
        applyCanvasInputMutation({ nodePatches: patches as any });
        if (res.body.data.segments.length < targetIds.length) {
          toast.error(t('videoSceneSplit.toast.failed'));
        }
      }
      return true;
    } catch (error) {
      const message = t('videoSceneSplit.toast.failed');
      const patches = planVideoSceneSplitBatchSettlement({
        targetNodeIds: targetIds,
        error: message,
        fallbackError: message,
        isNodeStillActive: (id) => isTargetActive(workspaceId, id),
      });
      if (patches.length) {
        applyCanvasInputMutation({ nodePatches: patches as any });
        toast.error(message);
      }
      return true;
    } finally {
      for (const id of targetIds) releaseDerivedTask(VIDEO_SCENE_SPLIT_ORIGIN, id);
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

  const retrySceneSplitShot = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_SCENE_SPLIT_ORIGIN, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoSceneSplit.noWorkspace'));
      return;
    }
    const startSeconds = Number(savedSegment?.startSeconds);
    const endSeconds = Number(savedSegment?.endSeconds);
    const index = Number.isInteger(savedSegment?.index) && (savedSegment?.index ?? 0) > 0 ? savedSegment!.index! : 1;
    const keepAudio = savedSegment?.keepAudio !== false;
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || endSeconds <= startSeconds) {
      toast.error(t('videoSceneSplit.err.invalidSegment'));
      return;
    }
    const store = useCanvasStore.getState();
    const resolvedSourceId = sourceVideoNodeId || store.edges.find((e) => e.target === nodeId)?.source || '';
    const sourceNode = resolvedSourceId ? store.nodes.find((n) => n.id === resolvedSourceId) : undefined;
    const latestSourcePath = pickLocalVideoPath(sourceNode?.data as Record<string, unknown> | undefined);
    const localVideoPath = latestSourcePath || pickLocalVideoPath({ realPath: sourceVideoPath });
    if (!localVideoPath) {
      toast.error(t('videoSceneSplit.noVideo'));
      return;
    }

    const provision = planVideoSceneSplitProvisioning({
      videoNodeId: resolvedSourceId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      shotPrefix: t('videoSceneSplit.shotPrefix'),
      runningMessage: t('videoSceneSplit.running'),
      sourceVideoPath: localVideoPath,
      segments: [{ index, startSeconds, endSeconds }],
      keepAudio,
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_SCENE_SPLIT_ORIGIN, id),
    });
    if (provision.mode !== 'update') return;

    registerDerivedTask(VIDEO_SCENE_SPLIT_ORIGIN, nodeId);
    try {
      applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
      const res = await executeVideoSceneSplit(workspaceId, {
        nodeId: resolvedSourceId || nodeId,
        videoPath: localVideoPath,
        segments: [{ index, startSeconds, endSeconds }],
        keepAudio,
      });
      if (!isTargetActive(workspaceId, nodeId)) return;

      if (!res.ok || !res.body?.data?.segments?.[0]) {
        const errKey = resolveSceneSplitErrorKey(res.body?.error);
        const message = errKey ? t(errKey) : t('videoSceneSplit.toast.failed');
        const patches = planVideoSceneSplitBatchSettlement({
          targetNodeIds: [nodeId],
          error: message,
          fallbackError: t('videoSceneSplit.toast.failed'),
        });
        applyCanvasInputMutation({ nodePatches: patches as any });
        toast.error(message);
        return;
      }

      const patches = planVideoSceneSplitBatchSettlement({
        targetNodeIds: [nodeId],
        clips: [res.body.data.segments[0]],
        fallbackError: t('videoSceneSplit.toast.failed'),
      });
      applyCanvasInputMutation({ nodePatches: patches as any });
    } catch {
      if (!isTargetActive(workspaceId, nodeId)) return;
      const message = t('videoSceneSplit.toast.failed');
      const patches = planVideoSceneSplitBatchSettlement({
        targetNodeIds: [nodeId],
        error: message,
        fallbackError: message,
      });
      applyCanvasInputMutation({ nodePatches: patches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_SCENE_SPLIT_ORIGIN, nodeId);
    }
  }, [
    applyCanvasInputMutation,
    getWorkspaceId,
    isTargetActive,
    nodeId,
    nodeWidth,
    savedSegment,
    sourceVideoNodeId,
    sourceVideoPath,
    t,
  ]);

  return useMemo(
    () => ({ spawnSceneSplitDraft, executeSceneSplitFromDraft, runSceneSplit, retrySceneSplitShot }),
    [executeSceneSplitFromDraft, retrySceneSplitShot, runSceneSplit, spawnSceneSplitDraft],
  );
}
