/**
 * Declarative registry for video node floating toolbar actions.
 *
 * Tool definitions live under `./tools/*.ts` and shared types/defaults live
 * in `./types.ts`; this file preserves the public export surface and exact
 * registry ordering.
 */
import type { VideoToolDef, VideoToolId } from './types.ts';
import {
  DECONSTRUCT_VIDEO_TOOL,
  DEPTH_VIDEO_TOOL,
  FRAME_BREAKDOWN_VIDEO_TOOL,
  REVERSE_PROMPT_VIDEO_TOOL,
  STORYBOARD_VIDEO_TOOL,
} from './tools/analysisTools.ts';
import {
  EXTRACT_AUDIO_VIDEO_TOOL,
  MULTILINGUAL_DUB_VIDEO_TOOL,
  SEPARATE_AV_VIDEO_TOOL,
  VIDEO_TRANSCRIBE_VIDEO_TOOL,
} from './tools/audioTools.ts';
import {
  CAPTURE_FRAME_VIDEO_TOOL,
  CLIP_TRIM_VIDEO_TOOL,
  HD_UPSCALE_VIDEO_TOOL,
  REMOVE_SUBTITLE_VIDEO_TOOL,
  SMART_MATTING_VIDEO_TOOL,
  VIDEO_CROP_VIDEO_TOOL,
  VIDEO_RETIME_VIDEO_TOOL,
  VIDEO_SCENE_SPLIT_VIDEO_TOOL,
  VIDEO_COMPARE_SLOWMO_VIDEO_TOOL,
} from './tools/editTools.ts';
import { CREATIVE_VIDEO_TOOLS } from './tools/creativeTools.ts';

export type {
  VideoToolCategory,
  VideoToolDef,
  VideoToolId,
  VideoToolSubItemDef,
} from './types.ts';
export {
  DEFAULT_PINNED_VIDEO_TOOLS,
  MAX_PINNED_VIDEO_TOOLS,
} from './types.ts';

export const VIDEO_TOOL_REGISTRY: readonly VideoToolDef[] = [
  DECONSTRUCT_VIDEO_TOOL,
  STORYBOARD_VIDEO_TOOL,
  EXTRACT_AUDIO_VIDEO_TOOL,
  DEPTH_VIDEO_TOOL,
  CAPTURE_FRAME_VIDEO_TOOL,
  CLIP_TRIM_VIDEO_TOOL,
  VIDEO_CROP_VIDEO_TOOL,
  REMOVE_SUBTITLE_VIDEO_TOOL,
  SEPARATE_AV_VIDEO_TOOL,
  REVERSE_PROMPT_VIDEO_TOOL,
  FRAME_BREAKDOWN_VIDEO_TOOL,
  ...CREATIVE_VIDEO_TOOLS,
  HD_UPSCALE_VIDEO_TOOL,
  SMART_MATTING_VIDEO_TOOL,
  MULTILINGUAL_DUB_VIDEO_TOOL,
  VIDEO_RETIME_VIDEO_TOOL,
  VIDEO_SCENE_SPLIT_VIDEO_TOOL,
  VIDEO_TRANSCRIBE_VIDEO_TOOL,
  VIDEO_COMPARE_SLOWMO_VIDEO_TOOL,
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
