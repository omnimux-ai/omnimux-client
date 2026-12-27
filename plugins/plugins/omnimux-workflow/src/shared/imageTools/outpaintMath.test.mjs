import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OUTPAINT_RATIO_PRESETS,
  clampOutpaintMargins,
  compileOutpaintPrompt,
  computeMarginsForRatio,
  computeOutpaintCanvasSize,
  hasOutpaintExpansion,
} from './outpaintMath.ts';

describe('outpaintMath pure planner', () => {
  it('defines all 7 ratio presets and computes minimal non-cropping expansion margins', () => {
    assert.deepEqual(
      OUTPAINT_RATIO_PRESETS.map((p) => p.id),
      ['original', '1:1', '4:3', '3:4', '16:9', '9:16', '21:9'],
    );
    const same = computeMarginsForRatio(1000, 1000, 'original');
    assert.equal(hasOutpaintExpansion(same), false);

    const wide = computeMarginsForRatio(1000, 1000, '16:9');
    assert.equal(wide.top, 0);
    assert.equal(wide.bottom, 0);
    assert.ok(wide.left > 0.38 && wide.right > 0.38);

    const tall = computeMarginsForRatio(1000, 1000, '9:16');
    assert.equal(tall.left, 0);
    assert.equal(tall.right, 0);
    assert.ok(tall.top > 0.38 && tall.bottom > 0.38);

    const ultra = computeMarginsForRatio(1000, 1000, '21:9');
    assert.ok(ultra.left > wide.left);
  });

  it('clamps individual dragged margins strictly to [0, 1]', () => {
    const clamped = clampOutpaintMargins({ top: -0.5, right: 2.4, bottom: Number.NaN, left: 0.25 });
    assert.deepEqual(clamped, { top: 0, right: 1, bottom: 0, left: 0.25 });
    assert.equal(hasOutpaintExpansion(clamped), true);
  });

  it('caps output canvas long edge at 2048px proportionally', () => {
    const layout = computeOutpaintCanvasSize(2000, 1500, { top: 0.2, right: 0.5, bottom: 0.2, left: 0.5 }, 2048);
    assert.equal(Math.max(layout.canvasWidth, layout.canvasHeight), 2048);
    assert.ok(layout.drawX > 0 && layout.drawY > 0);
    assert.ok(layout.drawX + layout.drawWidth <= layout.canvasWidth);
    assert.ok(layout.drawY + layout.drawHeight <= layout.canvasHeight);

    const small = computeOutpaintCanvasSize(600, 400, { top: 0, right: 0.25, bottom: 0, left: 0.25 }, 2048);
    assert.equal(small.canvasWidth, 900);
    assert.equal(small.canvasHeight, 400);
    assert.equal(small.drawX, 150);
    assert.equal(small.drawY, 0);
  });

  it('compiles directional outpaint prompt with optional user guidance', () => {
    const prompt = compileOutpaintPrompt({ top: 0, right: 0.4, bottom: 0.1, left: 0 }, 'forest skyline');
    assert.match(prompt, /right \(\+40%\)/);
    assert.match(prompt, /bottom \(\+10%\)/);
    assert.match(prompt, /forest skyline/);
    assert.match(prompt, /zero visible seams/);
  });
});
