/**
 * Pure contract and live-catalog resolver for the audio node `声音克隆`
 * (`voice_clone`) draft shortcut.
 *
 * Zero React/DOM/Node imports. Dynamically discovers listed/executable audio
 * models exposing a `voice_clone` operation with an audio input slot — zero
 * hardcoded model IDs.
 */

import type {
  CapabilityCatalog,
  CatalogChannelGroupDto,
  CatalogModelDto,
  InputSlotDto,
  OperationContractDto,
} from '../api.ts';
import {
  findDefaultChannelGroup,
  isByokGroup,
  isChannelGroupAvailable,
} from '../validation/channelRouting.ts';

export interface VoiceCloneInputSlotSpec {
  slot: string;
  role: string;
}

export interface ResolvedVoiceCloneModel {
  modelId: string;
  label: string;
  operationId: 'voice_clone';
  operationInputs: InputSlotDto[];
  routing?: { mode: 'gateway'; groupId: string };
}

function pickRouting(
  groups: readonly CatalogChannelGroupDto[] | undefined,
): { mode: 'gateway'; groupId: string } | undefined {
  if (!Array.isArray(groups) || groups.length === 0) return undefined;
  const usable = groups.filter((group) => !isByokGroup(group) && isChannelGroupAvailable(group));
  const picked = findDefaultChannelGroup(usable) ?? usable[0];
  if (!picked?.id || picked.id === 'auto') return undefined;
  return { mode: 'gateway', groupId: picked.id };
}

function hasAudioSlot(op: OperationContractDto): boolean {
  return Array.isArray(op.inputs) && op.inputs.some((slot) => slot?.type === 'audio');
}

function isModelUsable(model: CatalogModelDto): boolean {
  if (model.selectable === false || model.visible === false) return false;
  if (model.executionStatus === 'unsupported' || model.executionStatus === 'unverified') return false;
  return true;
}

/** List all live catalog audio models capable of `voice_clone` with an audio input slot. */
export function listVoiceCloneModels(
  catalog: CapabilityCatalog | null | undefined,
): ResolvedVoiceCloneModel[] {
  const models = Array.isArray(catalog?.models) ? catalog!.models! : [];
  const results: ResolvedVoiceCloneModel[] = [];

  for (const model of models) {
    if (!model?.id || !isModelUsable(model)) continue;
    const ops = Array.isArray(model.operations) ? model.operations : [];
    const op = ops.find(
      (candidate) => candidate?.id === 'voice_clone'
        && candidate.listed !== false
        && candidate.output?.type === 'audio'
        && hasAudioSlot(candidate),
    );
    if (!op) continue;
    const routing = pickRouting(model.channelGroups);
    results.push({
      modelId: model.id,
      label: typeof model.label === 'string' && model.label.trim() ? model.label.trim() : model.id,
      operationId: 'voice_clone',
      operationInputs: op.inputs ?? [],
      ...(routing ? { routing } : {}),
    });
  }

  return results;
}

/** Resolve the preferred default `voice_clone` model from the live catalog. */
export function resolveDefaultVoiceCloneModel(
  catalog: CapabilityCatalog | null | undefined,
): ResolvedVoiceCloneModel | null {
  const models = listVoiceCloneModels(catalog);
  if (models.length === 0) return null;
  const preferredId = catalog?.defaultsByOperation?.voice_clone;
  if (preferredId) {
    const match = models.find((m) => m.modelId === preferredId);
    if (match) return match;
  }
  return models[0] ?? null;
}

/** Resolve declared audio slot/role for pinned `slotBindings` (supports `voice_sample` & `reference_audio`). */
export function resolveVoiceCloneInputSlot(
  model: ResolvedVoiceCloneModel | null | undefined,
): VoiceCloneInputSlotSpec {
  const inputs = Array.isArray(model?.operationInputs) ? model!.operationInputs : [];
  const audioSlot = inputs.find((s) => s?.type === 'audio');
  return {
    slot: typeof audioSlot?.slot === 'string' && audioSlot.slot.trim() ? audioSlot.slot.trim() : 'reference_audio',
    role: typeof audioSlot?.role === 'string' && audioSlot.role.trim() ? audioSlot.role.trim() : 'audio_track',
  };
}
