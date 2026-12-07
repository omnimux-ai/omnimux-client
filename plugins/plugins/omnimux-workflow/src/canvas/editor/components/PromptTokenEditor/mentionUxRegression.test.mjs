import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import postcss from 'postcss';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  buildMentionReactivationPatch,
  canvasReferenceCandidates,
  currentReferenceCandidates,
  mentionReasonKey,
  referenceMutation,
  referenceToken,
  resolveMentionPreserveOperationId,
  sanitizePromptRefLabel,
} from './referenceCandidates.ts';
import zh from '../../../i18n/dict.zh.ts';
import en from '../../../i18n/dict.en.ts';
import { parseMarkdownToTokenSegments, serializeSegmentsToMarkdown } from './promptTokenCompiler.ts';
import { resolveGenerationPrompt } from '../../../../shared/graph/generationPrompt.ts';
import { planCanvasInputMutation } from '../../../../shared/graph/canvasInputMutationGateway.ts';
import { planPickerSelectionMutation } from '../../utils/resourcePickerPolicy.ts';
import { projectCanvasCatalog } from '../../../../shared/generationPolicy.ts';
import { readBundledSnapshot } from '../../../../../../omnimux/src/catalog/cloud/bundled.js';
import { buildModelCatalog } from '../../../../../../omnimux/src/catalog/list.js';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(new URL('../../../../../../omnimux/package.json', import.meta.url))('jsdom');
const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', { url: 'https://example.test' });
for (const name of ['window', 'document', 'Node', 'HTMLElement', 'Element', 'MouseEvent', 'KeyboardEvent', 'Event']) {
  globalThis[name] = dom.window[name];
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
dom.window.Range.prototype.getBoundingClientRect = () => ({ left: 260, top: 410, bottom: 432, right: 280, width: 20, height: 22 });
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const bundle = await build({
  entryPoints: [new URL('./PromptTokenEditor.tsx', import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/client'],
  nodePaths: (process.env.NODE_PATH ?? '').split(':').filter(Boolean),
});
const mod = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(require, mod, mod.exports);
const Editor = mod.exports.default;

const candidate = (id, type = 'image', extra = {}) => ({
  ...referenceToken(id, extra.label ?? `${id}${type === 'image' ? '.png' : ''}`, type, extra.mediaUrl, extra.slotIndex),
  availability: 'ready',
  connected: false,
  ...extra,
});

let root;
async function mount(props = {}) {
  if (root) await act(() => root.unmount());
  root = createRoot(document.querySelector('main'));
  const changes = [];
  const commits = [];
  await act(() =>
    root.render(
      React.createElement(Editor, {
        value: '',
        onChange: (val) => changes.push(val),
        onCommitReference: (token, prompt) => {
          commits.push({ token, prompt });
          return true;
        },
        ...props,
      }),
    ),
  );
  return { editor: document.querySelector('[role="textbox"]'), changes, commits };
}

function setCaretInText(textNode, offset) {
  const range = document.createRange();
  range.setStart(textNode, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

async function typeInto(editor, text) {
  editor.focus();
  editor.textContent = text;
  setCaretInText(editor.firstChild, text.length);
  await act(() => editor.dispatchEvent(new window.Event('input', { bubbles: true })));
}

async function pressKey(editor, key, extra = {}) {
  const ev = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
  await act(() => editor.dispatchEvent(ev));
  return ev;
}

after(async () => {
  if (root) await act(() => root.unmount());
  dom.window.close();
});

describe('Issue #705 regressions: caret stability, references, input hygiene, and UI craft', () => {
  test('caret and mentionRange survive stale controlled value prop and un-memoized array defaults', async () => {
    const commits = [];
    // Simulate parent ConfigPanel where controlled `value` lags behind one render while new candidate arrays arrive
    const { editor } = await mount({
      value: '',
      currentReferences: [candidate('img-1', 'image', { connected: true, slotIndex: 0 })],
      canvasReferences: [candidate('img-2', 'image')],
      onChange: () => {},
      onCommitReference: (token, prompt) => {
        commits.push({ token, prompt });
        return true;
      },
    });

    await typeInto(editor, '结合@');
    const selBefore = window.getSelection();
    assert.equal(selBefore.getRangeAt(0).startOffset, 3, 'caret must NOT reset to 0 when mention popover opens');

    // Re-render with stale value="" and fresh array identities (simulating parent render before setNodes resolves)
    await act(() =>
      root.render(
        React.createElement(Editor, {
          value: '',
          currentReferences: [candidate('img-1', 'image', { connected: true, slotIndex: 0 })],
          canvasReferences: [candidate('img-2', 'image')],
          onChange: () => {},
          onCommitReference: (token, prompt) => {
            commits.push({ token, prompt });
            return true;
          },
        }),
      ),
    );
    assert.equal(window.getSelection().getRangeAt(0).startOffset, 3, 'stale controlled prop must not wipe DOM caret');

    await pressKey(editor, 'Enter');
    assert.equal(commits.length, 1);
    assert.equal(commits[0].prompt, '结合@ref[img-1:0:img-1.png] ', 'must replace @ in-place rather than prepending at index 0');
  });

  test('text references always receive slotIndex=-1 and never leak @ref syntax into resolveGenerationPrompt', () => {
    const upstreams = [
      { nodeId: 'txt-1', edgeId: 'e-txt', label: '镜头文案', materialType: 'text', availability: 'ready', hasMedia: true, textContent: '雨后的霓虹街角' },
      { nodeId: 'img-1', edgeId: 'e-img', label: '主角.png', materialType: 'image', availability: 'ready', hasMedia: true, url: 'https://example.test/hero.png' },
      { nodeId: 'aud-1', edgeId: 'e-aud', label: 'bgm.wav', materialType: 'audio', availability: 'ready', hasMedia: true, url: 'https://example.test/bgm.wav' },
    ];
    const bindings = {
      prompt: [{ edgeId: 'e-txt', sourceNodeId: 'txt-1', role: 'prompt', pinned: true, use: 'active' }],
      image: [{ edgeId: 'e-img', sourceNodeId: 'img-1', role: 'reference', pinned: true }],
      audio: [{ edgeId: 'e-aud', sourceNodeId: 'aud-1', role: 'reference', pinned: true }],
    };
    const refs = currentReferenceCandidates(upstreams, bindings);
    const txtRef = refs.find((r) => r.nodeId === 'txt-1');
    const imgRef = refs.find((r) => r.nodeId === 'img-1');
    const audRef = refs.find((r) => r.nodeId === 'aud-1');

    assert.equal(txtRef.slotIndex, -1);
    assert.equal(txtRef.raw, '@ref[txt-1:-1:镜头文案]');
    assert.equal(txtRef.previewText, '雨后的霓虹街角');
    assert.equal(imgRef.slotIndex, 0);
    assert.equal(audRef.slotIndex, 1, 'audio slot index follows left-to-right global media ordinal across modalities');

    const compiled = resolveGenerationPrompt({ prompt: `请参考 ${txtRef.raw} 生成画面` }, ['雨后的霓虹街角']);
    assert.doesNotMatch(compiled, /@ref\[/, 'text token must be cleanly stripped without leaking raw @ref syntax');
    assert.match(compiled, /雨后的霓虹街角/);
    assert.match(compiled, /请参考\s+生成画面/);
  });

  test('canvasReferenceCandidates discovers video/audio/document nodes when allowedTypes includes them and excludes already connected', () => {
    const nodes = [
      { id: 'target', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'text', nodeKind: 'generate', params: { model: 'gemini-3.8-flash' } } },
      { id: 'img-conn', type: 'material', position: { x: 0, y: 0 }, data: { label: '已连接图', materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.test/a.png' } },
      { id: 'vid-1', type: 'material', position: { x: 0, y: 0 }, data: { label: '参考视频.mp4', materialType: 'video', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.test/v.mp4' } },
      { id: 'aud-1', type: 'material', position: { x: 0, y: 0 }, data: { label: '配音.mp3', materialType: 'audio', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.test/a.mp3' } },
      { id: 'doc-1', type: 'material', position: { x: 0, y: 0 }, data: { label: '结构.json', materialType: 'document', nodeKind: 'import', status: 'ready', documentText: '{"a":1}' } },
    ];
    const discovered = canvasReferenceCandidates('target', nodes, [], {
      allowedTypes: ['image', 'video', 'audio', 'text', 'document'],
      excludeNodeIds: new Set(['img-conn']),
    });
    assert.deepEqual(
      discovered.map((d) => [d.nodeId, d.materialType]),
      [['vid-1', 'video'], ['aud-1', 'audio'], ['doc-1', 'document']],
    );
  });

  test('multimodal token spans render distinct icons/badges and omit #N on text tokens', async () => {
    const refs = [
      candidate('t1', 'text', { label: '分镜[A]:1', slotIndex: -1 }),
      candidate('v1', 'video', { label: '运镜.mp4', slotIndex: 0 }),
      candidate('a1', 'audio', { label: '风声.wav', slotIndex: 0 }),
      candidate('d1', 'document', { label: '参数.json', slotIndex: 0 }),
      candidate('i1', 'image', { label: '主图.png', slotIndex: 1, mediaUrl: 'https://example.test/main.png' }),
    ];
    const md = `${refs.map((r) => r.raw).join(' ')}`;
    const { editor } = await mount({ value: md, currentReferences: refs });
    const tokens = [...editor.querySelectorAll('.wf-prompt-token')];
    assert.equal(tokens.length, 5);

    const expected = new Map([
      ['t1', '分镜[A］:1'],
      ['v1', '视频 1'],
      ['a1', '音频 1'],
      ['d1', '参数.json'],
      ['i1', '图片 2'],
    ]);
    for (const tok of tokens) {
      assert.equal(tok.querySelector('.wf-prompt-token__slot-tag'), null, 'must never render redundant #N badge');
      const id = tok.getAttribute('data-node-id');
      assert.equal(tok.querySelector('.wf-prompt-token__label')?.textContent, expected.get(id));
    }
    assert.equal(tokens[4].title, '图片 2 (主图.png)');
    assert.equal(tokens[4].title.includes('·'), false);

    const iconPaths = tokens.slice(0, 4).map((tok) => tok.querySelector('svg')?.innerHTML ?? '');
    assert.equal(new Set(iconPaths).size, 4, 'text, video, audio, and document tokens must render 4 distinct vector icons');
    assert.equal(tokens[4].querySelector('img')?.getAttribute('src'), 'https://example.test/main.png');

    // Verify visual length counts display labels ("图片 2" / "视频 1" / "音频 1") rather than raw filenames
    const counter = document.querySelector('.wf-prompt-token-meta-count');
    assert.ok(counter.textContent.startsWith(`${'分镜[A］:1 视频 1 音频 1 参数.json 图片 2'.length}/`));

    // Verify bracket-escaped label survives markdown parse/serialize roundtrip
    const escaped = sanitizePromptRefLabel('场景[1]');
    assert.equal(escaped, '场景[1］');
    assert.equal(serializeSegmentsToMarkdown(parseMarkdownToTokenSegments(`@ref[x:-1:${escaped}]`)), `@ref[x:-1:${escaped}]`);
  });

  test('domToMarkdown preserves multiline div/p/br boundaries created by Enter', async () => {
    const { editor, changes } = await mount({ value: '' });
    editor.innerHTML = '第一行<div>第二行</div><div><br></div><div>第四行</div>';
    setCaretInText(editor.lastChild.firstChild, 3);
    await act(() => editor.dispatchEvent(new window.Event('input', { bubbles: true })));
    assert.equal(changes.at(-1), '第一行\n第二行\n\n第四行');
  });

  test('@ trigger boundary matrix: fires after CJK/whitespace/punctuation/fullwidth ＠, never inside emails', async () => {
    const canvas = [candidate('img-1', 'image', { label: '示例图.png' })];
    const cases = [
      ['@', true],
      ['结合@', true],
      ['前文 @示例', true],
      ['（@示例', true],
      ['结合＠示例', true],
      ['@图片 1', true],
      ['参考 @图片 ', true],
      ['@图片 1 站', false],
      ['dev@example.com', false],
      ['dev@image 1', false],
      ['user.name+1@sub.domain.cn', false],
      ['a_b@c', false],
    ];
    const { editor } = await mount({ canvasReferences: canvas });
    for (const [text, expectedOpen] of cases) {
      await typeInto(editor, text);
      const isOpen = Boolean(document.querySelector('.wf-mention-popover'));
      assert.equal(isOpen, expectedOpen, `input "${text}" expected popover open=${expectedOpen}, got ${isOpen}`);
    }
  });

  test('paste handler strips rich HTML formatting to plain text with newlines', async () => {
    const { editor, changes } = await mount({ value: '头' });
    setCaretInText(editor.firstChild, 1);
    const pasteEvent = new window.Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: { getData: (type) => (type === 'text/plain' ? '部\n尾' : '<b style="color:red">部</b><br>尾') },
    });
    await act(() => editor.dispatchEvent(pasteEvent));
    assert.equal(pasteEvent.defaultPrevented, true);
    assert.equal(editor.querySelector('b'), null);
    assert.equal(changes.at(-1), '头部\n尾');
  });

  test('empty canvas shows calm empty state without dead 0-count categories and offers picker CTA', async () => {
    let pickerOpened = 0;
    const { editor } = await mount({
      currentReferences: [],
      canvasReferences: [],
      onOpenResourcePicker: () => { pickerOpened += 1; },
    });
    await typeInto(editor, '@');
    const pop = document.querySelector('.wf-mention-popover');
    assert.ok(pop);
    assert.equal(pop.querySelectorAll('[aria-haspopup="listbox"]').length, 0, 'zero-count categories must not be rendered');
    assert.match(pop.textContent, /画布暂无可引用的素材/);
    const cta = pop.querySelector('.wf-mention-popover__action');
    assert.ok(cta);
    await act(() => cta.click());
    assert.equal(pickerOpened, 1);
    assert.equal(document.querySelector('.wf-mention-popover'), null);
  });

  test('search filter updates live counts, hides 0-match categories, ArrowLeft at root and Enter on no-match do not hijack', async () => {
    const canvas = [
      candidate('img-1', 'image', { label: '海滩夜景.png' }),
      candidate('txt-1', 'text', { label: '镜头文案', previewText: '雨后街灯倒影' }),
    ];
    const { editor } = await mount({ currentReferences: [], canvasReferences: canvas });
    await typeInto(editor, '@镜头');
    const cats = [...document.querySelectorAll('.wf-mention-popover [aria-haspopup="listbox"]')];
    assert.equal(cats.length, 1, 'only matching text category should remain visible');
    assert.match(cats[0].textContent, /文本1/);

    // ArrowLeft at root level must NOT hijack default caret navigation
    const arrowLeft = await pressKey(editor, 'ArrowLeft');
    assert.equal(arrowLeft.defaultPrevented, false);

    // Non-matching query must show empty search state and NOT swallow Enter
    await typeInto(editor, '@不存在的节点');
    assert.match(document.querySelector('.wf-mention-popover').textContent, /没有匹配的节点/);
    const enterOnEmpty = await pressKey(editor, 'Enter');
    assert.equal(enterOnEmpty.defaultPrevented, false);
    assert.equal(document.querySelector('.wf-mention-popover'), null);
  });

  test('disabled editor blocks @ menu opening and disables token delete buttons', async () => {
    const tok = candidate('i1', 'image', { label: '锁定图.png', slotIndex: 0 });
    const { editor, changes } = await mount({ value: tok.raw, disabled: true, currentReferences: [tok] });
    assert.equal(editor.querySelector('.wf-prompt-token__delete'), null, 'prompt token pills omit inline delete buttons');
    const tokenEl = editor.querySelector('.wf-prompt-token');
    const range = document.createRange();
    range.setStartAfter(tokenEl);
    range.collapse(true);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    await pressKey(editor, 'Backspace');
    assert.equal(changes.length, 0);
    assert.equal(editor.querySelectorAll('.wf-prompt-token').length, 1);
    await typeInto(editor, '@');
    assert.equal(document.querySelector('.wf-mention-popover'), null);
  });

  test('token pills and mention popover consume only allowed DSH tokens with no hardcoded dark-only rgba', () => {
    const cssText = readFileSync(new URL('./promptTokenEditor.css', import.meta.url), 'utf8');
    const sheet = postcss.parse(cssText);
    const tokenRule = sheet.nodes.find((r) => r.type === 'rule' && r.selector === '.wf-prompt-token');
    assert.ok(tokenRule);
    assert.doesNotMatch(tokenRule.toString(), /rgba?\(\s*255/, '.wf-prompt-token must not hardcode white rgba() invisible in light mode');
    assert.match(tokenRule.toString(), /var\(--dsw-alias-interactive-bg-hover\)/);
    assert.match(tokenRule.toString(), /var\(--dsw-alias-border-l2\)/);
  });

  test('ConfigPanel wires canvasReferences, onCommitReference, and onOpenResourcePicker to PromptTokenEditor', () => {
    const configPanelSrc = readFileSync(new URL('../MaterialNode/ConfigPanel/index.tsx', import.meta.url), 'utf8');
    assert.match(configPanelSrc, /canvasReferences=\{canvasMentionReferences\}/);
    assert.match(configPanelSrc, /onCommitReference=\{handleCommitReference\}/);
    assert.match(configPanelSrc, /onOpenResourcePicker=\{hasSlots && onOpenResourcePicker \? handleOpenMentionPicker : undefined\}/);
    assert.match(configPanelSrc, /resolveMentionPreserveOperationId/);
    assert.match(configPanelSrc, /buildMentionReactivationPatch/);
  });

  test('mentionReasonKey resolves every structural, capacity, role, and compatibility reason in zh and en', () => {
    const codes = [
      'slot_capacity',
      'capacity_exceeded',
      'operation_incompatible',
      'role_conflict',
      'cycle',
      'mime_unsupported',
      'type_contract',
      'self_connection',
    ];
    for (const code of codes) {
      const key = mentionReasonKey(code);
      assert.ok(key in zh, `missing zh translation for ${code} (${key})`);
      assert.ok(key in en, `missing en translation for ${code} (${key})`);
      assert.notEqual(key, 'edge.reject.invalid', `expected specific localized key for ${code}, got ${key}`);
    }
  });

  test('image generation node upgrades from text_to_image when wiring via @, allowing subsequent slot actions, while video keeps compatible operation and standby edges reactivate', () => {
    const bundled = readBundledSnapshot().snapshot;
    const catalog = projectCanvasCatalog(buildModelCatalog({ snapshot: bundled, env: {} }));

    assert.equal(resolveMentionPreserveOperationId('image', true, 'text_to_image'), undefined);
    assert.equal(resolveMentionPreserveOperationId('video', true, 'video_multi_ref'), 'video_multi_ref');

    const imgSource = {
      id: 'img-beach',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        label: 'beach.png',
        materialType: 'image',
        nodeKind: 'import',
        selectedTool: 'import',
        status: 'ready',
        mediaUrl: 'https://example.test/beach.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
        mediaAssets: [{ type: 'image', url: 'https://example.test/beach.png', mimeType: 'image/png', sizeBytes: 1024 }],
        params: {},
      },
    };
    const imgTarget = {
      id: 'empty-img',
      type: 'material',
      position: { x: 300, y: 0 },
      data: {
        label: 'empty-img',
        materialType: 'image',
        nodeKind: 'generate',
        selectedTool: 'text-to-image',
        status: 'empty',
        prompt: '',
        inputBindingVersion: 1,
        params: { model: 'gpt-image-2.5', operation: 'text_to_image' },
        slotBindings: {},
      },
    };

    const preserveOperationId = resolveMentionPreserveOperationId('image', true, 'text_to_image');
    const mutation = referenceMutation('empty-img', 'img-beach', '@ref[img-beach:0:beach.png]', [], {
      ...(preserveOperationId ? { preserveOperationId } : {}),
    });
    const planned = planCanvasInputMutation({ nodes: [imgSource, imgTarget], edges: [] }, mutation, { catalog });
    assert.equal(planned.status, 'allowed');
    const updatedTarget = planned.nodes.find((n) => n.id === 'empty-img');
    assert.notEqual(updatedTarget.data.params.operation, 'text_to_image', 'image node must upgrade out of text_to_image on @ reference commit');
    assert.equal(updatedTarget.data.slotBindings.reference_image?.length, 1, 'reference_image slot binding must be persisted');
    const edgeId = planned.edges[0].id;
    const setUsePlan = planPickerSelectionMutation(
      { nodes: planned.nodes, edges: planned.edges },
      { targetNodeId: 'empty-img', chosenOperationId: updatedTarget.data.params.operation, setUse: { slot: 'reference_image', edgeId, use: 'inactive' } },
      { catalog },
    );
    assert.equal(setUsePlan.status, 'allowed', 'subsequent slot action must succeed against persisted binding');

    const reactivated = buildMentionReactivationPatch(
      {
        slotStandbyEdgeIds: ['e-parked', 'e-other'],
        slotBindings: { reference_image: [{ edgeId: 'e-parked', sourceNodeId: 'img-beach', role: 'reference_image', use: 'inactive', pinned: true }] },
      },
      'e-parked',
    );
    assert.deepEqual(reactivated?.slotStandbyEdgeIds, ['e-other']);
    assert.equal(reactivated?.slotBindings.reference_image[0].use, 'active');
  });

  test('toggling disabled syncs mounted token delete buttons without remounting and stays guarded while value is unchanged', async () => {
    const changes = [];
    const tok = candidate('i1', 'image', { label: 'hero.png', slotIndex: 0 });
    const stableRefs = [tok];
    if (root) await act(() => root.unmount());
    root = createRoot(document.querySelector('main'));
    const render = async (disabled) => {
      await act(() => {
        root.render(
          React.createElement(Editor, {
            value: tok.raw,
            disabled,
            currentReferences: stableRefs,
            onChange: (next) => changes.push(next),
          }),
        );
      });
      return document.querySelector('[role="textbox"]');
    };
    const placeCaretAfterToken = (ed) => {
      const tokenEl = ed.querySelector('.wf-prompt-token');
      const range = document.createRange();
      range.setStartAfter(tokenEl);
      range.collapse(true);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    };

    let editor = await render(false);
    assert.equal(editor.querySelector('.wf-prompt-token__delete'), null);

    editor = await render(true);
    assert.equal(editor.querySelector('.wf-prompt-token__delete'), null);
    placeCaretAfterToken(editor);
    await pressKey(editor, 'Backspace');
    assert.equal(changes.length, 0);
    assert.equal(editor.querySelectorAll('.wf-prompt-token').length, 1);

    editor = await render(false);
    placeCaretAfterToken(editor);
    await pressKey(editor, 'Backspace');
    assert.deepEqual(changes, ['']);
    assert.equal(editor.querySelectorAll('.wf-prompt-token').length, 0);
  });

  test('search matching only current references does not show misleading noMatches footer', async () => {
    const currAudio = candidate('a1', 'audio', { label: '雨夜背景音.wav', slotIndex: 0 });
    const canvasImg = candidate('i2', 'image', { label: '海滩夜景.png', connected: false });
    const { editor } = await mount({ currentReferences: [currAudio], canvasReferences: [canvasImg] });
    await typeInto(editor, '@雨夜');
    const pop = document.querySelector('.wf-mention-popover');
    assert.ok(pop);
    assert.match(pop.textContent, /音频 1/);
    assert.match(pop.textContent, /雨夜背景音\.wav/);
    assert.doesNotMatch(pop.textContent, /没有匹配的节点/);
  });

  test('long filename chips display numbered media labels, update live on slot reorder, and align visual count', async () => {
    const baseText = '哑光米白石膏台面搭配简洁阶梯几何块，清晨侧逆光穿过百叶投射温暖光影。';
    const longImg = candidate('img-long', 'image', {
      connected: true,
      slotIndex: 2,
      label: '分镜2关键帧｜双人偶教学互动场景特写图.png',
    });
    const prompt = `${baseText}${longImg.raw} ${longImg.raw}`;
    const { editor } = await mount({ value: prompt, currentReferences: [longImg] });
    const labels = () => [...editor.querySelectorAll('.wf-prompt-token__label')].map((el) => el.textContent);
    assert.deepEqual(labels(), ['图片 3', '图片 3']);
    assert.equal(document.querySelector('.wf-prompt-token-meta-count')?.textContent, `${baseText.length + '图片 3'.length * 2 + 1}/7000`);

    // Reorder slotIndex from 2 -> 0 while mounted without touching raw markdown prop
    const reorderedImg = { ...longImg, slotIndex: 0 };
    await act(() =>
      root.render(
        React.createElement(Editor, {
          value: prompt,
          currentReferences: [reorderedImg],
          onChange: () => {},
        }),
      ),
    );
    assert.deepEqual(labels(), ['图片 1', '图片 1']);
    assert.equal(document.querySelector('.wf-prompt-token-meta-count')?.textContent, `${baseText.length + '图片 1'.length * 2 + 1}/7000`);
  });

  test('currentReferenceCandidates scopes numbered ordinals per modality (first_frame + last_frame + video + audio) and MentionPopover matches @图片1', async () => {
    const upstreams = [
      { nodeId: 'ff', edgeId: 'e-ff', label: '首帧人物.png', materialType: 'image', availability: 'ready', hasMedia: true },
      { nodeId: 'lf', edgeId: 'e-lf', label: '尾帧背景.png', materialType: 'image', availability: 'ready', hasMedia: true },
      { nodeId: 'vid', edgeId: 'e-vid', label: '运镜.mp4', materialType: 'video', availability: 'ready', hasMedia: true },
      { nodeId: 'aud', edgeId: 'e-aud', label: '配乐.wav', materialType: 'audio', availability: 'ready', hasMedia: true },
    ];
    const bindings = {
      first_frame: [{ edgeId: 'e-ff', sourceNodeId: 'ff', role: 'first_frame', pinned: true }],
      last_frame: [{ edgeId: 'e-lf', sourceNodeId: 'lf', role: 'last_frame', pinned: true }],
      reference_videos: [{ edgeId: 'e-vid', sourceNodeId: 'vid', role: 'reference', pinned: true }],
      reference_audios: [{ edgeId: 'e-aud', sourceNodeId: 'aud', role: 'reference', pinned: true }],
    };
    const refs = currentReferenceCandidates(upstreams, bindings);
    assert.deepEqual(
      refs.map((r) => [r.nodeId, r.slotIndex]),
      [['ff', 0], ['lf', 1], ['vid', 2], ['aud', 3]],
    );

    const { editor } = await mount({ currentReferences: refs, canvasReferences: [] });
    await typeInto(editor, '@图片2');
    const items = [...document.querySelectorAll('.wf-mention-popover [role="option"]')];
    assert.equal(items.length, 1);
    assert.match(items[0].textContent, /图片 2/);
    assert.match(items[0].textContent, /尾帧背景\.png/);

    await typeInto(editor, '@视频 3');
    const vidItems = [...document.querySelectorAll('.wf-mention-popover [role="option"]')];
    assert.equal(vidItems.length, 1);
    assert.match(vidItems[0].textContent, /视频 3/);
    assert.match(vidItems[0].textContent, /运镜\.mp4/);

    await typeInto(editor, '@音频 4');
    const audItems = [...document.querySelectorAll('.wf-mention-popover [role="option"]')];
    assert.equal(audItems.length, 1);
    assert.match(audItems[0].textContent, /音频 4/);
    assert.match(audItems[0].textContent, /配乐\.wav/);
  });

  test('video tokens with mediaUrl render rounded video thumbs, fallback on error, and support Delete key removal', async () => {
    const vid = candidate('v1', 'video', { label: '运镜.mp4', slotIndex: 1, mediaUrl: 'https://example.test/clip.mp4' });
    const img = candidate('i1', 'image', { label: '首图.png', slotIndex: 0, mediaUrl: 'https://example.test/first.png' });
    const { editor, changes } = await mount({
      value: `${vid.raw} ${img.raw}`,
      currentReferences: [img, vid],
    });
    const tokens = [...editor.querySelectorAll('.wf-prompt-token')];
    assert.equal(tokens.length, 2);
    assert.equal(editor.querySelectorAll('.wf-prompt-token__delete').length, 0);
    const videoThumb = tokens[0].querySelector('video.wf-prompt-token__thumb');
    assert.ok(videoThumb);
    assert.equal(videoThumb.getAttribute('src'), 'https://example.test/clip.mp4');
    assert.equal(tokens[0].querySelector('.wf-prompt-token__label')?.textContent, '视频 2');

    // Simulate video decode/load error -> falls back to SVG icon
    await act(() => videoThumb.dispatchEvent(new window.Event('error')));
    assert.equal(tokens[0].querySelector('video'), null);
    assert.ok(tokens[0].querySelector('svg.wf-prompt-token__icon'));

    // Atomic Delete key when caret sits before second token removes it cleanly
    const range = document.createRange();
    range.setStartBefore(tokens[1]);
    range.collapse(true);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    await pressKey(editor, 'Delete');
    assert.equal(changes.at(-1), `${vid.raw} `);
    assert.equal(editor.querySelectorAll('.wf-prompt-token').length, 1);
  });
});
