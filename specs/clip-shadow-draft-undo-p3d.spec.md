# P3-D Spec: Shadow Draft Transactions and Net-Diff Single-Undo Compaction

Status: Implemented in PR 4 (`feat/clip-shadow-draft-undo-p3d`)

## Goal

Enable multi-turn `clip_edit` drafting against an off-store clone (`shadowDraft`) before committing atomically to either the visible OpenReel timeline (`actionHistory`) or the headless Host project store, while preserving the 18-tool budget of `omnimux-clip`.

## Tool Contract Changes (18 Tools Preserved)

No new tool is registered. Existing tools `clip_edit` and `clip_get` accept optional shadow-draft parameters:

1. `clip_edit.draft` (optional object):
   - `action`: `'stage' | 'inspect' | 'commit' | 'discard'` (required when `draft` is present)
   - `draftId`: string identifier (optional on `stage` to open a new draft; required on `inspect`, `commit`, and `discard`)
   - `operations` remains non-empty (`1..100`) for normal non-draft edits and `draft.action === 'stage'`, is omitted/empty for `inspect` and `discard`, and is optional (`0..100`) on `commit`.
2. `clip_get.draftId` (optional string):
   - Reads the projected uncommitted timeline state of an open shadow draft without mutating live UI stores or saved disk state.

## Lifecycle and Invariants

1. **Off-Store Staging (`stage`)**:
   - Opens or updates a cloned draft tied to `(projectId, sessionKey, baseRevision, baseRevisionEpoch)`.
   - Never mutates OpenReel `useProjectStore` / `actionHistory` and never bumps Host `revision` on disk during staging.
   - A failed initial `stage` never leaks an empty draft entry.
   - Passing a missing/expired/foreign `draftId` fails closed with `DRAFT_NOT_FOUND` (`404`) instead of silently creating a new draft.
2. **Inspection (`inspect` and `clip_get({ draftId })`)**:
   - Returns deterministic `netDiff` computed by `computeProjectNetDiff(baseProject, workingProject)` across tracks, clips, transitions, markers, subtitles, graphic instances, media items, `inOut`, sequence settings/title, and computed duration delta.
3. **Net-Diff Single-Undo Compaction (`commit`)**:
   - Optionally applies trailing `operations` in the commit call, runs destructive clear confirmation against `baseProject`, and computes `netDiff`.
   - When `netDiff.isNoop === true` (for example add then remove, or round-trip property edits restoring the canonical state): discards the draft, skips `commitEditSnapshot` / `store.save()`, keeps `revision` unchanged, and returns `compactedNoop: true`, `compactedIntoSingleUndo: false`, `undoStep: false`, `persisted: false`, `draft.status: 'committed_noop'`.
   - When `netDiff.isNoop === false`: executes ONE single `commitEditSnapshot` (live OpenReel) or ONE single `store.save()` (headless Host), returning `compactedNoop: false`, `compactedIntoSingleUndo: true`, `draft.status: 'committed'`. A single `undo()` in OpenReel reverts all staged edits back to `baseProject`.
4. **Discard and Cleanup (`discard` / lease release / project reload)**:
   - `discard` deletes the draft cleanly regardless of timeline revision drift (enforcing project/session ownership).
   - Live editor `welcome()`, `load()`, `release()`, and `dispose()` clear in-memory live shadow drafts.
5. **Optimistic Concurrency, TTL, and Capacity**:
   - If the live timeline or saved disk revision changes after a draft was opened, `stage`, `inspect`, `commit`, and `clip_get({ draftId })` throw `REVISION_CONFLICT`.
   - Drafts expire after `15 * 60_000` ms (`DEFAULT_SHADOW_DRAFT_TTL_MS`) and enforce a bounded LRU limit of `8` active drafts (`DEFAULT_SHADOW_DRAFT_MAX`).
6. **Agent Presence Separation**:
   - `stage`, `inspect`, `discard`, and `committed_noop` do not leave active/lingering timeline highlights in `agentPresenceStore`.

## Verification Plan

- Unit tests (`src/timeline/shadowDraft.test.js`): `validateDraftOption`, `computeProjectNetDiff` (`isNoop`, round-trips, duration delta), `createShadowDraftManager` (isolation, TTL, LRU eviction), full headless `createClipTools` multi-step compaction, `REVISION_CONFLICT`, `discard`, and live broker receipt validation.
- Real OpenReel `useProjectStore` + `actionHistory` tests (`src/client/native-live.test.js`): multi-turn staging with `canUndo() === false` until `commit`, single-step `undo()` full rollback, `isNoop` skip, and `REVISION_CONFLICT`.
- Presence tests (`src/client/agentPresenceStore.test.js`): `stage`/`inspect`/`discard`/`committed_noop` presence suppression and `release`/`dispose` draft cleanup.
- Bidirectional falsification: temporarily disable the `isNoop` compaction skip or `baseRevision` concurrency guard and verify deterministic regression failure before restoring green.
