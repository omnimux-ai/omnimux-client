/**
 * Shared registry of origin tags for non-executing video-derived nodes.
 *
 * Edges from a source video node to a material node whose `origin` is listed
 * here represent visual lineage only: they pass type validation without opening
 * arbitrary video -> image/text/video execution edges, and ExecutionScheduler
 * excludes them when building the upstream dependency closure.
 */

export const VIDEO_LINEAGE_ORIGINS = [
  'video_frame_capture',
  'video_trim',
  'video_crop',
  'video_remove_subtitle',
  'video_separate_av',
  'video_separate_video',
  'video_separate_audio',
  'video_depth',
  'video_reverse_prompt',
  'video_creative_intro_frame',
  'video_matting',
  'video_dubbing',
  'video_retime',
  'video_merge',
  'video_scene_split',
  'video_transcribe',
  'video_compare',
] as const;

export type VideoLineageOrigin = (typeof VIDEO_LINEAGE_ORIGINS)[number];

const VIDEO_LINEAGE_ORIGIN_SET: ReadonlySet<string> = new Set(VIDEO_LINEAGE_ORIGINS);

/**
 * Active `(origin -> allowed derived materialType)` pairs for non-executing
 * lineage edges. PR 1 only activates `video_frame_capture -> image`; future
 * tool PRs register their own pair here as each module lands.
 */
export const ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES: Readonly<Partial<Record<VideoLineageOrigin, 'image' | 'video' | 'audio' | 'text'>>> = {
  video_frame_capture: 'image',
  video_trim: 'video',
  video_crop: 'video',
  video_remove_subtitle: 'video',
  video_separate_video: 'video',
  video_separate_audio: 'audio',
  video_reverse_prompt: 'text',
  video_creative_intro_frame: 'image',
  video_matting: 'video',
  video_dubbing: 'video',
  video_retime: 'video',
  video_merge: 'video',
  video_scene_split: 'video',
  video_transcribe: 'text',
  video_compare: 'video',
};

/** Returns active video lineage origins, optionally filtered by target materialType. */
export function listActiveVideoLineageOrigins(
  materialType?: 'image' | 'video' | 'audio' | 'text',
): VideoLineageOrigin[] {
  const result: VideoLineageOrigin[] = [];
  for (const origin of VIDEO_LINEAGE_ORIGINS) {
    const mapped = ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES[origin];
    if (!mapped) continue;
    if (materialType && mapped !== materialType) continue;
    result.push(origin);
  }
  return result;
}

/** Returns true when `origin` identifies a local video-derived import node. */
export function isVideoLineageOrigin(origin: unknown): origin is VideoLineageOrigin {
  return typeof origin === 'string' && VIDEO_LINEAGE_ORIGIN_SET.has(origin);
}

/**
 * Returns true for an active `video -> derived import material` lineage edge.
 * Strictly checks `ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES` so unimplemented
 * origins never prematurely relax connection or subgraph rules.
 */
export function isVideoDerivedLineageTarget(
  targetType: unknown,
  targetData: Record<string, unknown> | undefined | null,
  expectedMaterialType?: 'image' | 'video' | 'audio' | 'text',
): boolean {
  if (targetType !== 'material' || !targetData || typeof targetData !== 'object') return false;
  if (!isVideoLineageOrigin(targetData.origin)) return false;
  const activeType = ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES[targetData.origin];
  if (!activeType) return false;
  if (targetData.materialType !== activeType) return false;
  if (expectedMaterialType && targetData.materialType !== expectedMaterialType) return false;
  return true;
}
