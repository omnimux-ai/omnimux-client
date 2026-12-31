/**
 * End-to-end DOM regression for ReferencePickerPopover smooth loading (#1744):
 * bundles the real ReferencePickerPopover.jsx + reference-asset-cache.js +
 * picker-thumb-url.js and drives it under JSDOM with a controlled
 * IntersectionObserver and fetch spy.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, '../../../..');
const require = createRequire(import.meta.url);
let scratch;
let production;

before(async () => {
  mkdirSync(join(rootDir, '.tmp'), { recursive: true });
  scratch = mkdtempSync(join(rootDir, '.tmp', 'ref-picker-smooth-loading-'));
  const output = join(scratch, 'production.mjs');
  await build({
    stdin: {
      contents: `
        export { ReferencePickerPopover } from './ReferencePickerPopover.jsx';
        export { resetReferenceAssetCache } from './reference-asset-cache.js';
      `,
      resolveDir: here,
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: output,
    plugins: [
      {
        name: 'same-react-and-ui',
        setup(builder) {
          builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
            path: require.resolve(args.path),
            external: true,
          }));
          builder.onResolve({ filter: /^react-dom(?:\/|$)/ }, (args) => ({
            path: require.resolve(args.path),
            external: true,
          }));
          builder.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({
            path: 'dsh-ui-kit',
            namespace: 'ui-stub',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'ui-stub' }, () => ({
            contents: 'export const Button = () => null; export const SearchField = () => null;',
            loader: 'js',
          }));
        },
      },
    ],
  });
  production = await import(pathToFileURL(output).href);
});

after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

function createControlledObserver() {
  const callbacks = new Map();
  class MockIntersectionObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = new Set();
    }
    observe(node) {
      this.targets.add(node);
      callbacks.set(node, this.cb);
    }
    unobserve(node) {
      this.targets.delete(node);
      callbacks.delete(node);
    }
    disconnect() {
      for (const node of this.targets) callbacks.delete(node);
      this.targets.clear();
    }
  }
  const triggerNode = (node) => {
    const cb = callbacks.get(node);
    if (!cb) return false;
    cb([{ target: node, isIntersecting: true }]);
    return true;
  };
  return { MockIntersectionObserver, triggerNode, observedCount: () => callbacks.size };
}

function makeLocalAssets(count) {
  return Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    const id = `ast_${num}`;
    const fileId = `fil_${num}`;
    return {
      id,
      name: `本地素材${num}`,
      handle: `local-${num}`,
      type: 'character',
      cover: { id: fileId, kind: 'image', original_name: `img-${num}.png` },
      files: [{ id: fileId, kind: 'image', original_name: `img-${num}.png` }],
    };
  });
}

function makeVideoArtifacts(count) {
  return Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    return {
      id: `art_vid_${num}`,
      title: `生成视频${num}`,
      type: 'video',
      mime: 'video/mp4',
      size: 5_000_000,
    };
  });
}

async function withPickerDom({ assets = [], artifacts = [], slotType = 'image' }, run) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://127.0.0.1/' });
  const observer = createControlledObserver();
  const prior = new Map();
  const entries = [
    ['window', dom.window],
    ['document', dom.window.document],
    ['navigator', dom.window.navigator],
    ['HTMLElement', dom.window.HTMLElement],
    ['IntersectionObserver', observer.MockIntersectionObserver],
    ['IS_REACT_ACT_ENVIRONMENT', true],
  ];
  for (const [key, value] of entries) {
    prior.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  dom.window.IntersectionObserver = observer.MockIntersectionObserver;

  const previousFetch = globalThis.fetch;
  const fetchUrls = [];
  let localCalls = 0;
  globalThis.fetch = async (url) => {
    const target = String(url);
    fetchUrls.push(target);
    if (target.startsWith('/omnimux/assets/state')) {
      localCalls += 1;
      if (target.includes('lrev=5') && target.includes('arev=2')) {
        return new Response(JSON.stringify({ lrev: 5, arev: 2, unchanged: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ lrev: 5, arev: 2, assets }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (target.startsWith('/omnimux/assets/artifacts')) {
      return new Response(JSON.stringify({ arev: 2, lrev: 5, artifacts }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ products: [], items: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const React = require('react');
  const { act } = React;
  const { createRoot } = require('react-dom/client');
  const mounted = createRoot(document.getElementById('root'));
  const selected = [];
  const targetSlot = slotType === 'video'
    ? { key: 'ref-video', label: '参考视频', type: 'video', max: 4, allowedMimes: ['video/mp4'], maxSizeMb: 50 }
    : { key: 'ref-img', label: '参考图', type: 'image', max: 16, allowedMimes: ['image/png', 'image/jpeg', 'image/webp'], maxSizeMb: 20 };

  const renderOpen = async (open) => {
    await act(async () => {
      mounted.render(React.createElement(production.ReferencePickerPopover, {
        open,
        targetSlot,
        currentItems: [],
        onClose: () => {},
        onSelectAsset: (asset) => {
          selected.push({ id: asset.id, url: asset.url });
          return true;
        },
        onError: () => {},
      }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  };

  production.resetReferenceAssetCache();
  try {
    await run({ dom, act, observer, fetchUrls, selected, renderOpen, getLocalCalls: () => localCalls });
  } finally {
    await act(async () => mounted.unmount());
    production.resetReferenceAssetCache();
    globalThis.fetch = previousFetch;
    for (const [key, desc] of prior) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
    dom.window.close();
  }
}

describe('ReferencePickerPopover smooth loading E2E (#1744)', () => {
  it('batches 60 assets (24 -> 48 -> 60), gates images beyond 12 via IntersectionObserver, uses ?w=320 for thumbs, and selects full-res URLs', async () => {
    await withPickerDom({ assets: makeLocalAssets(60) }, async ({ dom, act, observer, selected, renderOpen }) => {
      await renderOpen(true);

      const initialCards = document.querySelectorAll('.omx-ref-picker-asset-card');
      const initialImgs = document.querySelectorAll('.omx-ref-picker-asset-thumb img');
      assert.equal(initialCards.length, 24, 'initial DOM batch must cap at 24 cards');
      assert.equal(initialImgs.length, 12, 'only first 12 eager cards mount img before intersection');
      assert.equal(
        initialImgs.item(0)?.getAttribute('src'),
        '/omnimux/assets/library/preview?id=ast_1&file=fil_1&w=320',
      );
      assert.equal(observer.observedCount(), 12, 'cards 12..23 must register with shared IntersectionObserver');

      // Trigger intersection for card #13 (index 12)
      await act(async () => {
        observer.triggerNode(initialCards.item(12));
      });
      assert.equal(document.querySelectorAll('.omx-ref-picker-asset-thumb img').length, 13);

      // Click first card: must deliver full-res preview URL without ?w=320
      await act(async () => {
        initialCards.item(0)?.click();
      });
      assert.equal(selected.length, 1);
      assert.equal(selected.at(0)?.url, '/omnimux/assets/library/preview?id=ast_1&file=fil_1');
      assert.equal(String(selected.at(0)?.url).includes('w='), false);

      // Scroll near bottom twice to expand 24 -> 48 -> 60
      const grid = document.querySelector('.omx-ref-picker-grid');
      assert.ok(Boolean(grid));
      Object.defineProperty(grid, 'scrollHeight', { configurable: true, value: 800 });
      Object.defineProperty(grid, 'clientHeight', { configurable: true, value: 190 });
      Object.defineProperty(grid, 'scrollTop', { configurable: true, value: 550 });
      await act(async () => {
        grid.dispatchEvent(new dom.window.Event('scroll'));
      });
      assert.equal(document.querySelectorAll('.omx-ref-picker-asset-card').length, 48);

      await act(async () => {
        grid.dispatchEvent(new dom.window.Event('scroll'));
      });
      assert.equal(document.querySelectorAll('.omx-ref-picker-asset-card').length, 60);
    });
  });

  it('uses revision query params on reopen, short-circuits unchanged responses, and preserves loaded thumb state', async () => {
    await withPickerDom({ assets: makeLocalAssets(4) }, async ({ dom, act, fetchUrls, renderOpen }) => {
      await renderOpen(true);
      assert.equal(fetchUrls.at(0), '/omnimux/assets/state');

      const firstImg = document.querySelector('.omx-ref-picker-asset-thumb img');
      assert.ok(Boolean(firstImg));
      await act(async () => {
        firstImg.dispatchEvent(new dom.window.Event('load'));
      });
      assert.equal(firstImg.classList.contains('is-loaded'), true);

      // Close and reopen without unmounting or losing hook order
      await renderOpen(false);
      assert.equal(document.querySelector('.omx-ref-picker-popover') !== null, false);

      await renderOpen(true);
      assert.equal(fetchUrls.includes('/omnimux/assets/state?lrev=5&arev=2'), true);

      const reopenedFirstImg = document.querySelector('.omx-ref-picker-asset-thumb img');
      assert.ok(Boolean(reopenedFirstImg));
      assert.equal(reopenedFirstImg.classList.contains('is-loaded'), true, 'previously decoded thumb stays visible with zero flicker');
    });
  });

  it('caps concurrent metadata loads for uncovered video items to at most 2', async () => {
    await withPickerDom({ assets: [], artifacts: makeVideoArtifacts(5), slotType: 'video' }, async ({ dom, act, renderOpen }) => {
      await renderOpen(true);
      const genTab = Array.from(document.querySelectorAll('[role="tab"]')).find((el) => el.textContent === 'AI 生成');
      assert.ok(Boolean(genTab));
      await act(async () => {
        genTab.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });

      const initialVideos = document.querySelectorAll('.omx-ref-picker-asset-thumb video');
      assert.equal(initialVideos.length, 2, 'at most 2 uncovered video elements may load metadata concurrently');

      // Completing one video releases a slot for the next queued video
      await act(async () => {
        initialVideos.item(0)?.dispatchEvent(new dom.window.Event('loadeddata'));
      });
      assert.equal(document.querySelectorAll('.omx-ref-picker-asset-thumb video').length, 3);
    });
  });
});
