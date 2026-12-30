/**
 * useVideoUpscaleAction — connects `VideoUpscaleConfigPanel` to live catalog
 * `video_upscale` models and the pure downstream planner.
 */

import { useCallback, useMemo } from 'react';
import type { CapabilityCatalog } from '../../../shared/api';
import {
  createInitialVideoUpscaleDraft,
  listVideoUpscaleModels,
  validateVideoUpscaleSelection,
  type VideoUpscaleDraft,
} from '../../../shared/videoTools/videoUpscaleContract.ts';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import { planVideoUpscaleNode } from '../utils/planVideoUpscaleDownstream.ts';

export interface UseVideoUpscaleActionInput {
  nodeId: string;
  label?: string;
  nodeWidth: number;
  aspectWidth?: number;
  aspectHeight?: number;
  catalog: CapabilityCatalog | null;
  getLiveWorkspaceId: () => string | null;
  applyCanvasInputMutation: ReturnType<typeof useCanvasStore.getState>['applyCanvasInputMutation'];
  onSelectTarget: (targetNodeId: string) => void;
  t: (key: string) => string;
}

export function useVideoUpscaleAction(input: UseVideoUpscaleActionInput) {
  const {
    nodeId,
    label,
    nodeWidth,
    aspectWidth,
    aspectHeight,
    catalog,
    getLiveWorkspaceId,
    applyCanvasInputMutation,
    onSelectTarget,
    t,
  } = input;

  const models = useMemo(() => listVideoUpscaleModels(catalog), [catalog]);

  const runUpscale = useCallback(
    (payload: { modelId: string; draft: VideoUpscaleDraft }): boolean => {
      const model = models.find((m) => m.modelId === payload.modelId);
      if (!model) {
        toast.error(t('videoUpscale.unavailable'));
        return false;
      }
      const checked = validateVideoUpscaleSelection(model, payload.draft);
      if (!checked.ok) {
        toast.error(t('videoUpscale.invalidParams'));
        return false;
      }
      const workspaceId = getLiveWorkspaceId() ?? '';
      if (!workspaceId) {
        toast.error(t('videoUpscale.noWorkspace'));
        return false;
      }
      const store = useCanvasStore.getState();
      const sourceNode = store.nodes.find((n) => n.id === nodeId);
      if (!sourceNode) {
        toast.error(t('videoUpscale.createFailed'));
        return false;
      }
      const suffix = t('videoUpscale.suffix');
      const nodeLabel = label ? `${label} ${suffix}` : suffix;
      const plan = planVideoUpscaleNode({
        sourceVideoNodeId: nodeId,
        sourcePosition: sourceNode.position ?? { x: 0, y: 0 },
        sourceNodeWidth: nodeWidth,
        parentGroupId: sourceNode.parentId,
        label: nodeLabel,
        model,
        catalog,
        validatedParams: checked.params,
        aspectWidth,
        aspectHeight,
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
        toast.error(t('videoUpscale.createFailed'));
        return false;
      }
      onSelectTarget(plan.targetNodeId);
      return true;
    },
    [
      applyCanvasInputMutation,
      aspectHeight,
      aspectWidth,
      catalog,
      getLiveWorkspaceId,
      label,
      models,
      nodeId,
      nodeWidth,
      onSelectTarget,
      t,
    ],
  );

  const spawnUpscaleDraft = useCallback((): boolean => {
    const first = models[0];
    if (!first) {
      toast.error(t('videoUpscale.unavailable'));
      return false;
    }
    return runUpscale({
      modelId: first.modelId,
      draft: createInitialVideoUpscaleDraft(first),
    });
  }, [models, runUpscale, t]);

  return { models, runUpscale, spawnUpscaleDraft };
}
