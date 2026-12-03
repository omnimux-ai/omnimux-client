# Spec: Expose Grading, Freeze, Reverse, Solid, Sequence, In/Out Primitives & Non-Destructive Multi-Aspect Reframe Export (`#630`)

## Status

Implementing on branch `feat/clip-primitives-reframe-p3a` (Issue `#630`).

## Problem & Goals

OpenReel core already implements Lumetri color grading, built-in filter looks (`FILTER_PRESETS`), freeze frames, reverse playback, audio track racks, fades, dialogue cleanup, sequence geometry/background settings, and ranged export (`VideoExportSettings.range`), while the host media pipeline already provides two-pass EBU R128 loudness normalization (`normalizeMp4Loudness`). However, the `omnimux-clip` agent surface (`18` tools) lacked direct bindings for these editing primitives, serialized sequence In/Out range parity, and non-destructive multi-aspect focal reframing on export.

This change delivers PR 1 (`P3-A`) of the Clip P0–P4 roadmap:
1. Keep total `clip_*` tool count strictly at `18`.
2. Expose built-in filter looks via `clip_templates(kind: 'look')`.
3. Expose 10 new or extended `clip_edit` primitives with full Live + Headless parity and `clip_get` projections.
4. Add non-destructive multi-aspect focal `reframe` (`original`, `9:16`, `1:1`, `4:5`) and `rangeOnly`/`fromSec`/`toSec` range selection to `clip_export`, integrated cleanly with two-pass `loudnorm`.
5. Update `CLIP_PROMPT`, `skills/clip-craft/SKILL.md`, and `plugins/docs/contracts/plugin-agent-tools-inventory.md` with restrained, anti-overediting craft guidance.

## Design Summary

### 1. Built-In Look Catalog (`clip_templates`)
- Export `FILTER_PRESETS` from `src/templates/openreel-entry.ts` into the host template bundle (`lib/openreel-templates.js`).
- Extend `TEMPLATE_KINDS` in `src/templates/catalog.js` with `'look'` and return `lookPresets` (projected with `id`, `name`, `category`, `description`, `effectCount`), supporting `category` and `templateId` filters.
- Extend `clip_templates` schema in `src/tools.js` (`kind: ['all', 'graphic', 'editing', 'text_animation', 'look']`).

### 2. New & Extended `clip_edit` Primitives (Live + Headless Parity)
- `set_grade`: applies OpenReel filter looks (`lookId`/`presetId`, `intensity`/`strength`) and/or Lumetri color grading (`exposure`, `contrast`, `highlights`, `shadows`, `whites`, `blacks`, `saturation`, `vignette` in `-1..1`; `temperature`, `tint` in `-100..100`) and `reset: true`. Dispatches `effect/setStack` and `clip/setColorGrading`.
- `freeze_frame`: inserts a hold frame (`atSec` or `timelineSec`, `durationSec`) or clears freeze frames (`clear: true`), computing exact source time under `SpeedEngine` (including speed ramps and reverse playback), updating effective clip duration, rescaling keyframes, preserving transitions, and enforcing non-overlap via `requirePlacement`.
- `reverse_clip`: sets or toggles `reversed` via `clip/setReverse`.
- `detach_audio`: extracts an audio-only sibling clip (`separatedFromClipId`, `sourceMonitorComponent: 'audio'`, `opacity: 0`) onto an available unlocked audio track (or auto-created audio track) while preserving timing/speed/fades/effects and muting the source video clip (`audio/setVolume: 0`). Guards against duplicate detach on the same source window.
- `duplicate_clip`: duplicates a visual/audio/overlay clip (excluding read-only graphic members and motion items) at explicit `startSec` or the next non-overlapping gap on `targetTrackId`, cloning effects/keyframes with fresh IDs.
- `add_solid`: creates a full-canvas solid rectangle `ShapeClip` via `shape/create` on an unlocked `graphics` track (`color`, `opacity`, `startSec`, `durationSec`/`endSec`).
- `set_sequence`: updates project dimensions (`aspectPreset` `'16:9'|'9:16'|'1:1'|'4:5'|'21:9'` or even `width`/`height`), `fps`/`frameRate`, and canvas letterbox fill (`backgroundFillMode` `'color'|'blur'`, `backgroundColor`) via `project/updateSettings` and `project/setCanvasBackground`.
- `set_in_out`: persists serialized sequence work range `timeline.inOut = { inSec, outSec }` (or clears via `clear: true`), normalized in `nativeProject.js`, projected in `nativeProjectView.js`, and synchronized with live editor `useTimelineStore` loop range.
- `set_track_state` (extended): adds `solo?: boolean` (`track/solo`) and `gainDb?: number` (`-60..12` dB mapped to linear `audioRack.volume` in `[0, 4]` via `audioRack/set`).
- `set_volume` (extended): adds `fadeInSec`, `fadeOutSec` (`audio/setFade`, validating `fadeIn + fadeOut <= duration`) and `voiceIsolation?: boolean` (`audio/setEssentialSound` + idempotent speech `noiseReduction` and 100Hz high-pass EQ audio effects).

### 3. Non-Destructive Multi-Aspect Reframe & Range `clip_export`
- Create `src/media/exportPostProcess.js` implementing:
  - `validateExportReframeOptions`: validates `aspectShape` (`original`, `9:16`, `1:1`, `4:5`) and focal point `{ x, y }` in `[0, 1]` (default `{ x: 0.5, y: 0.5 }`).
  - `validateExportRangeOptions`: resolves explicit `fromSec`/`toSec` or falls back to `timeline.inOut` when `rangeOnly: true` (throwing `export-range-missing` when empty).
  - `computeReframeGeometry`: computes even crop (`cropW`, `cropH`, `cropX`, `cropY`) clamped strictly inside source bounds around the focal point, plus even scaled output dimensions derived from `min(srcWidth, srcHeight)`.
  - `postProcessExportMp4`: applies `crop/scale/setsar=1` video filtering via FFmpeg (`libx264`, `yuv420p`, `-protocol_whitelist file,pipe`, `+faststart`) and optionally integrates two-pass EBU R128 `loudnorm` (`measureMp4Loudness` + `buildLoudnormPass2Filter` from `src/media/loudness.js`) in a clean encode pass without mutating project JSON.
- `src/client/live/run-command.ts` forwards `range` into OpenReel `ExportEngine` (`VideoExportSettings.range`).
- `src/export-jobs.js` runs early FFmpeg availability validation at `begin()`, processes MP4 bytes cleanly at `upload()`, and includes `width`, `height`, `reframe`, `range`, and `loudness` in the export receipt.

### 4. Craft Discipline & Tool Contracts
- Update `CLIP_PROMPT`, `skills/clip-craft/SKILL.md`, and `plugins/docs/contracts/plugin-agent-tools-inventory.md` (18 tools preserved).

## Verification Plan

- Unit tests (`exportPostProcess.test.js`, `export-jobs.test.js`, `tools.test.js`, `headlessEdit.test.js`).
- Live FFmpeg integration test (`exportPostProcess.live.test.js`): split Red/Blue 1280x720 synthetic MP4 verifying focal crop center pixel RGB for `x=0.15` (Red) vs `x=0.85` (Blue), `1:1` geometry (`720x720`), and `-14 LUFS` integrated loudness accuracy.
- Missing FFmpeg fail-fast test (`OMNIMUX_FFMPEG_PATH=/nonexistent/ffmpeg`).
- Bidirectional falsification of reframe focal crop/bounds logic before final pass.
- Workspace build (`build:all`), `bundle-lock.mjs`, `workspace-check.mjs --check`, `verify:tools`, `test:agent-tools`, `registry:verify`, `verify:plugin-load`, `auto-qa-gate.mjs --diff`, static catch/declaration gates, and post-merge Dev materialized verification.
