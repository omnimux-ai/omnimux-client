import type { ImageToolMeta } from '../types.ts';

export const ELEMENT_EDIT_IMAGE_TOOL: ImageToolMeta = Object.freeze({
  id: 'element_edit',
  labelKey: 'imgTool.elEdit.title',
  titleKey: 'imgTool.elEdit.title',
  category: 'primary',
  placement: 'pinnable',
  defaultPinned: true,
  requiresImageEditModel: true,
  order: 10,
});

export const PRIMARY_IMAGE_TOOLS: readonly ImageToolMeta[] = Object.freeze([
  ELEMENT_EDIT_IMAGE_TOOL,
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
]);

export const SECONDARY_PRIMARY_IMAGE_TOOLS: readonly ImageToolMeta[] = Object.freeze(
  PRIMARY_IMAGE_TOOLS.slice(1),
);

export const IMPORT_ONLY_IMAGE_TOOLS: readonly ImageToolMeta[] = Object.freeze([
  {
    id: 'replace',
    labelKey: 'pill.replace',
    titleKey: 'pill.replace',
    category: 'primary',
    placement: 'pinnable',
    defaultPinned: false,
    importOnly: true,
    order: 100,
  },
]);
