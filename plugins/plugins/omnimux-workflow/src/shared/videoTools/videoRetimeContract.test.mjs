import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_VIDEO_RETIME_DRAFT,
  VIDEO_RETIME_SPEED_PRESETS,
  buildVideoRetimeNodeLabel,
  computeAntiClampLimits,
  estimateRetimedDuration,
  formatRetimeSpeedLabel,
  normalizeVideoRetimeDraft,
  recommendVideoRetimeMode,
  validateVideoRetimeDraft,
} from './videoRetimeContract.ts';

test('presets span 0.25x to 4x and exclude 1x no-op', () => {
  assert.deepEqual([...VIDEO_RETIME_SPEED_PRESETS], [0.25, 0.5, 0.75, 1.25, 1.5, 2, 3, 4]);
  for (const speed of VIDEO_RETIME_SPEED_PRESETS) {
    const res = validateVideoRetimeDraft({ speed, mode: recommendVideoRetimeMode(speed), keepAudio: true }, 4, 30);
    assert.equal(res.ok, true, `preset ${speed}x should be valid`);
  }
});

test('recommendVideoRetimeMode chooses smooth for slow-mo and even for speedup', () => {
  assert.equal(recommendVideoRetimeMode(0.25), 'smooth');
  assert.equal(recommendVideoRetimeMode(0.75), 'smooth');
  assert.equal(recommendVideoRetimeMode(1.25), 'even');
  assert.equal(recommendVideoRetimeMode(4), 'even');
});

test('validateVideoRetimeDraft rejects noop 1x, out-of-range speed, and duration/frame caps', () => {
  const noop = validateVideoRetimeDraft({ speed: 1, mode: 'even', keepAudio: true });
  assert.equal(noop.ok, false);
  assert.equal(noop.reason, 'noop');

  assert.equal(validateVideoRetimeDraft({ speed: 0.2 }).ok, false);
  assert.equal(validateVideoRetimeDraft({ speed: 4.1 }).ok, false);
  assert.equal(validateVideoRetimeDraft({ speed: Number.NaN }).ok, false);
  assert.equal(validateVideoRetimeDraft({ speed: 0.5, mode: 'blend' }).ok, false);

  const tooLong = validateVideoRetimeDraft({ speed: 0.25, mode: 'smooth', keepAudio: true }, 200, 30);
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.reason, 'too_long');

  const tooShort = validateVideoRetimeDraft({ speed: 4, mode: 'even', keepAudio: true }, 0.1, 30);
  assert.equal(tooShort.ok, false);
  assert.equal(tooShort.reason, 'too_short');

  // 400s * 60fps = 24,000 frames > 18,000 cap even though duration <= 600s
  const tooManyFrames = validateVideoRetimeDraft({ speed: 0.5, mode: 'smooth', keepAudio: true }, 200, 60);
  assert.equal(tooManyFrames.ok, false);
  assert.equal(tooManyFrames.reason, 'too_many_frames');
});

test('computeAntiClampLimits raises engine bounds so 0.25x and 4x are never clamped', () => {
  assert.deepEqual(computeAntiClampLimits(0.25), { maxSpeedup: 3, maxSlowdown: 4 });
  assert.deepEqual(computeAntiClampLimits(0.5), { maxSpeedup: 3, maxSlowdown: 2 });
  assert.deepEqual(computeAntiClampLimits(2), { maxSpeedup: 3, maxSlowdown: 1.25 });
  assert.deepEqual(computeAntiClampLimits(4), { maxSpeedup: 4, maxSlowdown: 1.25 });
});

test('helpers format labels without middot and normalize fallback safely', () => {
  assert.equal(estimateRetimedDuration(4, 0.5), 8);
  assert.equal(estimateRetimedDuration(undefined, 2), null);
  assert.equal(formatRetimeSpeedLabel(2), '2x');
  assert.equal(formatRetimeSpeedLabel(1.25), '1.25x');
  const label = buildVideoRetimeNodeLabel('街景镜头', 0.5, '变速');
  assert.equal(label, '街景镜头 0.5x 变速');
  assert.equal(label.includes('·'), false);
  assert.deepEqual(normalizeVideoRetimeDraft({ speed: 1 }), DEFAULT_VIDEO_RETIME_DRAFT);
});
