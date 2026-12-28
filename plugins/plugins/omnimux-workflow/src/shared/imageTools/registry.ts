import type { ImageToolId, ImageToolMeta } from './types.ts';

/**
 * Central registry of implemented image node tools.
 * Subsequent PRs append entries here without bloating MaterialNode/index.tsx.
 */
export const IMAGE_TOOL_REGISTRY: readonly ImageToolMeta[] = Object.freeze([
  {
    id: 'element_edit',
    labelKey: 'imgTool.elEdit.title',
    titleKey: 'imgTool.elEdit.title',
    category: 'primary',
    placement: 'pinnable',
    defaultPinned: true,
    requiresImageEditModel: true,
    order: 10,
  },
  {
    id: 'hd_upscale',
    labelKey: 'imgTool.hdUpscale.title',
    titleKey: 'imgTool.hdUpscale.title',
    category: 'more',
    placement: 'pinnable',
    defaultPinned: false,
    order: 15,
  },
  {
    id: 'multi_angle',
    labelKey: 'imgTool.multiAngle.title',
    titleKey: 'imgTool.multiAngle.title',
    category: 'primary',
    placement: 'pinnable',
    defaultPinned: true,
    order: 20,
  },
  {
    id: 'grid_split',
    labelKey: 'imgTool.gridSplit.title',
    titleKey: 'imgTool.gridSplit.title',
    category: 'primary',
    placement: 'pinnable',
    defaultPinned: true,
    hasMenu: true,
    order: 30,
  },
  {
    id: 'crop',
    labelKey: 'imgTool.crop.title',
    titleKey: 'imgTool.crop.title',
    category: 'more',
    placement: 'pinnable',
    defaultPinned: false,
    order: 60,
  },
  {
    id: 'reverse_prompt',
    labelKey: 'imgTool.reversePrompt.title',
    titleKey: 'imgTool.reversePrompt.title',
    category: 'more',
    placement: 'pinnable',
    defaultPinned: false,
    order: 80,
  },
  {
    id: 'nine_grid',
    labelKey: 'imgTool.preset.groupNineGrid',
    titleKey: 'imgTool.preset.groupNineGrid',
    category: 'preset',
    placement: 'pinnable',
    defaultPinned: false,
    hasMenu: true,
    requiresImageEditModel: true,
    order: 50,
  },
  {
    id: 'portrait_adjust',
    labelKey: 'imgTool.preset.groupPortrait',
    titleKey: 'imgTool.preset.groupPortrait',
    category: 'portrait',
    placement: 'pinnable',
    defaultPinned: false,
    hasMenu: true,
    requiresImageEditModel: true,
    order: 55,
  },
  {
    id: 'panorama_720',
    labelKey: 'imgTool.preset.panorama720',
    titleKey: 'imgTool.preset.panorama720',
    category: 'preset',
    placement: 'pinnable',
    defaultPinned: false,
    requiresImageEditModel: true,
    order: 65,
  },
  {
    id: 'outpaint',
    labelKey: 'imgTool.outpaint.title',
    titleKey: 'imgTool.outpaint.title',
    category: 'more',
    placement: 'pinnable',
    defaultPinned: false,
    requiresImageEditModel: true,
    order: 42,
  },
  {
    id: 'relight',
    labelKey: 'imgTool.relight.title',
    titleKey: 'imgTool.relight.title',
    category: 'more',
    placement: 'pinnable',
    defaultPinned: false,
    requiresImageEditModel: true,
    order: 45,
  },
  {
    id: 'erase',
    labelKey: 'imgTool.mask.eraseTitle',
    titleKey: 'imgTool.mask.eraseTitle',
    category: 'more',
    placement: 'pinnable',
    defaultPinned: false,
    requiresImageEditModel: true,
    order: 46,
  },
  {
    id: 'inpaint',
    labelKey: 'imgTool.mask.inpaintTitle',
    titleKey: 'imgTool.mask.inpaintTitle',
    category: 'more',
    placement: 'pinnable',
    defaultPinned: false,
    requiresImageEditModel: true,
    order: 47,
  },
  {
    id: 'replace',
    labelKey: 'pill.replace',
    titleKey: 'pill.replace',
    category: 'primary',
    placement: 'pinnable',
    defaultPinned: true,
    importOnly: true,
    order: 100,
  },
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
