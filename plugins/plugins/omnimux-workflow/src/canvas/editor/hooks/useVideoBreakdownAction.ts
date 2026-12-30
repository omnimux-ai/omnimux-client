/**
 * useVideoBreakdownAction — React hook wiring the frame-by-frame breakdown
 * modal trigger and retry flow to the canvas store and table cache.
 */

import { useCallback, useMemo } from 'react';
import { breakdownVideo } from '../../bridge/apiClient.ts';
import { getLocale } from '../../i18n';
import { useCanvasStore } from '../../store/canvasStore';
import { tableDocumentCache } from '../../store/tableDocumentCache';
import { toast } from '../../ui';
import { VIDEO_BREAKDOWN_DIMENSIONS, normalizeBreakdownDimensions, type VideoBreakdownDimension } from '../../../shared/videoTools/breakdownContract.ts';
import {
  isDerivedTargetStillActive,
  isDerivedTaskActive,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_FRAME_BREAKDOWN_ORIGIN,
  buildBreakdownNodeLabel,
  planVideoBreakdownDraft,
  planVideoBreakdownProvisioning,
} from '../utils/planVideoBreakdownDownstream.ts';
import {
  executeVideoBreakdownTask,
  resolveBreakdownRetryContext,
} from '../utils/videoBreakdownRunner.ts';

function firstTrimmed(...candidates: unknown[]): string {
  for (const item of candidates) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

export interface UseVideoBreakdownActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  getWorkspaceId: () => string | null;
  getCanvasWorkspaceId?: () => string | null;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  t: (key: string) => string;
}

export { resolveBreakdownRetryContext };

export function retryVideoBreakdownTableNode(
  nodeId: string,
  t: (key: string) => string,
  fallbackWorkspaceId?: string | null,
  getCanvasWorkspaceId?: () => string | null,
): void {
  if (isDerivedTaskActive(VIDEO_FRAME_BREAKDOWN_ORIGIN, nodeId)) return;
  const store = useCanvasStore.getState();
  const node = store.nodes.find((n: any) => n.id === nodeId);
  if (!node) return;
  const data = (node.data ?? {}) as Record<string, unknown>;
  const ctx = resolveBreakdownRetryContext({
    nodeId,
    nodeData: data,
    edges: store.edges as any,
    fallbackWorkspaceId,
    getCanvasWorkspaceId,
  });
  if (!ctx) {
    toast.error(t('breakdownVideo.noWorkspace'));
    return;
  }
  const { workspaceId, sourceVideoNodeId } = ctx;
  const sourceNode = sourceVideoNodeId ? store.nodes.find((n: any) => n.id === sourceVideoNodeId) : undefined;
  const sourceData = sourceNode?.data as Record<string, unknown> | undefined;
  const videoPath = firstTrimmed(
    sourceData?.realPath,
    sourceData?.relativePath,
    sourceData?.mediaUrl,
    sourceData?.previewUrl,
    data.sourceVideoPath,
  );
  if (!videoPath) {
    toast.error(t('breakdownVideo.noVideo'));
    return;
  }

  const dims = normalizeBreakdownDimensions(data.breakdownDimensions);
  const dimensions: VideoBreakdownDimension[] = dims.length > 0 ? dims : ['shots', 'motion', 'music'];
  const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
  const nodeLabel = firstTrimmed(data.label, data.title) || t('breakdownVideo.nodeLabel');
  const sourceWidth = Number(sourceData?.nodeWidth) || 350;

  const provision = planVideoBreakdownProvisioning({
    videoNodeId: sourceVideoNodeId,
    videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
    videoNodeWidth: sourceWidth,
    label: nodeLabel,
    runningMessage: t('breakdownVideo.running'),
    sourceVideoPath: videoPath,
    dimensions,
    existingNodeId: nodeId,
    currentNodes: store.nodes as any,
    currentEdges: store.edges as any,
    isNodeActive: (id) => isDerivedTaskActive(VIDEO_FRAME_BREAKDOWN_ORIGIN, id),
  });

  void executeVideoBreakdownTask({
    workspaceId,
    sourceNodeId: sourceVideoNodeId || nodeId,
    videoPath,
    dimensions,
    title: firstTrimmed(sourceData?.label, nodeLabel),
    nodeLabel,
    locale,
    provision,
    fallbackError: t('breakdownVideo.toast.failed'),
    applyCanvasInputMutation: store.applyCanvasInputMutation as any,
    onRefreshTable: (wsId, tableId) => {
      void tableDocumentCache.ensure(wsId, tableId, { forceReload: true }).catch((err: unknown) => {
        console.warn('[VideoBreakdown] failed to reload tableDocumentCache:', err);
      });
    },
    isTargetActive: (wsId, targetId) =>
      isDerivedTargetStillActive({
        workspaceId: wsId,
        targetNodeId: targetId,
        currentWorkspaceId: getCanvasWorkspaceId ? getCanvasWorkspaceId() : fallbackWorkspaceId,
        currentNodes: useCanvasStore.getState().nodes as any,
      }),
    subscribeNodes: (listener) => useCanvasStore.subscribe(listener),
    requestBreakdown: (wsId, payload, opts) => breakdownVideo(wsId, payload, opts),
    onError: (msg) => toast.error(msg),
  });
}

export function useVideoBreakdownAction(input: UseVideoBreakdownActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    getWorkspaceId,
    getCanvasWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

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

  const runBreakdown = useCallback(
    async (dimensions: readonly VideoBreakdownDimension[]) => {
      const normalized = normalizeBreakdownDimensions(dimensions);
      if (normalized.length === 0) {
        toast.error(t('breakdownVideo.minDimension'));
        return;
      }
      const workspaceId = firstTrimmed(getCanvasWorkspaceId?.(), getWorkspaceId());
      if (!workspaceId) {
        toast.error(t('breakdownVideo.noWorkspace'));
        return;
      }
      const videoPath = firstTrimmed(realPath, relativePath, mediaUrl, previewUrl);
      if (!videoPath) {
        toast.error(t('breakdownVideo.noVideo'));
        return;
      }

      const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
      const nodeLabel = buildBreakdownNodeLabel(label, t('breakdownVideo.nodeLabel'));
      const store = useCanvasStore.getState();
      const videoNode = store.nodes.find((n) => n.id === nodeId);
      const provision = planVideoBreakdownProvisioning({
        videoNodeId: nodeId,
        videoPosition: videoNode?.position ?? { x: 0, y: 0 },
        videoNodeWidth: nodeWidth,
        parentGroupId: videoNode?.parentId,
        label: nodeLabel,
        runningMessage: t('breakdownVideo.running'),
        sourceVideoPath: videoPath,
        dimensions: normalized,
        currentNodes: store.nodes as any,
        currentEdges: store.edges as any,
      });

      await executeVideoBreakdownTask({
        workspaceId,
        sourceNodeId: nodeId,
        videoPath,
        dimensions: normalized,
        title: label,
        nodeLabel,
        locale,
        provision,
        fallbackError: t('breakdownVideo.toast.failed'),
        applyCanvasInputMutation: applyCanvasInputMutation as any,
        onSelectTarget,
        onRefreshTable: (wsId, tableId) => {
          void tableDocumentCache.ensure(wsId, tableId, { forceReload: true }).catch((err: unknown) => {
            console.warn('[VideoBreakdown] failed to reload tableDocumentCache:', err);
          });
        },
        isTargetActive: isDerivedNodeActive,
        subscribeNodes: (listener) => useCanvasStore.subscribe(listener),
        requestBreakdown: (wsId, payload, opts) => breakdownVideo(wsId, payload, opts),
        onError: (msg) => toast.error(msg),
        undoStep: true,
      });
    },
    [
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
    ],
  );

  const spawnBreakdownDraft = useCallback((): boolean => {
    const workspaceId = firstTrimmed(getCanvasWorkspaceId?.(), getWorkspaceId());
    if (!workspaceId) {
      toast.error(t('breakdownVideo.noWorkspace'));
      return false;
    }
    const videoPath = firstTrimmed(realPath, relativePath, mediaUrl, previewUrl);
    if (!videoPath) {
      toast.error(t('breakdownVideo.noVideo'));
      return false;
    }
    const nodeLabel = buildBreakdownNodeLabel(label, t('breakdownVideo.nodeLabel'));
    const store = useCanvasStore.getState();
    const videoNode = store.nodes.find((n) => n.id === nodeId);
    const plan = planVideoBreakdownDraft({
      videoNodeId: nodeId,
      videoPosition: videoNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: nodeWidth,
      parentGroupId: videoNode?.parentId,
      label: nodeLabel,
      sourceVideoPath: videoPath,
      dimensions: [...VIDEO_BREAKDOWN_DIMENSIONS],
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
      toast.error(t('breakdownVideo.toast.failed'));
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

  return useMemo(() => ({ runBreakdown, spawnBreakdownDraft }), [runBreakdown, spawnBreakdownDraft]);
}
