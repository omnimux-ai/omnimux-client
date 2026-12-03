# P4 Spec: Persistent Sequential ScrubCache, Bilingual Visual Synonyms, Auto-Indexing, and Deterministic Planner

Status: Implemented in PR 5 (`feat/clip-scrub-cache-auto-planner-p4`)

## Goal

Close the final gap identified in the Editroom architecture study across three pillars while strictly preserving the 18-tool budget of `omnimux-clip`:

1. **Persistent Sequential-Decode `ScrubCache`**: Back fast in-memory scrub LRU frames (`ScrubFrameCache`) with an IndexedDB persistent bucket tier (`IndexedDbChunkStore('openreel-scrub-cache')`) and monotonic ascending background warming throttled by `sharedPlaybackGate`.
2. **Bilingual Visual Synonym Tags & Project Auto-Indexing**: Automatically derive normalized CN/EN visual/editorial tags (`visualTags`) on media indexes, rank direct vs synonym matches in `searchProjectMedia`, and add deduped batch/background SHA-256 project indexing.
3. **Deterministic Rule-Based `AutoPlanner` & `LocalImprover`**: Extend `clip_analyze` (`mode: 'plan' | 'improve'`) and Host HTTP routes (`/projects/:id/plan`, `/projects/:id/improve`, `/projects/:id/media/index-all`) to emit valid, zero-LLM `clip_edit` operation plans and timeline health scores/improvements.

## Tool Contract Changes (18 Tools Preserved)

Zero new tools are registered. Existing `clip_analyze` gains:

1. `mode: 'media_index'` enhancement:
   - Accepts `projectId` alone (without `mediaId` or external file selectors) and optional `limit` (`1..25`) to batch-index unique unindexed project assets via `indexProjectMedia`.
   - Enforces canvas workflow binding auth (`SESSION_REQUIRED` / `resolveWorkflowBinding`) when `project.binding` is set, and rejects raw `path`/`sourceUrl` on HTTP `/media/index-all`.
2. `mode: 'plan'`:
   - Parameters: `projectId`, `style` (`'balanced' | 'fast-paced' | 'talking-head' | 'showcase'`), optional `targetDurationSec`, `aspectRatio`, `beats[]`, `maxClips`.
   - Outputs `{ projectId, style, targetDurationSec, plannedDurationSec, selectedShotCount, mediaConsideredCount, unindexedMediaCount, warnings, shots, operations }`.
3. `mode: 'improve'`:
   - Parameters: `projectId`, `minPauseSec`, `keepPauseSec`, `fillerPhrases`, `targetLufs`, `maxStaticShotSec`, `focus[]` (`'gaps' | 'pauses' | 'pacing' | 'audio' | 'color' | 'framing'`).
   - Outputs `{ projectId, score: { overall, continuity, pacing, audio, visuals }, diagnosticsSummary, suggestions, recommendedOperations }`.
   - Ordering invariant: property edits (`set_transform`, `set_grade`, `set_volume`, `set_audio_ducking`) ALWAYS precede timeline ripple cuts (`cut_transcript_ranges` and descending-`fromSec` `remove_range`) so `clipId` targets and timestamps remain valid inside one `clip_edit` batch.

## Verification & Bidirectional Falsification Plan

- `src/client/scrubCache.test.js`:
  - Cross-instance L2 persistence across simulated reload (`MemoryChunkStore`), nearest-neighbor `toleranceSec`, monotonic ascending sequential warming, `PlaybackGate` pause/resume gating, and L2 LRU eviction.
- `src/timeline/autoPlanner.test.js`:
  - Bilingual CN/EN synonym expansion (`visualSynonyms.js`), direct > synonym score ordering, `deriveVisualTagsFromIndex`.
  - `indexProjectMedia` & `createProjectAutoIndexer` SHA-256 dedup, cached skip, error resilience, and `dispose()`.
  - `buildRoughCutPlan` & `buildTimelineImprovements` across styles and all 6 focus areas, executing generated `operations` / `recommendedOperations` directly into headless `clip_edit` with zero validation failures.
  - HTTP `/projects/:id/media/index-all`, `/projects/:id/plan`, `/projects/:id/improve`, and `/projects/:id/search` parity + canvas workflow binding auth checks.
- Bidirectional falsification:
  - Revert descending gap removal ordering or `PlaybackGate` pause check -> verify deterministic regression failure -> restore to green.
