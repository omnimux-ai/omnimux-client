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

test('keeps azimuth and elevation semantics strictly non-contradictory across all coordinates and presets', () => {
  const scales = ['close', 'medium', 'wide'];
  const base = createDefaultMultiAngleParams();
  let checked = 0;

  for (let az = 0; az <= 345; az += 15) {
    for (let el = -90; el <= 90; el += 15) {
      for (const shotScale of scales) {
        const prompt = compileMultiAnglePrompt({
          ...base,
          azimuthDeg: az,
          elevationDeg: el,
          shotScale,
        });
        checked += 1;
        if (el !== 0) {
          assert.ok(!prompt.includes('平视'), `non-zero elevation ${el} at az=${az} must not contain 平视: ${prompt}`);
        }
        if (el < 0) {
          assert.ok(prompt.includes('仰'), `negative elevation ${el} must mention 仰: ${prompt}`);
          assert.ok(!prompt.includes('俯拍'), `negative elevation ${el} must not contain 俯拍: ${prompt}`);
        } else if (el > 0) {
          assert.ok(prompt.includes('俯'), `positive elevation ${el} must mention 俯: ${prompt}`);
          assert.ok(!prompt.includes('仰拍'), `positive elevation ${el} must not contain 仰拍: ${prompt}`);
        } else {
          assert.ok(prompt.includes('水平平视机位（0°）'), `zero elevation must state 水平平视机位（0°）: ${prompt}`);
        }
      }
    }
  }
  assert.equal(checked, 24 * 13 * 3);

  for (const preset of MULTI_ANGLE_PRESETS) {
    const prompt = compileMultiAnglePrompt(applyMultiAnglePreset(base, preset.id));
    if (preset.elevationDeg !== 0) {
      assert.ok(!prompt.includes('平视'), `preset ${preset.id} must not contain 平视: ${prompt}`);
    }
  }
});
