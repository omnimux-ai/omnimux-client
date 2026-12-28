import type { VideoToolDef } from '../types.ts';

export const CREATIVE_VIDEO_TOOLS: readonly VideoToolDef[] = [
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
] as const;
