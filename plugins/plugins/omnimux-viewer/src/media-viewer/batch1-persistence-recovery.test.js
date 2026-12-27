import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { resultUrl } from './generation-runner.js';
import { materializeAssetFile } from './direct-submit.js';

const here = dirname(fileURLToPath(import.meta.url));

async function loadBundledModule(relPath) {
  const output = await build({
    entryPoints: [join(here, relPath)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['react', 'react-dom', 'react-dom/client'],
    plugins: [
      {
        name: 'stub-ui-kit',
        setup(b) {
          b.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'stub' }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `
              const React = require('react');
              const btn = ({ children, loading, ...rest }) => React.createElement('button', { type: 'button', 'data-loading': loading ? 'true' : undefined, ...rest }, children);
              const icon = () => React.createElement('span', { 'aria-hidden': 'true' });
              module.exports = {
                Button: btn,
                IconButton: btn,
                CopyButton: btn,
                EmptyState: ({ title }) => React.createElement('div', null, title),
                IconCloseOutline16: icon,
                IconDownloadOutline16: icon,
                IconRightUpOutline14: icon,
              };
            `,
            loader: 'js',
          }));
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(
    createRequire(import.meta.url),
    mod,
    mod.exports,
  );
  return mod.exports;
}

test('resultUrl prefers durable localUrl then dest over expiring remote URL', () => {
  assert.equal(
    resultUrl({
      localUrl: '/omnimux/api/media/file?name=direct_image_1.png',
      dest: '/managed/generations/direct_image_1.png',
      url: 'https://cdn.example.com/signed-temp.png',
    }),
    '/omnimux/api/media/file?name=direct_image_1.png',
  );
  assert.equal(
    resultUrl({
      dest: '/managed/generations/direct_image_2.png',
      url: 'https://cdn.example.com/signed-temp.png',
    }),
    '/omnimux-workflow/api/local-file?path=%2Fmanaged%2Fgenerations%2Fdirect_image_2.png',
  );
  assert.equal(
    resultUrl({
      url: 'https://cdn.example.com/remote-only.png',
    }),
    'https://cdn.example.com/remote-only.png',
  );
});

test('materializeAssetFile persists raster data URLs through /omnimux/api/media/references when available', async () => {
  const calls = [];
  const prevFileReader = globalThis.FileReader;
  globalThis.FileReader = class MockReader {
    readAsDataURL() {
      this.result = 'data:image/png;base64,iVBORw0KGgo=';
      this.onload?.();
    }
  };
  try {
    const fileAsset = {
      type: 'image',
      file: { name: 'ref.png', type: 'image/png', size: 12 },
    };
    const persisted = await materializeAssetFile(fileAsset, {
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            url: '/omnimux/api/media/file?name=refs%2Fabc123.png',
            path: '/managed/generations/refs/abc123.png',
          }),
        };
      },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/omnimux/api/media/references');
    assert.equal(persisted.url, '/omnimux/api/media/file?name=refs%2Fabc123.png');
    assert.equal(persisted.localPath, '/managed/generations/refs/abc123.png');
  } finally {
    globalThis.FileReader = prevFileReader;
  }
});

test('FullscreenImagePreview invokes resumePendingGenerations on mount and open', () => {
  const src = readFileSync(join(here, 'FullscreenImagePreview.jsx'), 'utf8');
  assert.match(src, /resumePendingGenerations\(\{\s*store\s*\}\)/);
  assert.ok((src.match(/resumePendingGenerations/g) || []).length >= 3);
});

test('SessionHighlightsGallery and MediaLineageDrawer display failure reason and retry action', async () => {
  const { SessionHighlightsGallery } = await loadBundledModule('./SessionHighlightsGallery.jsx');
  const { MediaLineageDrawer } = await loadBundledModule('./MediaLineageDrawer.jsx');

  const dom = new JSDOM('<div id="gallery"></div><div id="drawer"></div>', { url: 'http://localhost/' });
  const prev = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const failedItem = {
    id: 'm_fail_1',
    type: 'image',
    status: 'failed',
    title: 'Portrait Retry',
    requestReplayable: true,
    request: { prompt: 'hello', kind: 'image' },
    failure: { reason: '上游响应超时，请稍后重试', retryable: true },
  };
  const retried = [];
  const galleryRoot = createRoot(document.querySelector('#gallery'));
  const drawerRoot = createRoot(document.querySelector('#drawer'));

  try {
    await act(async () => {
      galleryRoot.render(React.createElement(SessionHighlightsGallery, {
        items: [failedItem],
        onRetryFailure: (item) => retried.push(`gallery:${item.id}`),
      }));
      drawerRoot.render(React.createElement(MediaLineageDrawer, {
        open: true,
        item: failedItem,
        onRetryFailure: (item) => retried.push(`drawer:${item.id}`),
      }));
    });
    const galleryEl = document.querySelector('#gallery');
    const drawerEl = document.querySelector('#drawer');
    assert.ok(galleryEl.textContent.includes('上游响应超时，请稍后重试'));
    assert.ok(drawerEl.textContent.includes('上游响应超时，请稍后重试'));

    const galleryRetryBtn = galleryEl.querySelector('[data-omx-card-action="retry-generation"]');
    const drawerRetryBtn = drawerEl.querySelector('[data-omx-action="retry-generation"]');
    assert.ok(galleryRetryBtn, 'gallery must render retry button');
    assert.ok(drawerRetryBtn, 'lineage drawer must render retry button');

    await act(async () => {
      galleryRetryBtn.click();
      drawerRetryBtn.click();
    });
    assert.deepEqual(retried, ['gallery:m_fail_1', 'drawer:m_fail_1']);
  } finally {
    await act(async () => {
      galleryRoot.unmount();
      drawerRoot.unmount();
    });
    dom.window.close();
    globalThis.window = prev.window;
    globalThis.document = prev.document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prev.act;
  }
});
