import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_SCENE_SPLIT_DETECT_DRAFT,
  VIDEO_SCENE_SPLIT_MAX_CLIPS,
  VIDEO_SCENE_SPLIT_MAX_SOURCE_DURATION_SECONDS,
  buildSceneSplitNodeLabel,
  mergeShotWithPrevious,
  normalizeDetectedShots,
  normalizeSceneSplitDetectDraft,
  pickLocalVideoPath,
  resolveSceneSplitErrorKey,
  validateSceneSplitSelection,
} from './videoSceneSplitContract.ts';

test('normalizeSceneSplitDetectDraft falls back safely on bad values', () => {
  assert.deepEqual(normalizeSceneSplitDetectDraft(), DEFAULT_SCENE_SPLIT_DETECT_DRAFT);
  assert.deepEqual(normalizeSceneSplitDetectDraft({ sensitivity: 'high', minShotSeconds: 1.5 }), {
    sensitivity: 'high',
    minShotSeconds: 1.5,
  });
  assert.deepEqual(normalizeSceneSplitDetectDraft({ sensitivity: 'invalid', minShotSeconds: 99 }), DEFAULT_SCENE_SPLIT_DETECT_DRAFT);
});

test('normalizeDetectedShots parses both adaptive shots and legacy scenes, and falls back to 1 shot', () => {
  const adaptive = normalizeDetectedShots({
    shots: [
      { start: 0, end: 2.0 },
      { start: 2.0, end: 4.5 },
      { start: 4.5, end: 6.02 },
    ],
  }, 6.0);
  assert.equal(adaptive.length, 3);
  assert.equal(adaptive[2].endSeconds, 6.0);
  assert.equal(adaptive[1].durationSeconds, 2.5);

  const legacy = normalizeDetectedShots({
    scenes: [{ start: 2.0 }, { start: 4.0 }],
  }, 6.0);
  assert.deepEqual(legacy, [
    { index: 1, startSeconds: 0, endSeconds: 2, durationSeconds: 2 },
    { index: 2, startSeconds: 2, endSeconds: 4, durationSeconds: 2 },
    { index: 3, startSeconds: 4, endSeconds: 6, durationSeconds: 2 },
  ]);

  const noCuts = normalizeDetectedShots({ scenes: [], shots: [] }, 5.0);
  assert.deepEqual(noCuts, [{ index: 1, startSeconds: 0, endSeconds: 5, durationSeconds: 5 }]);
});

test('mergeShotWithPrevious fuses adjacent shots and re-indexes sequentially', () => {
  const shots = [
    { index: 1, startSeconds: 0, endSeconds: 2, durationSeconds: 2 },
    { index: 2, startSeconds: 2, endSeconds: 4, durationSeconds: 2 },
    { index: 3, startSeconds: 4, endSeconds: 6, durationSeconds: 2 },
  ];
  assert.deepEqual(mergeShotWithPrevious(shots, 1), [
    { index: 1, startSeconds: 0, endSeconds: 4, durationSeconds: 4 },
    { index: 2, startSeconds: 4, endSeconds: 6, durationSeconds: 2 },
  ]);
  assert.equal(mergeShotWithPrevious(shots, 0).length, 3);
});

test('validateSceneSplitSelection checks count, duration bounds, and segment validity', () => {
  assert.equal(validateSceneSplitSelection([]).reason, 'empty_selection');
  assert.equal(
    validateSceneSplitSelection(
      Array.from({ length: VIDEO_SCENE_SPLIT_MAX_CLIPS + 1 }, (_, i) => ({
        index: i + 1,
        startSeconds: i,
        endSeconds: i + 1,
        durationSeconds: 1,
      })),
    ).reason,
    'too_many_clips',
  );
  assert.equal(
    validateSceneSplitSelection([{ index: 1, startSeconds: 1, endSeconds: 1.02, durationSeconds: 0.02 }]).reason,
    'invalid_segment',
  );
  assert.equal(
    validateSceneSplitSelection(
      [{ index: 1, startSeconds: 0, endSeconds: 2, durationSeconds: 2 }],
      VIDEO_SCENE_SPLIT_MAX_SOURCE_DURATION_SECONDS + 1,
    ).reason,
    'source_too_long',
  );
  assert.equal(validateSceneSplitSelection([{ index: 1, startSeconds: 0, endSeconds: 2, durationSeconds: 2 }], 6).ok, true);
  assert.equal(buildSceneSplitNodeLabel('宣传片', 2, '镜头').includes('\u00b7'), false);
});

test('folds leading short segments and provides local path and error key helpers', () => {
  const foldedLegacy = normalizeDetectedShots({ scenes: [{ start: 0.08 }, { start: 2 }] }, 6);
  assert.deepEqual(foldedLegacy, [
    { index: 1, startSeconds: 0, endSeconds: 2, durationSeconds: 2 },
    { index: 2, startSeconds: 2, endSeconds: 6, durationSeconds: 4 },
  ]);
  const foldedAdaptive = normalizeDetectedShots({ shots: [{ start: 0, end: 0.08 }, { start: 0.08, end: 2 }] }, 2);
  assert.deepEqual(foldedAdaptive, [{ index: 1, startSeconds: 0, endSeconds: 2, durationSeconds: 2 }]);
  assert.equal(pickLocalVideoPath({ realPath: '   ', relativePath: 'https://cdn.example/a.mp4', mediaUrl: '/local/a.mp4' }), '/local/a.mp4');
  assert.equal(pickLocalVideoPath({ realPath: '//cdn.example/a.mp4' }), '');
  assert.equal(resolveSceneSplitErrorKey('ffmpeg-missing'), 'videoSceneSplit.errCode.ffmpegMissing');
  assert.equal(resolveSceneSplitErrorKey('constructor'), null);
});
