/**
 * Origin-keyed ConfigPanel dispatch registry.
 *
 * Output-typed downstream cards (e.g. HD upscale, cutout, lip-sync) register
 * their compact dedicated panel here so `ConfigPanel/index.tsx` routes cleanly
 * without accumulating per-tool conditionals.
 */

import type React from 'react';
import type { MaterialNodeData } from '../../../../types/materialNode';
import type { CapabilityCatalog } from '../../../../../shared/api';
import type { RunSnapshotProof } from '../../../../../shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import type { SlotPickRequest } from './SlotWells/types.ts';
import type { RuntimeByokChannelSettings } from './channelGroups';

export const DEFAULT_ORIGIN_PANEL_SHELL_WIDTH = 600;

export interface OriginConfigPanelProps {
  nodeId: string;
  nodeData: MaterialNodeData;
  catalog: CapabilityCatalog | null;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onGenerate: (expectedInput?: RunSnapshotProof) => void;
  execBusy: boolean;
  isSubmitting?: boolean;
  runtimeSettings?: RuntimeByokChannelSettings | null;
  onOpenResourcePicker?: (requestOrMode?: SlotPickRequest | 'add' | 'replace', targetSlotIndex?: number) => void;
  onTriggerDerivedAction?: () => void;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  onSeekPreview?: (seconds: number) => void;
}

export interface OriginConfigPanelEntry {
  origin: string;
  panelWidth: number;
  component: React.FC<OriginConfigPanelProps>;
}

const ORIGIN_PANEL_REGISTRY = new Map<string, OriginConfigPanelEntry>();

export function registerOriginConfigPanel(entry: OriginConfigPanelEntry): () => void {
  ORIGIN_PANEL_REGISTRY.set(entry.origin, entry);
  return () => {
    if (ORIGIN_PANEL_REGISTRY.get(entry.origin) === entry) {
      ORIGIN_PANEL_REGISTRY.delete(entry.origin);
    }
  };
}

export function resolveOriginConfigPanel(origin: unknown): OriginConfigPanelEntry | null {
  if (typeof origin !== 'string' || !origin) return null;
  return ORIGIN_PANEL_REGISTRY.get(origin) ?? null;
}

export function resolveConfigPanelShellWidth(
  nodeData?: MaterialNodeData | { origin?: unknown } | null,
): number {
  const origin = (nodeData as { origin?: unknown } | null | undefined)?.origin;
  const entry = resolveOriginConfigPanel(origin);
  if (entry && Number.isFinite(entry.panelWidth) && entry.panelWidth > 0) {
    return entry.panelWidth;
  }
  return DEFAULT_ORIGIN_PANEL_SHELL_WIDTH;
}
