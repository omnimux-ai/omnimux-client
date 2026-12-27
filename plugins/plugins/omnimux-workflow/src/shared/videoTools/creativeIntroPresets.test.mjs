import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CREATIVE_INTRO_PRESETS,
  buildCreativeIntroImagePrompt,
  buildCreativeIntroMotionPrompt,
} from './creativeIntroPresets.ts';

test('CREATIVE_INTRO_PRESETS provides 8 unique original presets with zero middot', () => {
  assert.equal(CREATIVE_INTRO_PRESETS.length, 8);
  assert.equal(new Set(CREATIVE_INTRO_PRESETS.map((p) => p.id)).size, 8);
  for (const preset of CREATIVE_INTRO_PRESETS) {
    for (const text of [
      preset.labelZh,
      preset.labelEn,
      preset.descZh,
      preset.descEn,
      preset.styleDirectiveZh,
      preset.styleDirectiveEn,
      preset.motionDirectiveZh,
      preset.motionDirectiveEn,
    ]) {
      assert.ok(text.trim().length > 0);
      assert.equal(text.includes('·'), false, `unexpected middot in ${preset.id}`);
    }
  }
});

test('creative intro prompt builders honor preset, custom style, and locale', () => {
  const zhImg = buildCreativeIntroImagePrompt({
    title: '山海之旅',
    presetId: 'chinese_calligraphy',
    locale: 'zh',
  });
  assert.match(zhImg, /山海之旅/);
  assert.match(zhImg, /毛笔/);
  assert.equal(zhImg.includes('·'), false);

  const customEn = buildCreativeIntroImagePrompt({
    title: 'NIGHTFALL',
    presetId: 'custom',
    customStyle: 'Brushed brass serif floating in soft rain',
    locale: 'en',
  });
  assert.match(customEn, /NIGHTFALL/);
  assert.match(customEn, /Brushed brass serif/);

  const motionZh = buildCreativeIntroMotionPrompt({
    title: '山海之旅',
    presetId: 'cyber_scifi',
    locale: 'zh',
  });
  assert.match(motionZh, /扫描光波/);

  const nonCustomIgnoresHidden = buildCreativeIntroImagePrompt({
    title: '山海之旅',
    presetId: 'minimal_editorial',
    customStyle: 'LEAKED_STYLE_TOKEN',
    locale: 'zh',
  });
  assert.equal(nonCustomIgnoresHidden.includes('LEAKED_STYLE_TOKEN'), false);

  const nonCustomEnIgnoresHidden = buildCreativeIntroImagePrompt({
    title: 'HORIZON',
    presetId: 'minimal_editorial',
    customStyle: 'LEAKED_STYLE_TOKEN',
    locale: 'en',
  });
  assert.equal(nonCustomEnIgnoresHidden.includes('LEAKED_STYLE_TOKEN'), false);

  const unknownFallback = buildCreativeIntroImagePrompt({
    title: '山海之旅',
    presetId: 'does_not_exist',
    locale: 'zh',
  });
  assert.match(unknownFallback, /主标题排版/);
});
