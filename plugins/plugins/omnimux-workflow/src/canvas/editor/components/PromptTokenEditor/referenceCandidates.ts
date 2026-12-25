import type { Edge } from '@xyflow/react';
import type { MaterialType } from '../../../../shared/canvasTypes.ts';
import type { CanvasNode, CanvasInputMutation } from '../../../../shared/graph/canvasInputMutationGateway.ts';
import { validateCanvasConnectionStructure } from '../../../../shared/graph/canvasConnectionStructure.ts';
import { rejectReasonKey } from '../../utils/connectionValidator.ts';
import { pickerReasonKey } from '../../utils/resourcePickerPolicy.ts';
import { readNodeInputSource, type InputAvailability } from '../../../../shared/graph/nodeInputSource.ts';
import { isNumberedMediaType } from '../../../../shared/graph/promptRefFormat.ts';
import type { PromptReferenceToken } from '../../../../shared/graph/slotContractTypes.ts';
import type { SlotBindings } from '../../../../shared/graph/feedSlot/index.ts';
import type { UpstreamMediaItem } from '../../hooks/useUpstreamMedia.ts';

export interface ReferenceCandidate extends PromptReferenceToken {
  availability: InputAvailability;
  connected: boolean;
  reasonCode?: string;
  roleLabel?: string;
  previewText?: string;
  slotName?: string;
}

const DEFAULT_CANVAS_CANDIDATE_TYPES: readonly MaterialType[] = ['image', 'text'];

/** Escape closing brackets so node labels can never break `@ref[id:slot:label]`. */
export function sanitizePromptRefLabel(label: string): string {
  return String(label ?? '').replace(/\]/g, '］');
}

function normalizePreviewSnippet(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) return undefined;
  return compact.length > 56 ? `${compact.slice(0, 56)}…` : compact;
}

/** Negative indices identify node references, never a media slot. Legacy indices stay readable. */
export function referenceToken(
  nodeId: string,
  label: string,
  materialType: PromptReferenceToken['materialType'],
  mediaUrl?: string,
  slotIndex = materialType === 'text' ? -1 : -2,
): PromptReferenceToken {
  const safeLabel = sanitizePromptRefLabel(label);
  const resolvedIndex = materialType === 'text' ? -1 : slotIndex;
  return {
    nodeId,
    label: safeLabel,
    materialType,
    mediaUrl,
    slotIndex: resolvedIndex,
    raw: `@ref[${nodeId}:${resolvedIndex}:${safeLabel}]`,
  };
}

export interface CurrentReferenceOptions {
  roleLabels?: ReadonlyMap<string, string>;
  /** 0-based per-modality ordinal keyed by edgeId or sourceNodeId. */
  mediaSlotOrdinals?: ReadonlyMap<string, number>;
}

/** Slot bindings and real inbound edges, not the retired slotState cache, own this list. */
export function currentReferenceCandidates(
  upstreams: UpstreamMediaItem[],
  bindings: SlotBindings,
  options?: CurrentReferenceOptions,
): ReferenceCandidate[] {
  const bindingEntries = Object.entries(bindings).flatMap(([slotName, list]) =>
    (list ?? []).map((occupant) => ({ slotName, occupant })),
  );
  const occupied = bindingEntries.map((entry) => entry.occupant);
  const ordered = [...occupied.flatMap((slot) => upstreams.filter((item) => item.edgeId === slot.edgeId)), ...upstreams];
  const seen = new Set<string>();
  const upstreamByEdge = new Map(upstreams.flatMap((item) => (item.edgeId ? [[item.edgeId, item] as const] : [])));
  const activeBindingEntries = bindingEntries.filter(({ slotName, occupant }) => {
    if (occupant.use === 'inactive' || slotName === 'prompt') return false;
    const matched = upstreamByEdge.get(occupant.edgeId);
    return matched ? matched.materialType !== 'text' : true;
  });

  const candidates = ordered.flatMap((item) => {
    if (seen.has(item.nodeId)) return [];
    seen.add(item.nodeId);
    const matchedEntry = bindingEntries.find((entry) => entry.occupant.edgeId === item.edgeId);
    const slotName = matchedEntry?.slotName;
    let slotIndex: number | undefined;
    if (item.materialType === 'text') {
      slotIndex = -1;
    } else if (isNumberedMediaType(item.materialType)) {
      const explicitOrdinal = (item.edgeId ? options?.mediaSlotOrdinals?.get(item.edgeId) : undefined)
        ?? options?.mediaSlotOrdinals?.get(item.nodeId);
      if (typeof explicitOrdinal === 'number' && explicitOrdinal >= 0) {
        slotIndex = explicitOrdinal;
      } else if (slotName) {
        const sameModalityEntries = activeBindingEntries.filter((entry) => {
          const matched = upstreamByEdge.get(entry.occupant.edgeId);
          return matched ? isNumberedMediaType(matched.materialType) : true;
        });
        const idx = sameModalityEntries.findIndex((entry) => entry.occupant.edgeId === item.edgeId);
        slotIndex = idx < 0 ? undefined : idx;
      }
    } else if (slotName) {
      const sameSlotEntries = activeBindingEntries.filter((entry) => entry.slotName === slotName);
      const idx = sameSlotEntries.findIndex((entry) => entry.occupant.edgeId === item.edgeId);
      slotIndex = idx < 0 ? undefined : idx;
    }
    const roleLabel = options?.roleLabels?.get(item.nodeId);
    const previewText = item.materialType === 'text'
      ? normalizePreviewSnippet(item.textContent)
      : item.materialType === 'document'
        ? normalizePreviewSnippet(item.documentText)
        : undefined;
    return [
      {
        ...referenceToken(item.nodeId, item.label, item.materialType, item.url, slotIndex),
        availability: item.availability,
        connected: true,
        ...(roleLabel ? { roleLabel } : {}),
        ...(previewText ? { previewText } : {}),
        ...(slotName ? { slotName } : {}),
      },
    ];
  });

  if (options?.mediaSlotOrdinals && options.mediaSlotOrdinals.size > 0) {
    return candidates
      .map((candidate, inputOrder) => ({ candidate, inputOrder }))
      .sort((left, right) => {
        const isNumL = isNumberedMediaType(left.candidate.materialType) && left.candidate.slotIndex >= 0;
        const isNumR = isNumberedMediaType(right.candidate.materialType) && right.candidate.slotIndex >= 0;
        if (isNumL && isNumR) {
          if (left.candidate.slotIndex !== right.candidate.slotIndex) {
            return left.candidate.slotIndex - right.candidate.slotIndex;
          }
          return left.inputOrder - right.inputOrder;
        }
        if (isNumL) return -1;
        if (isNumR) return 1;
        return left.inputOrder - right.inputOrder;
      })
      .map((entry) => entry.candidate);
  }

  return candidates;
}

export interface CanvasReferenceOptions {
  allowedTypes?: readonly MaterialType[];
  excludeNodeIds?: ReadonlySet<string>;
  evaluateCommit?: (sourceNodeId: string) => { allowed: boolean; reasonCode?: string };
}

/** All compatible canvas sources remain discoverable, including pending outputs and disabled topology explanations. */
export function canvasReferenceCandidates(
  targetId: string,
  nodes: CanvasNode[],
  edges: Edge[],
  options?: CanvasReferenceOptions,
): ReferenceCandidate[] {
  const allowedSet = new Set<string>(
    options?.allowedTypes && options.allowedTypes.length > 0
      ? options.allowedTypes
      : DEFAULT_CANVAS_CANDIDATE_TYPES,
  );
  const excludeIds = options?.excludeNodeIds;

  return nodes.flatMap((node) => {
    if (node.id === targetId || excludeIds?.has(node.id)) return [];
    const source = readNodeInputSource(node);
    if (!allowedSet.has(source.materialType)) return [];
    const connected = edges.some((edge) => edge.source === node.id && edge.target === targetId);
    const validity = connected ? { valid: true } : validateCanvasConnectionStructure({ source: node.id, target: targetId }, nodes, edges);
    let reasonCode: string | undefined = !validity.valid ? validity.reasonCode : undefined;
    if (!reasonCode && options?.evaluateCommit) {
      const verdict = options.evaluateCommit(node.id);
      if (!verdict.allowed) {
        reasonCode = verdict.reasonCode ?? 'operation_incompatible';
      }
    }
    const previewText = source.materialType === 'text'
      ? normalizePreviewSnippet(source.output.text)
      : source.materialType === 'document'
        ? normalizePreviewSnippet(source.output.documentText)
        : undefined;
    return [
      {
        ...referenceToken(node.id, source.label, source.materialType as MaterialType, source.output.mediaAssets?.[0]?.url),
        availability: source.availability,
        connected,
        ...(previewText ? { previewText } : {}),
        ...(reasonCode ? { reasonCode } : {}),
      },
    ];
  });
}

/** Map structural, capacity, and operation rejection codes to user-facing i18n keys. */
export function mentionReasonKey(reasonCode: string | undefined | null): string {
  switch (reasonCode) {
    case 'self_connection':
    case 'duplicate_edge':
    case 'missing_node':
    case 'cycle':
    case 'type_contract':
      return rejectReasonKey(reasonCode);
    case 'operation_incompatible':
      return 'input.unused.noSlot';
    case 'role_conflict':
      return 'panel.reason.role_conflict';
    case 'capacity_exceeded':
    case 'slot_capacity':
      return 'input.reason.capacity';
    default:
      return pickerReasonKey(reasonCode ?? undefined);
  }
}

/**
 * Preserve user-selected operations when compatible (e.g. video_multi_ref), while letting image
 * nodes derive text_to_image <-> image_to_image/multi_reference from consumed reference inputs.
 */
export function resolveMentionPreserveOperationId(
  materialType: MaterialType | string,
  hasMatchingSlot: boolean,
  effectiveOperationId?: string,
): string | undefined {
  return hasMatchingSlot && materialType !== 'image' ? effectiveOperationId : undefined;
}

/** Build a node patch that unparks standby or inactive existing edges when re-selected via `@`. */
export function buildMentionReactivationPatch(
  targetData: Record<string, unknown>,
  existingEdgeId?: string,
): Record<string, unknown> | undefined {
  if (!existingEdgeId) return undefined;
  const standby = Array.isArray(targetData.slotStandbyEdgeIds)
    ? (targetData.slotStandbyEdgeIds as string[])
    : null;
  const hasStandbyEdge = Boolean(standby?.includes(existingEdgeId));
  const rawBindings = targetData.slotBindings && typeof targetData.slotBindings === 'object'
    ? (targetData.slotBindings as SlotBindings)
    : null;
  let reactivatedBindings: SlotBindings | null = null;
  if (rawBindings) {
    for (const [slotName, occupants] of Object.entries(rawBindings)) {
      if (occupants?.some((occupant) => occupant.edgeId === existingEdgeId && occupant.use === 'inactive')) {
        reactivatedBindings = {
          ...(reactivatedBindings ?? rawBindings),
          [slotName]: occupants.map((occupant) => (
            occupant.edgeId === existingEdgeId && occupant.use === 'inactive'
              ? { ...occupant, use: 'active' as const }
              : occupant
          )),
        };
      }
    }
  }
  if (!hasStandbyEdge && !reactivatedBindings) return undefined;
  return {
    ...(hasStandbyEdge && standby ? { slotStandbyEdgeIds: standby.filter((id) => id !== existingEdgeId) } : {}),
    ...(reactivatedBindings ? { slotBindings: reactivatedBindings } : {}),
  };
}

/** The gateway validates again at commit time and applies edge + prompt in a single graph mutation. */
export function referenceMutation(
  targetId: string,
  sourceId: string,
  prompt: string,
  edges: Edge[],
  options?: { preserveOperationId?: string; edgeData?: Record<string, unknown>; extraNodeData?: Record<string, unknown> },
): CanvasInputMutation {
  const connected = edges.some((edge) => edge.source === sourceId && edge.target === targetId);
  return {
    ...(!connected
      ? {
          addEdges: [
            {
              source: sourceId,
              target: targetId,
              ...(options?.edgeData ? { data: options.edgeData } : {}),
            },
          ],
        }
      : {}),
    ...(options?.preserveOperationId ? { preserveOperation: { targetNodeId: targetId, operationId: options.preserveOperationId } } : {}),
    nodePatches: [{ nodeId: targetId, data: { ...(options?.extraNodeData ?? {}), prompt } }],
  };
}
