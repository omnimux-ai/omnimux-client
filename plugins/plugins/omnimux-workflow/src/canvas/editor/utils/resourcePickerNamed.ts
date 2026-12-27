/**
 * 命名槽位（Named Well）选材状态解析、意向校验与受检变更生成（L2）。
 */

import type { Edge } from '@xyflow/react';
import { validateCanvasConnectionStructure } from '../../../shared/graph/canvasConnectionStructure.ts';
import { resolveNodeKind } from '../../../shared/graph/materialNode.ts';
import {
  planCanvasInputMutation,
  type CanvasInputMutation,
  type CanvasInputMutationState,
  type CanvasInputSelectionRequest,
  type CanvasMutationRuntimeContext,
  type CanvasNode,
} from '../../../shared/graph/canvasInputMutationGateway.ts';
import { readNodeInputSource } from '../../../shared/graph/nodeInputSource.ts';
import { deriveImageGenerationLayout } from '../../../shared/graph/feedSlot/imageGeneration.ts';
import { resolveSlotOccupantOrdinal, type SlotSelection } from '../../../shared/graph/feedSlot/assembleEffectiveInputs.ts';
import { readVideoOperationDraft, readVideoSlotDrafts, videoSlotDraftKey } from '../../../shared/graph/feedSlot/videoSlotDrafts.ts';
import { buildCanvasUpstreamFingerprint, readCanvasParams } from '../../../shared/graph/canvasInputSources.ts';
import { narrowCatalogByRouting, resolveEffectiveVideoOperation } from '../../../shared/validation/lineConstraints.ts';
import {
  buildContractView,
  canonicalJson,
  resolveModelView,
  type UpstreamAssetFingerprint,
} from '../../../shared/validation/compatKernel.ts';
import { projectCanvasInputSources } from '../../../shared/graph/feedSlot/legacyH3Slots.ts';
import { readPreferredOperationId } from '../../../shared/validation/operationUi.ts';
import { parseModelAndGroup } from '../../../shared/validation/channelRouting.ts';
import { readVisualLineSelection } from '../../../shared/validation/executionReadiness.ts';
import { resolveInputAssignment } from '../../../shared/validation/inputAssignment.ts';
import {
  captureSlotIntent,
  readSlotIntent,
  validateSlotIntent,
  type SlotIntent,
  type SlotIntentState,
  type SlotIntentTarget,
} from '../../../shared/validation/slotIntent.ts';
import type { SlotBindings, SlotConflict, SlotOccupant } from '../../../shared/graph/feedSlot/index.ts';
import { extensionOf, looksAbsolutePath } from '../../../shared/localMedia.ts';
import { normalizeCanvasEdge } from '../../../shared/graph/canvasConnectionUtils.ts';
import {
  IMPORTABLE_TYPES,
  asMaterialType,
  edgeDraft,
  toCanvasResourceItem,
  type CanvasResourceItem,
  type ImportFileDraft,
  type PickerSelections,
} from './resourcePickerShared.ts';
import { createPickerImportNode } from './resourcePickerImport.ts';
import { managedPickerGroup } from './resourcePickerLayout.ts';

export type NamedPickerState = SlotIntentState & {
  target: CanvasNode;
  graph: CanvasInputMutationState;
  supply: ReturnType<typeof buildCanvasUpstreamFingerprint>['assets'];
  currentRecords: SlotSelection[];
  saved: SlotBindings | undefined;
  conflicts: SlotConflict[] | undefined;
  standby: readonly string[];
  videoDraftKey?: string;
};

/** Resolve the saved line and actual operation before looking at a named well. */
export function namedPickerState(graph: CanvasInputMutationState, targetNodeId: string,
  { catalog: directory }: CanvasMutationRuntimeContext): NamedPickerState | undefined {
  const target = graph.nodes.find(node => node.id === targetNodeId);
  if (!target || target.type !== 'material' || resolveNodeKind(target.data) !== 'generate') return;
  const params = readCanvasParams(target);
  const { modelId, group: inlineGroup } = parseModelAndGroup(params.model);
  if (!modelId) return;
  const outputType = String(target.data.materialType ?? '');
  const catalog = narrowCatalogByRouting(directory, params.model, params.routing, params);
  const model = catalog?.models?.find(row => row.id === modelId || row.aliases?.includes(modelId));
  if (model?.visible === false || model?.selectable === false) return;
  const line = readVisualLineSelection(directory, params);
  if (line?.message) return;
  const managed = managedPickerGroup(target, { catalog: directory }, params);
  const variant = managed ? resolveEffectiveVideoOperation(managed.group, params.operation, params) : undefined;
  if (managed && !variant) return;
  const projected = projectCanvasInputSources(targetNodeId, target.data, graph.nodes, graph.edges, catalog,
    resolveModelView(buildContractView(catalog), modelId));
  const { fingerprint } = projected;
  const saved = variant ? readVideoOperationDraft(projected.data, variant) : projected.data.slotBindings as SlotBindings | undefined;
  const conflicts = variant ? undefined : projected.data.slotConflicts as SlotConflict[] | undefined;
  const standby = (projected.data.slotStandbyEdgeIds ?? []) as string[];
  const autoOperationId = projected.data.autoOperationId as string | null | undefined;
  const preferredOperationId = readPreferredOperationId(params, autoOperationId);
  const args = { catalog, modelId, outputType, fingerprint, params, preferredOperationId, autoOperationId, slotBindings: saved,
    slotConflicts: conflicts, ignoredEdgeIds: standby, inputBindingVersion: projected.data.inputBindingVersion as number | undefined };
  const assignment = resolveInputAssignment({ ...args, forceOperationId: variant?.id });
  if (!assignment.modelId || !assignment.operationId) return;
  // Image generation has a declared reference well and derives its mode from consumed reference images.
  const imageLayout = outputType === 'image' && !assignment.layout.slots.some(slot => slot.type === 'image')
    ? deriveImageGenerationLayout(catalog, assignment.modelId, assignment.operationId) : undefined;
  const referenceAssignment = imageLayout?.displayOnlyFromOperation
    ? resolveInputAssignment({ ...args, forceOperationId: imageLayout.displayOnlyFromOperation }) : assignment;
  const operation = variant ?? model?.operations?.find(row => row.id === assignment.operationId);
  return { target, graph, supply: fingerprint.assets, saved, conflicts, standby, videoDraftKey: videoSlotDraftKey(variant),
    context: {
      targetNodeId, modelId: assignment.modelId, operationId: assignment.operationId,
      routing: canonicalJson([params.routing, inlineGroup, line?.selected?.id, managed?.group?.id]),
      mode: canonicalJson([params.operation, operation?.modeKind, params.mode, params.generationType,
        params.referenceTaskType, params.resolution, params.quality, params.size, target.data.autoOperationId]),
      contractFingerprint: canonicalJson([assignment.contractFingerprint, referenceAssignment.contractFingerprint,
        managed?.group?.effectiveVersion, operation?.gatewayProtocol]),
    },
    layout: imageLayout ?? assignment.layout, records: referenceAssignment.records, currentRecords: assignment.records,
  };
}

export function openNamedPicker(state: NamedPickerState, request: SlotIntentTarget & { operationId?: string }): SlotIntent | undefined {
  if (request.operationId && request.operationId !== state.context.operationId) return;
  return captureSlotIntent(state, request);
}

type NamedPickerSelection = NonNullable<CanvasInputSelectionRequest['selections']>[number];
type NamedPickerChoice = { candidate: UpstreamAssetFingerprint; file?: ImportFileDraft };

function pickCanvasSource(state: NamedPickerState, intent: SlotIntent, selection: NamedPickerSelection): NamedPickerChoice | { reasonCode: string } {
  const node = state.graph.nodes.find(item => item.id === selection.sourceNodeId);
  if (!node) return { reasonCode: 'input_unavailable' };
  const source = readNodeInputSource(node);
  if (source.availability !== 'ready') return { reasonCode: source.availability === 'waiting' ? 'input_waiting' : 'input_unavailable' };
  if (!source.outputId || selection.outputId !== source.outputId) return { reasonCode: 'input_changed' };
  if (selection.targetSlot && selection.targetSlot !== intent.slot || selection.role && selection.role !== intent.role) {
    return { reasonCode: 'role_conflict' };
  }
  const edge = edgeDraft(node.id, state.target.id);
  const connected = state.supply.filter(asset => asset.sourceNodeId === node.id);
  const supportsSlot = (slot?: string, role?: string) => (!slot || slot === intent.slot) && (!role || role === intent.role);
  const saved = [...Object.entries(state.saved ?? {}).flatMap(([slot, values]) => values.map(occupant => ({ slot, occupant }))),
    ...(state.conflicts ?? [])].filter(({ occupant }) => occupant.sourceNodeId === node.id && (occupant.pinned || occupant.use === 'inactive'));
  const existing = connected.find(asset => supportsSlot(asset.targetSlot, asset.role)
    && saved.filter(({ occupant }) => occupant.edgeId === asset.edgeId).every(({ slot, occupant }) => supportsSlot(slot, occupant.role)));
  if (!existing && connected.length) return { reasonCode: 'role_conflict' };
  if (!existing) {
    const structure = validateCanvasConnectionStructure(edge, state.graph.nodes, state.graph.edges);
    if (!structure.valid) return { reasonCode: structure.reasonCode ?? 'type_contract' };
  }
  const media = source.output.mediaAssets?.[0];
  const declared = media?.path ?? media?.relativePath ?? media?.url.split(/[?#]/, 1)[0] ?? '';
  return { candidate: { ...existing, sourceNodeId: source.nodeId, outputId: source.outputId, type: source.materialType,
    availability: source.availability, ...source.metadata,
    declaredExtension: source.metadata?.declaredExtension ?? existing?.declaredExtension ?? extensionOf(declared),
    targetSlot: intent.slot, role: intent.role } };
}

export function checkNamedPickerSelection(state: NamedPickerState, intent: SlotIntent, selections: readonly NamedPickerSelection[],
  files: readonly ImportFileDraft[], partial = false): { choices: NamedPickerChoice[]; reasonCode?: never } | { reasonCode: string; choices?: never } {
  const choices: NamedPickerChoice[] = [];
  for (const selection of selections) {
    const choice = pickCanvasSource(state, intent, selection);
    if ('reasonCode' in choice) return choice;
    choices.push(choice);
  }
  for (const file of files) {
    const isProject = 'relativePath' in file;
    const hasIdentity = isProject
      ? Boolean(file.workspaceId && file.relativePath)
      : looksAbsolutePath(file.realPath);
    if (!hasIdentity || !IMPORTABLE_TYPES.includes(file.materialType)
      || file.materialType === 'document' && !file.documentText) return { reasonCode: 'input_unavailable' };
    const sourceKey = isProject
      ? `project:${file.workspaceId}:${file.relativePath}:${file.sha256 ?? ''}`
      : `local:${file.fileRevision ?? file.realPath}`;
    choices.push({ file, candidate: {
      sourceNodeId: sourceKey, outputId: 'current', type: file.materialType, availability: 'ready',
      mimeType: file.mime, declaredExtension: extensionOf(file.name), sizeBytes: file.size ?? undefined, durationSec: file.durationSec ?? undefined,
    } });
  }
  const verdict = validateSlotIntent(state, intent, choices.map(choice => choice.candidate), { partial });
  return verdict.accepted ? { choices } : { reasonCode: verdict.reasonCode };
}

/** Convert validated intent into one normal graph mutation and verify its real assignment. */
export function planNamedPickerMutation(state: NamedPickerState, intent: SlotIntent, selections: readonly NamedPickerSelection[],
  files: readonly ImportFileDraft[], runtime: CanvasMutationRuntimeContext): { mutation?: CanvasInputMutation; reasonCode?: string } {
  const checked = checkNamedPickerSelection(state, intent, selections, files);
  if (!checked.choices) return { reasonCode: checked.reasonCode };
  const slot = readSlotIntent(state, intent);
  if (!slot.accepted) return { reasonCode: slot.reasonCode };
  const { graph, target } = state;
  const addNodes: CanvasNode[] = [];
  const addEdges: Edge[] = [];
  const explicit: SlotBindings = { ...state.saved };
  const standby = new Set(state.standby);
  const records = state.records.filter(record => record.slot.slot === slot.spec.slot);
  const savedInSlot = explicit[slot.spec.slot] ?? [];
  const savedByEdge = new Map(savedInSlot.map(occupant => [occupant.edgeId, occupant]));
  const ranks = new Map(records.map(record => [record.occupant.edgeId, resolveSlotOccupantOrdinal(record.occupant, record.asset)]));
  let ordinal = Math.max(-1, ...ranks.values(), ...savedInSlot.map(occupant => occupant.ordinal ?? -1)) + 1;
  const newBindings: SlotOccupant[] = [];
  const replacedId = slot.replacement?.occupant.edgeId;
  for (const { candidate, file } of checked.choices) {
    const imported = file ? createPickerImportNode(target, addNodes.length, file) : undefined;
    if (imported) addNodes.push(imported);
    const newSource = imported ? readNodeInputSource(imported) : undefined;
    if (newSource && newSource.availability !== 'ready') return { reasonCode: 'input_unavailable' };
    const sourceNodeId = newSource?.nodeId ?? candidate.sourceNodeId;
    const outputId = newSource?.outputId ?? candidate.outputId;
    const newEdge = candidate.edgeId ? undefined : normalizeCanvasEdge(edgeDraft(sourceNodeId, target.id));
    if (newEdge) addEdges.push(newEdge);
    const edgeId = candidate.edgeId ?? newEdge!.id;
    standby.delete(edgeId);
    const previous = replacedId ?? edgeId;
    newBindings.push({ sourceNodeId, edgeId, outputId, role: slot.spec.role, pinned: true, use: 'active',
      ordinal: ranks.get(previous) ?? savedByEdge.get(previous)?.ordinal ?? ordinal++ });
  }
  const selectedEdges = new Set(newBindings.map(occupant => occupant.edgeId));
  explicit[slot.spec.slot] = [...savedInSlot.filter(occupant => occupant.edgeId !== replacedId && !selectedEdges.has(occupant.edgeId)), ...newBindings];
  const priorConflicts = state.videoDraftKey ? target.data.slotConflicts as SlotConflict[] | undefined : state.conflicts;
  const data = {
    slotBindings: explicit, slotStandbyEdgeIds: [...standby],
    slotConflicts: (priorConflicts ?? []).filter(({ slot, occupant }) => slot !== intent.slot
      || occupant.edgeId !== replacedId && !selectedEdges.has(occupant.edgeId)),
    ...(state.videoDraftKey ? { videoSlotDrafts: { ...readVideoSlotDrafts(target.data.videoSlotDrafts), [state.videoDraftKey]: explicit } } : {}),
  };
  const mutation: CanvasInputMutation = {
    addNodes, addEdges,
    ...(target.data.materialType !== 'image' ? { preserveOperation: { targetNodeId: target.id, operationId: intent.operationId } } : {}),
    nodePatches: [{ nodeId: target.id, data }],
  };
  let plan = planCanvasInputMutation(graph, mutation, runtime);
  if (plan.status !== 'allowed') return { reasonCode: plan.reasonCode };
  let updated = namedPickerState(plan, target.id, runtime);
  // Retain the replaced edge as ordinary supply unless filling would immediately consume it again.
  if (replacedId && updated?.currentRecords.some(record => record.occupant.edgeId === replacedId && record.state !== 'inactive')) {
    data.slotStandbyEdgeIds = [...standby, replacedId];
    plan = planCanvasInputMutation(graph, mutation, runtime);
    if (plan.status !== 'allowed') return { reasonCode: plan.reasonCode };
    updated = namedPickerState(plan, target.id, runtime);
  }
  if (!updated || updated.context.modelId !== intent.modelId || updated.context.routing !== intent.routing
    || (target.data.materialType !== 'image' && updated.context.operationId !== intent.operationId)
    || !newBindings.every(occupant => updated.currentRecords.some(record => record.state === 'ready'
      && record.slot.slot === slot.spec.slot && record.slot.role === intent.role && record.occupant.edgeId === occupant.edgeId
      && record.occupant.outputId === occupant.outputId))) return { reasonCode: 'input_changed' };
  return { mutation };
}

export function listNamedPickerResources(state: NamedPickerState, intent: SlotIntent,
  selected: PickerSelections = [], files: ImportFileDraft[] = []): CanvasResourceItem[] {
  const slot = readSlotIntent(state, intent);
  if (!slot.accepted) return [];
  const items: CanvasResourceItem[] = [];
  for (const node of state.graph.nodes) {
    if (node.id === state.target.id || node.type !== 'material') continue;
    const source = readNodeInputSource(node);
    const type = asMaterialType(source.materialType);
    if (!source.outputId || !type) continue;
    const selection = { sourceNodeId: source.nodeId, outputId: source.outputId, targetSlot: intent.slot, role: intent.role };
    const next = intent.replacement ? [selection] : [...selected.filter(item => item.sourceNodeId !== source.nodeId), selection];
    const checked = checkNamedPickerSelection(state, intent, next, intent.replacement ? [] : files, true);
    if (!checked.choices) continue;
    items.push(toCanvasResourceItem(node, source, type, state.supply.some(asset => asset.sourceNodeId === source.nodeId)));
  }
  return items;
}
