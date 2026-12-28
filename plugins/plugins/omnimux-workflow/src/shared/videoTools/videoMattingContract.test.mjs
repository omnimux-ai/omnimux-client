import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_VIDEO_MATTING_DRAFT,
  buildVideoMattingNodeLabel,
  normalizeVideoMattingDraft,
  validateVideoMattingDraft,
} from './videoMattingContract.ts';

test('normalizeVideoMattingDraft applies safe defaults and clamps bounds', () => {
  assert.deepEqual(normalizeVideoMattingDraft(undefined), DEFAULT_VIDEO_MATTING_DRAFT);
  const clamped = normalizeVideoMattingDraft({
    engine: 'chroma',
    mode: 'quality',
    background: 'blur',
    backgroundColor: 'bad',
    keyColor: '#0047BB',
    blurAmount: 99,
    edgeBlur: -2,
    similarity: 0,
    blend: 5,
    despill: false,
    keepAudio: false,
  });
  assert.equal(clamped.engine, 'chroma');
  assert.equal(clamped.mode, 'quality');
  assert.equal(clamped.background, 'blur');
  assert.equal(clamped.backgroundColor, '#00b140');
  assert.equal(clamped.keyColor, '#0047bb');
  assert.equal(clamped.blurAmount, 40);
  assert.equal(clamped.edgeBlur, 0);
  assert.equal(clamped.similarity, 0.01);
  assert.equal(clamped.blend, 1);
  assert.equal(clamped.despill, false);
  assert.equal(clamped.keepAudio, false);
});

test('validateVideoMattingDraft accepts valid draft and rejects invalid colors or ranges', () => {
  assert.equal(validateVideoMattingDraft({ ...DEFAULT_VIDEO_MATTING_DRAFT }).ok, true);
  assert.deepEqual(
    validateVideoMattingDraft({ ...DEFAULT_VIDEO_MATTING_DRAFT, keyColor: '#fff' }),
    { ok: false, reason: 'invalid_color' },
  );
  assert.deepEqual(
    validateVideoMattingDraft({ ...DEFAULT_VIDEO_MATTING_DRAFT, blurAmount: 100 }),
    { ok: false, reason: 'invalid_range' },
  );
});

test('buildVideoMattingNodeLabel formats cleanly without middot', () => {
  assert.equal(buildVideoMattingNodeLabel('口播片段', '透明抠像'), '口播片段 透明抠像');
  assert.equal(buildVideoMattingNodeLabel('', '抠像'), '抠像');
});
