/**
 * Pure contract for the image node `图层分离` (`layer_separation`) inline tool.
 *
 * Zero React/DOM/Node imports. Reads strictly live catalog models declaring a
 * listed `layer_decomposition` operation with `output.type === 'image'` and
 * declared resolution enums (never hardcodes model IDs or credits).
 */

import type {
  CapabilityCatalog,
  CatalogChannelGroupDto,
  CatalogModelDto,
  OperationContractDto,
} from '../api.ts';
import {
  findDefaultChannelGroup,
  isByokGroup,
  isChannelGroupAvailable,
} from '../validation/channelRouting.ts';

export const LAYER_DECOMPOSITION_OPERATION = 'layer_decomposition';
export const LAYER_SEPARATION_ORIGIN = 'image_layer_separation';
export const MAX_LAYER_SEPARATION_BOXES = 16;

export interface LayerSeparationOption {
  value: string;
  label: string;
}

export interface LayerSeparationBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayerSeparationRouting {
  strategy: 'auto';
  channelGroupId: string;
  allowedGroups: string[];
  sourceType: 'official';
}

export interface ResolvedLayerSeparationModel {
  modelId: string;
  label: string;
  operationId: typeof LAYER_DECOMPOSITION_OPERATION;
  routing?: LayerSeparationRouting;
  resolutionOptions: LayerSeparationOption[];
  defaultResolution?: string;
}

export interface LayerSeparationDraft {
  resolution?: string;
  prompt?: string;
}

export type LayerSeparationValidationResult =
  | { ok: true; params: Record<string, string> }
  | {
    ok: false;
    field?: 'resolution';
    reason: 'no_model' | 'invalid_option';
  };

function readResolutionOptions(
  opParams: Record<string, unknown> | undefined,
): { options: LayerSeparationOption[]; defaultValue?: string } {
  const raw = opParams?.resolution as
    | { options?: Array<{ value?: unknown; label?: unknown }>; defaultValue?: unknown }
    | undefined;
  if (!raw || typeof raw !== 'object') return { options: [] };
  const options: LayerSeparationOption[] = [];
  if (Array.isArray(raw.options)) {
    for (const item of raw.options) {
      if (!item || typeof item.value !== 'string' || !item.value.trim()) continue;
      const value = item.value.trim();
      const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : value;
      options.push({ value, label });
    }
  }
  const rawDefault = typeof raw.defaultValue === 'string' ? raw.defaultValue.trim() : '';
  const defaultValue = rawDefault && options.some((opt) => opt.value === rawDefault)
    ? rawDefault
    : options[0]?.value;
  return { options, defaultValue };
}

function isSelectableLayerModel(model: CatalogModelDto): boolean {
  if (model.selectable === false) return false;
  if (model.visible === false) return false;
  if (model.executionStatus === 'unsupported') return false;
  return true;
}

function matchesLayerOp(op: OperationContractDto): boolean {
  if (op.listed === false || op.output?.type !== 'image') return false;
  return op.id === LAYER_DECOMPOSITION_OPERATION
    || (Array.isArray(op.aliases) && op.aliases.includes(LAYER_DECOMPOSITION_OPERATION));
}

function groupSupportsLayerOp(group: CatalogChannelGroupDto, op: OperationContractDto): boolean {
  const allowed = group.constraints?.operations;
  if (!Array.isArray(allowed)) return true;
  if (allowed.includes(LAYER_DECOMPOSITION_OPERATION) || allowed.includes(op.id)) return true;
  return Array.isArray(op.aliases) && op.aliases.some((alias) => allowed.includes(alias));
}

function selectOfficialGroup(
  model: CatalogModelDto,
  op: OperationContractDto,
): { ok: true; group?: CatalogChannelGroupDto } | { ok: false } {
  const groups = Array.isArray(model.channelGroups) ? model.channelGroups : [];
  if (groups.length === 0) return { ok: true };
  const eligible = groups.filter(
    (group) => isChannelGroupAvailable(group)
      && !isByokGroup(group)
      && groupSupportsLayerOp(group, op),
  );
  if (eligible.length === 0) return { ok: false };
  const chosen = findDefaultChannelGroup(eligible) ?? eligible[0];
  return chosen ? { ok: true, group: chosen } : { ok: false };
}

export function listLayerSeparationModels(
  catalog: CapabilityCatalog | null | undefined,
): ResolvedLayerSeparationModel[] {
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const results: ResolvedLayerSeparationModel[] = [];

  for (const model of models) {
    if (!model || !isSelectableLayerModel(model)) continue;
    const ops = Array.isArray(model.operations) ? model.operations : [];
    const matchedOp = ops.find(matchesLayerOp);
    if (!matchedOp) continue;

    const groupChoice = selectOfficialGroup(model, matchedOp);
    if (!groupChoice.ok) continue;

    const opParams = matchedOp.parameters && typeof matchedOp.parameters === 'object'
      ? (matchedOp.parameters as Record<string, unknown>)
      : undefined;
    const resolution = readResolutionOptions(opParams);
    const group = groupChoice.group;

    results.push({
      modelId: model.id,
      label: model.label || model.id,
      operationId: LAYER_DECOMPOSITION_OPERATION,
      ...(group
        ? {
          routing: {
            strategy: 'auto' as const,
            channelGroupId: group.id,
            allowedGroups: [group.id],
            sourceType: 'official' as const,
          },
        }
        : {}),
      resolutionOptions: resolution.options,
      ...(resolution.defaultValue ? { defaultResolution: resolution.defaultValue } : {}),
    });
  }
  return results;
}

export function createInitialLayerSeparationDraft(
  model: ResolvedLayerSeparationModel | null | undefined,
): LayerSeparationDraft {
  if (!model) return {};
  return {
    ...(model.defaultResolution ? { resolution: model.defaultResolution } : {}),
  };
}

export function validateLayerSeparationSelection(
  model: ResolvedLayerSeparationModel | null | undefined,
  draft: LayerSeparationDraft,
): LayerSeparationValidationResult {
  if (!model) return { ok: false, reason: 'no_model' };
  const params: Record<string, string> = {};
  const res = typeof draft.resolution === 'string' ? draft.resolution.trim() : '';
  if (res) {
    if (model.resolutionOptions.length > 0 && !model.resolutionOptions.some((opt) => opt.value === res)) {
      return { ok: false, field: 'resolution', reason: 'invalid_option' };
    }
    params.resolution = res;
  }
  return { ok: true, params };
}

export function normalizeLayerBox(
  box: { x: number; y: number; width: number; height: number },
): { x: number; y: number; width: number; height: number } | null {
  if (
    !Number.isFinite(box.x)
    || !Number.isFinite(box.y)
    || !Number.isFinite(box.width)
    || !Number.isFinite(box.height)
  ) {
    return null;
  }
  const x1 = Math.max(0, Math.min(1, Math.min(box.x, box.x + box.width)));
  const y1 = Math.max(0, Math.min(1, Math.min(box.y, box.y + box.height)));
  const x2 = Math.max(0, Math.min(1, Math.max(box.x, box.x + box.width)));
  const y2 = Math.max(0, Math.min(1, Math.max(box.y, box.y + box.height)));
  const width = Number((x2 - x1).toFixed(4));
  const height = Number((y2 - y1).toFixed(4));
  if (width < 0.02 || height < 0.02) return null;
  return {
    x: Number(x1.toFixed(4)),
    y: Number(y1.toFixed(4)),
    width,
    height,
  };
}

export function buildLayerSeparationPrompt(
  rawPrompt: string | undefined,
  boxes: readonly LayerSeparationBox[],
): string {
  const parts: string[] = [];
  const trimmed = typeof rawPrompt === 'string' ? rawPrompt.trim() : '';
  if (trimmed) parts.push(trimmed);
  if (boxes.length > 0) {
    const regions = boxes.slice(0, MAX_LAYER_SEPARATION_BOXES).map((box, idx) => {
      const left = Math.round(box.x * 100);
      const top = Math.round(box.y * 100);
      const right = Math.round((box.x + box.width) * 100);
      const bottom = Math.round((box.y + box.height) * 100);
      return `[${idx + 1}] (${left}%, ${top}%) - (${right}%, ${bottom}%)`;
    });
    parts.push(`Target bounding regions: ${regions.join('; ')}`);
  }
  return parts.join('\n');
}
