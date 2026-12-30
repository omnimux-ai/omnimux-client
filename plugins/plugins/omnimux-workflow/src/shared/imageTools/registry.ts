import type { ImageToolId, ImageToolMeta } from './types.ts';
import {
  ELEMENT_EDIT_IMAGE_TOOL,
  IMPORT_ONLY_IMAGE_TOOLS,
  SECONDARY_PRIMARY_IMAGE_TOOLS,
} from './tools/primaryTools.ts';
import { PRESET_IMAGE_TOOLS } from './tools/presetTools.ts';
import {
  BASIC_EDIT_IMAGE_TOOLS,
  HD_UPSCALE_IMAGE_TOOL,
  LAYER_SEPARATION_IMAGE_TOOL,
  LIP_SYNC_IMAGE_TOOL,
  MASK_AND_LIGHT_IMAGE_TOOLS,
  REMOVE_BACKGROUND_IMAGE_TOOL,
  REMOVE_WATERMARK_IMAGE_TOOL,
} from './tools/editTools.ts';

/**
 * Central registry of implemented image node tools.
 * Tool definitions live under `./tools/*.ts` to reduce merge collisions;
 * this file keeps the public frozen assembly and lookup helpers.
 */
export const IMAGE_TOOL_REGISTRY: readonly ImageToolMeta[] = Object.freeze([
  ELEMENT_EDIT_IMAGE_TOOL,
  LAYER_SEPARATION_IMAGE_TOOL,
  HD_UPSCALE_IMAGE_TOOL,
  REMOVE_BACKGROUND_IMAGE_TOOL,
  REMOVE_WATERMARK_IMAGE_TOOL,
  LIP_SYNC_IMAGE_TOOL,
  ...SECONDARY_PRIMARY_IMAGE_TOOLS,
  ...BASIC_EDIT_IMAGE_TOOLS,
  ...PRESET_IMAGE_TOOLS,
  ...MASK_AND_LIGHT_IMAGE_TOOLS,
  ...IMPORT_ONLY_IMAGE_TOOLS,
]);

const TOOL_MAP: ReadonlyMap<ImageToolId, ImageToolMeta> = new Map(
  IMAGE_TOOL_REGISTRY.map((entry) => [entry.id, entry]),
);

export const DEFAULT_PINNED_IMAGE_TOOL_IDS: readonly ImageToolId[] = Object.freeze(
  IMAGE_TOOL_REGISTRY.filter((entry) => entry.defaultPinned).map((entry) => entry.id),
);

export function getImageToolMeta(id: string): ImageToolMeta | undefined {
  return TOOL_MAP.get(id as ImageToolId);
}

export function listPinnableImageTools(): ImageToolMeta[] {
  return IMAGE_TOOL_REGISTRY
    .filter((entry) => entry.placement === 'pinnable')
    .slice()
    .sort((a, b) => a.order - b.order);
}

export function listMoreMenuImageTools(pinnedIds: readonly ImageToolId[]): ImageToolMeta[] {
  const pinnedSet = new Set(pinnedIds);
  return listPinnableImageTools().filter((entry) => !pinnedSet.has(entry.id));
}
