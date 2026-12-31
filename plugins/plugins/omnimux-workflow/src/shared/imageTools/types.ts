/**
 * Shared types for the modular infinite-canvas image node toolbar.
 * Kept React-free so pure planners and registry logic run under node --test.
 */

export const MAX_PINNED_IMAGE_TOOLS = 5;

export const IMAGE_TOOLBAR_PREFS_STORAGE_KEY = 'omnimux-workflow:image-toolbar-pins:v1';
export const IMAGE_TOOLBAR_PREFS_EVENT = 'omnimux:image-toolbar-pins-changed';

export type ImageToolId =
  | 'replace'
  | 'layer_separation'
  | 'element_edit'
  | 'multi_angle'
  | 'grid_split'
  | 'outpaint'
  | 'relight'
  | 'erase'
  | 'inpaint'
  | 'crop'
  | 'reverse_prompt'
  | 'portrait_adjust'
  | 'emotion_adjust'
  | 'panorama_720'
  | 'nine_grid'
  | 'hd_upscale'
  | 'remove_background'
  | 'remove_watermark'
  | 'lip_sync';

export type ImageToolPlacement = 'pinnable' | 'utility';

export type ImageToolCategory = 'primary' | 'portrait' | 'preset' | 'more';

export type ImageToolMode =
  | 'idle'
  | 'lightbox'
  | 'customize'
  | 'crop'
  | 'annotate'
  | 'multi_angle'
  | 'relight'
  | 'emotion'
  | 'erase'
  | 'inpaint'
  | 'element_edit'
  | 'outpaint'
  | 'grid_split'
  | 'layer_separation'
  | 'hd_upscale'
  | 'remove_background'
  | 'remove_watermark'
  | 'lip_sync';

export interface ImageToolMeta {
  id: ImageToolId;
  labelKey: string;
  titleKey: string;
  category: ImageToolCategory;
  placement: ImageToolPlacement;
  defaultPinned: boolean;
  /** Shows a submenu trigger instead of executing immediately. */
  hasMenu?: boolean;
  /** Requires a live image_to_image / multi_reference model in the catalog. */
  requiresImageEditModel?: boolean;
  /** Requires an import node (e.g. replacing source media). */
  importOnly?: boolean;
  /** Visual order inside the More menu when not pinned. */
  order: number;
}

export interface ToolbarCustomizationState {
  version: 1;
  pinnedIds: ImageToolId[];
}

export interface ResolvedImageEditModel {
  modelId: string;
  label: string;
  operationId: 'image_to_image' | 'multi_reference';
  maxReferences: number | null;
  aspectRatioOptions: Array<{ value: string; label: string }>;
  defaultAspectRatio?: string;
  resolutionOptions: Array<{ value: string; label: string }>;
  defaultResolution?: string;
}

export interface ImageToolGraphNode {
  id: string;
  type?: string;
  parentId?: string;
  width?: number;
  height?: number;
  style?: object;
  position?: { x: number; y: number };
  selected?: boolean;
  data?: Record<string, unknown>;
}

export interface ImageToolGraphEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
}

export interface ImageToolNodePatch {
  nodeId: string;
  data: Record<string, unknown>;
  node?: Record<string, unknown>;
}
