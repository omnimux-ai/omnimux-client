import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EMOTION_COL,
  DEFAULT_EMOTION_ROW,
  EMOTION_GRID_SIZE,
  EMOTION_MATRIX,
  clampEmotionCoord,
  compileEmotionPrompt,
  getEmotionCell,
  moveEmotionCoord,
  normalizeFaceBox,
} from './emotionMatrix.ts';

describe('emotionMatrix pure planner', () => {
  it('defines 25 unique non-empty zh/en states centered on 淡然自若', () => {
    assert.equal(EMOTION_MATRIX.length, EMOTION_GRID_SIZE * EMOTION_GRID_SIZE);
    const zhSet = new Set();
    const enSet = new Set();
    for (const cell of EMOTION_MATRIX) {
      assert.ok(cell.zh.trim().length > 0);
      assert.ok(cell.en.trim().length > 0);
      assert.equal(cell.arousal, 2 - cell.row);
      assert.equal(cell.valence, cell.col - 2);
      assert.equal(zhSet.has(cell.zh), false, `duplicate zh label: ${cell.zh}`);
      assert.equal(enSet.has(cell.en), false, `duplicate en label: ${cell.en}`);
      zhSet.add(cell.zh);
      enSet.add(cell.en);
    }
    const center = getEmotionCell(DEFAULT_EMOTION_ROW, DEFAULT_EMOTION_COL);
    assert.equal(center.zh, '淡然自若');
    assert.equal(center.arousal, 0);
    assert.equal(center.valence, 0);
  });

  it('clamps out-of-bounds and non-finite coordinates cleanly', () => {
    assert.equal(clampEmotionCoord(-10), 0);
    assert.equal(clampEmotionCoord(99), 4);
    assert.equal(clampEmotionCoord(Number.NaN), 2);
    assert.deepEqual(moveEmotionCoord(0, 4, -1, 1), { row: 0, col: 4 });
    assert.deepEqual(moveEmotionCoord(2, 2, 1, -2), { row: 3, col: 0 });
  });

  it('ignores tiny accidental face-box drags and clamps valid boxes to [0..1]', () => {
    assert.equal(normalizeFaceBox(0.2, 0.2, 0.21, 0.22), null);
    assert.equal(normalizeFaceBox(0.1, 0.1, 0.4, 0.12), null);
    assert.equal(normalizeFaceBox(Number.NaN, 0.1, 0.5, 0.5), null);
    const box = normalizeFaceBox(1.2, 0.5, -0.3, 0.2);
    assert.deepEqual(box, { x: 0, y: 0.2, w: 1, h: 0.3 });
  });

  it('compiles emotion prompt with and without faceBox while preserving identity', () => {
    const cell = getEmotionCell(1, 4);
    const full = compileEmotionPrompt(cell);
    assert.match(full, /all visible human face/);
    assert.match(full, /灿烂笑容/);
    assert.match(full, /Strictly preserve facial identity/);

    const targeted = compileEmotionPrompt(cell, { x: 0.1, y: 0.08, w: 0.25, h: 0.3 });
    assert.match(targeted, /upper-left region/);
    assert.match(targeted, /x=10%, y=8%, width=25%, height=30%/);
    assert.match(targeted, /valence \+2, arousal \+1/);
  });
});
