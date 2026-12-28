import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { zh, en } from '../../../i18n/domains/videoTools.ts';

const here = dirname(fileURLToPath(import.meta.url));
const modalSrc = readFileSync(join(here, 'VideoMergeModal.tsx'), 'utf8');
const cssSrc = readFileSync(join(here, '../../../theme/videoTools.css'), 'utf8');

test('VideoMergeModal uses accessible dialog semantics, backdrop drag guard, and StrictMode focus restore', () => {
  assert.match(modalSrc, /role="dialog"/);
  assert.match(modalSrc, /aria-modal="true"/);
  assert.match(modalSrc, /backdropDownRef/);
  assert.match(modalSrc, /wasOpenRef/);
  assert.match(modalSrc, /orderedClips\.length <= VIDEO_MERGE_MIN_CLIPS/);
  assert.match(modalSrc, /role="group"/);
  assert.match(modalSrc, /aria-pressed=\{mode === 'auto'\}/);
  assert.match(modalSrc, /aria-pressed=\{mode === 'copy'\}/);
});

test('VideoMergeModal styles stay on real DSW and accent tokens without bare hex colors', () => {
  const start = cssSrc.indexOf('/* ==================== 多选视频拼接弹窗 (VideoMergeModal) ==================== */');
  assert.ok(start >= 0, 'missing VideoMergeModal CSS block');
  const section = cssSrc.slice(start);
  assert.match(section, /--dsw-alias-bg-layer-2/);
  assert.match(section, /--omnimux-accent-container/);
  assert.match(section, /--omnimux-accent-on-container/);
  assert.match(section, /--omnimux-accent-solid/);
  assert.match(section, /--omnimux-accent-on-solid/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(section), false, 'bare hex found in VideoMergeModal CSS');
  assert.equal(/\brgba?\(/.test(section), false, 'bare rgb/rgba found in VideoMergeModal CSS');
  assert.match(section, /@media \(max-width: 480px\)/);
});

test('videoMerge i18n keys are symmetrical across zh and en and contain no middot', () => {
  const zhKeys = Object.keys(zh).filter((k) => k.startsWith('videoMerge.'));
  assert.ok(zhKeys.length >= 18);
  for (const key of zhKeys) {
    assert.ok(key in en, `missing en key ${key}`);
    assert.equal(zh[key].includes('\u00b7'), false, `zh middot in ${key}`);
    assert.equal(en[key].includes('\u00b7'), false, `en middot in ${key}`);
  }
});
