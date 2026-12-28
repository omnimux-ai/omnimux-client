import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_VIDEO_MERGE_DRAFT,
  VIDEO_MERGE_MAX_AUTO_DURATION_SECONDS,
  VIDEO_MERGE_MAX_CLIPS,
  VIDEO_MERGE_MAX_COPY_DURATION_SECONDS,
  buildVideoMergeNodeLabel,
  normalizeVideoMergeDraft,
  validateVideoMergeRequestDraft,
} from './videoMergeContract.ts';

test('normalizeVideoMergeDraft defaults to auto mode with keepAudio true', () => {
  assert.deepEqual(normalizeVideoMergeDraft(), DEFAULT_VIDEO_MERGE_DRAFT);
  assert.deepEqual(normalizeVideoMergeDraft({ mode: 'copy', keepAudio: false }), { mode: 'copy', keepAudio: false });
  assert.deepEqual(normalizeVideoMergeDraft({ mode: 'invalid' }), { mode: 'auto', keepAudio: true });
});

test('validateVideoMergeRequestDraft enforces clip count and duration bounds', () => {
  assert.equal(validateVideoMergeRequestDraft(1, { mode: 'auto' }).reason, 'too_few_clips');
  assert.equal(validateVideoMergeRequestDraft(VIDEO_MERGE_MAX_CLIPS + 1, { mode: 'auto' }).reason, 'too_many_clips');
  assert.equal(validateVideoMergeRequestDraft(2, { mode: 'bogus' }).reason, 'invalid_mode');

  const autoOver = validateVideoMergeRequestDraft(2, { mode: 'auto' }, VIDEO_MERGE_MAX_AUTO_DURATION_SECONDS + 1);
  assert.equal(autoOver.ok, false);
  assert.equal(autoOver.reason, 'too_long');

  const copyAllowed = validateVideoMergeRequestDraft(2, { mode: 'copy' }, VIDEO_MERGE_MAX_AUTO_DURATION_SECONDS + 1);
  assert.equal(copyAllowed.ok, true);

  const copyOver = validateVideoMergeRequestDraft(2, { mode: 'copy' }, VIDEO_MERGE_MAX_COPY_DURATION_SECONDS + 1);
  assert.equal(copyOver.ok, false);
  assert.equal(copyOver.reason, 'too_long');

  assert.equal(validateVideoMergeRequestDraft(3, { mode: 'auto', keepAudio: true }, 9.5).ok, true);
});

test('buildVideoMergeNodeLabel produces clean label without middot', () => {
  const zh = buildVideoMergeNodeLabel(3, '拼接视频');
  assert.equal(zh, '拼接视频 (3)');
  assert.equal(zh.includes('\u00b7'), false);
  assert.equal(buildVideoMergeNodeLabel(2), '拼接视频 (2段)');
});
