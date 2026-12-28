import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MULTI_ANGLE_PRESETS,
  applyMultiAnglePreset,
  compileMultiAnglePrompt,
  createDefaultMultiAngleParams,
  normalizeAzimuth,
  normalizeElevation,
} from './multiAnglePrompt.ts';

test('supports all 7 camera presets with normalized coordinates', () => {
  assert.equal(MULTI_ANGLE_PRESETS.length, 7);
  const base = createDefaultMultiAngleParams();
  for (const preset of MULTI_ANGLE_PRESETS) {
    const next = applyMultiAnglePreset(base, preset.id);
    assert.equal(next.preset, preset.id);
    assert.equal(next.azimuthDeg, normalizeAzimuth(next.azimuthDeg));
    assert.equal(next.elevationDeg, normalizeElevation(next.elevationDeg));
    const compiled = compileMultiAnglePrompt(next);
    assert.ok(compiled.length > 20);
  }
});

test('normalizes out-of-range, negative, and NaN angles onto 15-degree steps', () => {
  assert.equal(normalizeAzimuth(-15), 345);
  assert.equal(normalizeAzimuth(360), 0);
  assert.equal(normalizeAzimuth(22), 15);
  assert.equal(normalizeAzimuth(Number.NaN), 0);
  assert.equal(normalizeElevation(120), 90);
  assert.equal(normalizeElevation(-120), -90);
  assert.equal(normalizeElevation(Number.NaN), 0);
});

test('includes custom prompt only when toggle is enabled', () => {
  const base = createDefaultMultiAngleParams();
  const disabled = compileMultiAnglePrompt({ ...base, customPromptEnabled: false, customPrompt: '雨夜霓虹' });
  assert.ok(!disabled.includes('雨夜霓虹'));

  const enabled = compileMultiAnglePrompt({ ...base, customPromptEnabled: true, customPrompt: '雨夜霓虹' });
  assert.ok(enabled.includes('雨夜霓虹'));
});
