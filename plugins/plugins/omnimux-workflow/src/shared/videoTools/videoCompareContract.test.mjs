import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_VIDEO_COMPARE_DUAL_DRAFT,
  VIDEO_COMPARE_MAX_DURATION_SECONDS,
  VIDEO_COMPARE_MAX_LABEL_LENGTH,
  VIDEO_COMPARE_REVEAL_MAX_SPAN_SECONDS,
  buildDefaultRevealSlowmoDraft,
  buildVideoCompareNodeLabel,
  estimateRevealSlowmoDurationSeconds,
  normalizeVideoCompareDraft,
  sanitizeCompareLabel,
  validateVideoCompareDualDraft,
  validateVideoCompareSlowmoDraft,
} from './videoCompareContract.ts';

test('sanitizeCompareLabel strips control chars, trims, falls back, and caps at 32 chars', () => {
  assert.equal(sanitizeCompareLabel('  \n\t  ', 'A'), 'A');
  assert.equal(sanitizeCompareLabel('原片\u0000\n新版', 'A'), '原片 新版');
  const long = 'x'.repeat(50);
  assert.equal(sanitizeCompareLabel(long, 'A').length, VIDEO_COMPARE_MAX_LABEL_LENGTH);
});

test('validateVideoCompareDualDraft enforces pair count, enums, and 600s duration limit', () => {
  assert.deepEqual(normalizeVideoCompareDraft(), DEFAULT_VIDEO_COMPARE_DUAL_DRAFT);
  assert.equal(validateVideoCompareDualDraft(1, {}).reason, 'need_two_clips');
  assert.equal(validateVideoCompareDualDraft(3, {}).reason, 'need_two_clips');
  assert.equal(validateVideoCompareDualDraft(2, { layout: 'grid' }).reason, 'invalid_layout');
  assert.equal(validateVideoCompareDualDraft(2, { audioSource: 'mix' }).reason, 'invalid_audio_source');
  assert.equal(validateVideoCompareDualDraft(2, { durationMode: 'trim' }).reason, 'invalid_duration_mode');
  assert.equal(
    validateVideoCompareDualDraft(2, {}, VIDEO_COMPARE_MAX_DURATION_SECONDS + 1, 5).reason,
    'duration_too_long',
  );
  const ok = validateVideoCompareDualDraft(2, {
    layout: 'top_bottom',
    audioSource: 'remake',
    durationMode: 'longest',
    showLabels: true,
    originalLabel: ' 原片\n ',
    remakeLabel: '重拍',
  }, 10, 12);
  assert.equal(ok.ok, true);
  assert.equal(ok.draft.originalLabel, '原片');
  assert.equal(ok.draft.layout, 'top_bottom');
});

test('buildDefaultRevealSlowmoDraft and estimateRevealSlowmoDurationSeconds compute sane values', () => {
  const short = buildDefaultRevealSlowmoDraft(1.0);
  assert.ok(short.revealStartSeconds >= 0 && short.revealEndSeconds <= 1.0);
  assert.ok(short.revealEndSeconds > short.revealStartSeconds);

  const tenSec = buildDefaultRevealSlowmoDraft(10);
  assert.equal(tenSec.revealStartSeconds, 4);
  assert.equal(tenSec.revealEndSeconds, 6);
  // lead 1 + (2 * 30 * 0.2 = 12) + freeze 0.8 + react 1 = 14.8s
  assert.equal(estimateRevealSlowmoDurationSeconds(tenSec, 10, 30), 14.8);
  assert.equal(estimateRevealSlowmoDurationSeconds({ ...tenSec, revealStartSeconds: 5, revealEndSeconds: 4 }, 10), null);
});

test('validateVideoCompareSlowmoDraft rejects invalid range, >10s span, >duration, >600s, and out-of-bounds params', () => {
  const base = buildDefaultRevealSlowmoDraft(12);
  assert.equal(validateVideoCompareSlowmoDraft(base, 12).ok, true);
  assert.equal(validateVideoCompareSlowmoDraft({ ...base, revealStartSeconds: -0.1 }, 12).reason, 'invalid_range');
  assert.equal(validateVideoCompareSlowmoDraft({ ...base, revealStartSeconds: 5, revealEndSeconds: 5 }, 12).reason, 'invalid_range');
  assert.equal(
    validateVideoCompareSlowmoDraft({ ...base, revealStartSeconds: 0, revealEndSeconds: VIDEO_COMPARE_REVEAL_MAX_SPAN_SECONDS + 0.5 }, 20).reason,
    'span_too_long',
  );
  assert.equal(
    validateVideoCompareSlowmoDraft({ ...base, revealStartSeconds: 5, revealEndSeconds: 12.2 }, 12).reason,
    'exceeds_duration',
  );
  // Within 0.05s floating-point epsilon is accepted.
  assert.equal(
    validateVideoCompareSlowmoDraft({ ...base, revealStartSeconds: 10, revealEndSeconds: 12.04 }, 12).ok,
    true,
  );
  assert.equal(
    validateVideoCompareSlowmoDraft(base, VIDEO_COMPARE_MAX_DURATION_SECONDS + 1).reason,
    'duration_too_long',
  );
  assert.equal(validateVideoCompareSlowmoDraft({ ...base, zoomFactor: 3 }, 12).reason, 'invalid_params');
  assert.equal(validateVideoCompareSlowmoDraft({ ...base, frameHoldSeconds: 0.01 }, 12).reason, 'invalid_params');
  assert.equal(validateVideoCompareSlowmoDraft({ ...base, freezeSeconds: 6 }, 12).reason, 'invalid_params');
});

test('buildVideoCompareNodeLabel never emits middot', () => {
  const label = buildVideoCompareNodeLabel(DEFAULT_VIDEO_COMPARE_DUAL_DRAFT, '分屏对比', '左右分屏');
  assert.equal(label, '分屏对比 左右分屏');
  assert.equal(label.includes('·'), false);
});
