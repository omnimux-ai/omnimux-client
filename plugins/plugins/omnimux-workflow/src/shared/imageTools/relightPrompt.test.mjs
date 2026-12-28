import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RELIGHT_DIRECTIONS,
  applyRelightDirection,
  clampBrightness,
  compileRelightPrompt,
  createDefaultRelightParams,
  sanitizeRelightHex,
} from './relightPrompt.ts';

test('supports all 6 light direction presets with exact coordinates', () => {
  assert.equal(RELIGHT_DIRECTIONS.length, 6);
  const base = createDefaultRelightParams();
  for (const dir of RELIGHT_DIRECTIONS) {
    const next = applyRelightDirection(base, dir.id);
    assert.equal(next.direction, dir.id);
    assert.equal(next.azimuthDeg, dir.azimuthDeg);
    assert.equal(next.elevationDeg, dir.elevationDeg);
    assert.ok(compileRelightPrompt(next).includes(dir.description));
  }
});

test('sanitizes colors, clamps brightness, and honors smartMode and rimLight toggles', () => {
  assert.equal(sanitizeRelightHex('javascript:alert(1)'), '');
  assert.equal(sanitizeRelightHex('#F59E0B'), '#f59e0b');
  assert.equal(clampBrightness(-10), 0);
  assert.equal(clampBrightness(140), 100);
  assert.equal(clampBrightness(Number.NaN), 50);

  const off = compileRelightPrompt({
    ...createDefaultRelightParams(),
    smartMode: false,
    rimLight: false,
    color: '#f59e0b',
  });
  assert.ok(!off.includes('智能布光模式'));
  assert.ok(!off.includes('附加轮廓光'));
  assert.ok(off.includes('暖金色'));

  const on = compileRelightPrompt({
    ...createDefaultRelightParams(),
    smartMode: true,
    rimLight: true,
    brightness: 85,
  });
  assert.ok(on.includes('智能布光模式'));
  assert.ok(on.includes('附加轮廓光'));
  assert.ok(on.includes('85%'));
});
