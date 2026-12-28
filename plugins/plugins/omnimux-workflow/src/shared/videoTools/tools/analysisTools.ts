import type { VideoToolDef } from '../types.ts';

export const DECONSTRUCT_VIDEO_TOOL: VideoToolDef = {
  id: 'deconstruct-video',
  labelKey: 'pill.deconstructVideo',
  iconKey: 'FileSpreadsheet',
  category: 'analysis',
  pinnable: true,
};

export const STORYBOARD_VIDEO_TOOL: VideoToolDef = {
  id: 'storyboard-video',
  labelKey: 'pill.storyboardVideo',
  iconKey: 'Clapperboard',
  category: 'analysis',
  pinnable: true,
};

export const DEPTH_VIDEO_TOOL: VideoToolDef = {
  id: 'depth-video',
  labelKey: 'pill.depthVideo',
  iconKey: 'Scan',
  category: 'analysis',
  pinnable: true,
};

export const REVERSE_PROMPT_VIDEO_TOOL: VideoToolDef = {
  id: 'reverse-prompt',
  labelKey: 'pill.reversePrompt',
  iconKey: 'Sparkles',
  category: 'analysis',
  pinnable: true,
};

export const FRAME_BREAKDOWN_VIDEO_TOOL: VideoToolDef = {
  id: 'frame-breakdown',
  labelKey: 'pill.frameBreakdown',
  iconKey: 'Film',
  category: 'analysis',
  pinnable: true,
};
