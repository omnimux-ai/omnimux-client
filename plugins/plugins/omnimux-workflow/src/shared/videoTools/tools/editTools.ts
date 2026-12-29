import type { VideoToolDef } from '../types.ts';

export const CAPTURE_FRAME_VIDEO_TOOL: VideoToolDef = {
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
};

export const CLIP_TRIM_VIDEO_TOOL: VideoToolDef = {
  id: 'clip-trim',
  labelKey: 'pill.clipTrim',
  iconKey: 'Scissors',
  category: 'edit',
  pinnable: true,
  minDurationSeconds: 0.1,
};

export const VIDEO_CROP_VIDEO_TOOL: VideoToolDef = {
  id: 'video-crop',
  labelKey: 'pill.videoCrop',
  iconKey: 'Crop',
  category: 'edit',
  pinnable: true,
};

export const REMOVE_SUBTITLE_VIDEO_TOOL: VideoToolDef = {
  id: 'remove-subtitle',
  labelKey: 'pill.removeSubtitle',
  iconKey: 'Eraser',
  category: 'edit',
  pinnable: true,
  subItems: [
    { id: 'remove-subtitle-auto', labelKey: 'removeSubtitle.autoTitle', iconKey: 'Eraser' },
    { id: 'remove-subtitle-box', labelKey: 'removeSubtitle.boxTitle', iconKey: 'Eraser' },
  ],
};

export const HD_UPSCALE_VIDEO_TOOL: VideoToolDef = {
  id: 'hd-upscale',
  labelKey: 'pill.hdUpscale',
  iconKey: 'Maximize2',
  category: 'edit',
  pinnable: true,
};

export const SMART_MATTING_VIDEO_TOOL: VideoToolDef = {
  id: 'smart-matting',
  labelKey: 'pill.smartMatting',
  iconKey: 'ScanFace',
  category: 'edit',
  pinnable: true,
};

export const VIDEO_RETIME_VIDEO_TOOL: VideoToolDef = {
  id: 'video-retime',
  labelKey: 'pill.videoRetime',
  iconKey: 'Gauge',
  category: 'edit',
  pinnable: true,
  minDurationSeconds: 0.1,
};

export const VIDEO_SCENE_SPLIT_VIDEO_TOOL: VideoToolDef = {
  id: 'video-scene-split',
  labelKey: 'pill.videoSceneSplit',
  iconKey: 'Layers',
  category: 'edit',
  pinnable: true,
  minDurationSeconds: 1,
};

export const VIDEO_COMPARE_SLOWMO_VIDEO_TOOL: VideoToolDef = {
  id: 'video-compare-slowmo',
  labelKey: 'pill.videoCompareSlowmo',
  iconKey: 'Clock',
  category: 'edit',
  pinnable: true,
  minDurationSeconds: 0.2,
};
