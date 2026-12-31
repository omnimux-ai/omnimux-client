/**
 * useVideoMergeAction — runs local multi-video merging via host route,
 * manages downstream node provisioning, settlement, workspace guards, and retry.
 */

import { useCallback, useMemo } from 'react';
import { runVideoMerge } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  DEFAULT_VIDEO_MERGE_DRAFT,
  VIDEO_MERGE_MAX_CLIPS,
  VIDEO_MERGE_MIN_CLIPS,
  buildVideoMergeNodeLabel,
  normalizeVideoMergeDraft,
  validateVideoMergeRequestDraft,
  type VideoMergeClipSummary,
  type VideoMergeDraft,
} from '../../../shared/videoTools/videoMergeContract.ts';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_MERGE_ORIGIN,
  planVideoMergeDraft,
  planVideoMergeProvisioning,
  planVideoMergeSettlement,
} from '../utils/planVideoMergeDownstream.ts';

export interface UseVideoMergeActionInput {
  nodeId?: string;
  label?: string;
  savedDraft?: Partial<VideoMergeDraft>;
  sourceVideoNodeIds?: readonly string[];
  sourceVideoPaths?: readonly string[];
  getWorkspaceId: () => string | null;
  isTargetActive: (workspaceId: string, nodeId: string) => boolean;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget?: (targetNodeId: string) => void;
  t: (key: string) => string;
}

const REMOTE_OR_PROTOCOL_REL_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]+:|\/\/)/;

function isLiveSourceNodeReady(data: Record<string, unknown>): boolean {
  const status = typeof data.status === 'string' ? data.status : '';
  const execStatus = typeof data.executionStatus === 'string' ? data.executionStatus : '';
  if (data.isMissing === true || status === 'offline' || status === 'generating' || status === 'failed') return false;
  if (execStatus === 'running' || execStatus === 'error') return false;
  return true;
}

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

export function useVideoMergeAction(input: UseVideoMergeActionInput) {
  const {
    nodeId,
    label,
    savedDraft,
    sourceVideoNodeIds,
    sourceVideoPaths,
    getWorkspaceId,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  const spawnMergeDraft = useCallback((orderedClips: readonly VideoMergeClipSummary[]): boolean => {
    if (orderedClips.length < VIDEO_MERGE_MIN_CLIPS) {
      toast.error(t('videoMerge.err.tooFewClips'));
      return false;
    }
    if (orderedClips.length > VIDEO_MERGE_MAX_CLIPS) {
      toast.error(t('videoMerge.err.tooManyClips'));
      return false;
    }
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoMerge.noWorkspace'));
      return false;
    }
    const store = useCanvasStore.getState();
    const ids = orderedClips.map((c) => c.nodeId);
    const paths = orderedClips.map((c) => c.videoPath);
    const commonParentGroupId = resolveCommonParentGroupId(store.nodes, ids);
    const nodeLabel = buildVideoMergeNodeLabel(orderedClips.length, t('videoMerge.nodeBaseLabel'));
    const firstClip = orderedClips[0];
    const provision = planVideoMergeDraft({
      sourceVideoNodeIds: ids,
      sourceVideoPaths: paths,
      workspaceId,
      parentGroupId: commonParentGroupId,
      draft: { ...DEFAULT_VIDEO_MERGE_DRAFT },
      label: nodeLabel,
      aspectWidth: firstClip?.width,
      aspectHeight: firstClip?.height,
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
      toast.error(t('videoMerge.toast.failed'));
      return false;
    }
    onSelectTarget?.(targetId);
    return true;
  }, [applyCanvasInputMutation, getWorkspaceId, onSelectTarget, t]);

  const runMergeVideos = useCallback(async (
    orderedClips: readonly VideoMergeClipSummary[],
    rawDraft: VideoMergeDraft,
  ): Promise<boolean> => {
    const knownAllDurations = orderedClips.every(
      (c) => typeof c.durationSeconds === 'number' && Number.isFinite(c.durationSeconds) && c.durationSeconds > 0,
    );
    const totalDuration = knownAllDurations
      ? orderedClips.reduce((sum, c) => sum + (c.durationSeconds ?? 0), 0)
      : undefined;
    const validated = validateVideoMergeRequestDraft(orderedClips.length, rawDraft, totalDuration);
    if (!validated.ok) {
      const errKey =
        validated.reason === 'too_few_clips'
          ? 'videoMerge.err.tooFewClips'
          : validated.reason === 'too_many_clips'
            ? 'videoMerge.err.tooManyClips'
            : validated.reason === 'invalid_mode'
              ? 'videoMerge.err.invalidMode'
              : rawDraft.mode === 'copy'
                ? 'videoMerge.err.tooLongCopy'
                : 'videoMerge.err.tooLongAuto';
      toast.error(t(errKey));
      return false;
    }
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoMerge.noWorkspace'));
      return false;
    }
    const draft = validated.draft;
    const store = useCanvasStore.getState();
    const ids = orderedClips.map((c) => c.nodeId);
    const paths = orderedClips.map((c) => c.videoPath);
    const commonParentGroupId = resolveCommonParentGroupId(store.nodes, ids);
    const nodeLabel = buildVideoMergeNodeLabel(orderedClips.length, t('videoMerge.nodeBaseLabel'));
    const firstClip = orderedClips[0];

    const provision = planVideoMergeProvisioning({
      sourceVideoNodeIds: ids,
      sourceVideoPaths: paths,
      parentGroupId: commonParentGroupId,
      draft,
      label: nodeLabel,
      runningMessage: t('videoMerge.running'),
      aspectWidth: firstClip?.width,
      aspectHeight: firstClip?.height,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_MERGE_ORIGIN, id),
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
    const combinedPatches = Array.from(mergedPatchesById.values());
    registerDerivedTask(VIDEO_MERGE_ORIGIN, targetId);
    try {
      applyCanvasInputMutation({
        ...(provision.addNodes.length ? { addNodes: provision.addNodes as any } : {}),
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        ...(combinedPatches.length ? { nodePatches: combinedPatches as any } : {}),
      });
      onSelectTarget?.(targetId);

      const result = await runVideoMerge(workspaceId, {
        clips: orderedClips.map((c) => ({ nodeId: c.nodeId, videoPath: c.videoPath })),
        mode: draft.mode,
        keepAudio: draft.keepAudio,
        title: nodeLabel,
      });
      if (!isTargetActive(workspaceId, targetId)) return true;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('videoMerge.toast.failed');
        const settlement = planVideoMergeSettlement({ targetNodeId: targetId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return true;
      }

      const settlement = planVideoMergeSettlement({
        targetNodeId: targetId,
        label: nodeLabel,
        mergeResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      return true;
    } catch (error) {
      if (!isTargetActive(workspaceId, targetId)) return true;
      const message = error instanceof Error && error.message ? error.message : t('videoMerge.toast.failed');
      const settlement = planVideoMergeSettlement({ targetNodeId: targetId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
      return true;
    } finally {
      releaseDerivedTask(VIDEO_MERGE_ORIGIN, targetId);
    }
  }, [applyCanvasInputMutation, getWorkspaceId, isTargetActive, onSelectTarget, t]);

  const retryMergeVideos = useCallback(async () => {
    if (!nodeId || isDerivedTaskActive(VIDEO_MERGE_ORIGIN, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoMerge.noWorkspace'));
      return;
    }
    const store = useCanvasStore.getState();
    const liveSelfData = store.nodes.find((n) => n.id === nodeId)?.data as Record<string, unknown> | undefined;
    const edgeSources = store.edges.filter((e) => e.target === nodeId).map((e) => e.source);
    const liveIds = Array.isArray(liveSelfData?.sourceVideoNodeIds)
      ? (liveSelfData.sourceVideoNodeIds as string[])
      : sourceVideoNodeIds;
    const ids = (liveIds && liveIds.length > 0) ? [...liveIds] : edgeSources;
    const savedPaths = Array.isArray(liveSelfData?.sourceVideoPaths)
      ? (liveSelfData.sourceVideoPaths as string[])
      : (sourceVideoPaths ?? []);
    const clips: Array<{ nodeId: string; videoPath: string }> = [];
    const clipDurations: Array<number | undefined> = [];
    for (let i = 0; i < Math.max(ids.length, savedPaths.length); i += 1) {
      const srcId = ids[i] ?? '';
      const srcNode = srcId ? store.nodes.find((n) => n.id === srcId) : undefined;
      if (srcNode) {
        const srcData = (srcNode.data ?? {}) as Record<string, unknown>;
        const latestPath = isLiveSourceNodeReady(srcData) ? readLocalNodeVideoPath(srcData) : '';
        if (!latestPath) {
          toast.error(t('videoMerge.toast.needTwoSources'));
          return;
        }
        clips.push({ nodeId: srcId || `clip_${i + 1}`, videoPath: latestPath });
        const dur = srcData.duration;
        clipDurations.push(typeof dur === 'number' && Number.isFinite(dur) && dur > 0 ? dur : undefined);
        continue;
      }
      const rawFallback = typeof savedPaths[i] === 'string' ? savedPaths[i]!.trim() : '';
      const fallbackPath = rawFallback && !REMOTE_OR_PROTOCOL_REL_RE.test(rawFallback) ? rawFallback : '';
      if (!fallbackPath) continue;
      clips.push({ nodeId: srcId || `clip_${i + 1}`, videoPath: fallbackPath });
      clipDurations.push(undefined);
    }
    if (clips.length < 2) {
      toast.error(t('videoMerge.toast.needTwoSources'));
      return;
    }
    if (clips.length > VIDEO_MERGE_MAX_CLIPS) {
      toast.error(t('videoMerge.err.tooManyClips'));
      return;
    }
    const rawDraft = (liveSelfData?.mergeDraft && typeof liveSelfData.mergeDraft === 'object')
      ? (liveSelfData.mergeDraft as Partial<VideoMergeDraft>)
      : savedDraft;
    const normalizedDraft = normalizeVideoMergeDraft(rawDraft);
    const knownTotalDuration = clipDurations.every((d): d is number => d !== undefined)
      ? clipDurations.reduce((sum, d) => sum + d, 0)
      : undefined;
    const validated = validateVideoMergeRequestDraft(clips.length, normalizedDraft, knownTotalDuration);
    if (!validated.ok) {
      const errKey =
        validated.reason === 'too_few_clips'
          ? 'videoMerge.err.tooFewClips'
          : validated.reason === 'too_many_clips'
            ? 'videoMerge.err.tooManyClips'
            : validated.reason === 'invalid_mode'
              ? 'videoMerge.err.invalidMode'
              : normalizedDraft.mode === 'copy'
                ? 'videoMerge.err.tooLongCopy'
                : 'videoMerge.err.tooLongAuto';
      toast.error(t(errKey));
      return;
    }
    const draft = validated.draft;
    const nodeLabel = buildVideoMergeNodeLabel(clips.length, t('videoMerge.nodeBaseLabel'));
    const provision = planVideoMergeProvisioning({
      sourceVideoNodeIds: clips.map((c) => c.nodeId),
      sourceVideoPaths: clips.map((c) => c.videoPath),
      draft,
      label: nodeLabel,
      runningMessage: t('videoMerge.running'),
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_MERGE_ORIGIN, id),
    });
    if (provision.mode !== 'update') return;

    registerDerivedTask(VIDEO_MERGE_ORIGIN, nodeId);
    try {
      const applied = applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
      if (applied && applied.status !== 'allowed') {
        toast.error(t('videoMerge.toast.failed'));
        return;
      }
      const result = await runVideoMerge(workspaceId, {
        clips,
        mode: draft.mode,
        keepAudio: draft.keepAudio,
        title: nodeLabel,
      });
      if (!isTargetActive(workspaceId, nodeId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('videoMerge.toast.failed');
        const settlement = planVideoMergeSettlement({ targetNodeId: nodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const settlement = planVideoMergeSettlement({
        targetNodeId: nodeId,
        label: nodeLabel,
        mergeResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, nodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('videoMerge.toast.failed');
      const settlement = planVideoMergeSettlement({ targetNodeId: nodeId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_MERGE_ORIGIN, nodeId);
    }
  }, [applyCanvasInputMutation, getWorkspaceId, isTargetActive, nodeId, savedDraft, sourceVideoNodeIds, sourceVideoPaths, t]);

  return useMemo(() => ({ spawnMergeDraft, runMergeVideos, retryMergeVideos }), [spawnMergeDraft, runMergeVideos, retryMergeVideos]);
}
