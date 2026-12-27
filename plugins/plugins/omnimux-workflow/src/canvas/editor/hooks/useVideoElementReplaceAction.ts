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
  selectAttachableReferenceImageIds,
  type ElementReplaceMode,
} from '../../../shared/videoTools/elementReplaceContract.ts';
import { getLocale } from '../../i18n';
import { useCanvasStore } from '../../store/canvasStore';
import { toast } from '../../ui';
import { planVideoElementReplaceNode } from '../utils/planVideoElementReplaceDownstream.ts';

export interface UseVideoElementReplaceActionInput {
  open: boolean;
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
    open,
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

  const liveNodes = useCanvasStore((s) => (open ? s.nodes : null));
  const candidates = useMemo(
    () => (open && liveNodes ? listCanvasReferenceImageCandidates(liveNodes as any, nodeId) : []),
    [liveNodes, nodeId, open],
  );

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
      const liveCandidates = listCanvasReferenceImageCandidates(store.nodes as any, nodeId);
      const attachableIds = selectAttachableReferenceImageIds(
        store.nodes as any,
        nodeId,
        payload.selectedImageIds,
        model.maxImageRefs,
      );
      if (attachableIds.length === 0) {
        toast.error(t('videoElRep.needRefImage'));
        return false;
      }
      const labelMap = new Map(liveCandidates.map((c) => [c.id, c.label]));
      const refLabels = attachableIds.map((id) => labelMap.get(id) ?? '').filter(Boolean);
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
        selectedImageNodeIds: attachableIds,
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

  return { models, candidates, runElementReplace };
}
