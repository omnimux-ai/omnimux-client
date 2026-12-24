import { getVisibleTrackRenderOrder } from "@openreel/core";

export interface LayerOrderClip {
  id: string;
  startTime: number;
  duration: number;
}

export interface LayerOrderTrack<TClip extends LayerOrderClip = LayerOrderClip> {
  id: string;
  hidden?: boolean;
  clips: readonly TClip[];
}

export interface LayerOrderOverlayClip {
  trackId: string;
}

export type NativeCompositingStep<
  TTrack extends LayerOrderTrack<TClip>,
  TClip extends LayerOrderClip,
  TShape extends LayerOrderOverlayClip,
  TText extends LayerOrderOverlayClip,
> =
  | { kind: "transition"; track: TTrack; trackIndex: number }
  | { kind: "video"; clip: TClip; track: TTrack; trackIndex: number }
  | { kind: "image"; clip: TClip; track: TTrack; trackIndex: number }
  | { kind: "shapes"; track: TTrack; trackIndex: number; clips: TShape[] }
  | { kind: "motion"; track: TTrack; trackIndex: number }
  | { kind: "texts"; track: TTrack; trackIndex: number; clips: TText[] };

export interface PlanNativeCompositingParams<
  TTrack extends LayerOrderTrack<TClip>,
  TClip extends LayerOrderClip,
  TShape extends LayerOrderOverlayClip,
  TText extends LayerOrderOverlayClip,
> {
  tracks: readonly TTrack[];
  time: number;
  activeVideoClipId: string | null;
  transitionTrackIndex: number | null;
  isImageClip: (clip: TClip) => boolean;
  shapeClips: readonly TShape[];
  textClips: readonly TText[];
  hasMotionOnTrack: (track: TTrack) => boolean;
}

/**
 * Produce the bottom-to-top compositing plan for native video playback, matching
 * paused preview track order (`getVisibleTrackRenderOrder`, higher track index first).
 */
export function planNativeCompositingPass<
  TTrack extends LayerOrderTrack<TClip>,
  TClip extends LayerOrderClip,
  TShape extends LayerOrderOverlayClip,
  TText extends LayerOrderOverlayClip,
>(
  params: PlanNativeCompositingParams<TTrack, TClip, TShape, TText>,
): Array<NativeCompositingStep<TTrack, TClip, TShape, TText>> {
  const steps: Array<NativeCompositingStep<TTrack, TClip, TShape, TText>> = [];
  const orderedTracks = getVisibleTrackRenderOrder(
    params.tracks as Parameters<typeof getVisibleTrackRenderOrder>[0],
  ) as Array<{ track: TTrack; originalIndex: number }>;

  for (const { track, originalIndex } of orderedTracks) {
    if (
      params.transitionTrackIndex !== null &&
      originalIndex === params.transitionTrackIndex
    ) {
      steps.push({ kind: "transition", track, trackIndex: originalIndex });
    } else {
      for (const clip of track.clips) {
        if (
          params.time < clip.startTime ||
          params.time >= clip.startTime + clip.duration
        ) {
          continue;
        }
        if (
          params.activeVideoClipId !== null &&
          clip.id === params.activeVideoClipId
        ) {
          steps.push({ kind: "video", clip, track, trackIndex: originalIndex });
        } else if (params.isImageClip(clip)) {
          steps.push({ kind: "image", clip, track, trackIndex: originalIndex });
        }
      }
    }

    const trackShapes = params.shapeClips.filter(
      (clip) => clip.trackId === track.id,
    );
    if (trackShapes.length > 0) {
      steps.push({
        kind: "shapes",
        track,
        trackIndex: originalIndex,
        clips: trackShapes,
      });
    }

    if (params.hasMotionOnTrack(track)) {
      steps.push({ kind: "motion", track, trackIndex: originalIndex });
    }

    const trackTexts = params.textClips.filter(
      (clip) => clip.trackId === track.id,
    );
    if (trackTexts.length > 0) {
      steps.push({
        kind: "texts",
        track,
        trackIndex: originalIndex,
        clips: trackTexts,
      });
    }
  }

  return steps;
}

function isClipActiveAt(
  clip: { startTime: number; duration: number },
  position: number,
): boolean {
  return position >= clip.startTime && position < clip.startTime + clip.duration;
}

/**
 * Order image clips for startup preloading so clips visible at `startPosition`
 * decode first and are never evicted by earlier off-screen clips.
 */
export function selectStartupImagePreloadOrder<
  T extends { clip: { startTime: number; duration: number } },
>(imageClips: readonly T[], startPosition: number): T[] {
  return imageClips
    .map((entry, index) => {
      const { startTime, duration } = entry.clip;
      let rank = 2;
      let distance = Math.max(0, startPosition - (startTime + duration));
      if (isClipActiveAt(entry.clip, startPosition)) {
        rank = 0;
        distance = index;
      } else if (startTime > startPosition) {
        rank = 1;
        distance = startTime - startPosition;
      }
      return { entry, rank, distance, index };
    })
    .sort((a, b) => a.rank - b.rank || a.distance - b.distance || a.index - b.index)
    .map((item) => item.entry);
}

/**
 * Always preload clips active at `startPosition`; preload non-active clips only
 * while the bitmap cache stays below 75% of its byte budget.
 */
export function shouldContinueStartupImagePreload(
  clip: { startTime: number; duration: number },
  startPosition: number,
  cacheByteLength: number,
  cacheBudget: number,
): boolean {
  if (isClipActiveAt(clip, startPosition)) return true;
  if (!Number.isFinite(cacheBudget) || cacheBudget <= 0) return false;
  return cacheByteLength < cacheBudget * 0.75;
}
