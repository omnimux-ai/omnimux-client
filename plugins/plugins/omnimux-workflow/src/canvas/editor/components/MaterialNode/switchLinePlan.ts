import type { CapabilityCatalog, CatalogChannelGroupDto } from '../../../../shared/api.ts';
import type { MaterialNodeData } from '../../../../shared/graph/materialNode.ts';
import { isByokGroup, isChannelGroupAvailable, parseModelAndGroup } from '../../../../shared/validation/channelRouting.ts';
import { transitionEffectiveVideoParams } from '../../../../shared/validation/lineConstraints.ts';
import { managedVideoLinePricingFingerprint } from '../../../../shared/validation/managedVideoExecution.ts';
import {
  buildChannelContract,
  deriveChannelBaseConstraints,
  reconcileParamsWithContract,
} from './ConfigPanel/channelContractReconciler.ts';

function matchesGroup(group: CatalogChannelGroupDto, targetGroupId: string): boolean {
  const needle = targetGroupId.trim().toLowerCase();
  return group.id.toLowerCase() === needle || group.wireGroup?.toLowerCase() === needle;
}

function hasRestorableOutput(nodeData: MaterialNodeData): boolean {
  if (nodeData.materialType === 'text') {
    return typeof nodeData.generatedContent === 'string' && nodeData.generatedContent.trim().length > 0;
  }
  if (typeof nodeData.mediaUrl === 'string' && nodeData.mediaUrl.trim().length > 0) return true;
  return Array.isArray(nodeData.mediaAssets) && nodeData.mediaAssets.length > 0;
}

export interface BuildCanvasErrorLineSwitchArgs {
  nodeData: MaterialNodeData;
  catalog: CapabilityCatalog | null | undefined;
  targetGroupId: string;
  targetModelId?: string;
}

/**
 * Build a pure atomic patch switching a failed node onto a suggested gateway
 * channel group, refreshing `videoLineQuote` / contract parameters and clearing
 * the failed state for one single-step undo entry.
 */
export function buildCanvasErrorLineSwitchPatch(
  args: BuildCanvasErrorLineSwitchArgs,
): Partial<MaterialNodeData> | null {
  const targetId = args.targetGroupId.trim();
  if (!targetId || !args.catalog?.models?.length) return null;

  const currentParams = (args.nodeData.params ?? {}) as Record<string, unknown>;
  const { modelId: fallbackModelId } = parseModelAndGroup(currentParams.model);
  const requestedModelId = args.targetModelId?.trim() || fallbackModelId;
  if (!requestedModelId) return null;

  const model = args.catalog.models.find((row) =>
    row.id === requestedModelId || row.aliases?.includes(requestedModelId));
  if (!model || !Array.isArray(model.channelGroups)) return null;

  const targetGroup = model.channelGroups.find((group) =>
    isChannelGroupAvailable(group) && !isByokGroup(group) && matchesGroup(group, targetId));
  if (!targetGroup) return null;

  const prevRouting = (currentParams.routing && typeof currentParams.routing === 'object'
    ? currentParams.routing
    : undefined) as Record<string, unknown> | undefined;
  const strategy = typeof prevRouting?.strategy === 'string' && prevRouting.strategy
    ? prevRouting.strategy
    : 'auto';

  const baseRouting = {
    strategy,
    allowedGroups: [targetGroup.id],
    channelGroupId: targetGroup.id,
    sourceType: 'official',
  };

  const clearedState: Partial<MaterialNodeData> = {
    executionStatus: undefined,
    executionError: undefined,
    executionErrorDetail: undefined,
    executionUpstream: undefined,
    errorMessage: undefined,
    status: hasRestorableOutput(args.nodeData) ? 'completed' : 'empty',
  };

  if (args.nodeData.materialType === 'video' && model.effectiveVideoVersion !== undefined) {
    const quotedRouting = {
      ...baseRouting,
      videoLineQuote: managedVideoLinePricingFingerprint(targetGroup),
    };
    const nextParams = transitionEffectiveVideoParams(
      args.catalog,
      { model, group: targetGroup },
      { ...currentParams, model: model.id },
      quotedRouting,
    );
    if (!nextParams) return null;
    return {
      ...clearedState,
      params: nextParams,
      autoOperationId: null,
    };
  }

  const nextParams: Record<string, unknown> = {
    ...currentParams,
    model: model.id,
    routing: baseRouting,
  };
  const hasActiveImageSlotBinding = args.nodeData.slotBindings && typeof args.nodeData.slotBindings === 'object'
    ? Object.entries(args.nodeData.slotBindings).some(([slotKey, items]) =>
      slotKey !== 'prompt'
      && !slotKey.toLowerCase().includes('text')
      && Array.isArray(items)
      && items.some((occupant) => occupant && occupant.use !== 'inactive'
        && (occupant as { type?: string }).type !== 'text'))
    : false;
  const resolvedOperation = typeof currentParams.operation === 'string' && currentParams.operation.trim()
    ? currentParams.operation.trim()
    : args.nodeData.materialType === 'image'
      ? (args.nodeData.executionErrorDetail?.operation?.trim()
        || (hasActiveImageSlotBinding ? 'image_to_image' : 'text_to_image'))
      : undefined;
  const contract = buildChannelContract(
    model.id,
    targetGroup,
    undefined,
    deriveChannelBaseConstraints(model, resolvedOperation, targetGroup),
  );
  const reconciled = reconcileParamsWithContract(nextParams, contract).nextParams;

  return {
    ...clearedState,
    params: reconciled,
  };
}
