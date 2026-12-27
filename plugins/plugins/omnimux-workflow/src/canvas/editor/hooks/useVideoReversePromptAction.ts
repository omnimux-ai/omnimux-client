/**
 * useVideoReversePromptAction — runs video reverse-prompt via Host route
 * backed by Hub `headlessSkill`, managing text node provisioning, settlement,
 * self-heal guards, and in-place retry.
 */

import { useCallback, useMemo } from 'react';
import { reversePromptVideo } from '../../bridge/apiClient.ts';
import { getLocale } from '../../i18n';
import { formatVideoReversePromptNodeText } from '../../../shared/videoTools/reversePromptContract.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_REVERSE_PROMPT_ORIGIN,
  buildReversePromptNodeLabel,
  planVideoReversePromptProvisioning,
  planVideoReversePromptSettlement,
} from '../utils/planVideoReversePromptDownstream.ts';

export interface UseVideoReversePromptActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  sourceVideoNodeId?: string;
  sourceVideoPath?: string;
  getWorkspaceId: () => string | null;
  isTargetActive: (workspaceId: string, nodeId: string) => boolean;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  t: (key: string) => string;
}

export function useVideoReversePromptAction(input: UseVideoReversePromptActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    sourceVideoNodeId,
    sourceVideoPath,
    getWorkspaceId,
    isTargetActive,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  const runReversePrompt = useCallback(async () => {
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('reversePromptVideo.noWorkspace'));
      return;
    }
    const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
    if (!videoPath) {
      toast.error(t('reversePromptVideo.noVideo'));
      return;
    }

    const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
    const nodeLabel = buildReversePromptNodeLabel(label, t('reversePromptVideo.nodeLabel'));
    const store = useCanvasStore.getState();
    const videoNode = store.nodes.find((n) => n.id === nodeId);
    const provision = planVideoReversePromptProvisioning({
      videoNodeId: nodeId,
      videoPosition: videoNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      parentGroupId: videoNode?.parentId,
      label: nodeLabel,
      runningMessage: t('reversePromptVideo.running'),
      sourceVideoPath: videoPath,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
    });

    const targetNodeId = provision.targetNodeId;
    registerDerivedTask(VIDEO_REVERSE_PROMPT_ORIGIN, targetNodeId);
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
        toast.error(t('reversePromptVideo.toast.failed'));
        return;
      }
      onSelectTarget(targetNodeId);

      const res = await reversePromptVideo(workspaceId, {
        nodeId,
        videoPath,
        title: label,
        locale,
      });
      if (!isTargetActive(workspaceId, targetNodeId)) return;

      const data = res.body?.data;
      if (!res.ok || !data?.prompt?.trim()) {
        const message = res.body?.message || res.body?.error || t('reversePromptVideo.toast.failed');
        const settlement = planVideoReversePromptSettlement({ targetNodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const content = formatVideoReversePromptNodeText(
        {
          prompt: data.prompt,
          subject: data.subject,
          cameraMotion: data.cameraMotion,
          lighting: data.lighting,
          styleTags: data.styleTags,
          negativeHints: data.negativeHints,
        },
        locale,
      );
      const settlement = planVideoReversePromptSettlement({
        targetNodeId,
        label: nodeLabel,
        content,
        model: data.model,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, targetNodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('reversePromptVideo.toast.failed');
      const settlement = planVideoReversePromptSettlement({ targetNodeId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_REVERSE_PROMPT_ORIGIN, targetNodeId);
    }
  }, [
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
    t,
  ]);

  const retryReversePrompt = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_REVERSE_PROMPT_ORIGIN, nodeId)) return;
    const workspaceId = getWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('reversePromptVideo.noWorkspace'));
      return;
    }
    const store = useCanvasStore.getState();
    const resolvedSourceId =
      sourceVideoNodeId || store.edges.find((e) => e.target === nodeId)?.source || '';
    const sourceNode = resolvedSourceId ? store.nodes.find((n) => n.id === resolvedSourceId) : undefined;
    const sourceData = sourceNode?.data as Record<string, unknown> | undefined;
    const resolvedVideoPath =
      (typeof sourceData?.realPath === 'string' ? sourceData.realPath : '')
      || (typeof sourceData?.relativePath === 'string' ? sourceData.relativePath : '')
      || (typeof sourceData?.mediaUrl === 'string' ? sourceData.mediaUrl : '')
      || (typeof sourceData?.previewUrl === 'string' ? sourceData.previewUrl : '')
      || sourceVideoPath
      || '';
    if (!resolvedVideoPath) {
      toast.error(t('reversePromptVideo.noVideo'));
      return;
    }

    const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
    const nodeLabel = label || t('reversePromptVideo.nodeLabel');
    const provision = planVideoReversePromptProvisioning({
      videoNodeId: resolvedSourceId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      label: nodeLabel,
      runningMessage: t('reversePromptVideo.running'),
      sourceVideoPath: resolvedVideoPath,
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_REVERSE_PROMPT_ORIGIN, id),
    });
    if (provision.mode === 'noop') return;

    registerDerivedTask(VIDEO_REVERSE_PROMPT_ORIGIN, nodeId);
    try {
      const applied = applyCanvasInputMutation({
        ...(provision.addEdges.length ? { addEdges: provision.addEdges as any } : {}),
        nodePatches: provision.nodePatches as any,
      });
      if (applied.status !== 'allowed') {
        toast.error(t('reversePromptVideo.toast.failed'));
        return;
      }

      const res = await reversePromptVideo(workspaceId, {
        nodeId: resolvedSourceId || nodeId,
        videoPath: resolvedVideoPath,
        title: typeof sourceData?.label === 'string' ? sourceData.label : label,
        locale,
      });
      if (!isTargetActive(workspaceId, nodeId)) return;

      const data = res.body?.data;
      if (!res.ok || !data?.prompt?.trim()) {
        const message = res.body?.message || res.body?.error || t('reversePromptVideo.toast.failed');
        const settlement = planVideoReversePromptSettlement({ targetNodeId: nodeId, error: message });
        applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        toast.error(message);
        return;
      }

      const content = formatVideoReversePromptNodeText(
        {
          prompt: data.prompt,
          subject: data.subject,
          cameraMotion: data.cameraMotion,
          lighting: data.lighting,
          styleTags: data.styleTags,
          negativeHints: data.negativeHints,
        },
        locale,
      );
      const settlement = planVideoReversePromptSettlement({
        targetNodeId: nodeId,
        label: nodeLabel,
        content,
        model: data.model,
      });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
    } catch (error) {
      if (!isTargetActive(workspaceId, nodeId)) return;
      const message = error instanceof Error && error.message ? error.message : t('reversePromptVideo.toast.failed');
      const settlement = planVideoReversePromptSettlement({ targetNodeId: nodeId, error: message });
      applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
      toast.error(message);
    } finally {
      releaseDerivedTask(VIDEO_REVERSE_PROMPT_ORIGIN, nodeId);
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
  ]);

  return useMemo(() => ({ runReversePrompt, retryReversePrompt }), [retryReversePrompt, runReversePrompt]);
}
