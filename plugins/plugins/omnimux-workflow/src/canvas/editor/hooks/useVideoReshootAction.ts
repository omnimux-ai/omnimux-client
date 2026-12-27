/**
 * useVideoReshootAction — thin React wrapper around `executeVideoReshootTask`.
 *
 * Uses canvas-level `getLiveWorkspaceId` (never a source-node unmount ref) and
 * an AbortController wired to canvasStore workspace changes so mid-flight
 * sub-range trims cannot strand or pollute another workspace.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CapabilityCatalog } from '../../../shared/api';
import { resolveCloudVideoToolModel } from '../../../shared/videoTools/cloudVideoToolCatalog.ts';
import { trimVideo } from '../../bridge/apiClient.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import { registerDerivedTask, releaseDerivedTask } from '../utils/derivedTaskActivity.ts';
import { VIDEO_TRIM_ORIGIN } from '../utils/planVideoTrimDownstream.ts';
import { executeVideoReshootTask } from '../utils/videoReshootRunner.ts';
import type { VideoReshootParams } from '../components/VideoTools/VideoReshootBar';

export interface UseVideoReshootActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  durationSeconds: number;
  previewUrl?: string;
  mediaUrl?: string;
  realPath?: string;
  relativePath?: string;
  aspectWidth?: number;
  aspectHeight?: number;
  catalog: CapabilityCatalog | null;
  getLiveWorkspaceId: () => string | null;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  onDone?: () => void;
  t: (key: string) => string;
}

export function useVideoReshootAction(input: UseVideoReshootActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    durationSeconds,
    previewUrl,
    mediaUrl,
    realPath,
    relativePath,
    aspectWidth,
    aspectHeight,
    catalog,
    getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget,
    onDone,
    t,
  } = input;

  const [submitting, setSubmitting] = useState(false);
  const runningRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const resolvedModel = useMemo(
    () => resolveCloudVideoToolModel(catalog, ['video_edit', 'video_multi_ref']),
    [catalog],
  );

  const runReshoot = useCallback(
    async (params: VideoReshootParams) => {
      if (runningRef.current) return;
      if (!resolvedModel) {
        toast.error(t('videoReshoot.unavailableModel'));
        return;
      }
      const workspaceId = getLiveWorkspaceId() ?? '';
      if (!workspaceId) {
        toast.error(t('videoReshoot.noWorkspace'));
        return;
      }
      const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
      if (!videoPath) {
        toast.error(t('videoReshoot.noVideo'));
        return;
      }

      runningRef.current = true;
      const controller = new AbortController();
      const unsub = useCanvasStore.subscribe(() => {
        if (getLiveWorkspaceId() !== workspaceId) {
          controller.abort();
        }
      });

      setSubmitting(true);
      try {
        const effectiveDuration =
          Number.isFinite(params.durationSeconds) && params.durationSeconds > 0
            ? params.durationSeconds
            : durationSeconds;
        const result = await executeVideoReshootTask({
          workspaceId,
          sourceVideoNodeId: nodeId,
          sourceVideoPath: videoPath,
          sourceLabel: label,
          sourceNodeWidth: nodeWidth,
          sourceAspectWidth: aspectWidth,
          sourceAspectHeight: aspectHeight,
          durationSeconds: effectiveDuration,
          startSeconds: params.startSeconds,
          endSeconds: params.endSeconds,
          prompt: params.prompt,
          model: resolvedModel,
          reshootSuffix: t('videoReshoot.nodeSuffix'),
          trimSuffix: t('clipTrim.nodeLabel'),
          trimRunningMessage: t('clipTrim.running'),
          trimFailedMessage: t('clipTrim.toast.failed'),
          reshootFailedMessage: t('videoReshoot.createFailed'),
          getNodes: () => useCanvasStore.getState().nodes as any,
          getEdges: () => useCanvasStore.getState().edges as any,
          getLiveWorkspaceId,
          applyMutation: (mutation, options) => applyCanvasInputMutation(mutation as any, options),
          onSelectTarget,
          registerTrimTask: (id) => registerDerivedTask(VIDEO_TRIM_ORIGIN, id),
          releaseTrimTask: (id) => releaseDerivedTask(VIDEO_TRIM_ORIGIN, id),
          trimVideo: (wsId, payload) => trimVideo(wsId, payload) as any,
          onError: (msg) => toast.error(msg),
          signal: controller.signal,
        });
        if (result.ok && isMountedRef.current) {
          onDone?.();
        }
      } finally {
        unsub();
        runningRef.current = false;
        if (isMountedRef.current) {
          setSubmitting(false);
        }
      }
    },
    [
      applyCanvasInputMutation,
      aspectHeight,
      aspectWidth,
      durationSeconds,
      getLiveWorkspaceId,
      label,
      mediaUrl,
      nodeId,
      nodeWidth,
      onDone,
      onSelectTarget,
      previewUrl,
      realPath,
      relativePath,
      resolvedModel,
      t,
    ],
  );

  return { resolvedModel, submitting, runReshoot };
}
