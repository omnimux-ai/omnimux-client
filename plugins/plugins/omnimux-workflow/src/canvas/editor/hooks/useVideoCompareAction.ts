/**
 * useVideoCompareAction — runs dual-video split-screen comparison and
 * single-video reveal slow-motion comparison via the shared host route.
 */

import { useCallback, useMemo } from 'react';
import { runVideoCompare } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  DEFAULT_VIDEO_COMPARE_DUAL_DRAFT,
  buildDefaultRevealSlowmoDraft,
  buildVideoCompareNodeLabel,
  normalizeVideoCompareDraft,
  validateVideoCompareDualDraft,
  validateVideoCompareSlowmoDraft,
  type VideoCompareClipSummary,
  type VideoCompareDraft,
  type VideoCompareDualDraft,
  type VideoCompareSlowmoDraft,
} from '../../../shared/videoTools/videoCompareContract.ts';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_COMPARE_ORIGIN,
  planVideoCompareDualDraft,
  planVideoCompareProvisioning,
  planVideoCompareSettlement,
  planVideoSlowmoCompareDraft,
} from '../utils/planVideoCompareDownstream.ts';

export interface UseVideoCompareActionInput {
  nodeId?: string;
  label?: string;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  sourceDurationSeconds?: number;
  retrySourceDurationSeconds?: number;
  savedDraft?: Partial<VideoCompareDraft>;
  sourceVideoNodeIds?: readonly string[];
  sourceVideoPaths?: readonly string[];
  aspectWidth?: number;
  aspectHeight?: number;
  getWorkspaceId: () => string | null;
  isTargetActive: (workspaceId: string, nodeId: string) => boolean;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget?: (targetNodeId: string) => void;
  t: (key: string) => string;
}

const REMOTE_OR_PROTOCOL_REL_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]+:|\/\/)/;

function readLocalNodeVideoPath(data?: Record<string, unknown>): string {
  if (!data) return '';
  for (const key of ['realPath', 'relativePath', 'mediaUrl', 'previewUrl'] as const) {
    const val = data[key];
    if (typeof val !== 'string') continue;
    const trimmed = val.trim();
    if (!trimmed || REMOTE_OR_PROTOCOL_REL_RE.test(trimmed)) continue;
    return trimmed;
  }
  return '';
}

function resolveCommonParentGroupId(
  nodes: ReadonlyArray<{ id: string; parentId?: string }>,
  sourceIds: readonly string[],
): string | undefined {
  let common: string | undefined;
  let initialized = false;
  for (const id of sourceIds) {
    const node = nodes.find((n) => n.id === id);
    const parentId = typeof node?.parentId === 'string' && node.parentId ? node.parentId : undefined;
    if (!initialized) {
      common = parentId;
      initialized = true;
    } else if (common !== parentId) {
      return undefined;
    }
  }
  return common;
}

function mapDualValidationKey(reason: string): string {
  if (reason === 'duration_too_long') return 'videoCompare.err.durationTooLong';
  if (reason === 'need_two_clips') return 'videoCompare.err.needTwoClips';
  return 'videoCompare.err.invalidParams';
}

function mapSlowmoValidationKey(reason: string): string {
  if (reason === 'duration_too_long') return 'videoCompare.err.durationTooLong';
  if (reason === 'span_too_long') return 'videoCompare.err.spanTooLong';
  if (reason === 'exceeds_duration') return 'videoCompare.err.exceedsDuration';
  if (reason === 'invalid_range') return 'videoCompare.err.invalidRange';
  return 'videoCompare.err.invalidParams';
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function isLiveSourceNodeReady(data: Record<string, unknown>): boolean {
  const status = typeof data.status === 'string' ? data.status : '';
  const execStatus = typeof data.executionStatus === 'string' ? data.executionStatus : '';
  if (data.isMissing === true || status === 'offline' || status === 'generating' || status === 'failed') return false;
  if (execStatus === 'running' || execStatus === 'error') return false;
  return true;
}

export function useVideoCompareAction(input: UseVideoCompareActionInput) {
  const {
    nodeId,
    label,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    sourceDurationSeconds,
    retrySourceDurationSeconds,
    savedDraft,
    sourceVideoNodeIds,
    sourceVideoPaths,
    aspectWidth,
    aspectHeight,
    getWorkspaceId,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  const resolveSelfLocalPath = useCallback((): string => {
    return readLocalNodeVideoPath({ realPath, relativePath, mediaUrl, previewUrl });
  }, [mediaUrl, previewUrl, realPath, relativePath]);

  const executeAndSettle = useCallback(async (
    workspaceId: string,
    targetId: string,
    nodeLabel: string,
    payload: Parameters<typeof runVideoCompare>[1],
  ) => {
    try {
      const result = await runVideoCompare(workspaceId, payload);
      if (!isTargetActive(workspaceId, targetId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('videoCompare.toast.failed');
        const settlement = planVideoCompareSettlement({ targetNodeId: targetId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const settlement = planVideoCompareSettlement({
        targetNodeId: targetId,
        label: nodeLabel,
        compareResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      if (result.body.data.degraded?.includes('drawtext-missing')) {
        toast.info(t('videoCompare.toast.drawtextDegraded'));
      }
    } catch (error) {
      if (!isTargetActive(workspaceId, targetId)) return;
      const message = error instanceof Error && error.message ? error.message : t('videoCompare.toast.failed');
      const settlement = planVideoCompareSettlement({ targetNodeId: targetId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_COMPARE_ORIGIN, targetId);
    }
  }, [applyCanvasInputMutation, isTargetActive, t]);

  const spawnCompareDualDraft = useCallback((orderedClips: readonly VideoCompareClipSummary[]): boolean => {
    if (orderedClips.length !== 2 || !orderedClips[0] || !orderedClips[1]) {
      toast.error(t('videoCompare.err.needTwoClips'));
      return false;
    }
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoCompare.noWorkspace'));
      return false;
    }
    const [original, remake] = orderedClips;
    const store = useCanvasStore.getState();
    const ids = [original.nodeId, remake.nodeId];
    const paths = [original.videoPath, remake.videoPath];
    const commonParentGroupId = resolveCommonParentGroupId(store.nodes, ids);
    const draft: VideoCompareDualDraft = {
      ...DEFAULT_VIDEO_COMPARE_DUAL_DRAFT,
      originalLabel: t('videoCompare.defaultLabelA'),
      remakeLabel: t('videoCompare.defaultLabelB'),
    };
    const layoutText = t('videoCompare.layout.sideBySide');
    const nodeLabel = buildVideoCompareNodeLabel(draft, t('videoCompare.nodeBaseDual'), layoutText);
    const provision = planVideoCompareDualDraft({
      sourceVideoNodeIds: ids,
      sourceVideoPaths: paths,
      workspaceId,
      parentGroupId: commonParentGroupId,
      draft,
      label: nodeLabel,
      aspectWidth: readPositiveNumber(original.width),
      aspectHeight: readPositiveNumber(original.height),
      currentNodes: store.nodes as any,
    });
    const targetId = provision.targetNodeId;
    const mergedPatchesById = new Map<string, Record<string, unknown>>();
    for (const patch of provision.nodePatches) {
      mergedPatchesById.set(patch.nodeId, { ...patch });
    }
    for (const node of store.nodes) {
      if (!node.selected || node.id === targetId) continue;
      const existing = mergedPatchesById.get(node.id);
      if (existing) {
        existing.node = {
          ...((existing.node as Record<string, unknown> | undefined) ?? {}),
          selected: false,
        };
      } else {
        mergedPatchesById.set(node.id, {
          nodeId: node.id,
          data: {},
          node: { selected: false },
        });
      }
    }
    const applied = applyCanvasInputMutation(
      {
        addNodes: provision.addNodes as any,
        addEdges: provision.addEdges as any,
        ...(mergedPatchesById.size ? { nodePatches: Array.from(mergedPatchesById.values()) as any } : {}),
      },
      { undoStep: true },
    );
    if (applied && applied.status !== 'allowed') {
      toast.error(t('videoCompare.toast.failed'));
      return false;
    }
    onSelectTarget?.(targetId);
    return true;
  }, [applyCanvasInputMutation, getWorkspaceId, onSelectTarget, t]);

  const runCompareVideos = useCallback(async (
    orderedClips: readonly VideoCompareClipSummary[],
    rawDraft: VideoCompareDualDraft,
  ): Promise<boolean> => {
    const validated = validateVideoCompareDualDraft(
      orderedClips.length,
      rawDraft,
      orderedClips[0]?.durationSeconds,
      orderedClips[1]?.durationSeconds,
    );
    if (!validated.ok) {
      toast.error(t(mapDualValidationKey(validated.reason)));
      return false;
    }
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoCompare.noWorkspace'));
      return false;
    }
    const [original, remake] = orderedClips;
    if (!original || !remake) return false;
    const draft = validated.draft;
    const store = useCanvasStore.getState();
    const ids = [original.nodeId, remake.nodeId];
    const paths = [original.videoPath, remake.videoPath];
    const commonParentGroupId = resolveCommonParentGroupId(store.nodes, ids);
    const layoutText = draft.layout === 'top_bottom'
      ? t('videoCompare.layout.topBottom')
      : t('videoCompare.layout.sideBySide');
    const nodeLabel = buildVideoCompareNodeLabel(draft, t('videoCompare.nodeBaseDual'), layoutText);

    const provision = planVideoCompareProvisioning({
      sourceVideoNodeIds: ids,
      sourceVideoPaths: paths,
      parentGroupId: commonParentGroupId,
      draft,
      label: nodeLabel,
      runningMessage: t('videoCompare.running'),
      aspectWidth: original.width,
      aspectHeight: original.height,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_COMPARE_ORIGIN, id),
    });
    if (provision.mode === 'noop') return false;

    const targetId = provision.targetNodeId;
    const mergedPatchesById = new Map<string, Record<string, unknown>>();
    for (const patch of provision.nodePatches) {
      mergedPatchesById.set(patch.nodeId, { ...patch });
    }
    for (const node of store.nodes) {
      if (!node.selected || node.id === targetId) continue;
      const existing = mergedPatchesById.get(node.id);
      if (existing) {
        existing.node = {
          ...((existing.node as Record<string, unknown> | undefined) ?? {}),
          selected: false,
        };
      } else {
        mergedPatchesById.set(node.id, {
          nodeId: node.id,
          data: {},
          node: { selected: false },
        });
      }
    }

    registerDerivedTask(VIDEO_COMPARE_ORIGIN, targetId);
    try {
      applyCanvasInputMutation({
        ...(provision.addNodes.length ? { addNodes: provision.addNodes as any } : {}),
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        ...(mergedPatchesById.size ? { nodePatches: Array.from(mergedPatchesById.values()) as any } : {}),
      });
      onSelectTarget?.(targetId);
    } catch (error) {
      releaseDerivedTask(VIDEO_COMPARE_ORIGIN, targetId);
      throw error;
    }

    await executeAndSettle(workspaceId, targetId, nodeLabel, {
      mode: 'compare',
      original: { nodeId: original.nodeId, videoPath: original.videoPath },
      remake: { nodeId: remake.nodeId, videoPath: remake.videoPath },
      layout: draft.layout,
      audioSource: draft.audioSource,
      durationMode: draft.durationMode,
      showLabels: draft.showLabels,
      originalLabel: draft.originalLabel,
      remakeLabel: draft.remakeLabel,
      title: nodeLabel,
    });
    return true;
  }, [applyCanvasInputMutation, executeAndSettle, getWorkspaceId, onSelectTarget, t]);

  const spawnRevealSlowmoDraft = useCallback((): boolean => {
    if (!nodeId) return false;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoCompare.noWorkspace'));
      return false;
    }
    const store = useCanvasStore.getState();
    const selfNode = store.nodes.find((n) => n.id === nodeId);
    if (!selfNode) {
      toast.warning(t('videoCompare.noLocalVideo'));
      return false;
    }
    const selfData = selfNode.data as Record<string, unknown> | undefined;
    const videoPath = readLocalNodeVideoPath(selfData) || resolveSelfLocalPath();
    if (!videoPath) {
      toast.warning(t('videoCompare.noLocalVideo'));
      return false;
    }
    const liveDuration = readPositiveNumber(selfData?.duration) ?? readPositiveNumber(sourceDurationSeconds);
    const dimsObj = (selfData?.dimensions && typeof selfData.dimensions === 'object')
      ? (selfData.dimensions as { width?: unknown; height?: unknown })
      : undefined;
    const liveWidth = readPositiveNumber(dimsObj?.width) ?? readPositiveNumber(aspectWidth);
    const liveHeight = readPositiveNumber(dimsObj?.height) ?? readPositiveNumber(aspectHeight);
    const baseLabel =
      (typeof selfData?.label === 'string' && selfData.label.trim())
      || (typeof label === 'string' && label.trim())
      || undefined;
    const draft = buildDefaultRevealSlowmoDraft(liveDuration);
    const nodeLabel = buildVideoCompareNodeLabel(
      draft,
      `${baseLabel || t('videoCompare.sourceFallback')} ${t('videoCompare.nodeSuffixSlowmo')}`,
    );
    const provision = planVideoSlowmoCompareDraft({
      videoNodeId: nodeId,
      videoPosition: selfNode.position ?? { x: 0, y: 0 },
      videoNodeWidth: readPositiveNumber(selfData?.nodeWidth) ?? 320,
      sourceVideoPath: videoPath,
      sourceVideoDuration: liveDuration,
      sourceBaseLabel: baseLabel,
      workspaceId,
      parentGroupId: typeof selfNode.parentId === 'string' && selfNode.parentId ? selfNode.parentId : undefined,
      label: nodeLabel,
      aspectWidth: liveWidth,
      aspectHeight: liveHeight,
      draft,
      currentNodes: store.nodes as any,
    });
    const applied = applyCanvasInputMutation(
      {
        addNodes: provision.addNodes as any,
        addEdges: provision.addEdges as any,
        ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches as any } : {}),
      },
      { undoStep: true },
    );
    if (applied && applied.status !== 'allowed') {
      toast.error(t('videoCompare.toast.failed'));
      return false;
    }
    onSelectTarget?.(provision.targetNodeId);
    return true;
  }, [
    applyCanvasInputMutation,
    aspectHeight,
    aspectWidth,
    getWorkspaceId,
    label,
    nodeId,
    onSelectTarget,
    resolveSelfLocalPath,
    sourceDurationSeconds,
    t,
  ]);

  const runRevealSlowmo = useCallback(async (rawDraft: VideoCompareSlowmoDraft): Promise<boolean> => {
    if (!nodeId) return false;
    const videoPath = resolveSelfLocalPath();
    if (!videoPath) {
      toast.warning(t('videoCompare.noLocalVideo'));
      return false;
    }
    const validated = validateVideoCompareSlowmoDraft(rawDraft, sourceDurationSeconds);
    if (!validated.ok) {
      toast.error(t(mapSlowmoValidationKey(validated.reason)));
      return false;
    }
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoCompare.noWorkspace'));
      return false;
    }
    const draft = validated.draft;
    const store = useCanvasStore.getState();
    const selfNode = store.nodes.find((n) => n.id === nodeId);
    const parentGroupId = typeof selfNode?.parentId === 'string' && selfNode.parentId
      ? selfNode.parentId
      : undefined;
    const nodeLabel = buildVideoCompareNodeLabel(draft, `${label || t('videoCompare.sourceFallback')} ${t('videoCompare.nodeSuffixSlowmo')}`);

    const provision = planVideoCompareProvisioning({
      sourceVideoNodeIds: [nodeId],
      sourceVideoPaths: [videoPath],
      sourceVideoDuration: sourceDurationSeconds,
      parentGroupId,
      draft,
      label: nodeLabel,
      runningMessage: t('videoCompare.runningSlowmo'),
      aspectWidth,
      aspectHeight,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_COMPARE_ORIGIN, id),
    });
    if (provision.mode === 'noop') return false;

    const targetId = provision.targetNodeId;
    registerDerivedTask(VIDEO_COMPARE_ORIGIN, targetId);
    try {
      applyCanvasInputMutation({
        ...(provision.addNodes.length ? { addNodes: provision.addNodes as any } : {}),
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches as any } : {}),
      });
      onSelectTarget?.(targetId);
    } catch (error) {
      releaseDerivedTask(VIDEO_COMPARE_ORIGIN, targetId);
      throw error;
    }

    await executeAndSettle(workspaceId, targetId, nodeLabel, {
      mode: 'reveal_slowmo',
      original: { nodeId, videoPath },
      revealStartSeconds: draft.revealStartSeconds,
      revealEndSeconds: draft.revealEndSeconds,
      leadInSeconds: draft.leadInSeconds,
      reactionSeconds: draft.reactionSeconds,
      frameHoldSeconds: draft.frameHoldSeconds,
      freezeSeconds: draft.freezeSeconds,
      zoomFactor: draft.zoomFactor,
      focusX: draft.focusX,
      focusY: draft.focusY,
      title: nodeLabel,
    });
    return true;
  }, [
    applyCanvasInputMutation,
    aspectHeight,
    aspectWidth,
    executeAndSettle,
    getWorkspaceId,
    label,
    nodeId,
    onSelectTarget,
    resolveSelfLocalPath,
    sourceDurationSeconds,
    t,
  ]);

  const retryCompareVideo = useCallback(async () => {
    if (!nodeId || isDerivedTaskActive(VIDEO_COMPARE_ORIGIN, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoCompare.noWorkspace'));
      return;
    }
    const store = useCanvasStore.getState();
    const liveSelfData = store.nodes.find((n) => n.id === nodeId)?.data as Record<string, unknown> | undefined;
    const edgeSources = store.edges.filter((e) => e.target === nodeId).map((e) => e.source);
    const liveSourceIds = Array.isArray(liveSelfData?.sourceVideoNodeIds)
      ? (liveSelfData.sourceVideoNodeIds as string[])
      : sourceVideoNodeIds;
    const ids = (liveSourceIds && liveSourceIds.length > 0) ? [...liveSourceIds] : edgeSources;
    const savedPaths = Array.isArray(liveSelfData?.sourceVideoPaths)
      ? (liveSelfData.sourceVideoPaths as string[])
      : (sourceVideoPaths ?? []);
    const primarySrcId = ids[0] ?? '';
    const primarySrcData = primarySrcId
      ? (store.nodes.find((n) => n.id === primarySrcId)?.data as Record<string, unknown> | undefined)
      : undefined;
    const liveSourceDuration =
      readPositiveNumber(primarySrcData?.duration)
      ?? readPositiveNumber(liveSelfData?.sourceVideoDuration)
      ?? readPositiveNumber(retrySourceDurationSeconds);
    const liveRawDraft = (liveSelfData?.compareDraft && typeof liveSelfData.compareDraft === 'object')
      ? (liveSelfData.compareDraft as Partial<VideoCompareDualDraft> | Partial<VideoCompareSlowmoDraft>)
      : savedDraft;
    const draft = normalizeVideoCompareDraft(liveRawDraft as any, liveSourceDuration);

    const resolveClip = (idx: number): { nodeId: string; videoPath: string; durationSeconds?: number } | null => {
      const srcId = ids[idx] ?? '';
      const srcNode = srcId ? store.nodes.find((n) => n.id === srcId) : undefined;
      if (srcNode) {
        const srcData = (srcNode.data ?? {}) as Record<string, unknown>;
        if (!isLiveSourceNodeReady(srcData)) return null;
        const latestPath = readLocalNodeVideoPath(srcData);
        if (!latestPath) return null;
        return {
          nodeId: srcId || `src_${idx + 1}`,
          videoPath: latestPath,
          durationSeconds: readPositiveNumber(srcData.duration),
        };
      }
      const rawFallback = typeof savedPaths[idx] === 'string' ? savedPaths[idx]!.trim() : '';
      const fallbackPath = rawFallback && !REMOTE_OR_PROTOCOL_REL_RE.test(rawFallback) ? rawFallback : '';
      return fallbackPath ? { nodeId: srcId || `src_${idx + 1}`, videoPath: fallbackPath } : null;
    };

    if (draft.mode === 'compare') {
      const original = resolveClip(0);
      const remake = resolveClip(1);
      if (!original || !remake) {
        toast.error(t('videoCompare.err.needTwoClips'));
        return;
      }
      const dualCheck = validateVideoCompareDualDraft(
        2,
        draft,
        original.durationSeconds,
        remake.durationSeconds,
      );
      if (!dualCheck.ok) {
        toast.error(t(mapDualValidationKey(dualCheck.reason)));
        return;
      }
      const validDual = dualCheck.draft;
      const layoutText = validDual.layout === 'top_bottom'
        ? t('videoCompare.layout.topBottom')
        : t('videoCompare.layout.sideBySide');
      const nodeLabel = buildVideoCompareNodeLabel(validDual, t('videoCompare.nodeBaseDual'), layoutText);
      const provision = planVideoCompareProvisioning({
        sourceVideoNodeIds: [original.nodeId, remake.nodeId],
        sourceVideoPaths: [original.videoPath, remake.videoPath],
        draft: validDual,
        label: nodeLabel,
        runningMessage: t('videoCompare.running'),
        existingNodeId: nodeId,
        currentNodes: store.nodes as any,
        currentEdges: store.edges as any,
        isNodeActive: (id) => isDerivedTaskActive(VIDEO_COMPARE_ORIGIN, id),
      });
      if (provision.mode !== 'update') return;
      registerDerivedTask(VIDEO_COMPARE_ORIGIN, nodeId);
      try {
        const applied = applyCanvasInputMutation({
          ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
          nodePatches: provision.nodePatches as any,
        });
        if (applied && applied.status !== 'allowed') {
          releaseDerivedTask(VIDEO_COMPARE_ORIGIN, nodeId);
          toast.error(t('videoCompare.toast.failed'));
          return;
        }
      } catch (error) {
        releaseDerivedTask(VIDEO_COMPARE_ORIGIN, nodeId);
        throw error;
      }
      await executeAndSettle(workspaceId, nodeId, nodeLabel, {
        mode: 'compare',
        original: { nodeId: original.nodeId, videoPath: original.videoPath },
        remake: { nodeId: remake.nodeId, videoPath: remake.videoPath },
        layout: validDual.layout,
        audioSource: validDual.audioSource,
        durationMode: validDual.durationMode,
        showLabels: validDual.showLabels,
        originalLabel: validDual.originalLabel,
        remakeLabel: validDual.remakeLabel,
        title: nodeLabel,
      });
      return;
    }

    const original = resolveClip(0);
    if (!original) {
      toast.error(t('videoCompare.noLocalVideo'));
      return;
    }
    const slowmoCheck = validateVideoCompareSlowmoDraft(draft, liveSourceDuration);
    if (!slowmoCheck.ok) {
      toast.error(t(mapSlowmoValidationKey(slowmoCheck.reason)));
      return;
    }
    const validSlowmoDraft = slowmoCheck.draft;
    const baseLabel =
      (typeof liveSelfData?.sourceVideoLabel === 'string' && liveSelfData.sourceVideoLabel.trim())
      || undefined;
    const nodeLabel =
      (typeof liveSelfData?.label === 'string' && liveSelfData.label.trim())
      || label
      || buildVideoCompareNodeLabel(
        validSlowmoDraft,
        baseLabel ? `${baseLabel} ${t('videoCompare.nodeSuffixSlowmo')}` : t('videoCompare.nodeSuffixSlowmo'),
      );
    const provision = planVideoCompareProvisioning({
      sourceVideoNodeIds: [original.nodeId],
      sourceVideoPaths: [original.videoPath],
      sourceVideoDuration: liveSourceDuration,
      draft: validSlowmoDraft,
      label: nodeLabel,
      runningMessage: t('videoCompare.runningSlowmo'),
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_COMPARE_ORIGIN, id),
    });
    if (provision.mode !== 'update') return;
    registerDerivedTask(VIDEO_COMPARE_ORIGIN, nodeId);
    try {
      const applied = applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
      if (applied && applied.status !== 'allowed') {
        releaseDerivedTask(VIDEO_COMPARE_ORIGIN, nodeId);
        toast.error(t('videoCompare.toast.failed'));
        return;
      }
    } catch (error) {
      releaseDerivedTask(VIDEO_COMPARE_ORIGIN, nodeId);
      throw error;
    }
    await executeAndSettle(workspaceId, nodeId, nodeLabel, {
      mode: 'reveal_slowmo',
      original,
      revealStartSeconds: validSlowmoDraft.revealStartSeconds,
      revealEndSeconds: validSlowmoDraft.revealEndSeconds,
      leadInSeconds: validSlowmoDraft.leadInSeconds,
      reactionSeconds: validSlowmoDraft.reactionSeconds,
      frameHoldSeconds: validSlowmoDraft.frameHoldSeconds,
      freezeSeconds: validSlowmoDraft.freezeSeconds,
      zoomFactor: validSlowmoDraft.zoomFactor,
      focusX: validSlowmoDraft.focusX,
      focusY: validSlowmoDraft.focusY,
      title: nodeLabel,
    });
  }, [
    applyCanvasInputMutation,
    executeAndSettle,
    getWorkspaceId,
    label,
    nodeId,
    retrySourceDurationSeconds,
    savedDraft,
    sourceVideoNodeIds,
    sourceVideoPaths,
    t,
  ]);

  return useMemo(() => ({
    resolveSelfLocalPath,
    spawnCompareDualDraft,
    spawnRevealSlowmoDraft,
    runCompareVideos,
    runRevealSlowmo,
    retryCompareVideo,
  }), [resolveSelfLocalPath, retryCompareVideo, runCompareVideos, runRevealSlowmo, spawnCompareDualDraft, spawnRevealSlowmoDraft]);
}
