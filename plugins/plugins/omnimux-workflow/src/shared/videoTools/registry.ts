/**
 * Declarative registry for video node floating toolbar actions.
 *
 * Each PR in the video tools roadmap registers its tool metadata here so
 * `MaterialNode/index.tsx` stays thin and toolbar customization, overflow
 * menus, and cascading submenus stay driven by one source of truth.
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
  | 'hd-upscale';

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

export const VIDEO_TOOL_REGISTRY: readonly VideoToolDef[] = [
  {
    id: 'deconstruct-video',
    labelKey: 'pill.deconstructVideo',
    iconKey: 'FileSpreadsheet',
    category: 'analysis',
    pinnable: true,
  },
  {
    id: 'storyboard-video',
    labelKey: 'pill.storyboardVideo',
    iconKey: 'Clapperboard',
    category: 'analysis',
    pinnable: true,
  },
  {
    id: 'extract-audio',
    labelKey: 'pill.extractAudio',
    iconKey: 'Music',
    category: 'audio',
    pinnable: true,
  },
  {
    id: 'depth-video',
    labelKey: 'pill.depthVideo',
    iconKey: 'Scan',
    category: 'analysis',
    pinnable: true,
  },
  {
    id: 'capture-frame',
    labelKey: 'pill.captureFrame',
    iconKey: 'Focus',
    category: 'edit',
    pinnable: true,
    subItems: [
      { id: 'capture-frame-current', labelKey: 'captureFrame.currentFrame', iconKey: 'Focus' },
      { id: 'capture-frame-first', labelKey: 'captureFrame.firstFrame', iconKey: 'Focus' },
      { id: 'capture-frame-last', labelKey: 'captureFrame.lastFrame', iconKey: 'Focus' },
    ],
  },
  {
    id: 'clip-trim',
    labelKey: 'pill.clipTrim',
    iconKey: 'Scissors',
    category: 'edit',
    pinnable: true,
    minDurationSeconds: 0.1,
  },
  {
    id: 'video-crop',
    labelKey: 'pill.videoCrop',
    iconKey: 'Crop',
    category: 'edit',
    pinnable: true,
  },
  {
    id: 'remove-subtitle',
    labelKey: 'pill.removeSubtitle',
    iconKey: 'Eraser',
    category: 'edit',
    pinnable: true,
    subItems: [
      { id: 'remove-subtitle-auto', labelKey: 'removeSubtitle.autoTitle', iconKey: 'Eraser' },
      { id: 'remove-subtitle-box', labelKey: 'removeSubtitle.boxTitle', iconKey: 'Eraser' },
    ],
  },
  {
    id: 'separate-av',
    labelKey: 'pill.separateAv',
    iconKey: 'AudioLines',
    category: 'audio',
    pinnable: true,
    subItems: [
      { id: 'separate-av-split', labelKey: 'separateAv.split', iconKey: 'AudioLines' },
      { id: 'separate-av-vocals', labelKey: 'separateAv.vocals', iconKey: 'Mic' },
      { id: 'separate-av-music', labelKey: 'separateAv.music', iconKey: 'Music' },
    ],
  },
  {
    id: 'reverse-prompt',
    labelKey: 'pill.reversePrompt',
    iconKey: 'Sparkles',
    category: 'analysis',
    pinnable: true,
  },
  {
    id: 'frame-breakdown',
    labelKey: 'pill.frameBreakdown',
    iconKey: 'Film',
    category: 'analysis',
    pinnable: true,
  },
  {
    id: 'clip-reshoot',
    labelKey: 'pill.clipReshoot',
    iconKey: 'RefreshCw',
    category: 'creative',
    pinnable: true,
  },
  {
    id: 'smart-extend',
    labelKey: 'pill.smartExtend',
    iconKey: 'Clock',
    category: 'creative',
    pinnable: true,
  },
  {
    id: 'element-replace',
    labelKey: 'pill.elementReplace',
    iconKey: 'ArrowLeftRight',
    category: 'creative',
    pinnable: true,
  },
  {
    id: 'creative-intro',
    labelKey: 'pill.creativeIntro',
    iconKey: 'Sparkles',
    category: 'creative',
    pinnable: true,
  },
  {
    id: 'hd-upscale',
    labelKey: 'pill.hdUpscale',
    iconKey: 'Maximize2',
    category: 'edit',
    pinnable: true,
  },
] as const;

const VIDEO_TOOL_MAP: ReadonlyMap<VideoToolId, VideoToolDef> = new Map(
  VIDEO_TOOL_REGISTRY.map((def) => [def.id, def]),
);

export function getVideoToolDef(id: string): VideoToolDef | undefined {
  return VIDEO_TOOL_MAP.get(id as VideoToolId);
}

export function getPinnableVideoTools(): VideoToolDef[] {
  return VIDEO_TOOL_REGISTRY.filter((def) => def.pinnable);
}

export function isKnownVideoToolId(id: unknown): id is VideoToolId {
  return typeof id === 'string' && VIDEO_TOOL_MAP.has(id as VideoToolId);
}
