import type { MaterialType } from '../../../../../../shared/canvasTypes.ts';
import { acceptsFeedAsset } from '../../../../../../shared/graph/feedSlot/autoFillSlots.ts';
import type { SlotLayoutPreset, SlotSpec } from '../../../../../../shared/graph/feedSlot/types.ts';

export const DRAG_THRESHOLD_PX = 5;

export interface SlotDropDescriptor {
  dropId: string;
  slot: string;
  edgeId?: string;
  spec: SlotSpec;
  materialType?: MaterialType;
  state?: 'ready' | 'inactive' | 'pending' | 'invalid';
  isStripReference: boolean;
  remainingCapacity: number;
  assetMeta?: {
    mimeType?: string;
    sizeBytes?: number;
    durationSec?: number;
  };
}

export interface RectLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function isDraggableState(state: SlotDropDescriptor['state']): boolean {
  return state !== 'inactive' && state !== 'invalid';
}

function fitsSlotSpec(source: SlotDropDescriptor, targetSpec: SlotSpec): boolean {
  const effectiveType = source.materialType ?? source.spec.type;
  if (effectiveType !== targetSpec.type) return false;
  if (!source.assetMeta) return true;
  return acceptsFeedAsset(targetSpec, {
    type: effectiveType,
    mimeType: source.assetMeta.mimeType,
    sizeBytes: source.assetMeta.sizeBytes,
    durationSec: source.assetMeta.durationSec,
  });
}

export function canSwapWells(
  source: SlotDropDescriptor,
  target: SlotDropDescriptor,
  preset: SlotLayoutPreset,
): boolean {
  if (!source.edgeId || !isDraggableState(source.state)) return false;
  if (source.dropId === target.dropId) return false;
  if (target.edgeId && !isDraggableState(target.state)) return false;

  if (source.slot === target.slot) {
    return Boolean(target.edgeId);
  }

  if (
    preset === 'strip'
    && source.isStripReference
    && target.isStripReference
    && source.spec.type !== target.spec.type
  ) {
    return Boolean(target.edgeId);
  }

  if (!fitsSlotSpec(source, target.spec)) return false;
  if (target.edgeId) {
    return fitsSlotSpec(target, source.spec);
  }
  return target.remainingCapacity > 0;
}

export function findDropTargetAtPoint(
  clientX: number,
  clientY: number,
  candidates: readonly { descriptor: SlotDropDescriptor; rect: RectLike }[],
  source: SlotDropDescriptor,
  preset: SlotLayoutPreset,
  slackPx = 4,
): SlotDropDescriptor | null {
  let exactHit: { descriptor: SlotDropDescriptor; distSq: number } | null = null;
  let slackHit: { descriptor: SlotDropDescriptor; distSq: number } | null = null;

  for (const candidate of candidates) {
    if (!canSwapWells(source, candidate.descriptor, preset)) continue;
    const { rect } = candidate;
    const cx = (rect.left + rect.right) / 2;
    const cy = (rect.top + rect.bottom) / 2;
    const distSq = (clientX - cx) ** 2 + (clientY - cy) ** 2;

    if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
      if (!exactHit || distSq < exactHit.distSq) {
        exactHit = { descriptor: candidate.descriptor, distSq };
      }
      continue;
    }

    if (
      slackPx > 0
      && clientX >= rect.left - slackPx
      && clientX <= rect.right + slackPx
      && clientY >= rect.top - slackPx
      && clientY <= rect.bottom + slackPx
    ) {
      if (!slackHit || distSq < slackHit.distSq) {
        slackHit = { descriptor: candidate.descriptor, distSq };
      }
    }
  }

  return exactHit?.descriptor ?? slackHit?.descriptor ?? null;
}
