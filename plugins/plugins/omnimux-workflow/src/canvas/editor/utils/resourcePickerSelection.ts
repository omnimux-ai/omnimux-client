/**
 * 画布可选资源列举与严格选材变更协调（L3）。
 */

import type { Edge } from '@xyflow/react';
import {
  planCanvasInputMutation,
  planCanvasInputSelection,
  validateCanvasInputSelection,
  type CanvasInputMutation,
  type CanvasInputMutationState,
  type CanvasInputSelectionRequest,
  type CanvasInputSelectionVerdict,
  type CanvasMutationRuntimeContext,
  type CanvasNode,
} from '../../../shared/graph/canvasInputMutationGateway.ts';
import { readNodeInputSource } from '../../../shared/graph/nodeInputSource.ts';
import { resolveSlotOccupantOrdinal, type SlotSelection } from '../../../shared/graph/feedSlot/assembleEffectiveInputs.ts';
import { readVideoOperationDraft, readVideoSlotDrafts, videoSlotDraftKey } from '../../../shared/graph/feedSlot/videoSlotDrafts.ts';
import type { SlotBindings, SlotConflict } from '../../../shared/graph/feedSlot/index.ts';
import type { SlotIntent } from '../../../shared/validation/slotIntent.ts';
import { normalizeCanvasEdge } from '../../../shared/graph/canvasConnectionUtils.ts';
import {
  asMaterialType,
  canConnect,
  edgeDraft,
  incomingSourceIds,
  nodeData,
  toCanvasResourceItem,
  type CanvasResourceItem,
  type ImportFileDraft,
  type PickerSelections,
} from './resourcePickerShared.ts';
import { createPickerImportNode, usableMediaFiles } from './resourcePickerImport.ts';
import {
  acceptsPickerSource,
  resourcePickerInputs,
  resourcePickerReferenceGroup,
  routePickerReferences,
} from './resourcePickerLayout.ts';
import {
  listNamedPickerResources,
  namedPickerState,
  openNamedPicker,
  type NamedPickerState,
} from './resourcePickerNamed.ts';

export function listCanvasResources(
  nodes: CanvasNode[],
  edges: Edge[],
  targetNodeId: string,
  context: CanvasMutationRuntimeContext = {},
  selectionTarget?: { targetSlot?: string; role?: string; replaceEdgeId?: string; replaceSlot?: string;
    referenceSlots?: string[]; selections?: PickerSelections; localFiles?: ImportFileDraft[];
    named?: { state: NamedPickerState | undefined; intent: SlotIntent } },
): CanvasResourceItem[] {
  const graph = { nodes, edges };
  if (selectionTarget?.named) {
    const { state, intent } = selectionTarget.named;
    return state ? listNamedPickerResources(state, intent, selectionTarget.selections, selectionTarget.localFiles) : [];
  }
  if (selectionTarget?.targetSlot && !selectionTarget.referenceSlots) {
    const state = namedPickerState(graph, targetNodeId, context);
    if (state) {
      const intent = openNamedPicker(state, { slot: selectionTarget.targetSlot, role: selectionTarget.role,
        replaceEdgeId: selectionTarget.replaceEdgeId });
      return intent ? listNamedPickerResources(state, intent, selectionTarget.selections, selectionTarget.localFiles) : [];
    }
  }
  const group = selectionTarget?.referenceSlots && resourcePickerReferenceGroup(graph, targetNodeId, context,
    selectionTarget.referenceSlots);
  const picker = selectionTarget?.referenceSlots ? group : resourcePickerInputs(graph, targetNodeId, context);
  if (!picker) return [];
  const { layout, target, display, managed } = picker;
  const bindings = managed ? display.bindings : (target.data.slotBindings ?? {}) as SlotBindings;
  const slots = group
    ? group.slots.map(item => item.spec)
    : layout.slots.filter(slot => !selectionTarget?.targetSlot || slot.slot === selectionTarget.targetSlot);
  const connected = incomingSourceIds(edges, targetNodeId);
  const items: CanvasResourceItem[] = [];
  for (const node of nodes) {
    if (node.id === targetNodeId) continue;
    if (node.type && node.type !== 'material') continue;
    const data = nodeData(node);
    const materialType = asMaterialType(data.materialType);
    if (!materialType) continue;
    const source = readNodeInputSource(node);
    if (source.availability !== 'ready' || !source.outputId) continue;
    const matchingSlots = slots.filter(slot => slot.type === materialType
      && (!(group || selectionTarget?.targetSlot) || acceptsPickerSource(slot, source)));
    if (!matchingSlots.length) continue;
    const inUse = group ? group.inUse.has(node.id) : matchingSlots.some(slot => bindings[slot.slot]?.some(item => item.use !== 'inactive'
      && item.sourceNodeId === source.nodeId && (item.role ?? slot.role) === slot.role
      && edges.some(edge => edge.id === item.edgeId && edge.source === source.nodeId && edge.target === targetNodeId)));
    const selected = selectionTarget?.selections ?? [];
    const candidateRequest = { targetNodeId, chosenOperationId: layout.operationId,
      selections: [...selected.filter(item => item.sourceNodeId !== source.nodeId), {
        sourceNodeId: source.nodeId, outputId: source.outputId,
        targetSlot: selectionTarget?.targetSlot, role: selectionTarget?.role,
      }], replaceEdgeId: selectionTarget?.replaceEdgeId, replaceSlot: selectionTarget?.replaceSlot };
    const referenceRoute = group && !inUse ? routePickerReferences(group.slots, nodes, group.inUse, candidateRequest.selections,
      selectionTarget?.localFiles ?? [], group.typeRemaining) : undefined;
    const candidate = !group && picker.qualified
      ? (inUse ? { status: 'allowed', verdict: validateCanvasInputSelection(graph, candidateRequest, context) }
        : planPickerSelectionMutation(graph, candidateRequest, context)) : undefined;
    const selectable = group ? !referenceRoute?.reasonCode && canConnect(node, group.target)
      : candidate ? candidate.status === 'allowed' && candidate.verdict?.accepts === true : true;
    items.push(toCanvasResourceItem(node, source, materialType, connected.has(node.id), {
      inUse, selectable, reasonCode: referenceRoute?.reasonCode ?? candidate?.verdict?.reasonCode
        ?? (candidate && 'reasonCode' in candidate ? candidate.reasonCode : undefined),
    }));
  }
  return items;
}

function includesReferenceSelections(records: SlotSelection[], selections: PickerSelections): boolean {
  return selections.every(selection => records.some(record => record.state === 'ready'
    && record.occupant.sourceNodeId === selection.sourceNodeId && record.occupant.outputId === selection.outputId
    && record.slot.slot === selection.targetSlot));
}

function planLegacyReferencePickerMutation(current: CanvasInputMutationState,
  group: NonNullable<ReturnType<typeof resourcePickerReferenceGroup>>, selections: PickerSelections, addNodes: CanvasNode[],
  context: CanvasMutationRuntimeContext) {
  const { target, display } = group;
  const bindings: SlotBindings = Object.fromEntries(Object.entries(display.bindings).map(([name, values]) => [name, [...values]]));
  const standby = new Set((target.data.slotStandbyEdgeIds ?? []) as string[]);
  const newEdges: Edge[] = [];
  let ordinal = display.records.reduce((max, record) =>
    Math.max(max, resolveSlotOccupantOrdinal(record.occupant, record.asset)), -1) + 1;
  for (const selection of selections) {
    const existing = current.edges.find(edge => edge.source === selection.sourceNodeId && edge.target === target.id);
    const edge = existing ?? normalizeCanvasEdge(edgeDraft(selection.sourceNodeId, target.id));
    if (!existing) newEdges.push(edge);
    const slot = selection.targetSlot!;
    bindings[slot] = [...(bindings[slot] ?? []).filter(occupant => occupant.edgeId !== edge.id),
      { sourceNodeId: selection.sourceNodeId, edgeId: edge.id, outputId: selection.outputId, ordinal: ordinal++, pinned: true }];
    standby.delete(edge.id);
  }
  const mutation: CanvasInputMutation = {
    addNodes,
    addEdges: newEdges,
    nodePatches: [{ nodeId: target.id, data: {
      slotBindings: bindings, slotConflicts: display.conflicts, slotStandbyEdgeIds: [...standby],
    } }],
  };
  const plan = planCanvasInputMutation(current, mutation, context);
  if (plan.status !== 'allowed') return { status: plan.status, reasonCode: plan.reasonCode };
  const updated = resourcePickerInputs(plan, target.id, context);
  if (!updated || updated.layout.operationId !== group.layout.operationId
    || !includesReferenceSelections(updated.display.records, selections)) {
    return { status: 'rejected' as const, reasonCode: 'input_changed' };
  }
  return { status: plan.status, mutation };
}

/** Stage local files as upstream nodes and run the same strict selection as canvas assets. */
export function planPickerSelectionMutation(current: CanvasInputMutationState, request: CanvasInputSelectionRequest,
  context: CanvasMutationRuntimeContext, local?: { files: ImportFileDraft[]; targetSlot?: string; referenceSlots?: string[] }): {
  status: 'allowed' | 'rejected' | 'configuration_error'; reasonCode?: string;
  mutation?: CanvasInputMutation; verdict?: CanvasInputSelectionVerdict;
} {
  const group = local?.referenceSlots ? resourcePickerReferenceGroup(current, request.targetNodeId, context, local.referenceSlots) : undefined;
  if (local?.referenceSlots && (!group || request.chosenOperationId && request.chosenOperationId !== group.layout.operationId)) {
    return { status: 'rejected', reasonCode: 'input_changed' };
  }
  const files = local?.files.length ? usableMediaFiles(local.files, []) : [];
  if (files.length !== (local?.files.length ?? 0)) return { status: 'rejected', reasonCode: 'input_unavailable' };
  const selections = [...(request.selections ?? [])];
  const target = group?.target ?? current.nodes.find(node => node.id === request.targetNodeId);
  if (!target) return { status: 'rejected', reasonCode: 'missing_node' };
  if (files.length && !group && !local?.targetSlot) return { status: 'rejected', reasonCode: 'role_required' };
  const routed = group && routePickerReferences(group.slots, current.nodes, group.inUse, selections, files, group.typeRemaining);
  if (routed?.reasonCode) return { status: 'rejected', reasonCode: routed.reasonCode };
  const slotNames = routed?.slotNames;
  const canvasCount = selections.length;
  if (slotNames) {
    for (const [index, selection] of selections.entries()) {
      selections[index] = { sourceNodeId: selection.sourceNodeId, outputId: selection.outputId, targetSlot: slotNames[index] };
    }
  }
  const addNodes = files.map((file, index) => createPickerImportNode(target, index, file));
  for (const [index, node] of addNodes.entries()) {
    const source = readNodeInputSource(node);
    if (!source.outputId) return { status: 'rejected', reasonCode: 'input_unavailable' };
    selections.push({ sourceNodeId: source.nodeId, outputId: source.outputId,
      targetSlot: slotNames ? slotNames[canvasCount + index] : local?.targetSlot });
  }
  if (group && !group.qualified) {
    return planLegacyReferencePickerMutation(current, group, selections, addNodes, context);
  }
  request = { ...request, selections };
  let stagedTarget = target;
  const draftKey = videoSlotDraftKey(group?.variant);
  if (group && draftKey && group.display.records.some(record => record.occupant.ordinal === undefined)) {
    // Historical drafts used feed order until a picker stored explicit positions.
    const order = new Map(group.display.records.map(record => [record.occupant.edgeId, resolveSlotOccupantOrdinal(record.occupant, record.asset)]));
    const existing = readVideoOperationDraft(target.data, group.variant);
    const ranked = Object.fromEntries(Object.entries(existing).map(([slot, occupants]) => [slot,
      occupants.map(occupant => ({ ...occupant, ordinal: occupant.ordinal ?? order.get(occupant.edgeId) }))]));
    stagedTarget = { ...target, data: { ...target.data,
      videoSlotDrafts: { ...readVideoSlotDrafts(target.data.videoSlotDrafts), [draftKey]: ranked },
    } };
  }
  const draft = addNodes.length || stagedTarget !== target
    ? { ...current, nodes: [...current.nodes.map(node => node === target ? stagedTarget : node), ...addNodes] } : current;
  const plan = planCanvasInputSelection(draft, request, context);
  if (plan.status !== 'allowed') return { status: plan.status, reasonCode: plan.reasonCode };
  // An image selection may switch the node's operation in the same atomic
  // mutation; validate against the planned operation, not the pre-selection one.
  const plannedParams = plan.nodes.find((node) => node.id === request.targetNodeId)?.data.params as Record<string, unknown> | undefined;
  const plannedOperationId = typeof plannedParams?.operation === 'string' && plannedParams.operation
    ? plannedParams.operation : request.chosenOperationId;
  const effectiveRequest = plannedOperationId !== request.chosenOperationId
    ? { ...request, chosenOperationId: plannedOperationId }
    : request;
  const verdict = validateCanvasInputSelection(plan, effectiveRequest, context, { strictAssignments: plan.strictAssignments });
  // The selection endpoint alone verifies the unique saved binding and reduction.
  // Apply only its binding result, without claiming the remaining graph is ready.
  if (request.setUse?.use === 'inactive' && !request.replaceEdgeId && !(request.selections?.length)) {
    const updated = plan.nodes.find(node => node.id === request.targetNodeId)!;
    const { slot, edgeId } = request.setUse;
    const conflicts = (target.data.slotConflicts ?? []) as SlotConflict[];
    const reduced = ((updated.data.slotConflicts ?? []) as SlotConflict[])
      .find(conflict => conflict.slot === slot && conflict.occupant.edgeId === edgeId);
    const keptConflicts = conflicts.filter(conflict => conflict.slot !== slot || conflict.occupant.edgeId !== edgeId);
    if (reduced) keptConflicts.push(reduced);
    return { status: 'allowed', verdict, mutation: {
      nodePatches: [{ nodeId: target.id, data: { slotBindings: updated.data.slotBindings,
        ...(keptConflicts.length ? { slotConflicts: keptConflicts } : {}),
        ...(updated.data.inputBindingVersion !== target.data.inputBindingVersion
          ? { inputBindingVersion: updated.data.inputBindingVersion } : {}),
      } }],
    } };
  }
  if (!verdict.accepts) return { status: 'rejected', reasonCode: verdict.reasonCode, verdict };
  if (slotNames && !includesReferenceSelections(verdict.records, selections)) {
    return { status: 'rejected', reasonCode: 'input_changed', verdict };
  }
  const nodePatches = plan.nodes.flatMap(node => {
    const previous = draft.nodes.find(item => item.id === node.id);
    return previous && previous.data !== node.data ? [{ nodeId: node.id, data: node.data }] : [];
  });
  // Derived edge mirrors are recomputed by the original gateway after these explicit bindings.
  const addEdges = plan.edges.filter(edge => !current.edges.some(item => item.id === edge.id));
  const removeEdgeIds = current.edges.filter(edge => !plan.edges.some(item => item.id === edge.id)).map(edge => edge.id);
  return { status: 'allowed', verdict, mutation: { nodePatches, addEdges, ...(addNodes.length ? { addNodes } : {}),
    removeEdgeIds: removeEdgeIds.length ? removeEdgeIds : undefined,
    ...(plan.strictAssignments ? { strictAssignments: plan.strictAssignments } : {}),
    strictConsumption: { targetNodeId: effectiveRequest.targetNodeId, chosenOperationId: effectiveRequest.chosenOperationId,
      ...(effectiveRequest.chosenRouteId !== undefined ? { chosenRouteId: effectiveRequest.chosenRouteId } : {}) } } };
}
