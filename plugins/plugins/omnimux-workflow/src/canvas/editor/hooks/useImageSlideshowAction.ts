/**
 * useImageSlideshowAction — runs local multi-image slideshow export with
 * optional looping background music via the host route.
 */

import { useCallback, useMemo } from 'react';
import { runImageSlideshow } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  DEFAULT_IMAGE_SLIDESHOW_DRAFT,
  IMAGE_SLIDESHOW_MAX_IMAGES,
  IMAGE_SLIDESHOW_MIN_IMAGES,
  buildImageSlideshowNodeLabel,
  normalizeImageSlideshowDraft,
  validateImageSlideshowDraft,
  type ImageSlideshowAudioSummary,
  type ImageSlideshowDraft,
  type ImageSlideshowImageSummary,
} from '../../../shared/videoTools/imageSlideshowContract.ts';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  IMAGE_SLIDESHOW_ORIGIN,
  planImageSlideshowDraft,
  planImageSlideshowProvisioning,
  planImageSlideshowSettlement,
  resolveSlideshowRetrySourcePath,
} from '../utils/planImageSlideshowDownstream.ts';

export interface UseImageSlideshowActionInput {
  nodeId?: string;
  label?: string;
  savedDraft?: Partial<ImageSlideshowDraft>;
  sourceImageNodeIds?: readonly string[];
  sourceImagePaths?: readonly string[];
  sourceAudioNodeId?: string;
  sourceAudioPath?: string;
  getWorkspaceId: () => string | null;
  isTargetActive: (workspaceId: string, nodeId: string) => boolean;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget?: (targetNodeId: string) => void;
  t: (key: string) => string;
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

function mapValidationKey(reason: string): string {
  if (reason === 'too_few_images') return 'imageSlideshow.err.tooFewImages';
  if (reason === 'too_many_images') return 'imageSlideshow.err.tooManyImages';
  if (reason === 'invalid_duration') return 'imageSlideshow.err.invalidDuration';
  if (reason === 'total_too_long') return 'imageSlideshow.err.totalTooLong';
  if (reason === 'invalid_volume') return 'imageSlideshow.err.invalidVolume';
  return 'imageSlideshow.err.invalidParams';
}

const IMAGE_PATH_KEYS = ['realPath', 'relativePath', 'mediaUrl', 'previewUrl'] as const;
const AUDIO_PATH_KEYS = ['realPath', 'audioPath', 'relativePath', 'mediaUrl', 'previewUrl'] as const;

export function useImageSlideshowAction(input: UseImageSlideshowActionInput) {
  const {
    nodeId,
    label,
    savedDraft,
    sourceImageNodeIds,
    sourceImagePaths,
    sourceAudioNodeId,
    sourceAudioPath,
    getWorkspaceId,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  const executeAndSettle = useCallback(async (
    workspaceId: string,
    targetId: string,
    nodeLabel: string,
    payload: Parameters<typeof runImageSlideshow>[1],
  ) => {
    try {
      const result = await runImageSlideshow(workspaceId, payload);
      if (!isTargetActive(workspaceId, targetId)) return;

      if (!result.ok || !result.body?.data) {
        const message = result.body?.message || result.body?.error || t('imageSlideshow.toast.failed');
        const settlement = planImageSlideshowSettlement({ targetNodeId: targetId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const settlement = planImageSlideshowSettlement({
        targetNodeId: targetId,
        label: nodeLabel,
        slideshowResult: result.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      if (result.body.data.degraded?.includes('xfade-missing')) {
        toast.info(t('imageSlideshow.toast.xfadeDegraded'));
      }
    } catch (error) {
      if (!isTargetActive(workspaceId, targetId)) return;
      const message = error instanceof Error && error.message ? error.message : t('imageSlideshow.toast.failed');
      const settlement = planImageSlideshowSettlement({ targetNodeId: targetId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(IMAGE_SLIDESHOW_ORIGIN, targetId);
    }
  }, [applyCanvasInputMutation, isTargetActive, t]);

  const spawnSlideshowDraft = useCallback((
    orderedImages: readonly ImageSlideshowImageSummary[],
    preselectedAudio: ImageSlideshowAudioSummary | null = null,
  ): boolean => {
    if (orderedImages.length < IMAGE_SLIDESHOW_MIN_IMAGES) {
      toast.error(t('imageSlideshow.err.tooFewImages'));
      return false;
    }
    if (orderedImages.length > IMAGE_SLIDESHOW_MAX_IMAGES) {
      toast.error(t('imageSlideshow.err.tooManyImages'));
      return false;
    }
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('imageSlideshow.noWorkspace'));
      return false;
    }
    const store = useCanvasStore.getState();
    const imageIds = orderedImages.map((img) => img.nodeId);
    const imagePaths = orderedImages.map((img) => img.imagePath);
    const commonParentGroupId = resolveCommonParentGroupId(store.nodes, imageIds);
    const nodeLabel = buildImageSlideshowNodeLabel(orderedImages.length, t('imageSlideshow.nodeBaseLabel'));
    const firstImg = orderedImages[0];

    const provision = planImageSlideshowDraft({
      sourceImageNodeIds: imageIds,
      sourceImagePaths: imagePaths,
      ...(preselectedAudio ? { sourceAudioNodeId: preselectedAudio.nodeId, sourceAudioPath: preselectedAudio.audioPath } : {}),
      workspaceId,
      parentGroupId: commonParentGroupId,
      draft: { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT },
      label: nodeLabel,
      aspectWidth: firstImg?.width,
      aspectHeight: firstImg?.height,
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
      toast.error(t('imageSlideshow.toast.failed'));
      return false;
    }
    onSelectTarget?.(targetId);
    return true;
  }, [applyCanvasInputMutation, getWorkspaceId, onSelectTarget, t]);

  const runSlideshow = useCallback(async (
    orderedImages: readonly ImageSlideshowImageSummary[],
    selectedAudio: ImageSlideshowAudioSummary | null,
    rawDraft: ImageSlideshowDraft,
  ): Promise<boolean> => {
    const validated = validateImageSlideshowDraft(orderedImages.length, rawDraft, Boolean(selectedAudio));
    if (!validated.ok) {
      toast.error(t(mapValidationKey(validated.reason)));
      return false;
    }
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('imageSlideshow.noWorkspace'));
      return false;
    }
    const draft = validated.draft;
    const store = useCanvasStore.getState();
    const imageIds = orderedImages.map((img) => img.nodeId);
    const imagePaths = orderedImages.map((img) => img.imagePath);
    const commonParentGroupId = resolveCommonParentGroupId(store.nodes, imageIds);
    const nodeLabel = buildImageSlideshowNodeLabel(orderedImages.length, t('imageSlideshow.nodeBaseLabel'));
    const firstImg = orderedImages[0];

    const provision = planImageSlideshowProvisioning({
      sourceImageNodeIds: imageIds,
      sourceImagePaths: imagePaths,
      ...(selectedAudio ? { sourceAudioNodeId: selectedAudio.nodeId, sourceAudioPath: selectedAudio.audioPath } : {}),
      parentGroupId: commonParentGroupId,
      draft,
      label: nodeLabel,
      runningMessage: t('imageSlideshow.running'),
      aspectWidth: firstImg?.width,
      aspectHeight: firstImg?.height,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(IMAGE_SLIDESHOW_ORIGIN, id),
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

    registerDerivedTask(IMAGE_SLIDESHOW_ORIGIN, targetId);
    try {
      const applied = applyCanvasInputMutation({
        ...(provision.addNodes.length ? { addNodes: provision.addNodes as any } : {}),
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        ...(mergedPatchesById.size ? { nodePatches: Array.from(mergedPatchesById.values()) as any } : {}),
      });
      if (applied && applied.status !== 'allowed') {
        releaseDerivedTask(IMAGE_SLIDESHOW_ORIGIN, targetId);
        toast.error(t('imageSlideshow.toast.failed'));
        return false;
      }
      onSelectTarget?.(targetId);
    } catch (error) {
      releaseDerivedTask(IMAGE_SLIDESHOW_ORIGIN, targetId);
      throw error;
    }

    await executeAndSettle(workspaceId, targetId, nodeLabel, {
      images: orderedImages.map((img) => ({ nodeId: img.nodeId, imagePath: img.imagePath })),
      ...(selectedAudio ? { audio: { nodeId: selectedAudio.nodeId, audioPath: selectedAudio.audioPath } } : {}),
      durationPerImage: draft.durationPerImage,
      resolution: draft.resolution,
      aspectRatio: draft.aspectRatio,
      transitionType: draft.transitionType,
      ...(selectedAudio ? { audioVolume: draft.audioVolume } : {}),
      frameRate: draft.frameRate,
      title: nodeLabel,
    });
    return true;
  }, [applyCanvasInputMutation, executeAndSettle, getWorkspaceId, onSelectTarget, t]);

  const retrySlideshow = useCallback(async () => {
    if (!nodeId || isDerivedTaskActive(IMAGE_SLIDESHOW_ORIGIN, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('imageSlideshow.noWorkspace'));
      return;
    }
    const store = useCanvasStore.getState();
    const liveSelfData = store.nodes.find((n) => n.id === nodeId)?.data as Record<string, unknown> | undefined;
    const liveIds = Array.isArray(liveSelfData?.sourceImageNodeIds)
      ? (liveSelfData.sourceImageNodeIds as string[])
      : sourceImageNodeIds;
    const ids = liveIds ? [...liveIds] : [];
    const savedPaths = Array.isArray(liveSelfData?.sourceImagePaths)
      ? (liveSelfData.sourceImagePaths as string[])
      : (sourceImagePaths ?? []);
    const liveAudioId =
      typeof liveSelfData?.sourceAudioNodeId === 'string' && liveSelfData.sourceAudioNodeId.trim()
        ? liveSelfData.sourceAudioNodeId.trim()
        : (liveSelfData && 'sourceAudioNodeId' in liveSelfData ? undefined : sourceAudioNodeId);
    const liveAudioPath =
      typeof liveSelfData?.sourceAudioPath === 'string' && liveSelfData.sourceAudioPath.trim()
        ? liveSelfData.sourceAudioPath.trim()
        : (liveSelfData && 'sourceAudioPath' in liveSelfData ? undefined : sourceAudioPath);
    const liveRawDraft = (liveSelfData?.slideshowDraft && typeof liveSelfData.slideshowDraft === 'object')
      ? (liveSelfData.slideshowDraft as Partial<ImageSlideshowDraft>)
      : savedDraft;
    const images: Array<{ nodeId: string; imagePath: string }> = [];
    for (let i = 0; i < Math.max(ids.length, savedPaths.length); i += 1) {
      const srcId = ids[i] ?? '';
      const srcNode = srcId ? store.nodes.find((n) => n.id === srcId) : undefined;
      const srcData = srcNode ? ((srcNode.data ?? {}) as Record<string, unknown>) : undefined;
      const resolved = resolveSlideshowRetrySourcePath({
        liveNodeData: srcData,
        pathKeys: IMAGE_PATH_KEYS,
        savedFallbackPath: savedPaths[i],
      });
      if (!resolved.ok) {
        toast.error(
          t(
            resolved.reason === 'remote_source'
              ? 'imageSlideshow.err.remoteSource'
              : 'imageSlideshow.err.sourceNotReady',
          ),
        );
        return;
      }
      images.push({ nodeId: srcId || `img_${i + 1}`, imagePath: resolved.path });
    }
    if (images.length < IMAGE_SLIDESHOW_MIN_IMAGES) {
      toast.error(t('imageSlideshow.err.tooFewImages'));
      return;
    }
    if (images.length > IMAGE_SLIDESHOW_MAX_IMAGES) {
      toast.error(t('imageSlideshow.err.tooManyImages'));
      return;
    }

    let audio: { nodeId: string; audioPath: string } | undefined;
    if (liveAudioId || liveAudioPath) {
      const audNode = liveAudioId ? store.nodes.find((n) => n.id === liveAudioId) : undefined;
      const audData = audNode ? ((audNode.data ?? {}) as Record<string, unknown>) : undefined;
      const resolved = resolveSlideshowRetrySourcePath({
        liveNodeData: audData,
        pathKeys: AUDIO_PATH_KEYS,
        savedFallbackPath: liveAudioPath,
      });
      if (!resolved.ok) {
        toast.error(
          t(
            resolved.reason === 'remote_source'
              ? 'imageSlideshow.err.remoteSource'
              : 'imageSlideshow.err.sourceNotReady',
          ),
        );
        return;
      }
      audio = { nodeId: liveAudioId || 'bgm', audioPath: resolved.path };
    }

    const validated = validateImageSlideshowDraft(
      images.length,
      normalizeImageSlideshowDraft(liveRawDraft),
      Boolean(audio),
    );
    if (!validated.ok) {
      toast.error(t(mapValidationKey(validated.reason)));
      return;
    }
    const draft = validated.draft;
    const nodeLabel = buildImageSlideshowNodeLabel(images.length, t('imageSlideshow.nodeBaseLabel'));
    const provision = planImageSlideshowProvisioning({
      sourceImageNodeIds: images.map((img) => img.nodeId),
      sourceImagePaths: images.map((img) => img.imagePath),
      ...(audio ? { sourceAudioNodeId: audio.nodeId, sourceAudioPath: audio.audioPath } : {}),
      draft,
      label: nodeLabel,
      runningMessage: t('imageSlideshow.running'),
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(IMAGE_SLIDESHOW_ORIGIN, id),
    });
    if (provision.mode !== 'update') return;

    registerDerivedTask(IMAGE_SLIDESHOW_ORIGIN, nodeId);
    try {
      const applied = applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
      if (applied && applied.status !== 'allowed') {
        releaseDerivedTask(IMAGE_SLIDESHOW_ORIGIN, nodeId);
        toast.error(t('imageSlideshow.toast.failed'));
        return;
      }
    } catch (error) {
      releaseDerivedTask(IMAGE_SLIDESHOW_ORIGIN, nodeId);
      throw error;
    }

    await executeAndSettle(workspaceId, nodeId, nodeLabel, {
      images,
      ...(audio ? { audio } : {}),
      durationPerImage: draft.durationPerImage,
      resolution: draft.resolution,
      aspectRatio: draft.aspectRatio,
      transitionType: draft.transitionType,
      ...(audio ? { audioVolume: draft.audioVolume } : {}),
      frameRate: draft.frameRate,
      title: nodeLabel,
    });
  }, [
    applyCanvasInputMutation,
    executeAndSettle,
    getWorkspaceId,
    nodeId,
    savedDraft,
    sourceAudioNodeId,
    sourceAudioPath,
    sourceImageNodeIds,
    sourceImagePaths,
    t,
  ]);

  return useMemo(() => ({ spawnSlideshowDraft, runSlideshow, retrySlideshow }), [retrySlideshow, runSlideshow, spawnSlideshowDraft]);
}
