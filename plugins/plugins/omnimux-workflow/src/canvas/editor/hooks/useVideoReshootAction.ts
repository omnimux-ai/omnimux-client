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
import {
  buildReshootNodeLabel,
  isFullRangeReshoot,
  planVideoReshootDraft,
  type VideoReshootParams,
} from '../utils/planVideoReshootDownstream.ts';
import {
  VIDEO_TRIM_ORIGIN,
  buildTrimNodeLabel,
  planVideoTrimProvisioning,
  planVideoTrimSettlement,
} from '../utils/planVideoTrimDownstream.ts';
import { buildLineageEdge } from '../utils/videoToolDownstreamPlanner.ts';
import { executeVideoReshootTask } from '../utils/videoReshootRunner.ts';

const activeReshootDraftIds = new Set<string>();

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

  const [submitting, setSubmitting] = useState(() => activeReshootDraftIds.has(nodeId));
  const runningRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    setSubmitting(activeReshootDraftIds.has(nodeId));
  }, [nodeId]);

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
      activeReshootDraftIds.add(nodeId);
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
        activeReshootDraftIds.delete(nodeId);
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

  const spawnReshootDraft = useCallback((): boolean => {
    const workspaceId = getLiveWorkspaceId() ?? '';
    if (!workspaceId) {
      toast.error(t('videoReshoot.noWorkspace'));
      return false;
    }
    const videoPath = realPath || relativePath || mediaUrl || previewUrl || '';
    if (!videoPath) {
      toast.error(t('videoReshoot.noVideo'));
      return false;
    }
    const store = useCanvasStore.getState();
    const sourceNode = store.nodes.find((n) => n.id === nodeId);
    if (!sourceNode) {
      toast.error(t('videoReshoot.createFailed'));
      return false;
    }
    const reshootLabel = buildReshootNodeLabel(label, t('videoReshoot.nodeSuffix'));
    const plan = planVideoReshootDraft({
      sourceVideoNodeId: nodeId,
      sourcePosition: sourceNode.position ?? { x: 0, y: 0 },
      sourceNodeWidth: nodeWidth,
      parentGroupId: sourceNode.parentId,
      label: reshootLabel,
      model: resolvedModel,
      sourceVideoPath: videoPath,
      sourceVideoPreviewUrl: previewUrl || mediaUrl,
      sourceDurationSeconds: durationSeconds,
      aspectWidth,
      aspectHeight,
      currentNodes: store.nodes as any,
    });
    const nodesWithWs = plan.addNodes.map((node) => ({
      ...node,
      data: { ...node.data, __workspaceId: workspaceId },
    }));
    const applied = applyCanvasInputMutation(
      { addNodes: nodesWithWs as any, addEdges: plan.addEdges as any, nodePatches: plan.nodePatches as any },
      { undoStep: true },
    );
    if (applied.status !== 'allowed') {
      toast.error(t('videoReshoot.createFailed'));
      return false;
    }
    onSelectTarget(plan.targetNodeId);
    return true;
  }, [
    applyCanvasInputMutation,
    aspectHeight,
    aspectWidth,
    durationSeconds,
    getLiveWorkspaceId,
    label,
    mediaUrl,
    nodeId,
    nodeWidth,
    onSelectTarget,
    previewUrl,
    realPath,
    relativePath,
    resolvedModel,
    t,
  ]);

  const runDraftReshoot = useCallback(
    async (params: VideoReshootParams & { onGenerate: () => void }) => {
      if (runningRef.current || activeReshootDraftIds.has(nodeId)) return;
      if (!resolvedModel) {
        toast.error(t('videoReshoot.unavailableModel'));
        return;
      }
      const workspaceId = getLiveWorkspaceId() ?? '';
      if (!workspaceId) {
        toast.error(t('videoReshoot.noWorkspace'));
        return;
      }
      const storeNow = useCanvasStore.getState();
      const draftNode = storeNow.nodes.find((n) => n.id === nodeId);
      const draftData = (draftNode?.data ?? {}) as Record<string, unknown>;
      const sourceVideoNodeId =
        typeof draftData.sourceVideoNodeId === 'string' ? draftData.sourceVideoNodeId : '';
      const sourceNode = sourceVideoNodeId
        ? storeNow.nodes.find((n) => n.id === sourceVideoNodeId)
        : undefined;
      const sourceData = (sourceNode?.data ?? {}) as Record<string, unknown>;
      const effectiveDuration =
        Number.isFinite(params.durationSeconds) && params.durationSeconds > 0
          ? params.durationSeconds
          : (typeof draftData.sourceDurationSeconds === 'number' ? draftData.sourceDurationSeconds : durationSeconds);

      if (isFullRangeReshoot(params.startSeconds, params.endSeconds, effectiveDuration)) {
        const patched = applyCanvasInputMutation(
          {
            nodePatches: [
              {
                nodeId,
                data: {
                  prompt: params.prompt,
                  reshootStartSeconds: params.startSeconds,
                  reshootEndSeconds: params.endSeconds,
                  params: {
                    ...resolvedModel.defaultParams,
                    model: resolvedModel.modelId,
                    operation: resolvedModel.operationId,
                    ...(resolvedModel.routing ? { routing: resolvedModel.routing } : {}),
                  },
                },
              },
            ],
          },
          { undoStep: false },
        );
        if (patched.status !== 'allowed') {
          toast.error(t('videoReshoot.createFailed'));
          return;
        }
        params.onGenerate();
        return;
      }

      const sourceVideoPath =
        (typeof sourceData.realPath === 'string' && sourceData.realPath)
        || (typeof sourceData.relativePath === 'string' && sourceData.relativePath)
        || (typeof sourceData.mediaUrl === 'string' && sourceData.mediaUrl)
        || (typeof sourceData.previewUrl === 'string' && sourceData.previewUrl)
        || (typeof draftData.sourceVideoPath === 'string' && draftData.sourceVideoPath)
        || '';
      if (!sourceVideoPath) {
        toast.error(t('videoReshoot.noVideo'));
        return;
      }

      runningRef.current = true;
      activeReshootDraftIds.add(nodeId);
      const controller = new AbortController();
      const unsub = useCanvasStore.subscribe(() => {
        if (getLiveWorkspaceId() !== workspaceId) {
          controller.abort();
        }
      });

      setSubmitting(true);
      let trimNodeId = '';
      try {
        const trimLabel = buildTrimNodeLabel(
          typeof sourceData.label === 'string' ? sourceData.label : label,
          params.startSeconds,
          params.endSeconds,
          t('clipTrim.nodeLabel'),
        );
        const trimProvision = planVideoTrimProvisioning({
          videoNodeId: sourceVideoNodeId || nodeId,
          videoPosition: sourceNode?.position ?? draftNode?.position ?? { x: 0, y: 0 },
          videoNodeWidth: Number(sourceData.nodeWidth) || nodeWidth,
          parentGroupId: sourceNode?.parentId ?? draftNode?.parentId,
          startSeconds: params.startSeconds,
          endSeconds: params.endSeconds,
          keepAudio: true,
          label: trimLabel,
          runningMessage: t('clipTrim.running'),
          sourceVideoPath,
          aspectWidth,
          aspectHeight,
          currentNodes: storeNow.nodes as any,
          currentEdges: storeNow.edges as any,
        });
        trimNodeId = trimProvision.targetNodeId;
        registerDerivedTask(VIDEO_TRIM_ORIGIN, trimNodeId);

        const appliedTrim = applyCanvasInputMutation(
          {
            addNodes: trimProvision.addNodes.map((n) => ({
              ...n,
              data: { ...n.data, __workspaceId: workspaceId },
            })) as any,
            addEdges: trimProvision.addEdges as any,
            nodePatches: trimProvision.nodePatches as any,
          },
          { undoStep: true },
        );
        if (appliedTrim.status !== 'allowed') {
          toast.error(t('clipTrim.toast.failed'));
          return;
        }

        const res = await trimVideo(workspaceId, {
          nodeId: sourceVideoNodeId || nodeId,
          videoPath: sourceVideoPath,
          startSeconds: params.startSeconds,
          endSeconds: params.endSeconds,
          keepAudio: true,
          precise: true,
          title: trimLabel,
        });
        if (controller.signal.aborted || getLiveWorkspaceId() !== workspaceId) return;
        const latestState = useCanvasStore.getState();
        const hasDraftNode = latestState.nodes.some((n) => n.id === nodeId);
        const hasTrimNode = latestState.nodes.some((n) => n.id === trimNodeId);
        if (!res.ok || !res.body?.data) {
          const msg = res.body?.message || res.body?.error || t('clipTrim.toast.failed');
          if (hasTrimNode) {
            const settlement = planVideoTrimSettlement({ targetNodeId: trimNodeId, error: msg });
            applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
          }
          toast.error(msg);
          return;
        }
        if (!hasTrimNode || !hasDraftNode) return;

        const trimSettlement = planVideoTrimSettlement({
          targetNodeId: trimNodeId,
          label: trimLabel,
          trimResult: res.body.data as any,
        });
        applyCanvasInputMutation({ nodePatches: trimSettlement.nodePatches as any }, { undoStep: false });

        const trimmedDuration =
          typeof res.body.data.durationSeconds === 'number'
          && Number.isFinite(res.body.data.durationSeconds)
          && res.body.data.durationSeconds > 0
            ? res.body.data.durationSeconds
            : Math.max(0.1, Number((params.endSeconds - params.startSeconds).toFixed(2)));
        const removeEdgeIds = latestState.edges
          .filter((e) => e.target === nodeId && e.source === sourceVideoNodeId)
          .map((e) => e.id);
        const rewired = applyCanvasInputMutation(
          {
            ...(removeEdgeIds.length > 0 ? { removeEdgeIds } : {}),
            addEdges: [buildLineageEdge(trimNodeId, nodeId)] as any,
            nodePatches: [
              {
                nodeId,
                data: {
                  prompt: params.prompt,
                  sourceVideoNodeId: trimNodeId,
                  sourceVideoPath: res.body.data.videoPath || sourceVideoPath,
                  sourceVideoPreviewUrl: res.body.data.previewUrl || res.body.data.mediaUrl,
                  sourceDurationSeconds: trimmedDuration,
                  reshootStartSeconds: 0,
                  reshootEndSeconds: trimmedDuration,
                  params: {
                    ...resolvedModel.defaultParams,
                    model: resolvedModel.modelId,
                    operation: resolvedModel.operationId,
                    ...(resolvedModel.routing ? { routing: resolvedModel.routing } : {}),
                  },
                },
              },
            ],
          },
          { undoStep: true },
        );
        if (rewired.status !== 'allowed') {
          toast.error(t('videoReshoot.createFailed'));
          return;
        }
        params.onGenerate();
      } catch (error) {
        if (controller.signal.aborted || getLiveWorkspaceId() !== workspaceId) return;
        const msg = error instanceof Error && error.message ? error.message : t('clipTrim.toast.failed');
        if (trimNodeId) {
          const settlement = planVideoTrimSettlement({ targetNodeId: trimNodeId, error: msg });
          applyCanvasInputMutation({ nodePatches: settlement.nodePatches as any });
        }
        toast.error(msg);
      } finally {
        unsub();
        if (trimNodeId) releaseDerivedTask(VIDEO_TRIM_ORIGIN, trimNodeId);
        activeReshootDraftIds.delete(nodeId);
        runningRef.current = false;
        if (isMountedRef.current) setSubmitting(false);
      }
    },
    [
      applyCanvasInputMutation,
      aspectHeight,
      aspectWidth,
      durationSeconds,
      getLiveWorkspaceId,
      label,
      nodeId,
      nodeWidth,
      resolvedModel,
      t,
    ],
  );

  return { resolvedModel, submitting, runReshoot, spawnReshootDraft, runDraftReshoot };
}
