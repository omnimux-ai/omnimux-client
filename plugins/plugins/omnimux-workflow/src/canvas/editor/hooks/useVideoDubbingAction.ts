/**
 * useVideoDubbingAction — orchestrates live voice catalog discovery, step-1
 * prepare (extract/separate + ASR + translate), bounded-concurrency multi-lang
 * render, and single-node in-place retry for `多语种翻配`.
 */

import { useCallback, useMemo } from 'react';
import { prepareVideoDubbing, renderVideoDubbing } from '../../bridge/apiClient.ts';
import type { CapabilityCatalog } from '../../../shared/api.ts';
import {
  buildDubbingNodeLabel,
  getDubbingLanguageLabel,
  resolveDefaultDubVoiceSelection,
  type DubVoiceMode,
} from '../../../shared/videoTools/videoDubbingContract.ts';
import type { VideoDubPrepareResult } from '../../../workflow/videoDubbing/schema.ts';
import { getLocale } from '../../i18n';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_DUBBING_ORIGIN,
  planVideoDubbingProvisioning,
  planVideoDubbingSettlement,
  type DubbingSavedParams,
} from '../utils/planVideoDubbingDownstream.ts';

const MAX_PARALLEL_RENDERS = 2;

export interface StartDubbingRenderPayload {
  targetLangs: string[];
  translations: Record<string, string>;
  voiceMode: DubVoiceMode;
  modelId: string;
  voice?: string;
  requiresReferenceAudio: boolean;
  routingGroupId?: string;
  preserveBgm: boolean;
  bgmVolume: number;
  stemToken?: string;
  speechStartSeconds: number;
}

export interface UseVideoDubbingActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  sourceDurationSeconds?: number;
  savedParams?: Partial<DubbingSavedParams>;
  sourceVideoNodeId?: string;
  sourceVideoPath?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  catalog: CapabilityCatalog | null | undefined;
  getWorkspaceId: () => string | null;
  isTargetActive: (workspaceId: string, nodeId: string) => boolean;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  t: (key: string) => string;
}

export function useVideoDubbingAction(input: UseVideoDubbingActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    sourceDurationSeconds,
    savedParams,
    sourceVideoNodeId,
    sourceVideoPath,
    aspectWidth,
    aspectHeight,
    catalog,
    getWorkspaceId,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  const voiceSelection = useMemo(() => resolveDefaultDubVoiceSelection(catalog), [catalog]);

  const prepareDubbing = useCallback(async (params: {
    targetLangs: string[];
    preserveBgm: boolean;
  }): Promise<{ ok: true; data: VideoDubPrepareResult } | { ok: false; error: string }> => {
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) return { ok: false, error: t('videoDub.noWorkspace') };
    const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
    if (!videoPath) return { ok: false, error: t('videoDub.noVideo') };

    const res = await prepareVideoDubbing(workspaceId, {
      nodeId,
      videoPath,
      targetLangs: params.targetLangs,
      preserveBgm: params.preserveBgm,
    });
    if (!res.ok || !res.body?.data) {
      return { ok: false, error: res.body?.message || res.body?.error || t('videoDub.toast.prepareFailed') };
    }
    return { ok: true, data: res.body.data };
  }, [getWorkspaceId, mediaUrl, nodeId, previewUrl, realPath, relativePath, t]);

  const executeRenderForNode = useCallback(async (
    workspaceId: string,
    targetId: string,
    videoPath: string,
    sourceId: string,
    nodeLabel: string,
    params: DubbingSavedParams,
  ) => {
    try {
      const res = await renderVideoDubbing(workspaceId, {
        nodeId: sourceId,
        videoPath,
        targetLang: params.targetLang,
        translatedText: params.translatedText,
        voiceMode: params.voiceMode,
        modelId: params.modelId,
        ...(params.voice ? { voice: params.voice } : {}),
        requiresReferenceAudio: params.requiresReferenceAudio,
        ...(params.routingGroupId ? { routingGroupId: params.routingGroupId } : {}),
        preserveBgm: params.preserveBgm,
        bgmVolume: params.bgmVolume,
        ...(params.stemToken ? { stemToken: params.stemToken } : {}),
        speechStartSeconds: params.speechStartSeconds,
        fitDuration: params.fitDuration,
        sourceLabel: label,
      });

      const store = useCanvasStore.getState();
      if (!isTargetActive(workspaceId, targetId) || !store.nodes.some((n) => n.id === targetId)) {
        return;
      }

      if (!res.ok || !res.body?.data) {
        const msg = res.body?.message || res.body?.error || t('videoDub.toast.renderFailed');
        const settlement = planVideoDubbingSettlement({ targetNodeId: targetId, error: msg });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(msg);
        return;
      }

      const settlement = planVideoDubbingSettlement({
        targetNodeId: targetId,
        label: nodeLabel,
        dubbingResult: res.body.data,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : t('videoDub.toast.renderFailed');
      if (isTargetActive(workspaceId, targetId)) {
        const settlement = planVideoDubbingSettlement({ targetNodeId: targetId, error: msg });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(msg);
      }
    } finally {
      releaseDerivedTask(VIDEO_DUBBING_ORIGIN, targetId);
    }
  }, [applyCanvasInputMutation, isTargetActive, label, t]);

  const startDubbingRender = useCallback(async (payload: StartDubbingRenderPayload): Promise<boolean> => {
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoDub.noWorkspace'));
      return false;
    }
    const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
    if (!videoPath) {
      toast.error(t('videoDub.noVideo'));
      return false;
    }
    if (!payload.modelId) {
      toast.error(t('videoDub.toast.noVoiceModel'));
      return false;
    }
    for (const lang of payload.targetLangs) {
      if (!payload.translations[lang]?.trim()) {
        toast.error(t('videoDub.toast.emptyScript'));
        return false;
      }
    }

    const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
    const jobs: Array<{ targetId: string; nodeLabel: string; params: DubbingSavedParams }> = [];
    const store0 = useCanvasStore.getState();
    const sourceNode = store0.nodes.find((n) => n.id === nodeId);

    for (const lang of payload.targetLangs) {
      const store = useCanvasStore.getState();
      const langLabel = getDubbingLanguageLabel(lang, locale);
      const nodeLabel = buildDubbingNodeLabel(label, langLabel, t('videoDub.nodeSuffix'));
      const params: DubbingSavedParams = {
        targetLang: lang,
        translatedText: payload.translations[lang]!.trim(),
        voiceMode: payload.voiceMode,
        modelId: payload.modelId,
        ...(payload.voice ? { voice: payload.voice } : {}),
        requiresReferenceAudio: payload.requiresReferenceAudio,
        ...(payload.routingGroupId ? { routingGroupId: payload.routingGroupId } : {}),
        preserveBgm: payload.preserveBgm,
        bgmVolume: payload.bgmVolume,
        ...(payload.stemToken ? { stemToken: payload.stemToken } : {}),
        speechStartSeconds: payload.speechStartSeconds,
        fitDuration: true,
      };
      const provision = planVideoDubbingProvisioning({
        videoNodeId: nodeId,
        videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
        videoNodeWidth: nodeWidth,
        parentGroupId: sourceNode?.parentId,
        label: nodeLabel,
        runningMessage: t('videoDub.running'),
        sourceVideoPath: videoPath,
        sourceDurationSeconds,
        aspectWidth,
        aspectHeight,
        params,
        currentNodes: store.nodes as any,
        currentEdges: store.edges as any,
        isNodeActive: (id) => isDerivedTaskActive(VIDEO_DUBBING_ORIGIN, id),
      });
      if (provision.mode === 'noop') continue;
      registerDerivedTask(VIDEO_DUBBING_ORIGIN, provision.targetNodeId);
      applyCanvasInputMutation({
        ...(provision.addNodes.length ? { addNodes: provision.addNodes as any } : {}),
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches as any } : {}),
      });
      jobs.push({ targetId: provision.targetNodeId, nodeLabel, params });
    }

    if (jobs.length === 0) return false;
    onSelectTarget(jobs[0]!.targetId);

    // Bounded concurrency so parallel TTS/clone calls stay gentle on hub/gateway limits.
    let cursor = 0;
    const worker = async () => {
      while (cursor < jobs.length) {
        const job = jobs[cursor]!;
        cursor += 1;
        await executeRenderForNode(workspaceId, job.targetId, videoPath, nodeId, job.nodeLabel, job.params);
      }
    };
    const workerCount = Math.min(MAX_PARALLEL_RENDERS, jobs.length);
    void Promise.all(Array.from({ length: workerCount }, () => worker()));
    return true;
  }, [
    applyCanvasInputMutation,
    aspectHeight,
    aspectWidth,
    executeRenderForNode,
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

  const retryDubbing = useCallback(async () => {
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoDub.noWorkspace'));
      return;
    }
    const videoPath = sourceVideoPath || realPath || relativePath || '';
    if (!videoPath || !savedParams?.targetLang || !savedParams?.translatedText || !savedParams?.modelId || !savedParams?.voiceMode) {
      toast.error(t('videoDub.toast.renderFailed'));
      return;
    }
    if (isDerivedTaskActive(VIDEO_DUBBING_ORIGIN, nodeId)) return;
    const store = useCanvasStore.getState();
    const params: DubbingSavedParams = {
      targetLang: savedParams.targetLang,
      translatedText: savedParams.translatedText,
      voiceMode: savedParams.voiceMode,
      modelId: savedParams.modelId,
      ...(savedParams.voice ? { voice: savedParams.voice } : {}),
      requiresReferenceAudio: Boolean(savedParams.requiresReferenceAudio ?? savedParams.voiceMode === 'clone'),
      ...(savedParams.routingGroupId ? { routingGroupId: savedParams.routingGroupId } : {}),
      preserveBgm: savedParams.preserveBgm !== false,
      bgmVolume: typeof savedParams.bgmVolume === 'number' ? savedParams.bgmVolume : 0.35,
      ...(savedParams.stemToken ? { stemToken: savedParams.stemToken } : {}),
      speechStartSeconds: typeof savedParams.speechStartSeconds === 'number' ? savedParams.speechStartSeconds : 0,
      fitDuration: savedParams.fitDuration !== false,
    };
    const provision = planVideoDubbingProvisioning({
      videoNodeId: sourceVideoNodeId || nodeId,
      videoPosition: { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      label,
      runningMessage: t('videoDub.running'),
      sourceVideoPath: videoPath,
      existingNodeId: nodeId,
      params,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_DUBBING_ORIGIN, id),
    });
    if (provision.mode !== 'update') return;
    registerDerivedTask(VIDEO_DUBBING_ORIGIN, nodeId);
    applyCanvasInputMutation({
      ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
      ...(provision.nodePatches.length ? { nodePatches: provision.nodePatches as any } : {}),
    });
    await executeRenderForNode(workspaceId, nodeId, videoPath, sourceVideoNodeId || nodeId, label || '', params);
  }, [
    applyCanvasInputMutation,
    executeRenderForNode,
    getWorkspaceId,
    label,
    nodeId,
    nodeWidth,
    realPath,
    relativePath,
    savedParams,
    sourceVideoNodeId,
    sourceVideoPath,
    t,
  ]);

  return {
    voiceSelection,
    prepareDubbing,
    startDubbingRender,
    retryDubbing,
  };
}
