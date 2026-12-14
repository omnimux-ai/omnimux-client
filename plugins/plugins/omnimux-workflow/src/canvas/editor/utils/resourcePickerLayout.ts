/**
 * ResourcePicker 槽位布局推导、引用组配额与二分槽位路由规划（L1）。
 */

import { readNodeInputSource, type NodeInputSource } from '../../../shared/graph/nodeInputSource.ts';
import { deriveSlotLayout } from '../../../shared/graph/feedSlot/deriveSlotLayout.ts';
import { deriveImageGenerationLayout } from '../../../shared/graph/feedSlot/imageGeneration.ts';
import { resolveSlotOperation } from '../../../shared/graph/feedSlot/resolveSlotOperation.ts';
import {
  acceptsFeedAsset,
  remainingSlotCapacity,
  remainingTypeCapacity,
  totalSlotGroupCapacity,
} from '../../../shared/graph/feedSlot/autoFillSlots.ts';
import type { SlotSelection } from '../../../shared/graph/feedSlot/assembleEffectiveInputs.ts';
import { effectiveInputDisplay } from '../../../shared/graph/feedSlot/effectiveInputDisplay.ts';
import { feedFromFingerprint } from '../../../shared/graph/feedSlot/effectiveFingerprint.ts';
import { projectVideoSlotBindings, readVideoOperationDraft } from '../../../shared/graph/feedSlot/videoSlotDrafts.ts';
import { buildCanvasUpstreamFingerprint, readCanvasParams } from '../../../shared/graph/canvasInputSources.ts';
import {
  narrowCatalogByRouting,
  resolveEffectiveVideoGroup,
  resolveEffectiveVideoOperation,
} from '../../../shared/validation/lineConstraints.ts';
import { isMediaInputType } from '../../../shared/validation/compatKernel.ts';
import type {
  CanvasInputMutationState,
  CanvasMutationRuntimeContext,
  CanvasNode,
} from '../../../shared/graph/canvasInputMutationGateway.ts';
import type { SlotBindings, SlotConflict, SlotSpec } from '../../../shared/graph/feedSlot/index.ts';
import { mimeFromFilename } from '../../../shared/localMedia.ts';
import type { ImportFileDraft, PickerSelections, ResourcePickerCommitInput } from './resourcePickerShared.ts';

export type ReferencePickerSlot = { spec: SlotSpec; remaining: number };

export function managedPickerGroup(target: CanvasNode | undefined, context: CanvasMutationRuntimeContext, params = target ? readCanvasParams(target) : {}) {
  return target?.data.materialType === 'video' ? resolveEffectiveVideoGroup(context.catalog, params.model, params.routing) : null;
}

export function usesQualifiedResourcePicker(target: CanvasNode | undefined, context: CanvasMutationRuntimeContext): boolean {
  return target?.data.inputBindingVersion === 1 || Boolean(managedPickerGroup(target, context));
}

/** Current operation candidates are projections of the same strict selection planner. */
function resourcePickerLayout({ nodes, edges }: CanvasInputMutationState, targetNodeId: string, context: CanvasMutationRuntimeContext) {
  const target = nodes.find(node => node.id === targetNodeId);
  const params = target ? readCanvasParams(target) : {};
  const explicitOperation = typeof params.operation === 'string' ? params.operation : '';
  const managed = managedPickerGroup(target, context, params);
  const variant = managed ? resolveEffectiveVideoOperation(managed.group, params.operation, params) : undefined;
  const qualified = Boolean(managed || target?.data.inputBindingVersion === 1);
  const catalog = narrowCatalogByRouting(context.catalog, params.model, params.routing, params);
  const model = typeof params.model === 'string' ? params.model : undefined;
  let operation = managed && !variant ? '' : explicitOperation;
  if (!qualified && !operation) {
    operation = resolveSlotOperation(catalog, model, undefined,
      String(target?.data.materialType ?? ''), buildCanvasUpstreamFingerprint(targetNodeId, nodes, edges)) ?? '';
  }
  const layout = target?.data.materialType === 'image'
    ? (deriveImageGenerationLayout(catalog, model, operation) ?? deriveSlotLayout(catalog, model, operation))
    : deriveSlotLayout(catalog, model, operation);
  return { target, layout, qualified, managed, variant };
}

export function acceptsPickerSource(spec: SlotSpec, source: NodeInputSource): boolean {
  const media = source.output.mediaAssets?.[0];
  const mimeType = source.metadata?.mimeType ?? mimeFromFilename(media?.path ?? media?.relativePath ?? media?.url?.split(/[?#]/, 1)[0] ?? '');
  return source.availability === 'ready' && (!spec.allowedMimes?.length || Boolean(mimeType))
    && acceptsFeedAsset(spec, { ...source.metadata, type: source.materialType, mimeType });
}

export function acceptsPickerFile(spec: SlotSpec, file: ImportFileDraft): boolean {
  const mimeType = file.mime || mimeFromFilename(file.name);
  return (!spec.allowedMimes?.length || Boolean(mimeType))
    && acceptsFeedAsset(spec, { type: file.materialType, mimeType, sizeBytes: file.size ?? undefined, durationSec: file.durationSec ?? undefined });
}

export function resourcePickerInputs(state: CanvasInputMutationState, targetNodeId: string, context: CanvasMutationRuntimeContext) {
  const { target, layout, qualified, managed, variant } = resourcePickerLayout(state, targetNodeId, context);
  if (!target) return undefined;
  const version = qualified ? 1 : undefined;
  const feed = feedFromFingerprint(buildCanvasUpstreamFingerprint(targetNodeId, state.nodes, state.edges), version);
  const bindings = managed ? projectVideoSlotBindings(layout, feed, readVideoOperationDraft(target.data, variant))
    : target.data.slotBindings as SlotBindings | undefined;
  const savedConflicts = managed ? [] : target.data.slotConflicts as SlotConflict[] | undefined;
  const display = effectiveInputDisplay(layout, feed, bindings, savedConflicts, state.edges.filter(edge => edge.target === targetNodeId),
    target.data.slotStandbyEdgeIds as string[] | undefined, version);
  return { target, layout, display, qualified, managed, variant };
}

function occupiesPickerSlot(record: SlotSelection): boolean {
  return record.state === 'ready' || record.state === 'pending' || record.reasonCode === 'input_unavailable';
}

export function resourcePickerSlot(state: CanvasInputMutationState, targetNodeId: string, context: CanvasMutationRuntimeContext,
  slot: string, replaceEdgeId?: string) {
  const inputs = resourcePickerInputs(state, targetNodeId, context);
  const spec = inputs?.layout.slots.find(candidate => candidate.slot === slot);
  if (!inputs || !spec) return undefined;
  const max = spec.type === 'text' && spec.composition ? Infinity : spec.max ?? Infinity;
  const occupants = inputs.display.bindings[slot] ?? [];
  const count = inputs.display.records.filter(record => record.slot.slot === slot && occupiesPickerSlot(record)).length;
  const remaining = replaceEdgeId ? Number(max > 0 && occupants.filter(item => item.edgeId === replaceEdgeId).length === 1)
    : Math.max(0, max - count);
  return { spec, remaining };
}

export function resourcePickerReferenceGroup(state: CanvasInputMutationState, targetNodeId: string,
  context: CanvasMutationRuntimeContext, referenceSlots: readonly string[]) {
  const inputs = resourcePickerInputs(state, targetNodeId, context);
  if (!inputs) return undefined;
  const eligible = inputs.layout.slots.filter(spec => spec.role === 'reference' && isMediaInputType(spec.type)
    && referenceSlots.includes(spec.slot));
  const occupiedRecords = inputs.display.records.filter(occupiesPickerSlot);
  const occupiedByType = new Map<string, number>();
  for (const record of occupiedRecords) {
    occupiedByType.set(record.slot.type, (occupiedByType.get(record.slot.type) ?? 0) + 1);
  }
  const active = occupiedRecords.filter(record => eligible.some(spec => spec.slot === record.slot.slot));
  const slots = eligible.map(spec => {
    const slotOccupied = active.filter(record => record.slot.slot === spec.slot).length;
    return {
      spec,
      remaining: remainingSlotCapacity(inputs.layout, spec, slotOccupied, occupiedByType.get(spec.type) ?? 0),
    };
  });
  const typeRemaining = new Map<string, number>();
  for (const spec of eligible) {
    if (!typeRemaining.has(spec.type)) {
      typeRemaining.set(spec.type, remainingTypeCapacity(inputs.layout, spec.type, occupiedByType.get(spec.type) ?? 0));
    }
  }
  return {
    ...inputs,
    slots,
    typeRemaining,
    totalRemaining: totalSlotGroupCapacity(slots, typeRemaining),
    inUse: new Set(active.map(record => record.occupant.sourceNodeId)),
  };
}

/** Resolve a mixed batch without changing existing bindings. Earlier choices keep their slot unless a later choice needs it. */
export function routePickerReferences(slots: ReferencePickerSlot[], nodes: CanvasNode[], inUse: ReadonlySet<string>,
  selections: PickerSelections, files: ImportFileDraft[], typeRemaining?: ReadonlyMap<string, number>):
  { slotNames: string[]; reasonCode?: never } | { reasonCode: string; slotNames?: never } {
  const seen = new Set(inUse);
  const candidates: ReferencePickerSlot[][] = [];
  for (const selection of selections) {
    if (seen.has(selection.sourceNodeId)) return { reasonCode: 'input_already_bound' };
    const node = nodes.find(item => item.id === selection.sourceNodeId);
    if (!node) return { reasonCode: 'input_unavailable' };
    const source = readNodeInputSource(node);
    if (source.outputId !== selection.outputId) return { reasonCode: 'input_changed' };
    seen.add(selection.sourceNodeId);
    candidates.push(slots.filter(({ spec }) => acceptsPickerSource(spec, source)));
  }
  for (const file of files) candidates.push(slots.filter(({ spec }) => acceptsPickerFile(spec, file)));
  if (candidates.some(options => !options.length)) return { reasonCode: 'role_conflict' };

  const occupants = new Map(slots.map(slot => [slot, [] as number[]]));
  const typeCounts = new Map<string, number>();
  const slotNames: string[] = [];
  const assign = (index: number, visited: Set<ReferencePickerSlot>): boolean => {
    const options = candidates[index]!.filter(slot => !visited.has(slot));
    const direct = options.find(slot => occupants.get(slot)!.length < slot.remaining
      && (typeCounts.get(slot.spec.type) ?? 0) < (typeRemaining?.get(slot.spec.type) ?? Infinity));
    if (direct) {
      occupants.get(direct)!.push(index);
      typeCounts.set(direct.spec.type, (typeCounts.get(direct.spec.type) ?? 0) + 1);
      slotNames[index] = direct.spec.slot;
      return true;
    }
    for (const option of options) {
      if (visited.has(option)) continue;
      visited.add(option);
      const current = occupants.get(option)!;
      const position = current.findIndex(other => assign(other, visited));
      if (position < 0) continue;
      current[position] = index;
      slotNames[index] = option.spec.slot;
      return true;
    }
    return false;
  };
  for (const [index] of candidates.entries()) {
    if (!assign(index, new Set())) return { reasonCode: 'slot_capacity' };
  }
  return { slotNames };
}

export function validatesNamedPickerSelection(input: ResourcePickerCommitInput): boolean {
  if (!input.targetSlot) return true;
  const count = input.selectedCanvasNodeIds.length + input.localFiles.length;
  const slot = resourcePickerSlot(input, input.targetNodeId, { catalog: input.catalog }, input.targetSlot, input.replaceEdgeId);
  return Boolean(slot && count > 0 && count <= Math.min(slot.remaining, input.slotMax ?? Infinity)
    && input.localFiles.every(file => acceptsPickerFile(slot.spec, file))
    && input.selectedCanvasNodeIds.every(id => {
      const node = input.nodes.find(candidate => candidate.id === id);
      return node && acceptsPickerSource(slot.spec, readNodeInputSource(node));
    }));
}

export function resourcePickerContextKey(node: CanvasNode | undefined, context: CanvasMutationRuntimeContext): string {
  const params = node ? readCanvasParams(node) : {};
  const managed = managedPickerGroup(node, context, params);
  const variant = managed ? resolveEffectiveVideoOperation(managed.group, params.operation, params) : undefined;
  return JSON.stringify([node?.data.inputBindingVersion, params.model, params.operation, params.routing, context.catalog?.fingerprint,
    managed?.model.effectiveVideoVersion, managed?.group?.id, variant]);
}
