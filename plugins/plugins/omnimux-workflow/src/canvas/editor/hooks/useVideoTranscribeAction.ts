/**
 * useVideoTranscribeAction — React hook binding the video transcribe runner
 * to the canvas store, canvas-level workspace lifetime, and i18n.
 */

import { useCallback, useMemo } from 'react';
import { transcribeVideo } from '../../bridge/apiClient.ts';
import {
  buildVideoTranscribeNodeLabel,
  normalizeVideoTranscribeFormat,
  type VideoTranscribeFormat,
} from '../../../shared/videoTools/videoTranscribeContract.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import {
  isDerivedTargetStillActive,
  isDerivedTaskActive,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_TRANSCRIBE_ORIGIN,
  planVideoTranscribeProvisioning,
} from '../utils/planVideoTranscribeDownstream.ts';
import {
  executeVideoTranscribeTask,
  firstTrimmedString,
} from '../utils/videoTranscribeRunner.ts';

export interface UseVideoTranscribeActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  sourceVideoNodeId?: string;
  sourceVideoPath?: string;
  transcribeFormat?: unknown;
  getWorkspaceId: () => string | null;
  getCanvasWorkspaceId?: () => string | null;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  t: (key: string) => string;
}

export function useVideoTranscribeAction(input: UseVideoTranscribeActionInput) {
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
    transcribeFormat,
    getWorkspaceId,
    getCanvasWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  // Bind settlement checks to canvas-level workspace lifetime so deleting the
  // source video mid-flight still settles the derived transcript card cleanly.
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

  const runTranscribe = useCallback(
    async (format: VideoTranscribeFormat) => {
      const workspaceId = firstTrimmedString(getCanvasWorkspaceId?.(), getWorkspaceId());
      if (!workspaceId) {
        toast.error(t('videoTranscribe.noWorkspace'));
        return;
      }
      const videoPath = firstTrimmedString(realPath, relativePath, mediaUrl, previewUrl);
      if (!videoPath) {
        toast.error(t('videoTranscribe.noVideo'));
        return;
      }

      const nodeLabel = buildVideoTranscribeNodeLabel(
        label,
        format,
        t('videoTranscribe.srtLabel'),
        t('videoTranscribe.textLabel'),
      );
      const runningMessage = format === 'text' ? t('videoTranscribe.runningText') : t('videoTranscribe.runningSrt');
      const store = useCanvasStore.getState();
      const videoNode = store.nodes.find((n) => n.id === nodeId);
      const provision = planVideoTranscribeProvisioning({
        videoNodeId: nodeId,
        videoPosition: videoNode?.position ?? { x: 0, y: 0 },
        videoNodeWidth: nodeWidth,
        parentGroupId: videoNode?.parentId,
        format,
        label: nodeLabel,
        runningMessage,
        sourceVideoPath: videoPath,
        currentNodes: store.nodes as any,
        currentEdges: store.edges as any,
      });

      await executeVideoTranscribeTask({
        workspaceId,
        sourceNodeId: nodeId,
        videoPath,
        format,
        title: label,
        nodeLabel,
        provision,
        t,
        fallbackError: t('videoTranscribe.toast.failed'),
        applyCanvasInputMutation: applyCanvasInputMutation as any,
        onSelectTarget,
        isTargetActive: isDerivedNodeActive,
        subscribeNodes: (listener) => useCanvasStore.subscribe(listener),
        requestTranscribe: (wsId, payload, opts) => transcribeVideo(wsId, payload, opts),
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

  const retryTranscribe = useCallback(async () => {
    if (isDerivedTaskActive(VIDEO_TRANSCRIBE_ORIGIN, nodeId)) return;
    const workspaceId = firstTrimmedString(getCanvasWorkspaceId?.(), getWorkspaceId());
    if (!workspaceId) {
      toast.error(t('videoTranscribe.noWorkspace'));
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
      toast.error(t('videoTranscribe.noVideo'));
      return;
    }

    const format = normalizeVideoTranscribeFormat(transcribeFormat);
    const nodeLabel =
      label || (format === 'text' ? t('videoTranscribe.textLabel') : t('videoTranscribe.srtLabel'));
    const runningMessage = format === 'text' ? t('videoTranscribe.runningText') : t('videoTranscribe.runningSrt');
    const sourceWidth = Number(sourceData?.nodeWidth) || nodeWidth;
    const provision = planVideoTranscribeProvisioning({
      videoNodeId: resolvedSourceId,
      videoPosition: sourceNode?.position ?? { x: 0, y: 0 },
      videoNodeWidth: sourceWidth,
      format,
      label: nodeLabel,
      runningMessage,
      sourceVideoPath: resolvedVideoPath,
      existingNodeId: nodeId,
      currentNodes: store.nodes as any,
      currentEdges: store.edges as any,
      isNodeActive: (id) => isDerivedTaskActive(VIDEO_TRANSCRIBE_ORIGIN, id),
    });

    await executeVideoTranscribeTask({
      workspaceId,
      sourceNodeId: resolvedSourceId || nodeId,
      videoPath: resolvedVideoPath,
      format,
      title: typeof sourceData?.label === 'string' ? sourceData.label : label,
      nodeLabel,
      provision,
      t,
      fallbackError: t('videoTranscribe.toast.failed'),
      applyCanvasInputMutation: applyCanvasInputMutation as any,
      isTargetActive: isDerivedNodeActive,
      subscribeNodes: (listener) => useCanvasStore.subscribe(listener),
      requestTranscribe: (wsId, payload, opts) => transcribeVideo(wsId, payload, opts),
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
    sourceVideoNodeId,
    sourceVideoPath,
    t,
    transcribeFormat,
  ]);

  return useMemo(() => ({ runTranscribe, retryTranscribe }), [runTranscribe, retryTranscribe]);
}
