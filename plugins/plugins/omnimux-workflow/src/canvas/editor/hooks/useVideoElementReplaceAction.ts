/**
 * useVideoElementReplaceAction — connects `VideoElementReplaceModal` to live
 * CapabilityCatalog models, canvas image candidates, and the pure multi-edge planner.
 */

import { useCallback, useMemo } from 'react';
import type { CapabilityCatalog } from '../../../shared/api';
import {
  buildElementReplacePrompt,
  listCanvasReferenceImageCandidates,
  resolveElementReplaceModel,
  type ElementReplaceMode,
} from '../../../shared/videoTools/elementReplaceContract.ts';
import { getLocale } from '../../i18n';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import { planVideoElementReplaceNode } from '../utils/planVideoElementReplaceDownstream.ts';

export interface UseVideoElementReplaceActionInput {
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

export function useVideoElementReplaceAction(input: UseVideoElementReplaceActionInput) {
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

  const models = useMemo<Record<ElementReplaceMode, ReturnType<typeof resolveElementReplaceModel>>>(
    () => ({
      element_replace: resolveElementReplaceModel(catalog, 'element_replace'),
      motion_transfer: resolveElementReplaceModel(catalog, 'motion_transfer'),
    }),
    [catalog],
  );

  const getCandidates = useCallback(() => {
    const nodes = useCanvasStore.getState().nodes as any;
    return listCanvasReferenceImageCandidates(nodes, nodeId);
  }, [nodeId]);

  const runElementReplace = useCallback(
    (payload: { mode: ElementReplaceMode; selectedImageIds: string[]; description: string }) => {
      const model = models[payload.mode];
      if (!model) {
        toast.error(
          payload.mode === 'motion_transfer'
            ? t('videoElRep.unavailableMotionModel')
            : t('videoElRep.unavailableReplaceModel'),
        );
        return false;
      }
      const workspaceId = getLiveWorkspaceId() ?? '';
      if (!workspaceId) {
        toast.error(t('videoElRep.noWorkspace'));
        return false;
      }
      const store = useCanvasStore.getState();
      const sourceNode = store.nodes.find((n) => n.id === nodeId);
      if (!sourceNode) {
        toast.error(t('videoElRep.createFailed'));
        return false;
      }
      const candidates = listCanvasReferenceImageCandidates(store.nodes as any, nodeId);
      const labelMap = new Map(candidates.map((c) => [c.id, c.label]));
      const refLabels = payload.selectedImageIds.map((id) => labelMap.get(id) ?? '').filter(Boolean);
      const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
      const prompt = buildElementReplacePrompt(payload.mode, payload.description, refLabels, locale);
      const suffix = payload.mode === 'motion_transfer' ? t('videoElRep.motionSuffix') : t('videoElRep.replaceSuffix');
      const nodeLabel = label ? `${label} ${suffix}` : suffix;

      const plan = planVideoElementReplaceNode({
        mode: payload.mode,
        sourceVideoNodeId: nodeId,
        sourcePosition: sourceNode.position ?? { x: 0, y: 0 },
        sourceNodeWidth: nodeWidth,
        parentGroupId: sourceNode.parentId,
        selectedImageNodeIds: payload.selectedImageIds,
        label: nodeLabel,
        prompt,
        model,
        aspectWidth,
        aspectHeight,
        currentNodes: store.nodes as any,
      });
      if (plan.attachedImageNodeIds.length === 0) {
        toast.error(t('videoElRep.needRefImage'));
        return false;
      }
      const nodesWithWs = plan.addNodes.map((n) => ({
        ...n,
        data: { ...n.data, __workspaceId: workspaceId },
      }));
      const applied = applyCanvasInputMutation(
        { addNodes: nodesWithWs as any, addEdges: plan.addEdges as any, nodePatches: plan.nodePatches as any },
        { undoStep: true },
      );
      if (applied.status !== 'allowed') {
        toast.error(t('videoElRep.createFailed'));
        return false;
      }
      onSelectTarget(plan.targetNodeId);
      return true;
    },
    [
      applyCanvasInputMutation,
      aspectHeight,
      aspectWidth,
      getLiveWorkspaceId,
      label,
      models,
      nodeId,
      nodeWidth,
      onSelectTarget,
      t,
    ],
  );

  return { models, getCandidates, runElementReplace };
}
