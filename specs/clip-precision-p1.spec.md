# P1 Specification: Speed Ramp, Transform/Push-In, and Export Target Loudness

- **Issue**: `#600`
- **Plugin**: `plugins/plugins/omnimux-clip`
- **Status**: Planned and implemented in isolated worktree for PR 2

## Overview

Extend `omnimux-clip` editing and mastering primitives so Agents can craft dynamic pacing, framing, and consistent audio delivery in both headless and live OpenReel sessions:

1. **Speed Ramp & `SpeedEngine` Hydration Fix (`set_speed_ramp`)**
   - Provide `syncSpeedEngineForProject(project, speedEngine)` in `src/client/live/speed-sync.ts` and invoke it from both `store-helpers.ts` (`syncOverlayEnginesFromProject`) and `native-export.ts` before `engine.exportVideo(...)`, fixing OpenReel's pre-existing bug where reloaded/headless/export pipelines dropped `speedKeyframes`, `freezeFrames`, and `pitchCorrection`.
   - Provide `set_speed_ramp` operation in `clip_edit`: accepts `clipId`, ordered `keyframes` (`timeSec` in `[0, sourceSpan]`, `speed` in `[0.1, 20]`, monotonic non-overshooting `easing` curves), `pitchCorrection`, or `clear: true` to remove an existing ramp and restore constant-speed duration.
   - Recompute effective timeline duration via `SpeedEngine` (clamping interpolated speeds to `[0.1, 20]`), enforce `requirePlacement` overlap checks, update duration/keyframes atomically via `draft.plan(...)` with transition pruning (`preserveTransitions`), and return `{ clipId, durationSec, keyframeCount, pitchCorrection, rampCleared }`.

2. **Transform, Crop & Animated Push-In (`set_transform`)**
   - Provide `set_transform` operation in `clip_edit` targeting both media clips and visual overlay items (`text`, `shape`, `svg`; rejecting graphic-template members with `graphic-member-readonly`).
   - Support static framing fields (`x`, `y`, `scale`, `scaleX`, `scaleY`, `rotation`, `opacity`, `anchorX`, `anchorY`, `fitMode` in `contain | cover | stretch | none`, normalized `0..1` `crop` rectangle `{ x, y, width, height }`, `clearCrop`, `reset`) and optional animated `keyframes` (`position.x`, `position.y`, `scale.x`, `scale.y`, `rotation`, `opacity`, or shorthand `x`/`y`/`scale`/`rotation`/`opacity`).
   - Pass `replace: true` on `transform/update` whenever `clearCrop: true` or `reset: true` so `applyTransformAction` clears optional `crop` instead of keeping stale crop geometry, and route `text`/`shape`/`svg` transform updates through `${kind}/update`.

3. **Export Target Loudness (`loudnessTargetLufs`, `truePeakLimitDbtp`)**
   - Extend `clip_export` (`tools.js`), `export-jobs.js`, and `src/media/loudness.js` with optional two-pass async FFmpeg `loudnorm` post-processing (`loudnessTargetLufs` in `[-36, -5]`, `truePeakLimitDbtp` in `[-9, 0]` defaulting to `-1.5`).
   - Surface structured domain errors (`export-ffmpeg-missing` 503, `export-loudness-no-audio` 422, `export-loudness-silent` 422, `export-loudness-failed` 500) before committing the normalized MP4 and updated SHA-256 into project output metadata (`output.loudness`).
   - Allow deterministic `{ bin, runChild }` injection in unit/integration tests so CI runs cleanly without OS `ffmpeg`, while `npm run test:media:live` verifies real FFmpeg LUFS convergence.
