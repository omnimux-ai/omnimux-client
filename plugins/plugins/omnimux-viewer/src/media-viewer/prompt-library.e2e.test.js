import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createPromptCatalogDispatcher, registerPromptCatalogRoutes } from '../../../omnimux/src/official/prompt-catalog-http.js';
import { MEDIA_VIEWER_CSS } from './styles.js';

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, '../../../..');
let scratch;
let production;

before(async () => {
  mkdirSync(join(rootDir, '.tmp'), { recursive: true });
  scratch = mkdtempSync(join(rootDir, '.tmp', 'prompt-library-e2e-'));
  const outfile = join(scratch, 'production.mjs');
  await build({
    stdin: {
      contents: `export { MediaViewerTab } from './MediaViewerTab.jsx';
export { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
export { resetPromptCatalogClientCache } from './prompt-catalog-model.js';
export { zh } from '../client/locales.ts';`,
      resolveDir: here,
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    plugins: [{
      name: 'prompt-library-e2e-stubs',
      setup(builder) {
        builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', external: true }));
        builder.onResolve({ filter: /^react-dom(?:\/|$)/ }, (args) => ({ path: args.path, external: true }));
        builder.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'kit-stub' }));
        builder.onLoad({ filter: /.*/, namespace: 'kit-stub' }, () => ({
          loader: 'js',
          contents: `import React from 'react';
export const GenWaveCard = () => React.createElement('div', { className: 'stub-genwave' });
export const Button = ({ variant, size, shape, loading, ...props }) => React.createElement('button', { type: props.type || 'button', ...props }, props.children);
export const IconButton = ({ variant, size, ...props }) => React.createElement('button', { type: 'button', ...props }, props.children);
export const CopyButton = ({ label }) => React.createElement('button', { type: 'button' }, label || '复制');
export const SearchField = ({ value, onValueChange, onClear, debounceMs, ...props }) => React.createElement('input', {
  type: 'search',
  className: props.className,
  'aria-label': props['aria-label'] || props.placeholder || 'search',
  placeholder: props.placeholder,
  value: value || '',
  onChange: (event) => onValueChange?.(event.target.value),
});
export const DropdownSelect = ({ value, options = [], onChange, placeholder, ...props }) => React.createElement(
  'select',
  {
    'aria-label': props['aria-label'] || placeholder,
    value: value ?? 'all',
    onChange: (event) => onChange?.(event.target.value),
  },
  options.map((opt) => React.createElement('option', { key: opt.value, value: opt.value }, opt.label)),
);
export const Tabs = ({ items = [], activeId, onChange }) => React.createElement(
  'div',
  { role: 'tablist' },
  items.map((item) => React.createElement(
    'button',
    {
      key: item.id,
      type: 'button',
      role: 'tab',
      'aria-selected': String(item.id === activeId),
      onClick: () => onChange?.(item.id),
    },
    item.label,
  )),
);
export const EmptyState = ({ title, description, action }) => React.createElement(
  'div',
  null,
  React.createElement('h3', null, title),
  description ? React.createElement('p', null, description) : null,
  action || null,
);
export const ConfirmModal = () => null;
export const IconChevronLeftOutline14 = () => React.createElement('span', null, '<');
export const IconCloseOutline16 = () => React.createElement('span', null, 'x');
export const IconDownloadOutline16 = () => React.createElement('span', null, 'dl');
export const IconRightUpOutline14 = () => React.createElement('span', null, 'ext');`,
        }));
      },
    }],
  });
  production = await import(pathToFileURL(outfile).href);
});

after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const MODEL_CATALOG_FIXTURE = {
  defaults: { image: 'gpt-image-2.5', video: 'seedance-2.5' },
  image: [
    {
      id: 'gpt-image-2.5',
      label: 'GPT Image 2.5',
      family: 'openai',
      operations: [{ id: 'text_to_image', inputs: [{ type: 'text', role: 'prompt' }] }],
      parameters: {
        aspectRatio: { options: ['1:1', '4:5', '16:9'], defaultValue: '1:1' },
        resolution: { options: ['1K', '2K'], defaultValue: '1K' },
      },
      channelGroups: [{ id: 'std', label: '标准版', enabled: true, default: true }],
    },
    {
      id: 'nano-banana-pro',
      label: 'Nano Banana Pro',
      family: 'google',
      operations: [{ id: 'text_to_image', inputs: [{ type: 'text', role: 'prompt' }] }],
      parameters: {
        aspectRatio: { options: ['1:1', '3:4'], defaultValue: '1:1' },
        resolution: { options: ['1K', '2K'], defaultValue: '2K' },
      },
      channelGroups: [{ id: 'std', label: '标准版', enabled: true, default: true }],
    },
  ],
  video: [
    {
      id: 'seedance-2.5',
      label: 'Seedance 2.5',
      family: 'bytedance',
      operations: [{ id: 'text_to_video', inputs: [{ type: 'text', role: 'prompt' }] }],
      parameters: {
        aspectRatio: { options: ['16:9', '9:16'], defaultValue: '16:9' },
        resolution: { options: ['720p', '1080p'], defaultValue: '720p' },
        duration: { options: [5, 10], defaultValue: 5 },
      },
      channelGroups: [{ id: 'std', label: '标准版', enabled: true, default: true }],
    },
  ],
};

const UPSTREAM_MANIFEST = {
  version: 1,
  generatedAt: '2026-01-01T00:00:00.000Z',
  pageSize: 48,
  zones: [
    { id: 'gpt-image-2.5', label: 'GPT Image 2.5', mediaType: 'image', count: 2, pages: 2, styles: ['cinematic-realistic'], subjects: ['product-marketing'] },
    { id: 'nano-banana-pro', label: 'Nano Banana Pro', mediaType: 'image', count: 2, pages: 1, styles: ['vintage-retro'], subjects: ['portrait-selfie'] },
    { id: 'seedance-2.5', label: 'Seedance 2.5', mediaType: 'video', count: 1, pages: 1, styles: ['cyberpunk-scifi'], subjects: ['cityscape-urban'] },
    { id: 'claude-opus-5.5', label: 'Claude Opus 5.5', mediaType: 'code', count: 3, pages: 1 },
  ],
};

const UPSTREAM_PAGES = {
  '/inspiration-catalog/gpt-image-2.5/page-0001.json': {
    zone: 'gpt-image-2.5',
    page: 1,
    pageSize: 48,
    total: 2,
    totalPages: 2,
    items: [
      {
        id: 'img-bottle',
        modelKey: 'gpt-image-2.5',
        modelLabel: 'GPT Image 2.5',
        mediaType: 'image',
        title: '极简玻璃瓶静物',
        titleEn: 'Minimal Glass Bottle',
        description: '柔和自然光产品静物',
        prompt: 'Minimalist glass bottle on warm stone table, soft sunlight',
        styles: ['cinematic-realistic'],
        tags: ['product-marketing'],
        previewImageUrl: 'https://cdn.example.com/bottle.png',
        posterUrl: 'https://cdn.example.com/bottle.png',
        aspectRatio: '4:5',
      },
    ],
  },
  '/inspiration-catalog/gpt-image-2.5/page-0002.json': {
    zone: 'gpt-image-2.5',
    page: 2,
    pageSize: 48,
    total: 2,
    totalPages: 2,
    items: [
      {
        id: 'img-ceramic',
        modelKey: 'gpt-image-2.5',
        modelLabel: 'GPT Image 2.5',
        mediaType: 'image',
        title: '侘寂陶瓷花器',
        titleEn: 'Wabi Ceramic Vase',
        description: '自然窗光粗陶静物',
        prompt: 'Handmade ceramic vase beside sunlit linen curtain',
        styles: ['cinematic-realistic'],
        tags: ['product-marketing'],
        previewImageUrl: 'https://cdn.example.com/ceramic.png',
        posterUrl: 'https://cdn.example.com/ceramic.png',
        aspectRatio: '4:5',
      },
    ],
  },
  '/inspiration-catalog/nano-banana-pro/page-0001.json': {
    zone: 'nano-banana-pro',
    page: 1,
    pageSize: 48,
    total: 2,
    totalPages: 1,
    items: [
      {
        id: 'img-portrait',
        modelKey: 'nano-banana-pro',
        modelLabel: 'Nano Banana Pro',
        mediaType: 'image',
        title: '黄昏胶片人像',
        titleEn: 'Dusk Film Portrait',
        description: '复古颗粒感黄昏人像',
        prompt: 'Warm dusk film portrait in vintage street, natural bokeh',
        styles: ['vintage-retro'],
        tags: ['portrait-selfie'],
        previewImageUrl: 'https://cdn.example.com/portrait.png',
        posterUrl: 'https://cdn.example.com/portrait.png',
        aspectRatio: '3:4',
      },
      {
        id: 'img-demo-excluded',
        modelKey: 'nano-banana-pro',
        modelLabel: 'Nano Banana Pro',
        mediaType: 'image',
        title: '交互网页应被过滤',
        prompt: 'Should be excluded because demoUrl is present',
        demoUrl: 'https://cdn.example.com/demo.html',
        previewImageUrl: 'https://cdn.example.com/demo.png',
        posterUrl: 'https://cdn.example.com/demo.png',
      },
    ],
  },
  '/inspiration-catalog/seedance-2.5/page-0001.json': {
    zone: 'seedance-2.5',
    page: 1,
    pageSize: 48,
    total: 1,
    totalPages: 1,
    items: [
      {
        id: 'vid-neon',
        modelKey: 'seedance-2.5',
        modelLabel: 'Seedance 2.5',
        mediaType: 'video',
        title: '赛博雨夜城市镜头',
        titleEn: 'Cyberpunk Rainy City',
        description: '缓慢推进的霓虹雨夜街景',
        prompt: 'Slow botanical dolly shot through neon rainy street at night',
        styles: ['cyberpunk-scifi'],
        tags: ['cityscape-urban'],
        previewImageUrl: 'https://cdn.example.com/neon.png',
        posterUrl: 'https://cdn.example.com/neon.png',
        previewVideoUrl: 'https://cdn.example.com/neon.mp4',
        aspectRatio: '16:9',
      },
    ],
  },
};

function installDom() {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1:4100/',
  });
  const savedDescriptors = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  };
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    Element: globalThis.Element,
    Node: globalThis.Node,
    HTMLInputElement: globalThis.HTMLInputElement,
    HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
    HTMLSelectElement: globalThis.HTMLSelectElement,
    Event: globalThis.Event,
    KeyboardEvent: globalThis.KeyboardEvent,
    fetch: globalThis.fetch,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Element = dom.window.Element;
  globalThis.Node = dom.window.Node;
  globalThis.HTMLInputElement = dom.window.HTMLInputElement;
  globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement;
  globalThis.HTMLSelectElement = dom.window.HTMLSelectElement;
  globalThis.Event = dom.window.Event;
  globalThis.KeyboardEvent = dom.window.KeyboardEvent;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return () => {
    dom.window.close();
    if (savedDescriptors.navigator) {
      Object.defineProperty(globalThis, 'navigator', savedDescriptors.navigator);
    }
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  };
}

async function flushUi(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

function setNativeValue(element, value) {
  const proto = element instanceof globalThis.HTMLSelectElement
    ? globalThis.HTMLSelectElement.prototype
    : (element instanceof globalThis.HTMLTextAreaElement
      ? globalThis.HTMLTextAreaElement.prototype
      : globalThis.HTMLInputElement.prototype);
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new globalThis.Event('input', { bubbles: true }));
  element.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
}

test('E2E: prompt library loads through Hub dispatcher, filters, previews, syncs composer, switches on media, and recovers from failure', async () => {
  const restoreDom = installDom();
  const { createRoot } = await import('react-dom/client');
  let failUpstream = false;
  const generateCalls = [];

  const dispatcher = createPromptCatalogDispatcher({
    official: { mount: true },
    siteBaseUrl: 'https://omnimux.ai',
    fetcher: async (targetUrl) => {
      if (failUpstream) {
        return new Response(JSON.stringify({ error: 'down' }), { status: 503 });
      }
      const parsed = new URL(targetUrl);
      if (parsed.pathname === '/inspiration-catalog/manifest.json') {
        return new Response(JSON.stringify(UPSTREAM_MANIFEST), { status: 200 });
      }
      const pagePayload = UPSTREAM_PAGES[parsed.pathname];
      if (pagePayload) {
        return new Response(JSON.stringify(pagePayload), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    },
  });

  function invokeMountedRoute(handler, method, rawUrl) {
    return new Promise((resolveInvoke) => {
      const headers = {};
      const res = {
        statusCode: 200,
        setHeader(name, value) { headers[String(name).toLowerCase()] = value; },
        getHeader(name) { return headers[String(name).toLowerCase()]; },
        writeHead(status, extraHeaders = {}) {
          this.statusCode = status;
          for (const [name, value] of Object.entries(extraHeaders)) {
            headers[String(name).toLowerCase()] = value;
          }
        },
        end(body = '') {
          resolveInvoke(new Response(String(body), {
            status: this.statusCode,
            headers: { 'content-type': 'application/json', ...headers },
          }));
        },
      };
      void handler({
        method,
        url: rawUrl,
        headers: { host: '127.0.0.1:4100', origin: 'http://127.0.0.1:4100', 'sec-fetch-site': 'same-origin' },
        socket: { encrypted: false },
      }, res);
    });
  }

  let registeredRoute;
  registerPromptCatalogRoutes(
    { register: (route) => { registeredRoute = route; return () => {}; } },
    dispatcher,
    { getConnection: () => ({ requestRejection: () => undefined }) },
  );
  assert.equal(registeredRoute.auth, 'required');

  globalThis.fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input.url;
    const url = new URL(rawUrl, 'http://127.0.0.1:4100');
    if (url.pathname === '/omnimux/model-catalog') {
      return new Response(JSON.stringify(MODEL_CATALOG_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.pathname === '/omnimux/api/media/generate') {
      generateCalls.push(init?.body ? JSON.parse(String(init.body)) : {});
      return new Response(JSON.stringify({ ok: true, task_id: 't1', status: 'completed', outputs: [] }), { status: 200 });
    }
    if (url.pathname.startsWith('/omnimux/prompt-catalog')) {
      return invokeMountedRoute(registeredRoute.handler, init?.method || 'GET', `${url.pathname}${url.search}`);
    }
    return new Response('unhandled', { status: 404 });
  };

  let currentSessionId = `session-prompt-lib-${Date.now()}`;
  let sessionSnapshot = { current: currentSessionId };
  const sessionListeners = new Set();
  const sessions = {
    list: {
      subscribe: (listener) => {
        sessionListeners.add(listener);
        return () => sessionListeners.delete(listener);
      },
      getSnapshot: () => sessionSnapshot,
    },
  };
  const t = (key) => production.zh[key] || key;
  const container = document.getElementById('root');
  let activeRoot = createRoot(container);

  try {
    production.resetPromptCatalogClientCache();
    await act(async () => {
      activeRoot.render(React.createElement(production.MediaViewerTab, { sessions, t }));
    });
    await flushUi();

    // 1. Empty session defaults to 灵感 and excludes claude-opus-5.5 and demoUrl rows.
    const toolbar = container.querySelector('.omx-mv-toolbar');
    assert.equal(toolbar?.getAttribute('data-view-mode'), 'inspiration');
    assert.equal(Boolean(container.querySelector('[data-omx-prompt-library="true"]')), true);
    const cardIds = [...container.querySelectorAll('[data-omx-prompt-card]')].map((el) => el.getAttribute('data-omx-prompt-card'));
    assert.deepEqual([...cardIds].sort(), ['img-bottle', 'img-portrait', 'vid-neon']);
    assert.equal(container.querySelector('[data-omx-zone-pill="claude-opus-5.5"]'), null);

    // 2. Filtering by media type, zone, style, subject, and search + reset.
    const videoTab = [...container.querySelectorAll('[role="tab"]')].find((el) => el.textContent === '视频');
    await act(async () => { videoTab.click(); });
    await flushUi(2);
    assert.deepEqual(
      [...container.querySelectorAll('[data-omx-prompt-card]')].map((el) => el.getAttribute('data-omx-prompt-card')),
      ['vid-neon'],
    );
    const allMediaTab = [...container.querySelectorAll('[role="tab"]')].find((el) => el.textContent === '全部');
    await act(async () => { allMediaTab.click(); });
    await flushUi(2);
    assert.equal(container.querySelectorAll('[data-omx-prompt-card]').length, 3);

    const styleSelect = container.querySelector('select[aria-label="风格"]');
    const subjectSelect = container.querySelector('select[aria-label="题材"]');
    await act(async () => { setNativeValue(styleSelect, '赛博科幻'); });
    await flushUi(2);
    assert.deepEqual(
      [...container.querySelectorAll('[data-omx-prompt-card]')].map((el) => el.getAttribute('data-omx-prompt-card')),
      ['vid-neon'],
    );
    await act(async () => { setNativeValue(subjectSelect, '城市街景'); });
    await flushUi(2);
    assert.equal(container.querySelectorAll('[data-omx-prompt-card]').length, 1);

    const searchInput = container.querySelector('input[type="search"]');
    await act(async () => { setNativeValue(searchInput, 'botanical'); });
    await flushUi(2);
    assert.equal(container.querySelectorAll('[data-omx-prompt-card]').length, 1);

    await act(async () => { setNativeValue(searchInput, 'no-such-term'); });
    await flushUi(2);
    assert.equal(container.querySelectorAll('[data-omx-prompt-card]').length, 0);
    assert.equal(Boolean(container.querySelector('[data-omx-prompt-empty="true"]')), true);

    await act(async () => { container.querySelector('[data-omx-prompt-reset="true"]').click(); });
    await flushUi(2);
    assert.equal(container.querySelectorAll('[data-omx-prompt-card]').length, 3);

    // 3. Preview modal keyboard navigation & Escape close.
    const firstCard = container.querySelector('[data-omx-prompt-card]');
    await act(async () => { firstCard.click(); });
    await flushUi(2);
    assert.equal(Boolean(container.querySelector('[data-omx-prompt-preview-modal="true"]')), true);
    assert.equal(container.querySelector('.omx-pl-modal-index')?.textContent?.trim(), '1 / 3');

    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    await flushUi(1);
    assert.equal(container.querySelector('.omx-pl-modal-index')?.textContent?.trim(), '2 / 3');

    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    await flushUi(1);
    assert.equal(container.querySelector('.omx-pl-modal-index')?.textContent?.trim(), '1 / 3');

    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flushUi(1);
    assert.equal(container.querySelector('[data-omx-prompt-preview-modal="true"]'), null);

    // 4. Use prompt from modal syncs text, mode, and modelKey without auto-submitting.
    await act(async () => { container.querySelector('[data-omx-prompt-card="vid-neon"]').click(); });
    await flushUi(2);
    await act(async () => { container.querySelector('[data-omx-prompt-use-btn="true"]').click(); });
    await flushUi(4);
    assert.equal(container.querySelector('[data-omx-prompt-preview-modal="true"]'), null);
    assert.equal(
      container.querySelector('.omx-mv-prompt-textarea')?.textContent,
      'Slow botanical dolly shot through neon rainy street at night',
    );
    assert.equal(container.querySelector('#modelCascadeTriggerBtn')?.getAttribute('title'), 'Seedance 2.5');
    assert.equal(container.querySelector('.omx-mv-toolbar')?.getAttribute('data-view-mode'), 'inspiration');
    assert.equal(generateCalls.length, 0);

    // Quick-fill button switches back to image mode and matches Nano Banana Pro.
    await act(async () => { container.querySelector('[data-omx-prompt-quick-fill="img-portrait"]').click(); });
    await flushUi(4);
    assert.equal(
      container.querySelector('.omx-mv-prompt-textarea')?.textContent,
      'Warm dusk film portrait in vintage street, natural bokeh',
    );
    assert.equal(container.querySelector('#modelCascadeTriggerBtn')?.getAttribute('title'), 'Nano Banana Pro');
    assert.equal(generateCalls.length, 0);

    // 5. Session media gain automatically switches from 灵感 to 画布, and switching to an empty session returns to 灵感.
    await act(async () => {
      production.getGlobalMediaViewerStore().addMedia({
        id: 'generated-1',
        sessionId: currentSessionId,
        url: 'https://cdn.example.com/result.png',
        title: 'Result',
      });
    });
    await flushUi(2);
    assert.equal(container.querySelector('.omx-mv-toolbar')?.getAttribute('data-view-mode'), 'canvas');

    // Switch to a brand new empty session -> defaults back to 灵感 with Load More pagination.
    await act(async () => {
      currentSessionId = `session-prompt-empty-${Date.now()}`;
      sessionSnapshot = { current: currentSessionId };
      for (const listener of sessionListeners) listener();
    });
    await flushUi();
    assert.equal(container.querySelector('.omx-mv-toolbar')?.getAttribute('data-view-mode'), 'inspiration');
    assert.equal(Boolean(container.querySelector('[data-omx-prompt-load-more="true"]')), true);
    await act(async () => { container.querySelector('[data-omx-prompt-load-more="true"]').click(); });
    await flushUi();
    assert.equal(container.querySelectorAll('[data-omx-prompt-card]').length, 4);
    assert.equal(Boolean(container.querySelector('[data-omx-prompt-card="img-ceramic"]')), true);

    // 6. Narrow layout CSS contract mirrors compact and viewport rules for top-placed rail, 108px textarea cap, and single-row toolbar.
    assert.match(MEDIA_VIEWER_CSS, /\.omx-media-viewer\[data-layout-compact="true"\]\s*\.omx-mv-composer-outer\s*\{[^}]*flex-direction:\s*column;/s);
    assert.match(MEDIA_VIEWER_CSS, /\.omx-media-viewer\[data-layout-compact="true"\]\s*\.omx-external-mode-rail\s*\{[^}]*flex-direction:\s*row;/s);
    assert.match(MEDIA_VIEWER_CSS, /\.omx-media-viewer\[data-layout-compact="true"\]\s*\.omx-mv-prompt-textarea\s*\{[^}]*max-height:\s*108px;/s);
    assert.match(MEDIA_VIEWER_CSS, /\.omx-media-viewer\[data-layout-compact="true"\]\s*\.omx-mv-composer-root\s*\.omx-mv-toolbar-bar[\s\S]*?flex-wrap:\s*nowrap;/);
    assert.match(MEDIA_VIEWER_CSS, /\.omx-media-viewer\[data-layout-compact="true"\]\s*\.omx-mv-composer-root\s*\.omx-capsule-trigger\s*\{[^}]*flex-shrink:\s*1;/s);
    assert.match(MEDIA_VIEWER_CSS, /@media\s*\(max-width:\s*520px\)\s*\{[\s\S]*?\.omx-mv-composer-outer\s*\{[^}]*flex-direction:\s*column;[\s\S]*?\.omx-external-mode-rail\s*\{[^}]*flex-direction:\s*row;[\s\S]*?\.omx-mv-prompt-textarea\s*\{[^}]*max-height:\s*108px;/);
    assert.match(MEDIA_VIEWER_CSS, /@media\s*\(max-width:\s*480px\)\s*\{[\s\S]*?\.omx-mv-composer-root\s*\.omx-mv-toolbar-bar[\s\S]*?flex-wrap:\s*nowrap;[\s\S]*?\.omx-capsule-trigger\s*\{[^}]*flex-shrink:\s*1;/);

    // 7. Cold failure renders recoverable error state and retry recovers cards through registerPromptCatalogRoutes.
    await act(async () => { activeRoot.unmount(); });
    activeRoot = null;
    const failingDispatcher = createPromptCatalogDispatcher({
      official: { mount: true },
      siteBaseUrl: 'https://omnimux.ai',
      fetcher: async (targetUrl) => {
        if (failUpstream) return new Response(JSON.stringify({ error: 'outage' }), { status: 503 });
        const parsed = new URL(targetUrl);
        if (parsed.pathname === '/inspiration-catalog/manifest.json') {
          return new Response(JSON.stringify(UPSTREAM_MANIFEST), { status: 200 });
        }
        const pagePayload = UPSTREAM_PAGES[parsed.pathname];
        if (pagePayload) return new Response(JSON.stringify(pagePayload), { status: 200 });
        return new Response('not found', { status: 404 });
      },
    });
    let retryRoute;
    registerPromptCatalogRoutes(
      { register: (route) => { retryRoute = route; return () => {}; } },
      failingDispatcher,
      { getConnection: () => ({ requestRejection: () => undefined }) },
    );
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const rawUrl = typeof input === 'string' ? input : input.url;
      const url = new URL(rawUrl, 'http://127.0.0.1:4100');
      if (url.pathname.startsWith('/omnimux/prompt-catalog')) {
        return invokeMountedRoute(retryRoute.handler, init?.method || 'GET', `${url.pathname}${url.search}`);
      }
      return prevFetch(input, init);
    };
    failUpstream = true;
    production.resetPromptCatalogClientCache();
    const retryRoot = createRoot(container);
    activeRoot = retryRoot;
    const retrySnapshot = { current: `session-retry-${Date.now()}` };
    const retrySession = {
      list: {
        subscribe: () => () => {},
        getSnapshot: () => retrySnapshot,
      },
    };
    await act(async () => {
      retryRoot.render(React.createElement(production.MediaViewerTab, { sessions: retrySession, t }));
    });
    await flushUi();
    assert.equal(Boolean(container.querySelector('[data-omx-prompt-error="true"]')), true);

    failUpstream = false;
    await act(async () => { container.querySelector('[data-omx-prompt-retry="true"]').click(); });
    await flushUi();
    assert.equal(container.querySelector('[data-omx-prompt-error="true"]'), null);
    assert.equal(container.querySelectorAll('[data-omx-prompt-card]').length, 3);
    await act(async () => { retryRoot.unmount(); });
    activeRoot = null;
  } finally {
    if (activeRoot) {
      await act(async () => { activeRoot.unmount(); });
    }
    restoreDom();
  }
});
