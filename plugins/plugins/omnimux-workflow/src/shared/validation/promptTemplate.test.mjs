import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  collectAssignedMediaSlotRefs,
  MOCK_PROMPT_SENTINEL,
  parseSlottedPromptTemplate,
  validateSlottedPromptTemplate,
} from './promptTemplate.ts';
import {
  parseSlottedMediaRefs,
  resolveSlottedMediaRef,
  slottedRefSearchAliases,
} from '../graph/promptRefFormat.ts';

test('parseSlottedPromptTemplate parses Chinese/English/full-width/spaced aliases while skipping emails & @ref[...]', () => {
  const prompt = [
    '联系 user@image1.com 或查看 @ref[node_1:0:【示例图】@图片9.png]，',
    '以 @Image1、@image 1、@img2、＠图3、@参考图片1、@参考图2、@pic1、@picture2、@photo3 为参考，',
    '配合 @Video1、@video 2、@vid3、@视频1、@参考视频2、@clip3、@Audio1、@音频 2、@声音3、@音乐1、@文本1、@素材2、@asset3，',
    '包含【运镜动作】以及【】。',
  ].join('');

  const parsed = parseSlottedPromptTemplate(prompt);
  assert.deepEqual(
    parsed.refs.map((item) => ({
      raw: item.raw,
      mediaType: item.mediaType,
      index: item.index,
    })),
    [
      { raw: '@Image1', mediaType: 'image', index: 1 },
      { raw: '@image 1', mediaType: 'image', index: 1 },
      { raw: '@img2', mediaType: 'image', index: 2 },
      { raw: '＠图3', mediaType: 'image', index: 3 },
      { raw: '@参考图片1', mediaType: 'image', index: 1 },
      { raw: '@参考图2', mediaType: 'image', index: 2 },
      { raw: '@pic1', mediaType: 'image', index: 1 },
      { raw: '@picture2', mediaType: 'image', index: 2 },
      { raw: '@photo3', mediaType: 'image', index: 3 },
      { raw: '@Video1', mediaType: 'video', index: 1 },
      { raw: '@video 2', mediaType: 'video', index: 2 },
      { raw: '@vid3', mediaType: 'video', index: 3 },
      { raw: '@视频1', mediaType: 'video', index: 1 },
      { raw: '@参考视频2', mediaType: 'video', index: 2 },
      { raw: '@clip3', mediaType: 'video', index: 3 },
      { raw: '@Audio1', mediaType: 'audio', index: 1 },
      { raw: '@音频 2', mediaType: 'audio', index: 2 },
      { raw: '@声音3', mediaType: 'audio', index: 3 },
      { raw: '@音乐1', mediaType: 'audio', index: 1 },
      { raw: '@文本1', mediaType: 'text', index: 1 },
      { raw: '@素材2', mediaType: 'any', index: 2 },
      { raw: '@asset3', mediaType: 'any', index: 3 },
    ],
  );
  assert.deepEqual(parsed.placeholders.map((p) => p.raw), ['【运镜动作】', '【】']);
});

test('parseSlottedPromptTemplate skips MOCK_PROMPT_SENTINEL only when ignoreMockSentinel=true', () => {
  const prompt = `${MOCK_PROMPT_SENTINEL}这是 mock 文本，但这里有个【待替换词】`;
  assert.deepEqual(parseSlottedPromptTemplate(prompt, { ignoreMockSentinel: true }).placeholders.map((p) => p.raw), ['【待替换词】']);
  assert.deepEqual(parseSlottedPromptTemplate(prompt, { ignoreMockSentinel: false }).placeholders.map((p) => p.raw), [MOCK_PROMPT_SENTINEL, '【待替换词】']);
});

test('validateSlottedPromptTemplate resolves matched refs and emits zero errors/warnings for unmatched, out-of-order, or 【】', () => {
  const assigned = collectAssignedMediaSlotRefs([
    { type: 'image', sourceNodeId: 'img_a', label: '人物.png', url: 'https://example.test/a.png' },
    { type: 'image', sourceNodeId: 'img_b', label: '商品.png', url: 'https://example.test/b.png' },
    { type: 'video', sourceNodeId: 'vid_a', label: '动作.mp4', url: 'https://example.test/v.mp4' },
  ]);

  const userPrompt = '请以 @Image1 为基础，用 @Image3 替换面部，并配合 @Video1、@音频1、@图片0、【背景风格】。';
  const res = validateSlottedPromptTemplate(userPrompt, assigned);
  assert.equal(res.valid, true);
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 0);
  assert.equal(res.placeholders.length, 0);
  assert.equal(res.bindings.find((b) => b.token.raw === '@Image1')?.bound?.sourceNodeId, 'img_a');
  assert.equal(res.bindings.find((b) => b.token.raw === '@Image3')?.status, 'missing');
  assert.equal(res.bindings.find((b) => b.token.raw === '@Video1')?.bound?.sourceNodeId, 'vid_a');
  assert.equal(res.bindings.find((b) => b.token.raw === '@音频1')?.status, 'missing');
  assert.equal(res.bindings.find((b) => b.token.raw === '@图片0')?.status, 'invalid_index');

  const inverted = validateSlottedPromptTemplate('先看 @图片2，再切回 @图片1。', assigned);
  assert.equal(inverted.valid, true);
  assert.equal(inverted.errors.length, 0);
  assert.equal(inverted.warnings.length, 0);
});

test('resolveSlottedMediaRef supports modality-first precedence and visual badge fallback without misbinding', () => {
  const candidates = [
    { nodeId: 'img_1', materialType: 'image', slotIndex: 0, label: 'scene.png' },
    { nodeId: 'vid_1', materialType: 'video', slotIndex: 1, label: 'camera.mp4' },
  ];
  const singleRefs = parseSlottedMediaRefs('参考 @Image1 与 @视频2');
  assert.equal(resolveSlottedMediaRef(singleRefs[0], candidates, singleRefs)?.nodeId, 'img_1');
  assert.equal(resolveSlottedMediaRef(singleRefs[1], candidates, singleRefs)?.nodeId, 'vid_1');

  // If @视频1 and @视频2 both appear with only 1 video at slotIndex 1, @视频2 must NOT misbind onto vid_1
  const pairRefs = parseSlottedMediaRefs('先 @视频1 再 @视频2');
  assert.equal(resolveSlottedMediaRef(pairRefs[0], candidates, pairRefs)?.nodeId, 'vid_1');
  assert.equal(resolveSlottedMediaRef(pairRefs[1], candidates, pairRefs), null);

  // Generic @素材2 matches by global left-to-right visual badge
  const anyRef = parseSlottedMediaRefs('参考 @素材2');
  assert.equal(resolveSlottedMediaRef(anyRef[0], candidates, anyRef)?.nodeId, 'vid_1');

  // @文本1 stays verbatim so editor, display-length gate, and multimodal compiler never diverge
  const textRef = parseSlottedMediaRefs('结合 @文本1');
  assert.equal(
    resolveSlottedMediaRef(textRef[0], [{ nodeId: 'txt_1', materialType: 'text', slotIndex: -1, label: '脚本' }], textRef),
    null,
  );

  assert.ok(slottedRefSearchAliases('image', 0).includes('image1'));
  assert.ok(slottedRefSearchAliases('video', 1).includes('视频2'));
});
