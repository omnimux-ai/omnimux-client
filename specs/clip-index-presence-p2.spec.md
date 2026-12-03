# P2 Specification: Local Cross-Modal Media Index, Search, and Timeline Agent Presence

- **Issue**: `#601`
- **Plugin**: `plugins/plugins/omnimux-clip`
- **Status**: Planned and implemented in isolated worktree for PR 3

## Overview

Complete `omnimux-clip` Agent perception and visual feedback across two deliverables:

1. **Part A: Local Cross-Modal Media Index and Project Search (`mediaIndex.js`)**
   - Content-addressed index cache keyed by lowercase 64-char SHA-256 digest under `<dsh home>/omnimux/clip/index/<ab>/<sha256>.json` (`schemaVersion: 1`, atomic temp-file writes, auto-invalidated when bytes change).
   - Async FFmpeg indexing (`indexMediaFile`, zero `spawnSync`, `-protocol_whitelist file,pipe`, injectable `{ bin, runChild }`):
     - `probeMediaStreams` stream inspection (`ffmpeg-missing` 503 / `media-inspection-failed` 422 when empty/unreadable).
     - Scene cut detection via `select='gt(scene,<threshold>)',showinfo` with sorted, clamped, truncated cut timestamps (`sceneThreshold` 0.05 to 0.95, `maxSceneCuts` 1 to 500).
     - Video signal metrics (`fps=1,scale=320:-2,signalstats`) reporting `avgBrightness`, `avgSaturation`, `avgMotion`, `exposure` (`dark | balanced | bright`), and `motionLevel` (`static | moderate | high`), plus optional `blurdetect` metric with graceful fallback (`blurMetricAvailable: false` when unsupported).
     - Audio pass-1 EBU R128 `loudnorm` summary (`integratedLufs`, `truePeakDbtp`, `lraLu`, `silent`).
   - `searchProjectMedia` combines English and CJK tokenization across timeline transcripts/subtitles, cached SHA-256 visual notes (`mediaNotes`), and cached local `mediaIndex` entries, returning ranked results with timeline placement spans (`timelineClips`).
   - Expose through existing tool `clip_analyze` (`mode: 'media_index' | 'search'`, preserving 18 total tools) and Host HTTP endpoints `POST /media/index` (managed handle or `projectId + mediaId` only, denying raw `path`/`sourceUrl` with `403 path-denied`) and `GET /projects/:id/search`.

2. **Part B: Timeline Agent Presence UI (`src/client/presence/`)**
   - Pure request-ID guarded store (`agentPresenceStore.js`) tracking `'idle' | 'working' | 'lingering'` states triggered by mutating/active operations (`clip_edit`, `clip_view`, `clip_analyze`, `clip_export`) and excluding read-only `clip_get`.
   - `live-channel.js` wraps command execution so active commands mark affected clips, time range, and playhead position; completed commands linger briefly (`1800ms`) before returning to `idle`; errors, lease release, disconnect, and dispose immediately `clear()` timers and reset to `idle`.
   - Strictly `.openreel-studio-root`-scoped stylesheet (`agent-presence.css`) consuming only allowlisted `--dsw-*` semantic tokens (`var(--dsw-alias-brand-primary, var(--accent))` + `color-mix`), `inset` `box-shadow` contour compatible with `overflow-hidden` clip elements, non-blocking `pointer-events: none` range sweep/playhead overlay (`AgentTimelineOverlay.tsx`), `@media (prefers-reduced-motion: reduce)` fallback, and zero Toast/Banner status narration (Show, Don't Tell).
