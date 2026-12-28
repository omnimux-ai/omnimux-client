import type { ImageToolMeta } from '../types.ts';

export const PRESET_IMAGE_TOOLS: readonly ImageToolMeta[] = Object.freeze([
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
]);
