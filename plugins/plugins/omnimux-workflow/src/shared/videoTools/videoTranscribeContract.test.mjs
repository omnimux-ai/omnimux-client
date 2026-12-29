import assert from 'node:assert/strict';
import { test } from 'node:test';
import { zh, en } from '../../canvas/i18n/domains/videoTools.ts';
import { zh as pillZh, en as pillEn } from '../../canvas/i18n/domains/toolbarAndPills.ts';
import {
  VIDEO_TRANSCRIBE_ERROR_CODE_KEYS,
  buildVideoTranscribeNodeLabel,
  normalizeVideoTranscribeFormat,
  resolveVideoTranscribeErrorKey,
} from './videoTranscribeContract.ts';

test('videoTranscribeContract normalizes format, builds labels, and maps all 15 error codes cleanly', () => {
  assert.equal(normalizeVideoTranscribeFormat('text'), 'text');
  assert.equal(normalizeVideoTranscribeFormat('srt'), 'srt');
  assert.equal(normalizeVideoTranscribeFormat('unknown'), 'srt');
  assert.equal(normalizeVideoTranscribeFormat(undefined), 'srt');

  assert.equal(buildVideoTranscribeNodeLabel('  产品\n口播.mp4  ', 'srt', '字幕', '转写文本'), '产品 口播.mp4 字幕');
  assert.equal(buildVideoTranscribeNodeLabel('产品口播.mp4', 'text', '字幕', '转写文本'), '产品口播.mp4 转写文本');
  assert.equal(buildVideoTranscribeNodeLabel('', 'srt', '字幕', '转写文本'), '字幕');

  const codes = Object.keys(VIDEO_TRANSCRIBE_ERROR_CODE_KEYS);
  assert.equal(codes.length, 15);
  for (const code of codes) {
    const key = resolveVideoTranscribeErrorKey(code);
    assert.ok(key, `missing key for ${code}`);
    assert.ok(key in zh, `missing zh key ${key}`);
    assert.ok(key in en, `missing en key ${key}`);
    assert.equal(zh[key].includes('\u00b7'), false, `middot in zh ${key}`);
    assert.equal(en[key].includes('\u00b7'), false, `middot in en ${key}`);
    assert.equal(/[\u4e00-\u9fff]/.test(en[key]), false, `Chinese in en ${key}`);
  }
  assert.equal(resolveVideoTranscribeErrorKey('unknown-code'), null);
  assert.equal(resolveVideoTranscribeErrorKey('toString'), null);
  assert.equal(resolveVideoTranscribeErrorKey(undefined), null);

  assert.equal(pillZh['pill.videoTranscribe'], '转文字');
  assert.equal(pillEn['pill.videoTranscribe'], 'Transcribe');
  assert.equal(/[\u4e00-\u9fff]/.test(pillEn['pill.videoTranscribe']), false);

  const vtZhKeys = Object.keys(zh).filter((k) => k.startsWith('videoTranscribe.'));
  for (const key of vtZhKeys) {
    assert.ok(key in en, `missing en key ${key}`);
    assert.equal(zh[key].includes('\u00b7'), false);
    assert.equal(en[key].includes('\u00b7'), false);
    assert.equal(/[\u4e00-\u9fff]/.test(en[key]), false, `Chinese in en ${key}`);
  }
});
