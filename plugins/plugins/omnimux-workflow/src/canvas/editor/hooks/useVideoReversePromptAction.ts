/**
 * useVideoReversePromptAction — React hook binding the video reverse-prompt
 * pure runner to the canvas store, runtime workspace ref, and i18n.
 */

import { useCallback, useMemo } from 'react';
import { reversePromptVideo } from '../../bridge/apiClient.ts';
import { getLocale } from '../../i18n';
import type { VideoReversePromptIdentityMode } from '../../../shared/videoTools/reversePromptContract.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  isDerivedTargetStillActive,
  isDerivedTaskActive,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_REVERSE_PROMPT_ORIGIN,
  buildReversePromptNodeLabel,
  planVideoReversePromptDraft,
  planVideoReversePromptProvisioning,
} from '../utils/planVideoReversePromptDownstream.ts';
import {
  executeVideoReversePromptTask,
  firstTrimmedString,
} from '../utils/videoReversePromptRunner.ts';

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
  savedIdentityMode?: VideoReversePromptIdentityMode;
  savedProductOrPropSwap?: string;
  getWorkspaceId: () => string | null;
  getCanvasWorkspaceId?: () => string | null;
  isTargetActive?: (workspaceId: string, nodeId: string) => boolean;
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
    savedIdentityMode,
    savedProductOrPropSwap,
    getWorkspaceId,
    getCanvasWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  // Bind settlement checks to the canvas-level workspace lifetime rather than
  // the source video node mount ref, so deleting the source mid-flight does
  // not strand the derived text node in `running`.
  const isDerivedNodeActive = useCallback(
    (wsId: string, targetId: string) =>
      isDerivedTargetStillActive({
        workspaceId: wsId,
        targetNodeId: targetId,
        currentWorkspaceId: getCanvasWorkspaceId ? getCanvasWorkspaceId() : getWorkspaceId(),
        currentNodes: useCanvasStore.getState().nodes as any,
      }),
    [getCanvasWorkspaceId, getWorkspaceId],
  );

  const runReversePrompt = useCallback(async (options?: {
    identityMode?: VideoReversePromptIdentityMode;
    productOrPropSwap?: string;
  }) => {
    const workspaceId = firstTrimmedString(getCanvasWorkspaceId?.(), getWorkspaceId());
    if (!workspaceId) {
      toast.error(t('reversePromptVideo.noWorkspace'));
      return;
    }
    const videoPath = firstTrimmedString(realPath, relativePath, mediaUrl, previewUrl);
    if (!videoPath) {
      toast.error(t('reversePromptVideo.noVideo'));
      return;
    }

    const identityMode = options?.identityMode;
    const productOrPropSwap = options?.productOrPropSwap?.trim() || undefined;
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
      ...(identityMode ? { identityMode } : {}),
      ...(productOrPropSwap ? { productOrPropSwap } : {}),
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
    });

    await executeVideoReversePromptTask({
      workspaceId,
      sourceNodeId: nodeId,
      videoPath,
      title: label,
      nodeLabel,
      locale,
      ...(identityMode ? { identityMode } : {}),
      ...(productOrPropSwap ? { productOrPropSwap } : {}),
      provision,
      fallbackError: t('reversePromptVideo.toast.failed'),
      applyCanvasInputMutation: applyCanvasInputMutation as any,
      onSelectTarget,
      isTargetActive: isDerivedNodeActive,
      subscribeNodes: (listener) => useCanvasStore.subscribe(listener),
      requestReversePrompt: (wsId, payload, opts) => reversePromptVideo(wsId, payload, opts),
      onError: (msg) => toast.error(msg),
      undoStep: true,
    });
  }, [
    applyCanvasInputMutation,
    getCanvasWorkspaceId,
    getWorkspaceId,
    isDerivedNodeActive,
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
    const workspaceId = firstTrimmedString(getCanvasWorkspaceId?.(), getWorkspaceId());
    if (!workspaceId) {
      toast.error(t('reversePromptVideo.noWorkspace'));
      return;
    }
    const store = useCanvasStore.getState();
    const resolvedSourceId =
      sourceVideoNodeId || store.edges.find((e) => e.target === nodeId)?.source || '';
    const sourceNode = resolvedSourceId ? store.nodes.find((n) => n.id === resolvedSourceId) : undefined;
    const sourceData = sourceNode?.data as Record<string, unknown> | undefined;
    const resolvedVideoPath = firstTrimmedString(
      sourceData?.realPath,
      sourceData?.relativePath,
      sourceData?.mediaUrl,
      sourceData?.previewUrl,
      sourceVideoPath,
    );
    if (!resolvedVideoPath) {
      toast.error(t('reversePromptVideo.noVideo'));
      return;
    }

    const identityMode = savedIdentityMode;
    const productOrPropSwap = savedProductOrPropSwap?.trim() || undefined;
    const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
    const nodeLabel = label || t('reversePromptVideo.nodeLabel');
    const sourceWidth = Number(sourceData?.nodeWidth) || nodeWidth;
    const provision = planVideoReversePromptProvisioning({
      videoNodeId: resolvedSourceId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: sourceWidth,
      label: nodeLabel,
      runningMessage: t('reversePromptVideo.running'),
      sourceVideoPath: resolvedVideoPath,
      ...(identityMode ? { identityMode } : {}),
      ...(productOrPropSwap ? { productOrPropSwap } : {}),
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_REVERSE_PROMPT_ORIGIN, id),
    });

    await executeVideoReversePromptTask({
      workspaceId,
      sourceNodeId: resolvedSourceId || nodeId,
      videoPath: resolvedVideoPath,
      title: typeof sourceData?.label === 'string' ? sourceData.label : label,
      nodeLabel,
      locale,
      ...(identityMode ? { identityMode } : {}),
      ...(productOrPropSwap ? { productOrPropSwap } : {}),
      provision,
      fallbackError: t('reversePromptVideo.toast.failed'),
      applyCanvasInputMutation: applyCanvasInputMutation as any,
      isTargetActive: isDerivedNodeActive,
      subscribeNodes: (listener) => useCanvasStore.subscribe(listener),
      requestReversePrompt: (wsId, payload, opts) => reversePromptVideo(wsId, payload, opts),
      onError: (msg) => toast.error(msg),
    });
  }, [
    applyCanvasInputMutation,
    getCanvasWorkspaceId,
    getWorkspaceId,
    isDerivedNodeActive,
    label,
    nodeId,
    nodeWidth,
    savedIdentityMode,
    savedProductOrPropSwap,
    sourceVideoNodeId,
    sourceVideoPath,
    t,
  ]);

  const spawnReversePromptDraft = useCallback((): boolean => {
    const workspaceId = firstTrimmedString(getCanvasWorkspaceId?.(), getWorkspaceId());
    if (!workspaceId) {
      toast.error(t('reversePromptVideo.noWorkspace'));
      return false;
    }
    const videoPath = firstTrimmedString(realPath, relativePath, mediaUrl, previewUrl);
    if (!videoPath) {
      toast.error(t('reversePromptVideo.noVideo'));
      return false;
    }
    const nodeLabel = buildReversePromptNodeLabel(label, t('reversePromptVideo.nodeLabel'));
    const store = useCanvasStore.getState();
    const videoNode = store.nodes.find((n) => n.id === nodeId);
    const plan = planVideoReversePromptDraft({
      videoNodeId: nodeId,
      videoPosition: videoNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      parentGroupId: videoNode?.parentId,
      label: nodeLabel,
      sourceVideoPath: videoPath,
      currentNodes: store.nodes as any,
    });
    const nodesWithWs = plan.addNodes.map((n) => ({
      ...n,
      data: { ...n.data, __workspaceId: workspaceId },
    }));
    const applied = applyCanvasInputMutation(
      {
        addNodes: nodesWithWs as any,
        addEdges: plan.addEdges as any,
        nodePatches: plan.nodePatches as any,
      },
      { undoStep: true },
    );
    if (applied.status !== 'allowed') {
      toast.error(t('reversePromptVideo.toast.failed'));
      return false;
    }
    onSelectTarget(plan.targetNodeId);
    return true;
  }, [
    applyCanvasInputMutation,
    getCanvasWorkspaceId,
    getWorkspaceId,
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

  return useMemo(
    () => ({ runReversePrompt, retryReversePrompt, spawnReversePromptDraft }),
    [retryReversePrompt, runReversePrompt, spawnReversePromptDraft],
  );
}
