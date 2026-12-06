/**
 * Shared single-source compatibility check for `(group, operation)` against the real gateway catalog.
 * Used uniformly by `canvasSlotRecompute`, `ConfigPanel`, `MaterialNode`, and `executionReadiness`.
 */

import type { CapabilityCatalog, OperationContractDto } from '../api.ts';
import { isVisualGeneration, mapLegacyOperation } from './compatKernel.ts';
import { findDefaultChannelGroup, findSelectedChannelGroup, isByokGroup, isChannelGroupAvailable, parseModelAndGroup, readChannelRouting } from './channelRouting.ts';
import {
  effectiveVideoOperations,
  readVisualLineSelection,
  resolveDirectoryLineConstraints,
  resolveEffectiveVideoGroup,
  resolveEffectiveVideoOperation,
  type LineConstraints,
} from './lineConstraints.ts';
import { resolveOperationLabel } from './operationLabels.ts';

export interface SupportedLineOperation {
  id: string;
  label: string;
  labelEn?: string;
}

export interface GroupOperationCompatVerdict {
  supported: boolean;
  unsupportedByGroup: boolean;
  reasonCode?: 'operation_incompatible' | 'line_selection_required' | 'parameter_unsupported';
  modelId?: string;
  groupId?: string;
  groupLabel?: string;
  currentOperationId?: string;
  currentOperationLabel?: string;
  supportedOperations: SupportedLineOperation[];
  message?: string;
}

export interface EvaluateGroupOperationCompatArgs {
  catalog: CapabilityCatalog | null | undefined;
  outputType?: string;
  params: Record<string, unknown> | null | undefined;
  lineConstraints?: LineConstraints | null;
}

function toSupportedOperations(operations: readonly OperationContractDto[]): SupportedLineOperation[] {
  const seen = new Set<string>();
  const result: SupportedLineOperation[] = [];
  for (const op of operations) {
    if (!op || typeof op.id !== 'string' || !op.id || op.listed === false) continue;
    if (seen.has(op.id)) continue;
    seen.add(op.id);
    const label = resolveOperationLabel({ id: op.id, label: op.label, labelEn: op.labelEn }, 'zh');
    const labelEn = resolveOperationLabel({ id: op.id, label: op.label, labelEn: op.labelEn }, 'en');
    result.push({
      id: op.id,
      label,
      ...(labelEn && labelEn !== label ? { labelEn } : {}),
    });
  }
  return result;
}

function matchesOperation(operations: readonly OperationContractDto[], operationId: string): boolean {
  return operations.some((op) =>
    op.listed !== false && (op.id === operationId || (Array.isArray(op.aliases) && op.aliases.includes(operationId))));
}

export function formatSupportedOperationsText(
  ops: readonly SupportedLineOperation[],
  locale: 'zh' | 'en' = 'zh',
): string {
  if (!Array.isArray(ops) || ops.length === 0) return '';
  return ops
    .map((op) => (locale === 'en' ? (op.labelEn || op.label || op.id) : (op.label || op.id)))
    .join(locale === 'en' ? ', ' : '、');
}

function buildUnsupportedOperationMessage(
  groupLabel: string | undefined,
  currentOperationLabel: string | undefined,
  supportedOperations: readonly SupportedLineOperation[],
): string {
  const supportedText = formatSupportedOperationsText(supportedOperations, 'zh');
  if (!supportedText) {
    return groupLabel
      ? `当前线路（${groupLabel}）暂无可用生成方式，请切换线路`
      : '当前线路暂无可用生成方式，请切换线路';
  }
  if (groupLabel && currentOperationLabel) {
    return `当前线路（${groupLabel}）不支持「${currentOperationLabel}」，当前线路支持：${supportedText}`;
  }
  if (currentOperationLabel) {
    return `当前线路不支持「${currentOperationLabel}」，当前线路支持：${supportedText}`;
  }
  return `当前线路支持：${supportedText}`;
}

export function evaluateGroupOperationCompat(
  args: EvaluateGroupOperationCompatArgs,
): GroupOperationCompatVerdict {
  const paramsRecord = args.params && typeof args.params === 'object' ? args.params : {};
  const outputType = typeof args.outputType === 'string' && args.outputType.trim() ? args.outputType.trim() : undefined;
  const catalog = args.catalog;
  const { modelId, group: inlineGroup } = parseModelAndGroup(paramsRecord.model);
  if (!modelId || !catalog?.models?.length) {
    return { supported: true, unsupportedByGroup: false, supportedOperations: [] };
  }

  const model = catalog.models.find((row) => row.id === modelId || row.aliases?.includes(modelId));
  if (!model) {
    return { supported: true, unsupportedByGroup: false, modelId, supportedOperations: [] };
  }

  const rawOp = typeof paramsRecord.operation === 'string' ? paramsRecord.operation.trim() : '';
  const savedOp = mapLegacyOperation(rawOp) || rawOp;
  const currentOpLabel = savedOp ? resolveOperationLabel(savedOp, 'zh') : undefined;

  if (outputType && isVisualGeneration(outputType)) {
    const line = readVisualLineSelection(catalog, paramsRecord);
    if (line && !line.selected && line.message) {
      return {
        supported: false,
        unsupportedByGroup: false,
        reasonCode: 'line_selection_required',
        modelId: model.id,
        ...(savedOp ? { currentOperationId: savedOp, currentOperationLabel: currentOpLabel } : {}),
        supportedOperations: [],
        message: line.message,
      };
    }
  }

  if (outputType === 'video' && model.effectiveVideoVersion !== undefined) {
    const managed = resolveEffectiveVideoGroup(catalog, paramsRecord.model, paramsRecord.routing);
    if (managed?.group) {
      const variants = effectiveVideoOperations(managed.group);
      const supportedOperations = toSupportedOperations(variants);
      const groupLabel = managed.group.label?.trim() || managed.group.id;

      if (variants.length === 0 || (savedOp && !matchesOperation(variants, savedOp))) {
        return {
          supported: false,
          unsupportedByGroup: true,
          reasonCode: 'operation_incompatible',
          modelId: model.id,
          groupId: managed.group.id,
          groupLabel,
          ...(savedOp ? { currentOperationId: savedOp, currentOperationLabel: currentOpLabel } : {}),
          supportedOperations,
          message: buildUnsupportedOperationMessage(groupLabel, currentOpLabel, supportedOperations),
        };
      }

      if (savedOp && !resolveEffectiveVideoOperation(managed.group, savedOp, paramsRecord)) {
        return {
          supported: false,
          unsupportedByGroup: false,
          reasonCode: 'parameter_unsupported',
          modelId: model.id,
          groupId: managed.group.id,
          groupLabel,
          currentOperationId: savedOp,
          currentOperationLabel: currentOpLabel,
          supportedOperations,
          message: '当前线路不支持所选参数组合，请重新选择',
        };
      }

      return {
        supported: true,
        unsupportedByGroup: false,
        modelId: model.id,
        groupId: managed.group.id,
        groupLabel,
        ...(savedOp ? { currentOperationId: savedOp, currentOperationLabel: currentOpLabel } : {}),
        supportedOperations,
      };
    }
  }

  const { requestedGroups, sourceType } = readChannelRouting(paramsRecord.routing, inlineGroup);
  const isByokRoute = sourceType === 'byok'
    || (requestedGroups.length > 0 && requestedGroups.every((id) => isByokGroup(id)));

  const availableGroups = isByokRoute || !Array.isArray(model.channelGroups)
    ? []
    : model.channelGroups.filter((group) => isChannelGroupAvailable(group) && !isByokGroup(group));
  const selectedGroup = isByokRoute
    ? undefined
    : findSelectedChannelGroup(availableGroups, paramsRecord.routing, inlineGroup)
      ?? (requestedGroups.length === 0 ? findDefaultChannelGroup(availableGroups) : undefined);

  const effectiveConstraints = args.lineConstraints
    ?? (isByokRoute ? undefined : resolveDirectoryLineConstraints(model, inlineGroup, paramsRecord.routing));

  const sourceOperations = selectedGroup?.effectiveOperations !== undefined
    ? selectedGroup.effectiveOperations
    : (model.operations ?? []);
  const typedOperations = sourceOperations.filter(
    (op) => op && op.listed !== false && (!outputType || op.output?.type === outputType),
  );

  const allowedOperationFilter = Array.isArray(effectiveConstraints?.operations)
    ? new Set(effectiveConstraints.operations)
    : null;
  const narrowedOperations = allowedOperationFilter
    ? typedOperations.filter(
      (op) => allowedOperationFilter.has(op.id)
        || (Array.isArray(op.aliases) && op.aliases.some((alias) => allowedOperationFilter.has(alias))),
    )
    : typedOperations;

  const supportedOperations = toSupportedOperations(narrowedOperations);
  const hasGroupRestriction = selectedGroup?.effectiveOperations !== undefined || allowedOperationFilter !== null;
  const groupLabel = selectedGroup ? (selectedGroup.label?.trim() || selectedGroup.id) : undefined;

  if (
    hasGroupRestriction
    && (supportedOperations.length === 0 || (savedOp && !matchesOperation(narrowedOperations, savedOp)))
  ) {
    return {
      supported: false,
      unsupportedByGroup: true,
      reasonCode: 'operation_incompatible',
      modelId: model.id,
      ...(selectedGroup ? { groupId: selectedGroup.id } : {}),
      ...(groupLabel ? { groupLabel } : {}),
      ...(savedOp ? { currentOperationId: savedOp, currentOperationLabel: currentOpLabel } : {}),
      supportedOperations,
      message: buildUnsupportedOperationMessage(groupLabel, currentOpLabel, supportedOperations),
    };
  }

  return {
    supported: true,
    unsupportedByGroup: false,
    modelId: model.id,
    ...(selectedGroup ? { groupId: selectedGroup.id } : {}),
    ...(groupLabel ? { groupLabel } : {}),
    ...(savedOp ? { currentOperationId: savedOp, currentOperationLabel: currentOpLabel } : {}),
    supportedOperations,
  };
}
