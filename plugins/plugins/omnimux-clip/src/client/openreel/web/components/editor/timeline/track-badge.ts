import {
  getTrackItems,
  trackHasAudioItems,
  trackHasVisualItems,
  type Project,
  type Track,
} from "@openreel/core";
import {
  classifyTrackDisplayKind,
  getTrackKindLabelKey,
  getTrackKindShortKey,
  isDefaultTrackName,
  resolveTrackSourcePatchKind,
} from "../../../../../track-display-kind.js";

export type TrackDisplayKind = "video" | "audio" | "text" | "image" | "graphics";

/** Visual rows count upwards from the bottom; audio rows count downwards. */
export function getTrackBadge(tracks: readonly Pick<Track, "id" | "type">[], trackId: string): string | undefined {
  const track = tracks.find(candidate => candidate.id === trackId);
  if (!track) return undefined;
  const audio = track.type === "audio";
  let index = 0;
  let count = 0;
  for (const candidate of tracks) {
    if ((candidate.type === "audio") !== audio) continue;
    if (candidate.id === trackId) index = count;
    count++;
  }
  return audio ? `A${index + 1}` : `V${count - index}`;
}

/** Resolve the semantic icon kind shown at the start of a timeline track header. */
export function resolveTrackDisplayKind(
  project: Project,
  track: Pick<Track, "id" | "type" | "role">,
): TrackDisplayKind {
  return classifyTrackDisplayKind({
    type: track.type,
    role: track.role,
    items: getTrackItems(project, track.id),
    hasVisual: trackHasVisualItems(project, track.id),
    hasAudio: trackHasAudioItems(project, track.id),
  }) as TrackDisplayKind;
}

export {
  getTrackKindLabelKey,
  getTrackKindShortKey,
  isDefaultTrackName,
  resolveTrackSourcePatchKind,
};
