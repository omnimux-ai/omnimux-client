import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  collectAssignedMediaSlotRefs,
  formatSlottedPromptIssue,
  MOCK_PROMPT_SENTINEL,
  parseSlottedPromptTemplate,
  validateSlottedPromptTemplate,
} from './promptTemplate.ts';

test('parseSlottedPromptTemplate parses Chinese/English/full-width slot refs and 【】 while skipping emails & @ref[...]', () => {
  const prompt = [
    '联系 user@image1.com 或查看 @ref[node_1:0:【示例图】@图片9.png]，',
    '让 @图片1 与 ＠图2 配合 @video1 和 @audio2 完成表演，补充【运镜动作】以及【】。',
  ].join('');

  const parsed = parseSlottedPromptTemplate(prompt);
  assert.deepEqual(
    parsed.refs.map((item) => ({
      raw: item.raw,
      canonicalTag: item.canonicalTag,
      mediaType: item.mediaType,
      index: item.index,
    })),
    [
      { raw: '@图片1', canonicalTag: '@图片1', mediaType: 'image', index: 1 },
      { raw: '＠图2', canonicalTag: '@图片2', mediaType: 'image', index: 2 },
      { raw: '@video1', canonicalTag: '@video1', mediaType: 'video', index: 1 },
      { raw: '@audio2', canonicalTag: '@audio2', mediaType: 'audio', index: 2 },
    ],
  );

  assert.deepEqual(
    parsed.placeholders.map((item) => ({ raw: item.raw, hint: item.hint })),
    [
      { raw: '【运镜动作】', hint: '运镜动作' },
      { raw: '【】', hint: '' },
    ],
  );
});

test('parseSlottedPromptTemplate skips MOCK_PROMPT_SENTINEL only when ignoreMockSentinel=true', () => {
  const prompt = `${MOCK_PROMPT_SENTINEL}这是 mock 文本，但这里有个【待替换词】`;
  const withIgnore = parseSlottedPromptTemplate(prompt, { ignoreMockSentinel: true });
  assert.deepEqual(withIgnore.placeholders.map((p) => p.raw), ['【待替换词】']);

  const withoutIgnore = parseSlottedPromptTemplate(prompt, { ignoreMockSentinel: false });
  assert.deepEqual(withoutIgnore.placeholders.map((p) => p.raw), [MOCK_PROMPT_SENTINEL, '【待替换词】']);
});

test('validateSlottedPromptTemplate binds ordered refs per modality and catches count/index/placeholder errors', () => {
  const assigned = collectAssignedMediaSlotRefs([
    { type: 'image', sourceNodeId: 'img_a', label: '人物.png', url: 'https://example.test/a.png' },
    { type: 'image', sourceNodeId: 'img_b', label: '商品.png', url: 'https://example.test/b.png' },
    { type: 'video', sourceNodeId: 'vid_a', label: '动作.mp4', url: 'https://example.test/v.mp4' },
  ]);

  assert.equal(assigned.length, 3);
  assert.equal(assigned[0].index, 1);
  assert.equal(assigned[1].index, 2);
  assert.equal(assigned[2].index, 1);

  const validRes = validateSlottedPromptTemplate('让 @图片1 拿着 @图片2，参考 @视频1 节奏。', assigned);
  assert.equal(validRes.valid, true);
  assert.equal(validRes.errors.length, 0);
  assert.equal(validRes.warnings.length, 0);
  assert.equal(validRes.bindings[0].bound?.sourceNodeId, 'img_a');
  assert.equal(validRes.bindings[1].bound?.sourceNodeId, 'img_b');
  assert.equal(validRes.bindings[2].bound?.sourceNodeId, 'vid_a');

  const zeroIndexRes = validateSlottedPromptTemplate('引用 @图片0 无效', assigned);
  assert.equal(zeroIndexRes.valid, false);
  assert.equal(zeroIndexRes.errors[0].code, 'prompt_slot_out_of_range');
  assert.equal(zeroIndexRes.bindings[0].status, 'invalid_index');

  const tooManyImgRes = validateSlottedPromptTemplate('引用 @图片3 越界', assigned);
  assert.equal(tooManyImgRes.valid, false);
  assert.equal(tooManyImgRes.errors[0].code, 'prompt_slot_out_of_range');
  assert.equal(tooManyImgRes.errors[0].availableCount, 2);
  assert.match(tooManyImgRes.errors[0].message, /仅连接 2 个参考图片/);
  assert.match(formatSlottedPromptIssue(tooManyImgRes.errors[0], 'en'), /only 2 image/);

  const missingAudioRes = validateSlottedPromptTemplate('加入 @音频1 背景音', assigned);
  assert.equal(missingAudioRes.valid, false);
  assert.equal(missingAudioRes.errors[0].code, 'prompt_slot_out_of_range');
  assert.match(missingAudioRes.errors[0].message, /未连接参考音频/);

  const placeholderRes = validateSlottedPromptTemplate('让 @图片1 站在【背景风格】中', assigned);
  assert.equal(placeholderRes.valid, false);
  assert.equal(placeholderRes.errors[0].code, 'prompt_placeholder_unfilled');
  assert.match(placeholderRes.errors[0].message, /【背景风格】/);
});

test('validateSlottedPromptTemplate emits non-blocking warnings when ref order diverges or skips an earlier slot', () => {
  const assigned = collectAssignedMediaSlotRefs([
    { type: 'image', sourceNodeId: 'img_1', label: 'A.png' },
    { type: 'image', sourceNodeId: 'img_2', label: 'B.png' },
  ]);

  const inverted = validateSlottedPromptTemplate('先看 @图片2，再切回 @图片1，最后再来一次 @图片2。', assigned);
  assert.equal(inverted.valid, true);
  assert.equal(inverted.errors.length, 0);
  assert.equal(inverted.warnings.length, 1);
  assert.equal(inverted.warnings[0].code, 'prompt_slot_order_mismatch');
  assert.match(inverted.warnings[0].message, /@图片2 → @图片1/);

  const skipped = validateSlottedPromptTemplate('仅描述 @图片2 的变化。', assigned);
  assert.equal(skipped.valid, true);
  assert.equal(skipped.errors.length, 0);
  assert.equal(skipped.warnings.length, 1);
  assert.equal(skipped.warnings[0].code, 'prompt_slot_order_mismatch');
  assert.match(skipped.warnings[0].message, /跳过了 @图片1/);
});
