import type { ImageToolMeta } from '../types.ts';

export const LAYER_SEPARATION_IMAGE_TOOL: ImageToolMeta = Object.freeze({
  id: 'layer_separation',
  labelKey: 'imgTool.layerSep.title',
  titleKey: 'imgTool.layerSep.title',
  category: 'more',
  placement: 'pinnable',
  defaultPinned: false,
  order: 1,
});

export const HD_UPSCALE_IMAGE_TOOL: ImageToolMeta = Object.freeze({
  id: 'hd_upscale',
  labelKey: 'imgTool.hdUpscale.title',
  titleKey: 'imgTool.hdUpscale.title',
  category: 'more',
  placement: 'pinnable',
  defaultPinned: true,
  order: 15,
});

export const REMOVE_BACKGROUND_IMAGE_TOOL: ImageToolMeta = Object.freeze({
  id: 'remove_background',
  labelKey: 'imgTool.cutout.title',
  titleKey: 'imgTool.cutout.title',
  category: 'more',
  placement: 'pinnable',
  defaultPinned: false,
  order: 16,
});

export const REMOVE_WATERMARK_IMAGE_TOOL: ImageToolMeta = Object.freeze({
  id: 'remove_watermark',
  labelKey: 'imgTool.watermark.title',
  titleKey: 'imgTool.watermark.title',
  category: 'more',
  placement: 'pinnable',
  defaultPinned: false,
  order: 17,
});

export const LIP_SYNC_IMAGE_TOOL: ImageToolMeta = Object.freeze({
  id: 'lip_sync',
  labelKey: 'imgTool.lipSync.title',
  titleKey: 'imgTool.lipSync.title',
  category: 'more',
  placement: 'pinnable',
  defaultPinned: false,
  order: 18,
});

export const BASIC_EDIT_IMAGE_TOOLS: readonly ImageToolMeta[] = Object.freeze([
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
]);

export const MASK_AND_LIGHT_IMAGE_TOOLS: readonly ImageToolMeta[] = Object.freeze([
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
]);
