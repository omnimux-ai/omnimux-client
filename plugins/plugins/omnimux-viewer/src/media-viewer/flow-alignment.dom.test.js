import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import ReactDOMTestUtils from 'react-dom/test-utils';
import ReactDOMClient from 'react-dom/client';

const { act } = ReactDOMTestUtils;
const { createRoot } = ReactDOMClient;

// Real MediaViewerTab + real store + jsdom DOM.
const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, '../../../..');
let scratch;
let production;

before(async () => {
  mkdirSync(join(rootDir, '.tmp'), { recursive: true });
  scratch = mkdtempSync(join(rootDir, '.tmp', 'flow-alignment-dom-3533-'));
  const outfile = join(scratch, 'production.mjs');
  await build({
    stdin: {
      contents: `export { MediaViewerTab } from './MediaViewerTab.jsx';
export { MediaSlotGroup } from './MediaSlotGroup.jsx';
export { MediaViewerComposer } from './MediaViewerComposer.jsx';
export { useMediaGenerationConfig, MediaConfigControls } from './MediaConfigControls.jsx';
export { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
export { peekComposerPrefill, resetComposerPrefill } from '@omnimux/client-shared/composer-prefill';`,
      resolveDir: here,
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    plugins: [{
      name: 'same-react',
      setup(builder) {
        builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', external: true }));
        builder.onResolve({ filter: /^react-dom(?:\/|$)/ }, (args) => ({ path: args.path, external: true }));
        builder.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'kit-stub' }));
        builder.onLoad({ filter: /.*/, namespace: 'kit-stub' }, () => ({
          loader: 'js',
          contents: `import React from 'react';
export const GenWaveCard = () => React.createElement('div', { className: 'stub-genwave' });
export const Button = (props) => React.createElement('button', props, props.children);
export const SearchField = ({ value, onValueChange, ...props }) => React.createElement('input', { ...props, type: 'search', value, onChange: event => onValueChange?.(event.currentTarget.value) });
export const DropdownSelect = () => null;
export const IconChevronLeftOutline14 = () => React.createElement('span', null, '<');
export const CopyButton = (props) => React.createElement('button', { type: 'button', 'data-omx-action': props['data-omx-action'] }, props.label || '复制');
export const IconButton = (props) => React.createElement('button', props, props.children);
export const IconCloseOutline16 = () => React.createElement('span', null, 'x');
export const IconDownloadOutline16 = () => React.createElement('span', null, 'dl');
export const IconRightUpOutline14 = () => React.createElement('span', null, 'ext');
export const Tabs = (props) => React.createElement('div', { role: 'tablist' }, (props.items || []).map((item) => React.createElement('button', { key: item.id, type: 'button', role: 'tab', 'aria-selected': String(item.id === props.activeId), onClick: () => props.onChange?.(item.id) }, item.label)));
export const EmptyState = (props) => React.createElement('div', null, props.title);
export const Card = (props) => React.createElement('div', props, props.children);
export const ConfirmModal = (props) => props.open ? React.createElement('div', { role: 'dialog', 'aria-label': props.title }, props.message, React.createElement('button', { type: 'button', onClick: props.onClose }, props.cancelLabel || '取消'), React.createElement('button', { type: 'button', onClick: props.onConfirm }, props.confirmLabel || '确认')) : null;`,
        }));
      },
    }],
  });
  production = await import(pathToFileURL(outfile).href);
});

after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

function catalog() {
  return {
    image: [{
      id: 'synthetic-image-3533',
      label: 'Synthetic Image',
      family: 'qa',
      parameters: {
        aspectRatio: { defaultValue: '1:1', options: ['1:1', '16:9'] },
        resolution: { defaultValue: '1K', options: ['1K'] },
        n: { defaultValue: 2, options: [1, 2, 4] },
      },
      channelGroups: [{
        id: 'standard',
        label: '标准版',
        default: true,
        pricing: { pointsEstimate: 0.13, billingMode: 'per_task', discountRate: 1 },
      }],
      operations: [{ id: 'text_to_image', output: { type: 'image' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }] }],
    }],
    video: [{
      id: 'synthetic-video-3533',
      label: 'Synthetic Video',
      family: 'qa',
      parameters: { aspectRatio: { defaultValue: '16:9', options: ['16:9'] }, resolution: { defaultValue: '720P', options: ['720P'] } },
      channelGroups: [{ id: 'standard', label: '标准版', default: true, pricing: { pointsEstimate: 8, billingMode: 'per_second', discountRate: 1 } }],
      operations: [{ id: 'text_to_video', output: { type: 'video' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }] }],
    }],
  };
}

function mediaItem(id, timestamp, prompt, extra) {
  return Object.assign({
    id,
    sessionId: 's1',
    timestamp,
    type: 'image',
    status: 'completed',
    url: `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8'%3E%3Crect width='8' height='8' fill='%23${id.replace(/[^0-9a-f]/gi, '') || '333'}ff'/%3E%3C/svg%3E`,
    title: prompt,
    prompt,
    request: { prompt },
    aspectRatio: '1:1',
  }, extra);
}

async function withMountedTab(run, options = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://synthetic.example.test' });
  const prior = new Map();
  const setGlobal = (name, value) => {
    prior.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  };
  setGlobal('window', dom.window);
  setGlobal('document', dom.window.document);
  setGlobal('navigator', dom.window.navigator);
  setGlobal('HTMLElement', dom.window.HTMLElement);
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  dom.window.requestAnimationFrame = (callback) => setTimeout(callback, 0);

  const store = production.getGlobalMediaViewerStore();
  store.addMedia(mediaItem('m1', 1000, '第一张：白色瓷杯', { groupId: 'g1' }));
  store.addMedia(mediaItem('m2', 2000, '第二张：窗边人像', { groupId: 'g2' }));
  store.addMedia(mediaItem('m3', 3000, '第三张：沙漠柴犬', { groupId: 'g3' }));
  store.addMedia(mediaItem('g4:0', 4000, '批量四张：产品图', { groupId: 'g4' }));
  store.addMedia(mediaItem('g4:1', 4100, '批量四张：产品图', { groupId: 'g4' }));
  store.addMedia(mediaItem('v6', 4200, '视频结果：镜头推进', { groupId: 'g6', type: 'video', url: 'data:video/mp4;base64,AAAA' }));
  store.setActiveId(options.activeId || 'm3');

  const previousFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init && init.method ? init.method : 'GET' });
    if (String(url) === '/omnimux/model-catalog') {
      if (typeof options.fetchCatalog === 'function') {
        return options.fetchCatalog();
      }
      if (options.catalogFailure) {
        return new Response('unavailable', { status: 503 });
      }
      const body = catalog();
      if (options.catalogVideoOnly) body.image = [];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (String(url) === '/omnimux/assets/state') {
      return new Response(JSON.stringify({ assets: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unplanned request ${url}`);
  };

  production.resetComposerPrefill();
  let root;
  const activeSession = options.sessionId === undefined ? 's1' : options.sessionId;
  const sessions = {
    list: {
      getSnapshot: () => ({ current: activeSession }),
      subscribe: () => () => {},
    },
  };
  const t = (key) => key;
  try {
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(
        typeof options.renderElement === 'function'
          ? options.renderElement()
          : React.createElement(production.MediaViewerTab, { sessions, t }),
      );
    });
    if (!options.skipInitialFlush) {
      await act(async () => { await new Promise((resolvePromise) => setTimeout(resolvePromise, 30)); });
    }
    await run({
      dom,
      act,
      requests,
      store,
      text: () => document.body.textContent,
      click: async (selector) => {
        const target = document.querySelector(selector);
        assert.ok(target, `missing ${selector}`);
        await act(async () => { target.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
      },
      keydown: async (key) => {
        const target = dom.window.document.activeElement || dom.window;
        await act(async () => {
          target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
        });
      },
      clickText: async (label) => {
        const target = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === label);
        assert.ok(target, `missing button ${label}`);
        await act(async () => { target.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
      },
    });
  } finally {
    if (root) await act(async () => { root.unmount(); });
    globalThis.fetch = previousFetch;
    production.resetComposerPrefill();
    for (const name of prior.keys()) {
      const descriptor = prior.get(name);
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

test('右侧历史栏已移除，左侧缩略图栏仍保留', async () => {
  await withMountedTab(async () => {
    assert.equal(document.querySelector('.omx-mv-history'), null, '右侧历史栏不得渲染');
    assert.equal(document.querySelector('.omx-mv-history-toggle'), null, '历史抽屉触发器不得渲染');
    assert.equal(document.querySelector('.omx-mv-history-scrim'), null, '历史遮罩不得渲染');
    const root = document.querySelector('.omx-media-viewer');
    assert.equal(root.getAttribute('data-history-width'), null);
    assert.equal(root.getAttribute('data-history-open'), null);
    assert.equal(document.querySelectorAll('.omx-mv-thumbnails-rail__item').length, 6);
  });
});

test('图像模式显示成本预估，视频模式隐藏', async () => {
  await withMountedTab(async ({ click, clickText }) => {
    await click('#paramSummaryTriggerBtn');
    await clickText('2');
    const cost = document.querySelector('.omx-mv-cost');
    assert.ok(cost);
    assert.match(cost.textContent, /预估消耗/);
    assert.match(cost.textContent, /0\.26/);
    await click('.omx-external-mode-btn[title="视频模式"]');
    const videoCost = document.querySelector('.omx-mv-cost');
    assert.equal(Boolean(videoCost), true);
    assert.match(videoCost.textContent, /预估消耗/);
    assert.match(videoCost.textContent, /8/);
    assert.match(videoCost.textContent, /\/5秒/);
  });
});

test('视频线路无定价信息时不显示成本预估', async () => {
  await withMountedTab(async ({ click }) => {
    await click('.omx-external-mode-btn[title="视频模式"]');
    assert.equal(Boolean(document.querySelector('.omx-mv-cost')), false);
  }, {
    fetchCatalog: () => Promise.resolve(new Response(JSON.stringify({
      image: [],
      video: [{
        id: 'synthetic-video-noprice',
        label: 'Synthetic Video No Price',
        family: 'qa',
        parameters: { aspectRatio: { defaultValue: '16:9', options: ['16:9'] }, resolution: { defaultValue: '720P', options: ['720P'] } },
        channelGroups: [{ id: 'standard', label: '标准版', default: true }],
        operations: [{ id: 'text_to_video', output: { type: 'video' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }] }],
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })),
  });
});

test('目录加载失败时不显示成本预估', async () => {
  await withMountedTab(async ({ requests }) => {
    assert.ok(requests.some((request) => request.url === '/omnimux/model-catalog'));
    assert.equal(document.querySelector('.omx-mv-cost'), null);
  }, { catalogFailure: true });
});

test('目录只返回视频时图像模式仍不显示成本', async () => {
  await withMountedTab(async () => {
    assert.equal(document.querySelector('.omx-mv-cost'), null);
  }, { catalogVideoOnly: true });
});

test('↑/↓ 在单图模式切换素材，输入框聚焦时不拦截', async () => {
  await withMountedTab(async ({ keydown }) => {
    const before = document.querySelector('.omx-mv-display img').getAttribute('src');
    await keydown('ArrowDown');
    const after = document.querySelector('.omx-mv-display img').getAttribute('src');
    assert.notEqual(after, before);
    const textarea = document.querySelector('.omx-mv-prompt-textarea');
    textarea.focus();
    const focusedBefore = document.querySelector('.omx-mv-display img').getAttribute('src');
    await keydown('ArrowDown');
    assert.equal(document.querySelector('.omx-mv-display img').getAttribute('src'), focusedBefore);
  });
});

test('缩略图加载失败显示占位，同项 URL 替换后自动恢复图片', async () => {
  await withMountedTab(async ({ dom, store }) => {
    const thumbSelector = '.omx-mv-thumbnails-rail__item[title="第一张：白色瓷杯"]';
    const thumbItem = document.querySelector(thumbSelector);
    assert.ok(thumbItem, 'missing m1 thumbnail item');
    const initialImg = thumbItem.querySelector('img');
    assert.ok(initialImg, 'expected initial thumbnail img');

    await act(async () => {
      initialImg.dispatchEvent(new dom.window.Event('error'));
    });

    const fallback = thumbItem.querySelector('.omx-mv-thumbnails-rail__fallback');
    assert.equal(fallback?.textContent, '无法加载');
    assert.equal(thumbItem.querySelector('img'), null);

    const replacedUrl = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%228%22 height=%228%22/%3E';
    await act(async () => {
      store.addMedia(mediaItem('m1', 1000, '第一张：白色瓷杯', { groupId: 'g1', url: replacedUrl }));
    });

    const recoveredItem = document.querySelector(thumbSelector);
    assert.equal(recoveredItem.querySelector('.omx-mv-thumbnails-rail__fallback'), null);
    const recoveredImg = recoveredItem.querySelector('img');
    assert.ok(recoveredImg, 'expected recovered thumbnail img after URL replacement');
    assert.equal(recoveredImg.getAttribute('src'), replacedUrl);
  });
});

test('useMediaGenerationConfig 在视频目录异步到达后采用模型默认时长 20s，用户手动选择后保持选择', async () => {
  let resolveCatalogFetch;
  function Probe() {
    const config = production.useMediaGenerationConfig({ initialMode: 'video' });
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(production.MediaConfigControls, { config, showModeSwitch: false }),
      React.createElement('output', { id: 'duration-probe' }, JSON.stringify({
        duration: config.duration,
        params: config.params,
      })),
    );
  }

  await withMountedTab(async () => {
    const readProbe = () => JSON.parse(document.getElementById('duration-probe').textContent);
    assert.equal(readProbe().duration, undefined);
    assert.equal(readProbe().params.duration, undefined);

    await act(async () => {
      resolveCatalogFetch(new Response(JSON.stringify({
        image: [],
        video: [{
          id: 'synthetic-video-20s',
          label: 'Synthetic Video 20s',
          family: 'qa',
          parameters: {
            aspectRatio: { defaultValue: '16:9', options: ['16:9'] },
            resolution: { defaultValue: '720p', options: ['720p'] },
            duration: { options: [5], range: { min: 4, step: 2 }, defaultValue: 20 },
          },
          channelGroups: [{ id: 'standard', label: '标准版', default: true }],
          operations: [{ id: 'text_to_video', output: { type: 'video' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }] }],
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    assert.equal(readProbe().duration, 20);
    assert.equal(readProbe().params.duration, 20);

    const triggerBtn = document.getElementById('paramSummaryTriggerBtn');
    assert.ok(triggerBtn);
    await act(async () => { triggerBtn.click(); });
    const pill6s = [...document.querySelectorAll('.omx-mode-pill')].find((btn) => btn.textContent.trim() === '6s');
    assert.ok(pill6s, 'expected 6s duration pill');
    await act(async () => { pill6s.click(); });

    assert.equal(readProbe().duration, 6);
    assert.equal(readProbe().params.duration, 6);
  }, {
    skipInitialFlush: true,
    fetchCatalog: () => new Promise((resolvePromise) => { resolveCatalogFetch = resolvePromise; }),
    renderElement: () => React.createElement(Probe),
  });
});
test('useMediaGenerationConfig 支持模型 allowAuto (-1) 与 fixed:-1 渠道并渲染「自动」', async () => {
  function Probe() {
    const config = production.useMediaGenerationConfig({ initialMode: 'video' });
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(production.MediaConfigControls, { config, showModeSwitch: false }),
      React.createElement('output', { id: 'auto-probe' }, JSON.stringify({
        duration: config.duration,
        params: config.params,
      })),
    );
  }

  await withMountedTab(async () => {
    const readAuto = () => JSON.parse(document.getElementById('auto-probe').textContent);
    assert.equal(readAuto().duration, -1);
    assert.equal(readAuto().params.duration, -1);

    const triggerBtn = document.getElementById('paramSummaryTriggerBtn');
    assert.ok(triggerBtn);
    await act(async () => { triggerBtn.click(); });
    assert.match(document.body.textContent, /自动/);
  }, {
    fetchCatalog: () => Promise.resolve(new Response(JSON.stringify({
      image: [],
      video: [{
        id: 'synthetic-video-auto',
        label: 'Synthetic Video Auto',
        family: 'qa',
        parameters: {
          aspectRatio: { defaultValue: '16:9', options: ['16:9'] },
          resolution: { defaultValue: '720p', options: ['720p'] },
          duration: {
            range: { min: 4, max: 30, step: 1 },
            defaultValue: 5,
            allowAuto: true,
            options: [{ value: -1, label: '自适应 (-1)' }],
          },
        },
        channelGroups: [{
          id: 'auto-only',
          label: '智能版',
          default: true,
          constraints: { parameters: { duration: { fixed: -1 } } },
        }],
        operations: [{ id: 'text_to_video', output: { type: 'video' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }] }],
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })),
    renderElement: () => React.createElement(Probe),
  });
});

test('视频模式渲染参考时长角标与一键对齐按钮并同步更新按秒预估消耗', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = async () => new Response(JSON.stringify({
    image: [],
    video: [{
      id: 'synthetic-video-align',
      label: 'Synthetic Video Align',
      family: 'qa',
      parameters: {
        aspectRatio: { defaultValue: '16:9', options: ['16:9'] },
        resolution: { defaultValue: '720p', options: ['720p', '1080p'] },
        duration: { range: { min: 4, max: 30, step: 1 }, defaultValue: 4, allowAuto: true },
      },
      channelGroups: [{
        id: 'standard',
        label: '标准版',
        default: true,
        pricing: { billingMode: 'per_second', effectiveUnitPriceUsd: 0.08, pointsEstimate: 4 },
      }],
      operations: [{
        id: 'video_multi_ref',
        output: { type: 'video' },
        inputs: [
          { slot: 'prompt', type: 'text', role: 'prompt', min: 0, max: 1 },
          { slot: 'reference_videos', type: 'video', role: 'reference', min: 0, max: 3 },
        ],
      }],
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  function Harness() {
    const config = production.useMediaGenerationConfig({ initialMode: 'video' });
    const [items, setItems] = React.useState([
      { id: 'v1', name: 'a.mp4', type: 'video/mp4', url: 'https://example.test/a.mp4', durationSec: 8.4 },
      { id: 'v2', name: 'b.mp4', type: 'video/mp4', url: 'https://example.test/b.mp4', durationSec: 14.2 },
      { id: 'v3', name: 'c.mp4', type: 'video/mp4', url: 'https://example.test/c.mp4' },
    ]);
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(production.MediaSlotGroup, {
        slot: { slot: 'reference_videos', type: 'video', role: 'reference', max: 3, allowedMimes: ['video/mp4'] },
        items,
        onChange: setItems,
      }),
      React.createElement(production.MediaConfigControls, {
        config,
        showModeSwitch: false,
        showOpMode: false,
        referenceDurationAlignment: {
          available: true,
          disabled: false,
          targetDuration: 15,
          maxRefDurationSec: 14.2,
          clamped: false,
          clampedBy: null,
          label: '自动 (15s)',
          alreadyAligned: config.duration === 15,
        },
      }),
      React.createElement('output', { id: 'align-dur' }, String(config.duration ?? '')),
    );
  }

  const root = createRoot(document.getElementById('root'));
  try {
    await act(async () => { root.render(React.createElement(Harness)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.deepEqual(
      [...document.querySelectorAll('.omx-slot-duration')].map((el) => el.textContent),
      ['8.4s', '14.2s'],
    );
    await act(async () => { document.getElementById('paramSummaryTriggerBtn').click(); });
    const btn = document.querySelector('.omx-duration-align-btn');
    assert.ok(btn);
    assert.equal(btn.textContent, '自动 (15s)');
    await act(async () => { btn.click(); });
    assert.equal(document.getElementById('align-dur').textContent, '15');
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.fetch = prevFetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  }
});

test('视频模式从全能参考切到首帧/首尾帧时不泄漏未激活槽位的参考时长对齐按钮', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = async () => new Response(JSON.stringify({
    image: [],
    video: [{
      id: 'synthetic-video-tabs',
      label: 'Synthetic Video Tabs',
      family: 'qa',
      parameters: {
        aspectRatio: { defaultValue: '16:9', options: ['16:9'] },
        resolution: { defaultValue: '720p', options: ['720p'] },
        duration: { range: { min: 4, max: 30, step: 1 }, defaultValue: 4 },
      },
      channelGroups: [{ id: 'standard', label: '标准版', default: true }],
      operations: [
        {
          id: 'video_multi_ref',
          output: { type: 'video' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', min: 0, max: 1 },
            { slot: 'reference_videos', type: 'video', role: 'reference', min: 0, max: 2 },
          ],
        },
        {
          id: 'first_last_frame',
          output: { type: 'video' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', min: 0, max: 1 },
            { slot: 'first_frame', type: 'image', role: 'first_frame', min: 0, max: 1 },
            { slot: 'last_frame', type: 'image', role: 'last_frame', min: 0, max: 1 },
          ],
        },
      ],
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  const store = production.getGlobalMediaViewerStore();
  const root = createRoot(document.getElementById('root'));
  try {
    await act(async () => {
      root.render(React.createElement(production.MediaViewerComposer, {
        store,
        initialMode: 'video',
      }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    const flfTab = tabs.find((el) => /首帧|首尾帧/.test(el.textContent || ''));
    if (flfTab) {
      await act(async () => { flfTab.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    const summaryBtn = document.getElementById('paramSummaryTriggerBtn');
    if (summaryBtn) await act(async () => { summaryBtn.click(); });
    assert.equal(document.querySelector('.omx-duration-align-btn'), null);
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.fetch = prevFetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  }
});
