import type { VideoToolDef } from '../types.ts';

export const EXTRACT_AUDIO_VIDEO_TOOL: VideoToolDef = {
  id: 'extract-audio',
  labelKey: 'pill.extractAudio',
  iconKey: 'Music',
  category: 'audio',
  pinnable: true,
};

export const SEPARATE_AV_VIDEO_TOOL: VideoToolDef = {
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
};

export const MULTILINGUAL_DUB_VIDEO_TOOL: VideoToolDef = {
  id: 'multilingual-dub',
  labelKey: 'pill.multilingualDub',
  iconKey: 'Languages',
  category: 'audio',
  pinnable: true,
};

export const VIDEO_TRANSCRIBE_VIDEO_TOOL: VideoToolDef = {
  id: 'video-transcribe',
  labelKey: 'pill.videoTranscribe',
  iconKey: 'Captions',
  category: 'audio',
  pinnable: true,
  subItems: [
    { id: 'video-transcribe-srt', labelKey: 'videoTranscribe.modeSrt', iconKey: 'Captions' },
    { id: 'video-transcribe-text', labelKey: 'videoTranscribe.modeText', iconKey: 'FileText' },
  ],
};
