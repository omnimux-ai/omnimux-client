import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  formatPromptTokenDisplayLabel,
  formatPromptTokenTitle,
  parseSlottedMediaRefs,
  resolveSlottedMediaRef,
  sanitizePromptRefId,
  slottedRefSearchAliases,
} from './prompt-ref-format.js';
import {
  computePopoverPlacement,
  isOpaqueHashFilename,
  resolveCandidateRoleLabel,
  resolveCandidateSecondaryText,
} from './mention-popover-helpers.js';
import {
  buildSlotReferenceCandidates,
  compileSlotPromptForSubmit,
  filterSlotMentionCandidates,
  parseMarkdownToTokenSegments,
  syncPromptRefsOnSlotChange,
} from './prompt-token-compiler.js';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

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
    assert.doesNotMatch(popoverSrc, /omx-mention-/);
    assert.doesNotMatch(editorSrc, /\.omx-mention-popover/);
    const popRuleStart = stylesSrc.indexOf('.omx-mv-mention-popover {');
    assert.notEqual(popRuleStart, -1);
    const popRuleEnd = stylesSrc.indexOf('}', popRuleStart);
    const popRule = stylesSrc.slice(popRuleStart, popRuleEnd);
    assert.doesNotMatch(popRule, /backdrop-filter/);
    assert.doesNotMatch(popRule, /--dsw-specific-menu/);
    assert.doesNotMatch(popRule, /--dsw-menu-surface-fill/);
    assert.match(popRule, /z-index:\s*2147482650/);
    assert.match(popRule, /--dsw-alias-bg-layer-2/);
    assert.match(popRule, /display:\s*flex/);
  });

  it('isolates mention popover helpers for placement, hash suppression, and anti-echo roles', () => {
    const topPlace = computePopoverPlacement({ x: 900, y: 500, bottom: 522 }, { width: 1000, height: 700 });
    assert.equal(topPlace.placement, 'top');
    assert.equal(topPlace.top, null);
    assert.equal(topPlace.bottom, 208);
    assert.equal(topPlace.left, 708);

    const bottomPlace = computePopoverPlacement({ x: 40, y: 60, bottom: 82 }, { width: 390, height: 700 });
    assert.equal(bottomPlace.placement, 'bottom');
    assert.equal(bottomPlace.bottom, null);
    assert.equal(bottomPlace.top, 90);
    assert.equal(bottomPlace.width, 280);

    assert.equal(isOpaqueHashFilename('ce98c9ff18bd269dbb91f19e0081447c.png'), true);
    assert.equal(isOpaqueHashFilename('550e8400-e29b-41d4-a716-446655440000.jpg'), true);
    assert.equal(isOpaqueHashFilename('image.png'), false);
    assert.equal(isOpaqueHashFilename('portrait-studio.png'), false);

    const hashItem = { label: 'ce98c9ff18bd269dbb91f19e0081447c.png', materialType: 'image', roleLabel: '参考图' };
    assert.equal(resolveCandidateSecondaryText(hashItem, '图片 1', ''), '');
    assert.equal(resolveCandidateSecondaryText(hashItem, '图片 1', 'ce98'), 'ce98c9ff18bd269dbb91f19e0081447c.png');
    assert.equal(resolveCandidateSecondaryText({ label: 'image.png' }, '图片 2', ''), 'image.png');
    assert.equal(resolveCandidateSecondaryText({ label: '图片 1' }, '图片 1', ''), '');

    assert.equal(resolveCandidateRoleLabel({ materialType: 'image', roleLabel: '参考图' }), '');
    assert.equal(resolveCandidateRoleLabel({ materialType: 'image', roleLabel: '图片' }), '');
    assert.equal(resolveCandidateRoleLabel({ materialType: 'image', roleLabel: '首帧' }), '首帧');
    assert.equal(resolveCandidateRoleLabel({ materialType: 'video', roleLabel: '参考视频' }), '参考视频');
    assert.equal(resolveCandidateRoleLabel({ materialType: 'audio', roleLabel: '配音' }), '配音');
  });

  it('rebinds migrated itemId across mode/model switch and degrades non-migrated refs instead of deleting', () => {
    const imgSlot = { key: 'image:ref:ref', type: 'image', label: '参考图', max: 4 };
    const firstFrameSlot = { key: 'image:first_frame:first_frame', type: 'image', label: '首帧', max: 1 };
    const prevRefs = buildSlotReferenceCandidates({
      shownSlots: [imgSlot],
      buckets: {
        'image:m1:image:ref:ref': [
          { id: 'shared-1', name: 'hero.png', type: 'image/png', url: 'https://example.test/hero.png' },
          { id: 'only-m1', name: 'style.png', type: 'image/png', url: 'https://example.test/style.png' },
        ],
      },
      bucketKey: (slot) => `image:m1:${slot.key}`,
    });
    const raw = `主体 ${prevRefs.at(0).raw}，风格 ${prevRefs.at(1).raw}。`;

    // Model switch where shared-1 migrates to first_frame and m2 already has 2 images
    const nextRefs = buildSlotReferenceCandidates({
      shownSlots: [firstFrameSlot, imgSlot],
      buckets: {
        'video:m2:image:first_frame:first_frame': [
          { id: 'shared-1', name: 'hero.png', type: 'image/png', url: 'https://example.test/hero.png' },
        ],
        'video:m2:image:ref:ref': [
          { id: 'other-2', name: 'bg.png', type: 'image/png', url: 'https://example.test/bg.png' },
        ],
      },
      bucketKey: (slot) => `video:m2:${slot.key}`,
    });
    assert.equal(
      syncPromptRefsOnSlotChange(raw, prevRefs, nextRefs, { contextChanged: true }),
      `主体 @ref[${nextRefs.at(0).nodeId}:0:hero.png]，风格 @图片2。`,
    );

    // Same-context removal of one duplicate itemId copy must NOT rebind onto a surviving copy in another slot
    const sameContextRefs = buildSlotReferenceCandidates({
      shownSlots: [firstFrameSlot, imgSlot],
      buckets: {
        'image:m1:image:first_frame:first_frame': [
          { id: 'shared-1', name: 'hero.png', type: 'image/png', url: 'https://example.test/hero.png' },
        ],
        'image:m1:image:ref:ref': [
          { id: 'only-m1', name: 'style.png', type: 'image/png', url: 'https://example.test/style.png' },
        ],
      },
      bucketKey: (slot) => `image:m1:${slot.key}`,
    });
    assert.equal(
      syncPromptRefsOnSlotChange(raw, prevRefs, sameContextRefs, { contextChanged: false }),
      `主体 ，风格 @ref[${sameContextRefs.at(1).nodeId}:1:style.png]。`,
    );
  });

  it('compiles unmatched @ref[...] to label without fabricating numbered attachment tags on submit', () => {
    const raw = '参考 @ref[video_m1_last_frame_end-1:0:end.png] 进行运镜';
    assert.equal(compileSlotPromptForSubmit(raw, []), '参考 end.png 进行运镜');
    assert.equal(compileSlotPromptForSubmit('参考 @ref[a:0:end.png] 保留 @Image9', []), '参考 end.png 保留 @Image9');
  });

  it('integrates SlotPromptEditor with real MediaViewerComposer for paste bubbling, prefill focus, annotations, and isVideoTextOnly submit', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'viewer-prompt-composer-dom-'));
    const outfile = join(tempDir, 'composer.cjs');
    const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><div id="root"></div></body></html>', { url: 'https://synthetic.example.test' });
    const prevGlobals = new Map();
    const globalKeys = ['window', 'document', 'navigator', 'HTMLElement', 'Event', 'ClipboardEvent', 'File', 'IS_REACT_ACT_ENVIRONMENT', 'fetch', 'URL'];
    for (const key of globalKeys) {
      prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
    const storeKey = Symbol.for('omnimux.mediaViewer.store');
    const prevStore = Object.getOwnPropertyDescriptor(globalThis, storeKey);
    let root = null;
    try {
      await esbuild.build({
        entryPoints: [join(here, 'MediaViewerComposer.jsx')],
        bundle: true,
        format: 'cjs',
        platform: 'node',
        outfile,
        plugins: [{
          name: 'composer-dom-externals',
          setup(builder) {
            builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, (args) => ({ path: require.resolve(args.path), external: true }));
            builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'desktop-primitives', namespace: 'desktop-fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'desktop-fixture' }, () => ({
              contents: 'export const Modal = () => null; export const Tooltip = ({ children }) => children; export const Menu = () => null;',
              loader: 'js',
            }));
          },
        }],
      });
      const { MediaViewerComposer } = require(outfile);
      const { createMediaViewerStore } = require('@omnimux/client-shared/media-viewer-store');

      Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: dom.window });
      Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: dom.window.document });
      Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: dom.window.navigator });
      Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, writable: true, value: dom.window.HTMLElement });
      Object.defineProperty(globalThis, 'Event', { configurable: true, writable: true, value: dom.window.Event });
      Object.defineProperty(globalThis, 'File', { configurable: true, writable: true, value: dom.window.File });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
      dom.window.URL.createObjectURL = () => 'blob:synthetic-pasted-img';
      dom.window.URL.revokeObjectURL = () => {};
      Object.defineProperty(globalThis, 'URL', { configurable: true, writable: true, value: dom.window.URL });
      const store = createMediaViewerStore();
      Object.defineProperty(globalThis, storeKey, { configurable: true, writable: true, value: store });
      const mockCatalog = {
        defaults: { image: 'img-m', video: 'vid-m' },
        image: [{
          id: 'img-m',
          label: 'ImgM',
          family: 'qa',
          parameters: {},
          channelGroups: [{ id: 'g', label: '默认', default: true }],
          operations: [{
            id: 'multi_reference',
            output: { type: 'image' },
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 },
              { slot: 'reference', type: 'image', role: 'reference', min: 0, max: 4, allowedMimes: ['image/png'] },
            ],
          }],
        }],
        video: [{
          id: 'vid-m',
          label: 'VidM',
          family: 'qa',
          parameters: {},
          channelGroups: [{ id: 'g', label: '默认', default: true }],
          operations: [
            {
              id: 'text_to_video',
              output: { type: 'video' },
              inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }],
            },
            {
              id: 'first_last_frame',
              output: { type: 'video' },
              inputs: [
                { slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 },
                { slot: 'first_frame', type: 'image', role: 'first_frame', min: 0, max: 1, allowedMimes: ['image/png'] },
                { slot: 'last_frame', type: 'image', role: 'last_frame', min: 0, max: 1, allowedMimes: ['image/png'] },
              ],
            },
          ],
        }],
      };
      globalThis.fetch = async (url) => {
        if (String(url).includes('/omnimux/model-catalog')) {
          return new Response(JSON.stringify(mockCatalog), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('{}', { status: 404 });
      };

      const submissions = [];
      const container = dom.window.document.getElementById('root');
      root = createRoot(container);

      await act(async () => {
        root.render(React.createElement(MediaViewerComposer, {
          initialMode: 'image',
          externalPrefill: { token: 'pf-1', kind: 'image', prompt: '参考 @Image1 调整光影' },
          onDirectSubmit: (payload) => submissions.push(payload),
        }));
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      const editor = container.querySelector('.omx-mv-prompt-textarea');
      assert.ok(editor);
      assert.equal(editor.textContent, '参考 @Image1 调整光影');
      assert.equal(dom.window.document.activeElement === editor, true);

      // Media file paste must bubble through SlotPromptEditor into MediaViewerComposer slot
      const imgFile = new dom.window.File(['png'], 'paste-hero.png', { type: 'image/png' });
      const pasteEvent = new dom.window.Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(pasteEvent, 'clipboardData', {
        value: { files: [imgFile], getData: () => '' },
      });
      await act(async () => {
        editor.dispatchEvent(pasteEvent);
        await new Promise((r) => setTimeout(r, 30));
      });
      assert.equal(container.querySelectorAll('.omx-slot-card').length, 1);
      assert.equal(editor.querySelectorAll('.omx-prompt-token').length, 1);

      // Saved annotations prefix coexists with @ref pill and structured [区域重绘 ...] payload
      await act(async () => {
        store.addMedia({ id: 'base-img-1', title: 'base.png', type: 'image', url: 'https://example.test/base.png' });
        const draftAnn = store.addDraftAnnotation('base-img-1', { xPercent: 25, yPercent: 50 });
        store.commitAnnotation('base-img-1', draftAnn.id, '提亮');
        await new Promise((r) => setTimeout(r, 30));
      });
      assert.match(editor.textContent, /标记 1：提亮/);

      // Submit keeps compiled @ref alongside [区域重绘 ...] annotations
      await act(async () => {
        container.querySelector('.omx-send-cta-btn')?.click();
        await new Promise((r) => setTimeout(r, 20));
      });
      assert.equal(submissions.length, 1);
      assert.match(submissions.at(0).prompt, /标记 1：提亮/);
      assert.match(submissions.at(0).prompt, /图片 1/);
      assert.match(submissions.at(0).prompt, /\[区域重绘 标记1:/);

      // Switch to video text-only fallback: unmatched @ref[...] compiles to label, never bogus 图片 1
      const videoTab = Array.from(container.querySelectorAll('[role="tab"]')).find((el) => el.textContent?.trim() === '视频');
      assert.ok(videoTab);
      await act(async () => {
        videoTab.click();
        await new Promise((r) => setTimeout(r, 30));
      });
      const vEditor = container.querySelector('.omx-mv-prompt-textarea');
      await act(async () => {
        vEditor.textContent = '镜头拉远到 @ref[video_vid-m_last_frame_end1:0:end.png] 结束';
        vEditor.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
      });
      await act(async () => {
        container.querySelector('.omx-send-cta-btn')?.click();
        await new Promise((r) => setTimeout(r, 20));
      });
      assert.equal(submissions.length, 2);
      assert.equal(submissions.at(1).prompt.includes('@ref['), false);
      assert.equal(submissions.at(1).prompt.includes('图片 1'), false);
      assert.match(submissions.at(1).prompt, /end\.png/);
    } finally {
      if (root) await act(async () => { root.unmount(); });
      for (const [key, desc] of prevGlobals) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      }
      if (prevStore) Object.defineProperty(globalThis, storeKey, prevStore);
      else delete globalThis[storeKey];
      dom.window.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
