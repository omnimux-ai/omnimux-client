/**
 * Line-level narrowing of a model declaration.
 *
 * A gateway line (a channel group) may accept far less than the model declares: the
 * per-task line behind Seedance 2.5 takes nine images, no video, one resolution and a
 * fixed length, while the model contract publishes the widest union across all lines.
 * The canvas already renders straight from the contract, so narrowing here — before the
 * declaration reaches slot layout, operation lists or parameter controls — makes every
 * downstream surface correct without touching a single renderer.
 *
 * The contract always wins: a line value the declaration rejects is dropped instead of
 * written, and an empty intersection leaves the declaration untouched rather than
 * producing a parameter with no selectable value.
 */

import { narrowParametersByConstraints } from '../../../lib/generation-core.js';
import type { CapabilityCatalog, CatalogChannelGroupDto, CatalogModelDto, OperationContractDto } from '../api.ts';
import { canonicalJson } from './compatKernel.ts';
import { findDeclaredParameterFailure } from './declaredParameterValidation.ts';
import { findDefaultChannelGroup, findSelectedChannelGroup, isByokGroup, isChannelGroupAvailable, parseModelAndGroup, readChannelRouting } from './channelRouting.ts';

export interface LineParameterConstraint {
  /** Explicitly remove a parameter the selected line does not expose. */
  supported?: boolean;
  /** The line accepts exactly this value. */
  fixed?: unknown;
  /** Restrict to these values; values the contract does not publish are never introduced. */
  only?: unknown[];
}

export interface LineConstraints {
  /** Operations this line serves; omitted means no restriction. */
  operations?: string[];
  /** Per-field narrowing of the model/operation parameter declarations. */
  parameters?: Record<string, LineParameterConstraint>;
  /** Per-input-type ceiling (`max: 0` means the line takes no such input at all). */
  inputs?: Record<string, { max?: number } | undefined>;
}

type AnyRecord = Record<string, unknown>;

const LINE_INPUT_MAX_BY_TYPE = Symbol('lineInputMaxByType');

export function lineInputMaxByType(model: object | undefined): Readonly<Record<string, number>> | undefined {
  return (model as { [LINE_INPUT_MAX_BY_TYPE]?: Readonly<Record<string, number>> } | undefined)?.[LINE_INPUT_MAX_BY_TYPE];
}

function asRecord(value: unknown): AnyRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as AnyRecord) : null;
}

export interface EffectiveVideoGroupSelection {
  model: CatalogModelDto;
  group?: CatalogChannelGroupDto;
}

export function hasEffectiveVideoOperations(group: CatalogChannelGroupDto): boolean {
  return group.enabled !== false && (group.effectiveOperations ?? []).some(operation =>
    operation.output?.type === 'video' && operation.listed !== false);
}

export function groupMatchesEffectiveVideoVersion(group: CatalogChannelGroupDto, version: string): boolean {
  return hasEffectiveVideoOperations(group) && (group.effectiveVersion === undefined || group.effectiveVersion === version);
}

/** Null means a legacy route. A managed model without a matching group stays unconfigured. */
export function resolveEffectiveVideoGroup(catalog: CapabilityCatalog | null | undefined,
  modelId: unknown, routing: unknown): EffectiveVideoGroupSelection | null {
  const { modelId: id, group: inlineGroup } = parseModelAndGroup(modelId);
  if (!id) return null;
  const model = Array.isArray(catalog?.models)
    ? catalog.models.find(row => row.id === id || row.aliases?.includes(id)) : undefined;
  const { requestedGroups, sourceType } = readChannelRouting(routing, inlineGroup);
  if (!model || sourceType === 'byok'
    || (requestedGroups.length > 0 && requestedGroups.every(group => isByokGroup(group)))) return null;
  if (model.effectiveVideoVersion === undefined) return typeof asRecord(routing)?.videoLineQuote === 'string' ? { model } : null;
  if (model.visible === false || model.selectable === false) return { model };
  const groups = (model.channelGroups ?? []).filter(candidate => groupMatchesEffectiveVideoVersion(candidate, model.effectiveVideoVersion!));
  const group = findSelectedChannelGroup(groups, routing, inlineGroup, true);
  return group ? { model, group } : { model };
}

export function effectiveVideoOperations(group: CatalogChannelGroupDto | undefined): OperationContractDto[] {
  return (group?.effectiveOperations ?? []).filter(operation => operation.listed !== false && operation.output?.type === 'video');
}

export interface EffectiveImageGroupSelection {
  model: CatalogModelDto;
  group?: CatalogChannelGroupDto;
}

export function hasEffectiveImageOperations(group: CatalogChannelGroupDto): boolean {
  return group.enabled !== false && (group.effectiveOperations ?? []).some(operation =>
    operation.output?.type === 'image' && operation.listed !== false);
}

export function groupMatchesEffectiveImageVersion(group: CatalogChannelGroupDto, version: string): boolean {
  return hasEffectiveImageOperations(group) && (group.effectiveVersion === undefined || group.effectiveVersion === version);
}

export function effectiveImageOperations(group: CatalogChannelGroupDto | undefined): OperationContractDto[] {
  return (group?.effectiveOperations ?? []).filter(operation => operation.listed !== false && operation.output?.type === 'image');
}

/**
 * Resolve the active official image group when it declares `effectiveOperations`.
 * Unlike video, omitting `routing` falls back to the gateway default line, and an
 * undeclared compat group returns null so callers keep the un-narrowed model contract.
 * Invalid versions, conflicting selectors, or excluded defaults fail closed (`{ model }`).
 */
export function resolveEffectiveImageGroup(
  catalog: CapabilityCatalog | null | undefined,
  modelId: unknown,
  routing: unknown,
): EffectiveImageGroupSelection | null {
  const { modelId: id, group: inlineGroup } = parseModelAndGroup(modelId);
  if (!id) return null;
  const model = Array.isArray(catalog?.models)
    ? catalog.models.find(row => row.id === id || row.aliases?.includes(id)) : undefined;
  const { requestedGroups, pinnedGroup, allowedGroups, sourceType } = readChannelRouting(routing, inlineGroup);
  if (!model || sourceType === 'byok'
    || (requestedGroups.length > 0 && requestedGroups.every(group => isByokGroup(group)))) return null;
  if (model.effectiveImageVersion === undefined) return null;
  if (model.visible === false || model.selectable === false) return { model };
  if (model.effectiveImageVersion === 'invalid') return { model };
  if (
    requestedGroups.length > 1
    || (pinnedGroup && allowedGroups.length > 0 && !allowedGroups.some(g => g.toLowerCase() === pinnedGroup.toLowerCase()))
  ) {
    return { model };
  }
  const available = (model.channelGroups ?? []).filter(candidate => isChannelGroupAvailable(candidate) && !isByokGroup(candidate));
  const selected = requestedGroups.length > 0
    ? findSelectedChannelGroup(available, routing, inlineGroup, true)
    : findDefaultChannelGroup(available);
  if (!selected) return available.length > 0 || requestedGroups.length > 0 ? { model } : null;
  if (selected.effectiveOperations === undefined) return null;
  if (!groupMatchesEffectiveImageVersion(selected, model.effectiveImageVersion)) return { model };
  return { model, group: selected };
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/** The editor takes these material inputs from named URL controls. */
const VIDEO_ASSET_FIELDS = { fileUrl: 'file_url', linkUrl: 'link_url' } as const;

export function effectiveVideoAssetFields(variant: OperationContractDto | undefined): Array<keyof typeof VIDEO_ASSET_FIELDS> {
  return (Object.keys(VIDEO_ASSET_FIELDS) as Array<keyof typeof VIDEO_ASSET_FIELDS>).filter(key =>
    variant?.inputs.some(input => input.slot === VIDEO_ASSET_FIELDS[key]
      && (input.source === 'node_field' || input.valueSources?.includes('local_field'))));
}

function matchesVariantParameters(variant: OperationContractDto, params: AnyRecord, fields: Set<string>): boolean {
  const definitions = variant.parameters ?? {};
  return [...fields].every(key => !hasValue(params[key]) || Object.hasOwn(definitions, key))
    && Object.keys(VIDEO_ASSET_FIELDS).every(key => !hasValue(params[key])
      || effectiveVideoAssetFields(variant).includes(key as keyof typeof VIDEO_ASSET_FIELDS))
    && !findDeclaredParameterFailure(params, definitions, undefined);
}

/** Prefer an already published superset when the same controls serve identical input roles. */
function hasWiderInputLimits(candidate: OperationContractDto, current: OperationContractDto): boolean {
  if (candidate.gatewayProtocol !== current.gatewayProtocol || candidate.modeKind !== current.modeKind
    || candidate.inputs.length !== current.inputs.length
    || canonicalJson(candidate.parameters) !== canonicalJson(current.parameters)
    || canonicalJson(candidate.inputGroups) !== canonicalJson(current.inputGroups)
    || canonicalJson(candidate.output) !== canonicalJson(current.output)) return false;
  let increased = false;
  for (const [index, input] of candidate.inputs.entries()) {
    const { min = 0, max, limitSource: _source, ...rule } = input;
    const { min: oldMin = 0, max: oldMax, limitSource: _oldSource, ...oldRule } = current.inputs[index]!;
    const limit = max ?? Infinity;
    const oldLimit = oldMax ?? Infinity;
    if (min > oldMin || limit < oldLimit || canonicalJson(rule) !== canonicalJson(oldRule)) return false;
    increased ||= min < oldMin || limit > oldLimit;
  }
  return increased;
}

/** Every supplied control must fit one whole variant. Missing required controls are assessed by readiness. */
export function resolveEffectiveVideoOperation(group: CatalogChannelGroupDto | undefined,
  operationId: unknown, params: AnyRecord = {}): OperationContractDto | undefined {
  const variants = effectiveVideoOperations(group);
  const fields = new Set(variants.flatMap(variant => Object.keys(variant.parameters ?? {})));
  let selected: OperationContractDto | undefined;
  for (const variant of variants) {
    const matches = variant.id === operationId || typeof operationId === 'string' && variant.aliases?.includes(operationId);
    if (matches && matchesVariantParameters(variant, params, fields)
      && (!selected || hasWiderInputLimits(variant, selected))) selected = variant;
  }
  return selected;
}

const REQUIRED_PARAM_LABELS: Readonly<Record<string, string>> = {
  duration: '时长',
  aspectRatio: '比例',
  resolution: '清晰度',
  resolutionLimit: '短边分辨率限制',
  fps: '输出帧率',
  bitrateLevel: '码率档位',
  bitrate: '目标码率',
  scene: '场景预设',
  enhanceStyle: '增强风格',
  sound: '声音',
  seed: '随机种子',
  watermark: '水印',
  outputFormat: '输出格式',
  referenceTaskType: '参考任务类型',
  generationType: '生成类型',
  returnLastFrame: '返回尾帧',
  webSearch: '联网搜索',
  nsfwCheck: '内容审核',
  quality: '质量',
  background: '背景',
  voice: '音色',
  instrumental: '纯音乐',
};

export function formatRequiredParameterLabel(field: string): string {
  return REQUIRED_PARAM_LABELS[field] ?? field;
}

const NO_SYNTHETIC_MIN_DEFAULT_PARAMS = new Set(['seed', 'resolutionLimit', 'fps', 'bitrate']);

/** Resolve declared default, sole option, or positive minimum numeric default (never guessing seed/upscale bounds). */
export function resolveEffectiveParameterDefault(key: string, definition: AnyRecord | null | undefined): unknown {
  if (!definition || definition.supported === false) return undefined;
  if (hasValue(definition.defaultValue)) return definition.defaultValue;
  const options = Array.isArray(definition.options) ? definition.options : [];
  const range = asRecord(definition.range);
  if (options.length === 1 && !range) return valueOf(options[0]);
  if (!NO_SYNTHETIC_MIN_DEFAULT_PARAMS.has(key)) {
    if (range && typeof range.min === 'number' && Number.isFinite(range.min)) return range.min;
    if (options.length > 0) {
      const values = options.map(valueOf);
      if (values.every((value): value is number => typeof value === 'number' && Number.isFinite(value))) {
        const positives = values.filter((value) => value > 0);
        return positives.length > 0 ? Math.min(...positives) : Math.min(...values);
      }
    }
  }
  return undefined;
}

/** Return params with missing numeric/single-option contract defaults materialized. */
export function applyEffectiveVideoDefaults(variant: OperationContractDto | undefined, params: AnyRecord): AnyRecord {
  if (!variant?.parameters) return { ...params };
  const next: AnyRecord = { ...params };
  for (const [key, value] of Object.entries(variant.parameters)) {
    if (hasValue(next[key])) continue;
    const definition = asRecord(value);
    const candidate = resolveEffectiveParameterDefault(key, definition);
    if (hasValue(candidate) && !findDeclaredParameterFailure({ [key]: candidate }, { [key]: definition }, undefined)) {
      next[key] = candidate;
    }
  }
  return next;
}

export function requiredEffectiveVideoParameter(variant: OperationContractDto, params: AnyRecord): string | undefined {
  return Object.entries(variant.parameters ?? {}).find(([key, value]) => {
    const definition = asRecord(value);
    return definition?.required === true
      && !hasValue(params[key])
      && !hasValue(resolveEffectiveParameterDefault(key, definition));
  })?.[0];
}

/** Build a selection as one edit, resetting controls only when its model, line or mode changed. */
export function transitionEffectiveVideoParams(
  catalog: CapabilityCatalog,
  selection: EffectiveVideoGroupSelection,
  previous: AnyRecord,
  routing: unknown,
  change: { operationId?: string; parameter?: { key: string; value: unknown } } = {},
): AnyRecord | undefined {
  const group = selection.group;
  if (!group) return;
  const variants = effectiveVideoOperations(group);
  const previousGroup = resolveEffectiveVideoGroup(catalog, previous.model, previous.routing)?.group;
  const sameModel = previous.model === selection.model.id;
  const sameGroup = sameModel && previousGroup?.id === group.id;
  const advertisedDefault = group.defaultOperationId;
  const modeIds = [...new Set(variants.map(variant => variant.id))];
  const priorMode = typeof previous.operation === 'string' && modeIds.includes(previous.operation) ? previous.operation : undefined;
  const operationId = change.operationId ?? priorMode
    ?? (advertisedDefault && modeIds.includes(advertisedDefault) ? advertisedDefault : undefined)
    ?? (modeIds.length === 1 ? modeIds[0] : undefined);
  const next: AnyRecord = { model: selection.model.id, routing };
  if (!operationId) return change.parameter ? undefined : next;
  next.operation = operationId;
  const forMode = variants.filter(variant => variant.id === operationId);
  if (!forMode.length) return;
  const oldValues = sameGroup && operationId === priorMode ? previous : {};
  const edit = change.parameter;
  const matchingEdit = forMode.filter(variant => !edit
    || (typeof edit.value === 'string' && effectiveVideoAssetFields(variant).includes(edit.key as keyof typeof VIDEO_ASSET_FIELDS))
    || (Object.hasOwn(variant.parameters ?? {}, edit.key)
      && !findDeclaredParameterFailure({ [edit.key]: edit.value }, { [edit.key]: variant.parameters?.[edit.key] }, undefined)));
  const currentVariant = resolveEffectiveVideoOperation(group, operationId, oldValues);
  const variant = currentVariant && matchingEdit.includes(currentVariant) ? currentVariant : matchingEdit[0];
  if (!variant) return;
  for (const [key, value] of Object.entries(variant.parameters ?? {})) {
    const definition = asRecord(value);
    if (!definition || definition.supported === false) continue;
    const fallbackDefault = resolveEffectiveParameterDefault(key, definition);
    const oldValue = key === edit?.key ? edit.value : oldValues[key];
    const candidate = hasValue(oldValue) && !findDeclaredParameterFailure({ [key]: oldValue }, { [key]: definition }, undefined)
      ? oldValue : fallbackDefault;
    if (hasValue(candidate) && !findDeclaredParameterFailure({ [key]: candidate }, { [key]: definition }, undefined)) next[key] = candidate;
  }
  for (const key of effectiveVideoAssetFields(variant)) {
    const value = key === edit?.key ? edit.value : oldValues[key];
    if (typeof value === 'string') next[key] = value;
  }
  return next;
}

function valueOf(option: unknown): unknown {
  const record = asRecord(option);
  return record ? record.value : option;
}

function narrowParameterMap(parameters: AnyRecord, constraints: Record<string, LineParameterConstraint>): AnyRecord {
  return narrowParametersByConstraints(parameters, constraints);
}

/** Drop inputs the line refuses, and lower the ceiling of the ones it accepts. */
function narrowInputs(inputs: unknown[], constraints: Record<string, { max?: number } | undefined>): unknown[] {
  const kept: unknown[] = [];
  for (const input of inputs) {
    const record = asRecord(input);
    const type = record && typeof record.type === 'string' ? record.type : '';
    const limit = constraints[type];
    if (limit && typeof limit.max === 'number') {
      if (limit.max <= 0) continue;
      const current = typeof record?.max === 'number' ? (record.max as number) : undefined;
      kept.push({ ...record, max: current === undefined ? limit.max : Math.min(current, limit.max) });
      continue;
    }
    kept.push(input);
  }
  return kept;
}

/**
 * Narrow a model declaration to what one line accepts.
 *
 * @param model Contract model declaration (never mutated).
 * @param modelId Canonical model id; empty input leaves the declaration untouched.
 * @param constraints Resolved line constraints, or nothing for automatic routing.
 */
export function narrowModelByLineConstraints<M>(model: M, modelId: string, constraints: LineConstraints | undefined): M {
  if (typeof modelId !== 'string' || !modelId) return model;
  if (!constraints || !model) return model;
  const record = asRecord(model);
  if (!record) return model;

  const operationsFilter = Array.isArray(constraints.operations) ? constraints.operations : null;
  const parameterConstraints = constraints.parameters && Object.keys(constraints.parameters).length > 0 ? constraints.parameters : null;
  const inputConstraints = constraints.inputs && Object.keys(constraints.inputs).length > 0 ? constraints.inputs : null;
  if (!operationsFilter && !parameterConstraints && !inputConstraints) return model;

  const operations = Array.isArray(record.operations) ? record.operations : [];
  const nextOperations = operations.flatMap((operation) => {
    const operationRecord = asRecord(operation);
    if (!operationRecord) return [operation];
    if (operationsFilter && !(typeof operationRecord.id === 'string' && operationsFilter.includes(operationRecord.id))) return [];
    const nextInputs = inputConstraints && Array.isArray(operationRecord.inputs)
      ? narrowInputs(operationRecord.inputs, inputConstraints)
      : operationRecord.inputs;
    const operationParameters = asRecord(operationRecord.parameters);
    const nextParameters = parameterConstraints && operationParameters
      ? narrowParameterMap(operationParameters, parameterConstraints)
      : operationRecord.parameters;
    if (nextInputs === operationRecord.inputs && nextParameters === operationRecord.parameters) return [operation];
    return [{ ...operationRecord, inputs: nextInputs, parameters: nextParameters }];
  });

  const modelParameters = asRecord(record.parameters);
  const nextModelParameters = parameterConstraints && modelParameters
    ? narrowParameterMap(modelParameters, parameterConstraints)
    : record.parameters;

  const inputMaxByType = inputConstraints && Object.fromEntries(Object.entries(inputConstraints)
    .flatMap(([type, constraint]) => typeof constraint?.max === 'number' && Number.isFinite(constraint.max)
      ? [[type, Math.max(0, Math.floor(constraint.max))]] : []));
  return { ...record, operations: nextOperations, parameters: nextModelParameters,
    ...(inputMaxByType && Object.keys(inputMaxByType).length ? { [LINE_INPUT_MAX_BY_TYPE]: inputMaxByType } : {}),
  } as unknown as M;
}

/**
 * Compute the intersection of multiple line constraints.
 * Explicit `operations: []` (or disjoint operation lists) preserves an empty `operations: []` filter
 * rather than dropping the restriction.
 */
export function intersectLineConstraints(declarations: LineConstraints[]): LineConstraints {
  let operations: string[] | null = null;
  const inputs: Record<string, { max?: number }> = {};
  const parameters: Record<string, { fixed?: unknown; only?: unknown[] }> = {};
  for (const declaration of declarations) {
    if (Array.isArray(declaration.operations)) {
      operations = operations === null
        ? [...declaration.operations]
        : operations.filter((id) => declaration.operations!.includes(id));
    }
    for (const [type, limit] of Object.entries(declaration.inputs ?? {})) {
      if (!limit || typeof limit.max !== 'number') continue;
      const current = inputs[type]?.max;
      inputs[type] = { max: typeof current === 'number' ? Math.min(current, limit.max) : limit.max };
    }
    for (const [field, constraint] of Object.entries(declaration.parameters ?? {})) {
      if (!constraint) continue;
      const current = parameters[field];
      if (typeof constraint.fixed !== 'undefined') {
        const conflict = current && typeof current.fixed !== 'undefined' && !Object.is(current.fixed, constraint.fixed);
        parameters[field] = conflict ? {} : { ...(current ?? {}), fixed: constraint.fixed };
        continue;
      }
      if (Array.isArray(constraint.only)) {
        const only = Array.isArray(current?.only)
          ? current.only.filter((value) => constraint.only!.some((candidate) => Object.is(candidate, value)))
          : constraint.only;
        parameters[field] = { ...(current ?? {}), only };
      }
    }
  }
  return {
    ...(operations !== null ? { operations } : {}),
    ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
    ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
  };
}

/**
 * Resolve official line constraints directly from the catalog model's `channelGroups`
 * without requiring the browser-side `setLineConstraintResolver` injection.
 */
export function resolveDirectoryLineConstraints(
  model: CatalogModelDto | undefined,
  inlineGroup: string | null | undefined,
  routing: unknown,
): LineConstraints | undefined {
  const groups = Array.isArray(model?.channelGroups)
    ? model.channelGroups.filter((group) => isChannelGroupAvailable(group) && !isByokGroup(group))
    : [];
  if (groups.length === 0) return undefined;

  const { requestedGroups, sourceType } = readChannelRouting(routing, inlineGroup);
  if (sourceType === 'byok' || (requestedGroups.length > 0 && requestedGroups.every((id) => isByokGroup(id)))) {
    return undefined;
  }

  const matched = requestedGroups.length > 0
    ? groups.filter((group) =>
      requestedGroups.includes(group.id) || (group.wireGroup ? requestedGroups.includes(group.wireGroup) : false))
    : (() => {
      const def = findDefaultChannelGroup(groups);
      return def ? [def] : [];
    })();

  if (matched.length === 0) return undefined;
  const declarations = matched
    .map((group) => group.constraints)
    .filter((constraint): constraint is LineConstraints => Boolean(constraint));
  if (declarations.length === 0) return undefined;
  return declarations.length === 1 ? declarations[0] : intersectLineConstraints(declarations);
}

/** Resolve the saved official line for the editor, admission and the new task request. */
export function readVisualLineSelection(catalog: CapabilityCatalog | null | undefined, params: Record<string, unknown>) {
  const { modelId, group: inlineGroup } = parseModelAndGroup(params.model);
  const model = Array.isArray(catalog?.models)
    ? catalog.models.find(row => row.id === modelId || row.aliases?.includes(modelId)) : undefined;
  if (!model || model.visible === false || model.selectable === false) return;
  const routing = params.routing;
  const { requestedGroups, pinnedGroup, sourceType, allowedGroups } = readChannelRouting(routing, inlineGroup);
  const hasRequest = requestedGroups.length > 0;
  if (sourceType === 'byok' || (hasRequest && requestedGroups.every(id => isByokGroup(id)))) return;

  const managed = resolveEffectiveVideoGroup(catalog, params.model, routing);
  const version = model.effectiveVideoVersion;
  const requiresSingleLine = Boolean(pinnedGroup || managed || allowedGroups.length === 1);
  const couldConflict = requiresSingleLine && requestedGroups.length > 1;
  if (!managed && !couldConflict && (!model.channelGroups || (!model.channelGroups.length && !hasRequest))) return;
  const groups = (model.channelGroups ?? []).filter(group => version === undefined || groupMatchesEffectiveVideoVersion(group, version));
  const available = findSelectedChannelGroup(groups, routing, inlineGroup);
  const selected = managed ? managed.group : requiresSingleLine
    ? findSelectedChannelGroup(groups, routing, inlineGroup, true) : available;
  const conflict = couldConflict && !selected;
  const defaultGroup = conflict || (managed && version === undefined) ? undefined : findDefaultChannelGroup(groups);
  const message = selected ? undefined
    : conflict ? '请选择当前可用的生成线路'
      : hasRequest && !available ? '原线路已下线，请重选'
        : hasRequest || !defaultGroup || managed ? '请选择当前可用的生成线路' : undefined;
  // An explicit single line uses its stable catalog id. Legacy pools and automatic routing retain their shape.
  const requestGroups = requiresSingleLine && selected ? [selected.id] : allowedGroups;
  return { model, managed: Boolean(managed), selected, defaultGroup, hasRequest, hasAvailableRequest: Boolean(available), message, requestGroups };
}

export function visualLineSelectionMessage(catalog: CapabilityCatalog | null | undefined, params: Record<string, unknown>): string | undefined {
  return readVisualLineSelection(catalog, params)?.message;
}

/**
 * Resolves the constraints of the lines a node routes to.
 *
 * The lines live on the catalog rows the resolver is handed (`channelGroups`,
 * projected from the gateway snapshot by the hub), so the lookup is injected
 * instead of imported: shared code owns slot layout and operation lists, while
 * the canvas owns the resolution rules.
 */
export type LineConstraintResolver = (
  modelId: string,
  routing: unknown,
  catalog?: unknown,
) => LineConstraints;

let resolver: LineConstraintResolver | null = null;

/**
 * Register the line-constraint lookup.
 *
 * Without a resolver every surface keeps the full model declaration, which is
 * the safe default.
 */
export function setLineConstraintResolver(next: LineConstraintResolver | null): void {
  resolver = next;
}

/**
 * Narrow the routed model inside a catalog copy.
 *
 * Slot layout, operation lists and parameter controls all read the model out of
 * the catalog, so narrowing once here keeps every downstream surface honest — the slot count,
 * the input types and the operation list follow from the same declaration.
 *
 * The catalog travels with the call because the routed lines are part of it.
 */
export function narrowCatalogByRouting<C>(
  catalog: C | null | undefined,
  modelId: unknown,
  routing: unknown,
  params: AnyRecord = {},
): C | null | undefined {
  if (!catalog || typeof catalog !== 'object') return catalog;
  const { modelId: id, group: inlineGroup } = parseModelAndGroup(modelId);
  if (!id) return catalog;
  const catalogRecord = catalog as unknown as Record<string, unknown>;
  const models = Array.isArray(catalogRecord.models) ? catalogRecord.models as CatalogModelDto[] : null;
  const row = models?.find(model => model?.id === id || model?.aliases?.includes(id));
  const managed = resolveEffectiveVideoGroup(catalog as unknown as CapabilityCatalog, modelId, routing);
  if (managed) {
    const variants = effectiveVideoOperations(managed.group);
    const operationIds = new Set(variants.map(operation => operation.id));
    const selected = resolveEffectiveVideoOperation(managed.group, params.operation, params);
    const operations = [...operationIds].flatMap(id => {
      const variant = selected?.id === id ? selected : resolveEffectiveVideoOperation(managed.group, id);
      // Keep a mode's contract renderable so an outdated parameter choice can be repaired.
      // Submission validates the persisted choice against the exact matching variant above.
      return variant ? [variant] : [];
    });
    const projectedModel = { ...managed.model, parameters: {}, operations, effectiveVideoProjection: true };
    return {
      ...catalogRecord,
      models: (models ?? []).map(model => (asRecord(model)?.id === managed.model.id ? projectedModel : model)),
      ...(Array.isArray(catalogRecord.video) ? { video: catalogRecord.video.map(model =>
        asRecord(model)?.id === managed.model.id ? { ...model, parameters: {} } : model) } : {}),
    } as unknown as C;
  }
  const managedImage = resolveEffectiveImageGroup(catalog as unknown as CapabilityCatalog, modelId, routing);
  if (managedImage) {
    const operations = managedImage.group ? effectiveImageOperations(managedImage.group) : [];
    const projectedModel = { ...managedImage.model, parameters: {}, operations, effectiveImageProjection: true };
    return {
      ...catalogRecord,
      models: (models ?? []).map(model => (asRecord(model)?.id === managedImage.model.id ? projectedModel : model)),
      ...(Array.isArray(catalogRecord.image) ? { image: catalogRecord.image.map(model =>
        asRecord(model)?.id === managedImage.model.id ? { ...model, parameters: {} } : model) } : {}),
    } as unknown as C;
  }
  if (!models || !row) return catalog;
  const resolved = resolver ? resolver(inlineGroup ? `${row.id}@${inlineGroup}` : row.id, routing, catalogRecord) : undefined;
  const constraints = resolved && Object.keys(resolved).length > 0
    ? resolved
    : resolveDirectoryLineConstraints(row, inlineGroup, routing);
  if (!constraints || Object.keys(constraints).length === 0) return catalog;
  return {
    ...catalogRecord,
    models: models.map(model => model === row ? narrowModelByLineConstraints(model, row.id, constraints) : model),
  } as unknown as C;
}
