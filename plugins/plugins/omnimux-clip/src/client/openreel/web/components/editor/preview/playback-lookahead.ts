/**
 * Look-ahead scheduling for playback (pre-roll).
 *
 * A clip is needed on screen when its own start is reached, or earlier when a transition into it begins.
 * This module decides, from the timeline alone, which upcoming clips to open, ordered by when they are needed.
 */

export const PLAYBACK_LOOKAHEAD_S = 2;
/** Maximum number of decoders opened ahead of the playhead at once. */
export const PLAYBACK_DECODER_LOOKAHEAD_MAX = 2;
/** Holding a look-ahead decoder longer than this multiple of the horizon past its need point means a seek or loop left it behind. */
export const LOOKAHEAD_STALE_FACTOR = 3;

export interface LookaheadClip {
  id: string;
  startTime: number;
  duration: number;
}

export interface LookaheadTransition {
  id: string;
  type: string;
  clipAId: string;
  clipBId?: string;
}

export interface LookaheadTrack {
  hidden?: boolean;
  clips: readonly LookaheadClip[];
}

export interface LookaheadTarget {
  clipId: string;
  trackIndex: number;
  /** Timeline time at which the clip first has to be on screen (its start, or the start of the transition into it). */
  needAt: number;
  reason: "start" | "transition";
  /** The transition that pulls the need point forward, when reason is "transition". */
  transitionId?: string;
}

export interface TransitionWarmTarget {
  transitionId: string;
  type: string;
  clipAId: string;
  clipBId: string;
  trackIndex: number;
  /** Timeline time at which the transition's first frame is rendered. */
  needAt: number;
}

export interface LookaheadPlanInput {
  tracks: readonly LookaheadTrack[];
  /** Transitions of each track, in the same order as `tracks`. */
  transitionsByTrack: ReadonlyArray<readonly LookaheadTransition[]>;
  time: number;
  /** How far ahead of its need point a clip is opened. Defaults to PLAYBACK_LOOKAHEAD_S. */
  horizonS?: number;
  /** First and last timeline time at which a transition renders. */
  transitionWindow: (transition: LookaheadTransition, clipA: LookaheadClip) => { start: number; end: number };
  /** True for clips that need a video decoder (skips images and missing media). */
  isDecodable: (clip: LookaheadClip) => boolean;
}

export interface LookaheadPlan {
  /** Upcoming clips ordered most urgent first. */
  clips: LookaheadTarget[];
  /** Upcoming transitions whose first frame is inside the horizon, most urgent first. */
  transitions: TransitionWarmTarget[];
}

interface ClipIndex {
  byStart: LookaheadClip[];
  position: Map<string, number>;
}

type TrackIndexes = WeakMap<readonly LookaheadClip[], ClipIndex>;

/** Each edit replaces a track's clip array. Reuse the index for unchanged tracks within a playback session. */
export function createLookaheadPlanner(): (input: LookaheadPlanInput) => LookaheadPlan {
  const indexes: TrackIndexes = new WeakMap();
  return (input) => planLookahead(input, indexes);
}

function indexClips(clips: readonly LookaheadClip[], indexes: TrackIndexes): ClipIndex {
  const previous = indexes.get(clips);
  if (previous) return previous;
  const position = new Map<string, number>();
  clips.forEach((clip, i) => position.set(clip.id, i));
  const index = { byStart: [...clips].sort((a, b) => a.startTime - b.startTime), position };
  indexes.set(clips, index);
  return index;
}

/** First start strictly after the playhead. Seeking or looping backwards needs no special case. */
function firstUpcoming(clips: readonly LookaheadClip[], time: number): number {
  let low = 0;
  let high = clips.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (clips[mid].startTime <= time) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function planLookahead(input: LookaheadPlanInput, indexes: TrackIndexes = new WeakMap()): LookaheadPlan {
  const horizon = input.horizonS ?? PLAYBACK_LOOKAHEAD_S;
  const { time } = input;
  const byClip = new Map<string, LookaheadTarget>();
  const transitions: TransitionWarmTarget[] = [];

  const note = (target: LookaheadTarget) => {
    const known = byClip.get(target.clipId);
    if (!known || target.needAt < known.needAt) byClip.set(target.clipId, target);
  };

  input.tracks.forEach((track, trackIndex) => {
    if (track.hidden || track.clips.length === 0) return;
    const { byStart, position } = indexClips(track.clips, indexes);
    for (let i = firstUpcoming(byStart, time); i < byStart.length; i++) {
      const clip = byStart[i];
      if (clip.startTime - time > horizon) break;
      if (!input.isDecodable(clip)) continue;
      note({ clipId: clip.id, trackIndex, needAt: clip.startTime, reason: "start" });
    }

    for (const transition of input.transitionsByTrack[trackIndex] ?? []) {
      if (!transition.clipBId) continue;
      const a = position.get(transition.clipAId);
      const b = position.get(transition.clipBId);
      if (a === undefined || b === undefined) continue;
      const clipA = track.clips[a];
      const clipB = track.clips[b];
      const { start } = input.transitionWindow(transition, clipA);
      if (start - time > horizon || (start <= time && clipB.startTime <= time)) continue;
      if (!input.isDecodable(clipA) || !input.isDecodable(clipB)) continue;
      if (start < clipB.startTime) {
        note({ clipId: clipB.id, trackIndex, needAt: start, reason: "transition", transitionId: transition.id });
      }
      if (start > time && start - time <= horizon) {
        transitions.push({ transitionId: transition.id, type: transition.type, clipAId: clipA.id, clipBId: clipB.id, trackIndex, needAt: start });
      }
    }
  });

  for (const [id, target] of byClip) {
    if (target.needAt <= time || target.needAt - time > horizon) byClip.delete(id);
  }

  const clips = [...byClip.values()].sort((a, b) => {
    const order = a.needAt - b.needAt || a.trackIndex - b.trackIndex;
    if (order) return order;
    const position = indexes.get(input.tracks[a.trackIndex].clips)!.position;
    return position.get(a.clipId)! - position.get(b.clipId)!;
  });
  transitions.sort((a, b) => a.needAt - b.needAt || a.trackIndex - b.trackIndex);
  return { clips, transitions };
}

/** True when a held look-ahead decoder was left behind by a seek or loop and should be released. */
export function isLookaheadStale(entry: { needAt: number; endTime: number }, time: number, horizonS = PLAYBACK_LOOKAHEAD_S): boolean {
  return entry.needAt - time > horizonS * LOOKAHEAD_STALE_FACTOR || time >= entry.endTime;
}
