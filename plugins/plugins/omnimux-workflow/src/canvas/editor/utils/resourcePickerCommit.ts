/**
 * ResourcePicker 提交与槽位/溢出池置换 Mutation 计划生成（L2）。
 */

import { deriveSlotLayout } from '../../../shared/graph/feedSlot/deriveSlotLayout.ts';
import { resolveSlotOccupantOrdinal } from '../../../shared/graph/feedSlot/assembleEffectiveInputs.ts';
import { effectiveInputDisplay } from '../../../shared/graph/feedSlot/effectiveInputDisplay.ts';
import { feedFromFingerprint } from '../../../shared/graph/feedSlot/effectiveFingerprint.ts';
import { buildCanvasUpstreamFingerprint, readCanvasParams } from '../../../shared/graph/canvasInputSources.ts';
import { narrowCatalogByRouting } from '../../../shared/validation/lineConstraints.ts';
import { isOrderedImageReferenceSlot } from '../../../shared/validation/compatKernel.ts';
import type {
  CanvasInputMutation,
  CanvasInputNodePatch,
  CanvasNode,
} from '../../../shared/graph/canvasInputMutationGateway.ts';
import type { SlotBindings, SlotConflict, SlotOccupant } from '../../../shared/graph/feedSlot/index.ts';
import type { NodeSlotEngineState } from '../../../shared/graph/slotContractTypes.ts';
import { promoteOverflowAsset } from '../../../shared/graph/slotEngine.ts';
import { normalizeCanvasEdge } from '../../../shared/graph/canvasConnectionUtils.ts';
import {
  asMaterialType,
  canConnect,
  edgeDraft,
  incomingSourceIds,
  nodeData,
  resourceTitle,
  type ResourcePickerCommitInput,
  type ResourcePickerCommitPlan,
  type ResourcePickerRejection,
  type ResourcePickerReplaceCommitInput,
} from './resourcePickerShared.ts';
import { createPickerImportNode, usableMediaFiles } from './resourcePickerImport.ts';

function orderedSlotState(input: ResourcePickerCommitInput, target: CanvasNode, slot: string | undefined) {
  if (!slot) return undefined;
  const params = readCanvasParams(target);
  const catalog = narrowCatalogByRouting(input.catalog, params.model, params.routing, params);
  const layout = deriveSlotLayout(catalog, typeof params.model === 'string' ? params.model : undefined,
    typeof params.operation === 'string' ? params.operation : undefined);
  const spec = layout.slots.find(spec => spec.slot === slot && isOrderedImageReferenceSlot(spec));
  if (!spec || spec.max === null) return undefined;
  const feed = feedFromFingerprint(buildCanvasUpstreamFingerprint(target.id, input.nodes, input.edges));
  const data = nodeData(target);
  const resolved = effectiveInputDisplay(layout, feed, data.slotBindings as SlotBindings | undefined,
    data.slotConflicts as SlotConflict[] | undefined, input.edges, data.slotStandbyEdgeIds as string[] | undefined);
  return { max: spec.max, occupants: resolved.bindings[slot] ?? [], feed: new Map(feed.map(asset => [asset.edgeId, asset])) };
}

/** 装填 pinned 占用进 slotBindings：max 1 替换；上限内追加；超限替换末位。 */
function pinOccupantInto(
  bindings: SlotBindings | undefined,
  slot: string,
  occupant: SlotOccupant,
  slotMax: number | null | undefined,
): SlotBindings {
  const next: SlotBindings = Object.fromEntries(
    Object.entries(bindings ?? {}).map(([key, values]) => [key, values.map((value) => ({ ...value }))]),
  );
  const list = (next[slot] ?? []).filter((item) => item.edgeId !== occupant.edgeId);
  if (slotMax === 1) {
    next[slot] = [occupant];
  } else if (typeof slotMax === 'number' && list.length >= slotMax && list.length > 0) {
    list[list.length - 1] = occupant;
    next[slot] = list;
  } else {
    next[slot] = [...list, occupant];
  }
  return next;
}

/**
 * 置换 Mutation 计划生成器：
 * - 当在替换模式下确认选择某个素材时：
 *   - 如果该素材已在溢出池中，通过 slotEngine.promoteOverflowAsset 执行置换；
 *   - 如果来自其他节点或上传，生成建立连线并将原槽位退入溢出池的 Mutation Plan。
 */
export function planResourcePickerReplaceCommit(
  input: ResourcePickerReplaceCommitInput,
): ResourcePickerCommitPlan {
  const rejected: ResourcePickerRejection[] = [];
  const target = input.nodes.find((node) => node.id === input.targetNodeId);
  if (!target) {
    return { hasWork: false, rejected: [{ id: input.targetNodeId, reason: 'missing' }] };
  }

  const { targetNodeId, targetSlotIndex, slotState, selectedCanvasNodeId, localFile } = input;

  // 1. 如果选中了画布节点
  if (selectedCanvasNodeId) {
    if (selectedCanvasNodeId === targetNodeId) {
      return { hasWork: false, rejected: [{ id: selectedCanvasNodeId, reason: 'self' }] };
    }

    // 1.1 如果该素材已在溢出池中，通过 promoteOverflowAsset 直接执行置换
    if (slotState && slotState.overflowPool.some((o) => o.sourceNodeId === selectedCanvasNodeId)) {
      const nextSlotState = promoteOverflowAsset(slotState, selectedCanvasNodeId, targetSlotIndex);
      return {
        hasWork: true,
        rejected: [],
        nodePatches: [
          {
            nodeId: targetNodeId,
            data: {
              slotState: nextSlotState,
            },
          },
        ],
      };
    }

    // 1.2 来自其他画布节点（建立连线并将原槽位退入溢出池）
    const source = input.nodes.find((n) => n.id === selectedCanvasNodeId);
    if (!source) {
      return { hasWork: false, rejected: [{ id: selectedCanvasNodeId, reason: 'missing' }] };
    }
    if (!canConnect(source, target)) {
      return { hasWork: false, rejected: [{ id: selectedCanvasNodeId, reason: 'type_contract' }] };
    }

    const addEdges = [edgeDraft(selectedCanvasNodeId, targetNodeId)];
    const nodePatches: NonNullable<CanvasInputMutation['nodePatches']> = [];

    if (slotState) {
      const currentSlotItem = slotState.activeSlots.find((s) => s.slotIndex === targetSlotIndex);
      const nextOverflow = [...slotState.overflowPool];
      if (currentSlotItem) {
        nextOverflow.push({
          sourceNodeId: currentSlotItem.sourceNodeId,
          edgeId: currentSlotItem.edgeId,
          materialType: currentSlotItem.materialType,
          mediaUrl: currentSlotItem.mediaUrl,
          label: currentSlotItem.label,
          mimeType: currentSlotItem.mimeType,
          addedAt: Date.now(),
        });
      }
      const sData = nodeData(source);
      const nextActive = slotState.activeSlots.filter((s) => s.slotIndex !== targetSlotIndex);
      nextActive.push({
        slotId: `slot_${targetSlotIndex}`,
        slotIndex: targetSlotIndex,
        sourceNodeId: selectedCanvasNodeId,
        materialType: asMaterialType(sData.materialType) ?? 'image',
        mediaUrl: typeof sData.mediaUrl === 'string' ? sData.mediaUrl : undefined,
        label: resourceTitle(sData, selectedCanvasNodeId),
      });
      nextActive.sort((a, b) => a.slotIndex - b.slotIndex);
      const nextSlotState: NodeSlotEngineState = {
        ...slotState,
        activeSlots: nextActive,
        overflowPool: nextOverflow,
      };
      nodePatches.push({
        nodeId: targetNodeId,
        data: {
          slotState: nextSlotState,
        },
      });
    }

    return {
      hasWork: true,
      rejected: [],
      addEdges,
      nodePatches: nodePatches.length > 0 ? nodePatches : undefined,
    };
  }

  // 2. 如果是本地上传文件
  if (localFile) {
    const usable = usableMediaFiles([localFile], rejected);
    if (usable.length === 0) {
      return { hasWork: false, rejected };
    }
    const file = usable[0]!;
    const node = createPickerImportNode(target, 0, file);
    if (!canConnect(node, target)) {
      return { hasWork: false, rejected: [{ id: file.id, reason: 'type_contract' }] };
    }

    const addNodes = [node];
    const addEdges = [edgeDraft(node.id, targetNodeId)];
    const nodePatches: NonNullable<CanvasInputMutation['nodePatches']> = [];

    if (slotState) {
      const currentSlotItem = slotState.activeSlots.find((s) => s.slotIndex === targetSlotIndex);
      const nextOverflow = [...slotState.overflowPool];
      if (currentSlotItem) {
        nextOverflow.push({
          sourceNodeId: currentSlotItem.sourceNodeId,
          edgeId: currentSlotItem.edgeId,
          materialType: currentSlotItem.materialType,
          mediaUrl: currentSlotItem.mediaUrl,
          label: currentSlotItem.label,
          mimeType: currentSlotItem.mimeType,
          addedAt: Date.now(),
        });
      }
      const nextActive = slotState.activeSlots.filter((s) => s.slotIndex !== targetSlotIndex);
      nextActive.push({
        slotId: `slot_${targetSlotIndex}`,
        slotIndex: targetSlotIndex,
        sourceNodeId: node.id,
        materialType: file.materialType,
        mediaUrl: typeof (node.data as Record<string, unknown> | undefined)?.mediaUrl === 'string'
          ? ((node.data as Record<string, unknown>).mediaUrl as string)
          : undefined,
        label: file.name.replace(/\.[^.]+$/, '') || file.name,
      });
      nextActive.sort((a, b) => a.slotIndex - b.slotIndex);
      const nextSlotState: NodeSlotEngineState = {
        ...slotState,
        activeSlots: nextActive,
        overflowPool: nextOverflow,
      };
      nodePatches.push({
        nodeId: targetNodeId,
        data: {
          slotState: nextSlotState,
        },
      });
    }

    return {
      hasWork: true,
      rejected: [],
      addNodes,
      addEdges,
      nodePatches: nodePatches.length > 0 ? nodePatches : undefined,
    };
  }

  return { hasWork: false, rejected };
}

/**
 * 计算一次提交对应的 canvas mutation。
 *
 * 画布资源：为尚未连入的选中节点添加 source→target 边。
 * 本地上传：全部可用文件都在当前节点左侧创建导入型上游节点并连线，
 * 不把任何文件写入当前节点卡片（避免把所选素材 patch 进当前节点替换素材）。
 */
export function planResourcePickerCommit(input: ResourcePickerCommitInput): ResourcePickerCommitPlan {
  if (input.replaceEdgeId) return planNamedOccupantReplacement(input);
  // 如果是替换模式且提供了 targetSlotIndex，派发至置换 Mutation 计划生成器
  if (input.mode === 'replace' && typeof input.targetSlotIndex === 'number') {
    return planResourcePickerReplaceCommit({
      nodes: input.nodes,
      edges: input.edges,
      targetNodeId: input.targetNodeId,
      targetSlotIndex: input.targetSlotIndex,
      slotState: input.slotState,
      selectedCanvasNodeId: input.selectedCanvasNodeIds[0],
      localFile: input.localFiles[0],
    });
  }

  const rejected: ResourcePickerRejection[] = [];
  const addEdges: NonNullable<CanvasInputMutation['addEdges']> = [];
  const addNodes: CanvasNode[] = [];
  const targetSlot = input.targetSlot?.trim() || undefined;
  const acceptedTypes = input.acceptedTypes?.length ? new Set(input.acceptedTypes) : null;

  const target = input.nodes.find((node) => node.id === input.targetNodeId);
  if (!target) {
    return { hasWork: false, rejected: [{ id: input.targetNodeId, reason: 'missing' }] };
  }

  const existing = incomingSourceIds(input.edges, input.targetNodeId);
  const seenSources = new Set<string>(existing);
  const ordered = orderedSlotState(input, target, targetSlot);
  const savedBindings = nodeData(target).slotBindings as SlotBindings | undefined;
  const standby = Array.isArray(target.data.slotStandbyEdgeIds) ? target.data.slotStandbyEdgeIds : [];
  const reactivatedEdges = new Set<string>();
  let pinnedBindings: SlotBindings | undefined;
  function pinSupply(slot: string, occupant: SlotOccupant): boolean {
    if (!ordered) {
      pinnedBindings = pinOccupantInto(pinnedBindings ?? savedBindings, slot, occupant, input.slotMax);
      return true;
    }
    const occupants = pinnedBindings?.[slot] ?? ordered.occupants;
    const active = occupants.filter(item => item.use !== 'inactive');
    if (active.some(item => item.edgeId === occupant.edgeId)) {
      rejected.push({ id: occupant.sourceNodeId, reason: 'already_connected' });
      return false;
    }
    if (active.length >= ordered.max) {
      rejected.push({ id: occupant.sourceNodeId, reason: 'slot_capacity' });
      return false;
    }
    const existing = occupants.filter(item => item.edgeId !== occupant.edgeId).map(item => ({
      ...item, ordinal: resolveSlotOccupantOrdinal(item, ordered.feed.get(item.edgeId)),
    }));
    const ordinal = existing.reduce((max, item) => Math.max(max, item.ordinal), -1) + 1;
    pinnedBindings = { ...(pinnedBindings ?? savedBindings), [slot]: [...existing, { ...occupant, ordinal }] };
    reactivatedEdges.add(occupant.edgeId);
    return true;
  }
  function addSupply(sourceNodeId: string) {
    const draft = edgeDraft(sourceNodeId, input.targetNodeId, ordered ? undefined : targetSlot);
    if (ordered && targetSlot) {
      // Persist placement by edge ID; a legacy slot hint can only append by connection order.
      const edge = normalizeCanvasEdge(draft);
      if (!pinSupply(targetSlot, { sourceNodeId, edgeId: edge.id, pinned: true })) return false;
      addEdges.push(edge);
    } else {
      addEdges.push(draft);
    }
    return true;
  }

  for (const nodeId of input.selectedCanvasNodeIds) {
    if (nodeId === input.targetNodeId) {
      rejected.push({ id: nodeId, reason: 'self' });
      continue;
    }
    const source = input.nodes.find((node) => node.id === nodeId);
    if (!source) {
      rejected.push({ id: nodeId, reason: 'missing' });
      continue;
    }
    if (acceptedTypes && !acceptedTypes.has(asMaterialType(nodeData(source).materialType) ?? '')) {
      rejected.push({ id: nodeId, reason: 'unsupported' });
      continue;
    }
    if (existing.has(nodeId) || seenSources.has(nodeId)) {
      if (targetSlot && existing.has(nodeId)) {
        const edge = input.edges.find((item) => item.target === input.targetNodeId && item.source === nodeId);
        if (edge) {
          pinSupply(targetSlot, { sourceNodeId: nodeId, edgeId: edge.id, pinned: true });
          continue;
        }
      }
      rejected.push({ id: nodeId, reason: 'already_connected' });
      continue;
    }
    if (!canConnect(source, target)) {
      rejected.push({ id: nodeId, reason: 'type_contract' });
      continue;
    }
    if (addSupply(nodeId)) seenSources.add(nodeId);
  }

  // 本地上传：全部可用文件都在当前节点左侧创建导入型上游并连线。
  // 产品预期是新建上游节点并连到当前节点，而非把所选文件 patch 进当前卡片。
  const usableFiles = usableMediaFiles(input.localFiles, rejected)
    .filter((file) => {
      if (acceptedTypes && !acceptedTypes.has(file.materialType)) {
        rejected.push({ id: file.id, reason: 'unsupported' });
        return false;
      }
      return true;
    });

  let upstreamIndex = 0;
  for (const file of usableFiles) {
    const node = createPickerImportNode(target, upstreamIndex, file);
    if (!canConnect(node, target)) {
      rejected.push({ id: file.id, reason: 'type_contract' });
      continue;
    }
    if (!addSupply(node.id)) continue;
    addNodes.push(node);
    seenSources.add(node.id);
    upstreamIndex += 1;
  }

  const remainingStandby = standby.filter(edgeId => !reactivatedEdges.has(edgeId));
  const nodePatches: CanvasInputNodePatch[] | undefined = pinnedBindings
    ? [{ nodeId: input.targetNodeId, data: { slotBindings: pinnedBindings,
      ...(remainingStandby.length !== standby.length ? { slotStandbyEdgeIds: remainingStandby } : {}) } }]
    : undefined;
  const hasWork = addNodes.length > 0 || addEdges.length > 0 || Boolean(nodePatches);
  return {
    hasWork,
    rejected,
    ...(nodePatches ? { nodePatches } : {}),
    addNodes: addNodes.length > 0 ? addNodes : undefined,
    addEdges: addEdges.length > 0 ? addEdges : undefined,
  };
}

/** Replace one current occupant atomically while retaining every supply edge. */
function planNamedOccupantReplacement(input: ResourcePickerCommitInput): ResourcePickerCommitPlan {
  const target = input.nodes.find((node) => node.id === input.targetNodeId);
  const slot = input.targetSlot;
  const bindings = target ? nodeData(target).slotBindings as SlotBindings | undefined : undefined;
  const ordered = target && orderedSlotState(input, target, slot);
  const occupants = ordered?.occupants ?? (slot ? bindings?.[slot] : undefined);
  const index = occupants?.findIndex((item) => item.edgeId === input.replaceEdgeId) ?? -1;
  if (!target || !slot || !occupants || index < 0) {
    return { hasWork: false, rejected: [{ id: input.replaceEdgeId!, reason: 'missing' }] };
  }
  if (input.selectedCanvasNodeIds.length + input.localFiles.length !== 1) {
    return { hasWork: false, rejected: [{ id: target.id, reason: 'unsupported' }] };
  }
  const selectedId = input.selectedCanvasNodeIds[0];
  if (selectedId && occupants.some((item) => item.sourceNodeId === selectedId)) {
    return { hasWork: false, rejected: [{ id: selectedId, reason: 'already_connected' }] };
  }
  // Reuse source/file validation, but omit slot hints: the explicit patch owns placement.
  const plan = planResourcePickerCommit({ ...input, replaceEdgeId: undefined,
    targetSlot: undefined, targetSlotIndex: undefined, mode: 'add' });
  const existingEdge = selectedId ? input.edges.find((edge) => edge.target === target.id && edge.source === selectedId) : undefined;
  const source = selectedId ? input.nodes.find((node) => node.id === selectedId) : plan.addNodes?.[0];
  if (!source || (input.acceptedTypes?.length && !input.acceptedTypes.includes(String(nodeData(source).materialType)))) {
    return { hasWork: false, rejected: [{ id: selectedId ?? target.id, reason: 'unsupported' }] };
  }
  if (!existingEdge && (!plan.hasWork || plan.rejected.length)) return plan;
  const newEdges = plan.addEdges?.map(normalizeCanvasEdge);
  const edge = existingEdge ?? newEdges?.[0];
  if (!edge) return { hasWork: false, rejected: [{ id: source.id, reason: 'missing' }] };
  const next = occupants.map((item, position) => ({
    ...(position === index ? { sourceNodeId: source.id, edgeId: edge.id } : item),
    ordinal: ordered ? resolveSlotOccupantOrdinal(item, ordered.feed.get(item.edgeId)) : item.ordinal ?? position,
    pinned: true,
  }));
  return { hasWork: true, rejected: [], addNodes: plan.addNodes, addEdges: newEdges,
    nodePatches: [{ nodeId: target.id, data: { slotBindings: { ...bindings, [slot]: next },
      slotStandbyEdgeIds: [...new Set([
        ...(Array.isArray(target.data.slotStandbyEdgeIds) ? target.data.slotStandbyEdgeIds.filter((id): id is string => typeof id === 'string') : []),
        input.replaceEdgeId!,
      ])].filter((id) => id !== edge.id),
    } }] };
}
