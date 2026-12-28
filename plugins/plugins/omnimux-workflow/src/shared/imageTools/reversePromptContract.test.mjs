import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGE_REVERSE_PROMPT_SCHEMA,
  buildImageReversePromptInput,
  formatReversePromptNodeText,
  normalizeReversePromptResult,
} from './reversePromptContract.ts';

test('IMAGE_REVERSE_PROMPT_SCHEMA forbids extra properties and requires core fields', () => {
  assert.equal(IMAGE_REVERSE_PROMPT_SCHEMA.additionalProperties, false);
  const req = IMAGE_REVERSE_PROMPT_SCHEMA.required;
  assert.deepEqual(req, [
    'prompt',
    'subject',
    'composition',
    'lighting',
    'style_tags',
    'negative_hints',
  ]);
});

test('normalizeReversePromptResult rejects empty or non-object payloads', () => {
  assert.equal(normalizeReversePromptResult(null), null);
  assert.equal(normalizeReversePromptResult([]), null);
  assert.equal(normalizeReversePromptResult({ prompt: '   ' }), null);
});

test('normalizeReversePromptResult deduplicates tags and clamps fields', () => {
  const normalized = normalizeReversePromptResult({
    prompt: '  晨光中的浅灰背景人像  ',
    subject: '年轻女性，深蓝衬衫',
    composition: '半身平视',
    lighting: '柔和漫射光',
    style_tags: ['写实', '写实', '棚拍', ' ', '极简'],
    negative_hints: '多余手指，模糊',
  });
  assert.ok(normalized);
  assert.equal(normalized.prompt, '晨光中的浅灰背景人像');
  assert.deepEqual(normalized.styleTags, ['写实', '棚拍', '极简']);

  const text = formatReversePromptNodeText(normalized);
  assert.match(text, /晨光中的浅灰背景人像/);
  assert.match(text, /风格标签：写实、棚拍、极简/);
  assert.match(text, /负向建议：多余手指，模糊/);

  const enText = formatReversePromptNodeText(normalized, 'en');
  assert.match(enText, /Subject: /);
  assert.match(enText, /Style tags: 写实, 棚拍, 极简/);
  assert.match(enText, /Negative hints: /);
});

test('buildImageReversePromptInput respects locale hint and sanitizes title', () => {
  assert.match(buildImageReversePromptInput({ title: '测试图', locale: 'en' }), /English/);
  assert.match(buildImageReversePromptInput({ title: '' }), /画布图片/);
});
