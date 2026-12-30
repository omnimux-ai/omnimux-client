import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  formatPromptTokenDisplayLabel,
  formatPromptTokenTitle,
  parseSlottedMediaRefs,
  resolveSlottedMediaRef,
  sanitizePromptRefId,
  slottedRefSearchAliases,
} from './prompt-ref-format.js';
import {
  buildSlotReferenceCandidates,
  compileSlotPromptForSubmit,
  filterSlotMentionCandidates,
  parseMarkdownToTokenSegments,
  syncPromptRefsOnSlotChange,
} from './prompt-token-compiler.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('viewer prompt @ reference auto-adaptation (#1672)', () => {
  it('parses Chinese/English/full-width @ references while ignoring emails and @ref[...] interiors', () => {
    const prompt = '联系 user@image1.com 或查看 @ref[img_1:0:【示例图】@图片9.png]，以 @Image1、@图片 2、＠图3、@参考视频1、@Video 2、@音频1、@素材2、@文本1 为参考。';
    const refs = parseSlottedMediaRefs(prompt);
    assert.deepEqual(
      refs.map((ref) => ({ raw: ref.raw, kind: ref.kind, index: ref.index })),
      [
        { raw: '@Image1', kind: 'image', index: 1 },
        { raw: '@图片 2', kind: 'image', index: 2 },
        { raw: '＠图3', kind: 'image', index: 3 },
        { raw: '@参考视频1', kind: 'video', index: 1 },
        { raw: '@Video 2', kind: 'video', index: 2 },
        { raw: '@音频1', kind: 'audio', index: 1 },
        { raw: '@素材2', kind: 'any', index: 2 },
        { raw: '@文本1', kind: 'text', index: 1 },
      ],
    );
  });

  it('builds colon-safe stable nodeIds and resolves slot.type over raw MIME item.type', () => {
    const imgSlot = { key: 'image:ref:ref', type: 'image', label: '参考图', max: 4 };
    const vidSlot = { key: 'video:ref:ref', type: 'video', label: '参考视频', max: 2 };
    const audSlot = { key: 'audio:ref:ref', type: 'audio', label: '配音', max: 2 };
    const bucketKey = (slot) => `video:model:${slot.key}`;

    const initialBuckets = {
      'video:model:image:ref:ref': [
        { id: 'img-a', name: 'scene.png', type: 'image/png', url: 'https://example.test/a.png' },
        { id: 'img-b', name: 'char.png', type: 'image/png', url: 'https://example.test/b.png' },
      ],
      'video:model:video:ref:ref': [
        { id: 'vid-1', name: 'cam.mp4', type: 'video/mp4', url: 'https://example.test/v.mp4' },
      ],
      'video:model:audio:ref:ref': [
        { id: 'aud-1', name: 'voice.wav', type: 'application/octet-stream', url: 'https://example.test/au.wav' },
      ],
    };

    const refs = buildSlotReferenceCandidates({
      shownSlots: [imgSlot, vidSlot, audSlot],
      buckets: initialBuckets,
      bucketKey,
    });
    assert.equal(refs.length, 4);
    assert.equal(refs.at(0).nodeId.includes(':'), false);
    assert.equal(refs.at(3).materialType, 'audio');
    assert.deepEqual(refs.map((r) => r.slotIndex), [0, 1, 2, 3]);
    assert.deepEqual(refs.map((r) => r.modalityIndex), [0, 1, 0, 0]);
    assert.equal(formatPromptTokenDisplayLabel(refs.at(2), 'zh'), '视频 3');
    assert.equal(formatPromptTokenTitle(refs.at(0), 'zh'), '图片 1 (scene.png)');
    assert.equal(formatPromptTokenTitle(refs.at(0), 'zh').includes('·'), false);

    // Removing img-a must keep img-b nodeId identical so references shift cleanly
    const afterRemoveFirst = buildSlotReferenceCandidates({
      shownSlots: [imgSlot, vidSlot, audSlot],
      buckets: {
        'video:model:image:ref:ref': [initialBuckets['video:model:image:ref:ref'].at(1)],
        'video:model:video:ref:ref': initialBuckets['video:model:video:ref:ref'],
        'video:model:audio:ref:ref': initialBuckets['video:model:audio:ref:ref'],
      },
      bucketKey,
    });
    assert.equal(afterRemoveFirst.at(0).nodeId, refs.at(1).nodeId);
    assert.equal(afterRemoveFirst.at(0).slotIndex, 0);
    assert.equal(sanitizePromptRefId('a:b[c]'), 'a_b_c_');
  });

  it('matches same-modality ordinals first and guards against global badge misbinding', () => {
    const candidates = [
      { nodeId: 'v1', materialType: 'video', slotIndex: 0, modalityIndex: 0, label: 'clip.mp4' },
      { nodeId: 'i1', materialType: 'image', slotIndex: 1, modalityIndex: 0, label: 'hero.png' },
    ];
    const soloPromptRefs = parseSlottedMediaRefs('参考 @Image2');
    assert.equal(resolveSlottedMediaRef(soloPromptRefs.at(0), candidates, soloPromptRefs)?.nodeId, 'i1');

    const pairPromptRefs = parseSlottedMediaRefs('先看 @Image1 再看 @Image2');
    assert.equal(resolveSlottedMediaRef(pairPromptRefs.at(0), candidates, pairPromptRefs)?.nodeId, 'i1');
    assert.equal(resolveSlottedMediaRef(pairPromptRefs.at(1), candidates, pairPromptRefs), null);

    const anyRefs = parseSlottedMediaRefs('参考 @素材2 和 @文本1');
    assert.equal(resolveSlottedMediaRef(anyRefs.at(0), candidates, anyRefs)?.nodeId, 'i1');
    assert.equal(resolveSlottedMediaRef(anyRefs.at(1), candidates, anyRefs), null);

    const aliases = slottedRefSearchAliases('video', 1, 0);
    assert.ok(aliases.includes('视频2'));
    assert.ok(aliases.includes('视频1'));
    assert.ok(aliases.includes('video1'));
  });

  it('degrades tail-removed @ref[...] to @图片2 and strips leading-removed orphan while shifting survivors', () => {
    const imgSlot = { key: 'img', type: 'image', label: '参考图', max: 4 };
    const bucketKey = (slot) => slot.key;
    const prevRefs = buildSlotReferenceCandidates({
      shownSlots: [imgSlot],
      buckets: {
        img: [
          { id: 'a', name: 'scene.png', type: 'image/png', url: 'https://example.test/a.png' },
          { id: 'b', name: 'char.png', type: 'image/png', url: 'https://example.test/b.png' },
        ],
      },
      bucketKey,
    });
    const rawPrompt = `以 ${prevRefs.at(0).raw} 为底，融合 ${prevRefs.at(1).raw}。`;

    const tailRemovedRefs = buildSlotReferenceCandidates({
      shownSlots: [imgSlot],
      buckets: { img: [{ id: 'a', name: 'scene.png', type: 'image/png', url: 'https://example.test/a.png' }] },
      bucketKey,
    });
    assert.equal(
      syncPromptRefsOnSlotChange(rawPrompt, prevRefs, tailRemovedRefs),
      `以 ${prevRefs.at(0).raw} 为底，融合 @图片2。`,
    );

    const leadRemovedRefs = buildSlotReferenceCandidates({
      shownSlots: [imgSlot],
      buckets: { img: [{ id: 'b', name: 'char.png', type: 'image/png', url: 'https://example.test/b.png' }] },
      bucketKey,
    });
    assert.equal(
      syncPromptRefsOnSlotChange(rawPrompt, prevRefs, leadRemovedRefs),
      `以 为底，融合 @ref[${prevRefs.at(1).nodeId}:0:char.png]。`,
    );
  });

  it('compiles matched @ref[...] and slotted refs for submit while passing unmatched refs verbatim', () => {
    const imgSlot = { key: 'img', type: 'image', label: '参考图', max: 4 };
    const vidSlot = { key: 'vid', type: 'video', label: '参考视频', max: 2 };
    const audSlot = { key: 'aud', type: 'audio', label: '配音', max: 2 };
    const refs = buildSlotReferenceCandidates({
      shownSlots: [imgSlot, vidSlot, audSlot],
      buckets: {
        img: [{ id: 'i1', name: 'hero.png', type: 'image/png', url: 'https://example.test/i1.png' }],
        vid: [{ id: 'v1', name: 'move.mp4', type: 'video/mp4', url: 'https://example.test/v1.mp4' }],
        aud: [{ id: 'a1', name: 'bgm.wav', type: 'audio/wav', url: 'https://example.test/a1.wav' }],
      },
      bucketKey: (slot) => slot.key,
    });
    const raw = `参考 ${refs.at(0).raw} 与 @Video1，配音 @音频1，保留【分节标题】与 @Image9。`;
    const segments = parseMarkdownToTokenSegments(raw, refs);
    assert.equal(segments.filter((seg) => seg.type === 'token').length, 3);
    assert.equal(
      compileSlotPromptForSubmit(raw, refs),
      '参考 图片 1 与 视频 2，配音 音频 3，保留【分节标题】与 @Image9。',
    );
    assert.equal(filterSlotMentionCandidates(refs, 'video1').length, 1);
    assert.equal(filterSlotMentionCandidates(refs, 'bgm').length, 1);
    assert.equal(filterSlotMentionCandidates(refs, '不存在').length, 0);
  });

  it('keeps single-plugin boundaries, opaque popover styles, and zero banned strings', () => {
    const composerSrc = readFileSync(join(here, 'MediaViewerComposer.jsx'), 'utf8');
    const editorSrc = readFileSync(join(here, 'SlotPromptEditor.jsx'), 'utf8');
    const popoverSrc = readFileSync(join(here, 'SlotMentionPopover.jsx'), 'utf8');
    const formatSrc = readFileSync(join(here, 'prompt-ref-format.js'), 'utf8');
    const stylesSrc = readFileSync(join(here, 'styles.js'), 'utf8');

    for (const src of [composerSrc, editorSrc, popoverSrc, formatSrc]) {
      assert.doesNotMatch(src, /omnimux-workflow\/src/);
    }
    assert.equal(composerSrc.includes('输入 @ 引用'), false);
    assert.equal(composerSrc.includes('使用 @ 指定参考图或参考视频'), false);
    assert.match(editorSrc, /clipboardData\?\.files/);
    const popRuleStart = stylesSrc.indexOf('.omx-mention-popover {');
    assert.notEqual(popRuleStart, -1);
    const popRuleEnd = stylesSrc.indexOf('}', popRuleStart);
    const popRule = stylesSrc.slice(popRuleStart, popRuleEnd);
    assert.doesNotMatch(popRule, /backdrop-filter/);
    assert.match(popRule, /z-index:\s*2147482650/);
    assert.match(popRule, /--dsw-specific-menu/);
  });
});
