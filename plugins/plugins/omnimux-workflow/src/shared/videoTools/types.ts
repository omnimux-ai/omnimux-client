/**
 * Shared types and top-bar pin defaults for video node toolbar actions.
 * Kept React-free so pure planners and registry definitions share one source.
 */

export type VideoToolId =
  | 'deconstruct-video'
  | 'storyboard-video'
  | 'extract-audio'
  | 'depth-video'
  | 'capture-frame'
  | 'clip-trim'
  | 'video-crop'
  | 'remove-subtitle'
  | 'separate-av'
  | 'reverse-prompt'
  | 'frame-breakdown'
  | 'clip-reshoot'
  | 'smart-extend'
  | 'element-replace'
  | 'creative-intro'
  | 'hd-upscale'
  | 'smart-matting'
  | 'multilingual-dub'
  | 'video-retime'
  | 'video-scene-split'
  | 'video-transcribe'
  | 'video-compare-slowmo';

export type VideoToolCategory = 'analysis' | 'edit' | 'audio' | 'creative';

export interface VideoToolSubItemDef {
  id: string;
  labelKey: string;
  iconKey: string;
  dividerBefore?: boolean;
}

export interface VideoToolDef {
  id: VideoToolId;
  labelKey: string;
  iconKey: string;
  category: VideoToolCategory;
  /** Whether the tool can be pinned into the 5 customizable top-bar slots. */
  pinnable: boolean;
  /** Default submenu items when rendered directly on the pill or inside More. */
  subItems?: readonly VideoToolSubItemDef[];
  /** Optional minimum source video duration in seconds (enforced when known). */
  minDurationSeconds?: number;
}

export const MAX_PINNED_VIDEO_TOOLS = 5;

export const DEFAULT_PINNED_VIDEO_TOOLS: readonly VideoToolId[] = [
  'deconstruct-video',
  'storyboard-video',
  'extract-audio',
  'depth-video',
  'capture-frame',
] as const;
