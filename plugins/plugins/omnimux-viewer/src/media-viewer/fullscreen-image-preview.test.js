import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FULLSCREEN_PREVIEW_CSS } from './fullscreen-preview-styles.js';
import { materializeAssetFile, submitDirectMediaGeneration } from './direct-submit.js';
import { formatDisplayTitle, getSafeDownloadUrl, getSafeExternalUrl } from './fullscreen-utils.js';
import { createMediaViewerStore } from '../../../../packages/client-shared/src/media-viewer-store.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('fullscreen image preview contracts', () => {
  it('materializes blob: image URLs without a File object into data URLs', async () => {
    const prevFetch = globalThis.fetch;
    const prevFileReader = globalThis.FileReader;
    globalThis.fetch = async (url) => {
      assert.equal(url, 'blob:https://app.local/preview-1');
      return {
        ok: true,
        blob: async () => ({ size: 12, type: 'image/png' }),
      };
    };
    globalThis.FileReader = class {
      readAsDataURL() {
        this.result = 'data:image/png;base64,iVBORw0KGgo=';
        this.onload?.();
      }
    };
    try {
      const result = await materializeAssetFile({
        type: 'image',
        url: 'blob:https://app.local/preview-1',
        name: 'shot.png',
      });
      assert.equal(result.url, 'data:image/png;base64,iVBORw0KGgo=');
      assert.equal(result.path, 'data:image/png;base64,iVBORw0KGgo=');
    } finally {
      globalThis.fetch = prevFetch;
      globalThis.FileReader = prevFileReader;
    }
  });

  it('rejects oversized blob: preview images (>5MB) when no safe localPath exists', async () => {
    const prevFetch = globalThis.fetch;
    const prevFileReader = globalThis.FileReader;
    globalThis.fetch = async () => ({
      ok: true,
      blob: async () => ({ size: 6 * 1024 * 1024, type: 'image/png' }),
    });
    globalThis.FileReader = class { readAsDataURL() {} };
    try {
      await assert.rejects(
        () => materializeAssetFile({ type: 'image', url: 'blob:https://app.local/huge' }),
        /超过 5MB/,
      );
    } finally {
      globalThis.fetch = prevFetch;
      globalThis.FileReader = prevFileReader;
    }
  });

  it('uses top-level fixed z-index, no-drag region, opaque menu, and no backdrop-filter on menus', () => {
    assert.match(FULLSCREEN_PREVIEW_CSS, /\.omx-fp-overlay\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*2147482500;/s);
    assert.match(FULLSCREEN_PREVIEW_CSS, /\.omx-fp-overlay\s*\{[^}]*-webkit-app-region:\s*no-drag;/s);
    assert.doesNotMatch(FULLSCREEN_PREVIEW_CSS, /backdrop-filter/);
    assert.doesNotMatch(FULLSCREEN_PREVIEW_CSS, /--dsw-specific-menu|--dsw-menu-surface-fill/);
    assert.match(FULLSCREEN_PREVIEW_CSS, /\.omx-fp-zoom-menu\s*\{[^}]*background:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base\)\)/s);
    assert.match(FULLSCREEN_PREVIEW_CSS, /padding-left:\s*84px;/);
  });

  it('keeps ViewerCard fallback Lightbox portaled to document.body at top-level z-index', () => {
    const cardSrc = readFileSync(join(here, '../client/ViewerCard.tsx'), 'utf8');
    const cardCss = readFileSync(join(here, '../client/styles.ts'), 'utf8');
    assert.match(cardSrc, /createPortal\(dialog,\s*document\.body\)/);
    assert.match(cardSrc, /hasFullscreenHost\(\)/);
    assert.match(cardCss, /\.dshview-lightbox\s*\{[^}]*z-index:\s*2147482500;/s);
    assert.match(cardCss, /\.dshview-lightbox\s*\{[^}]*-webkit-app-region:\s*no-drag;/s);
  });

  it('returns null before mounting MediaViewerComposer when fullscreen preview is closed', () => {
    const src = readFileSync(join(here, 'FullscreenImagePreview.jsx'), 'utf8');
    assert.match(src, /if \(!state\.fullscreenPreview\?\.open\) return null;/);
  });

  it('keeps only implemented tools in the bottom pill and hides mode rail in fullscreen composer', () => {
    const previewSrc = readFileSync(join(here, 'FullscreenImagePreview.jsx'), 'utf8');
    const composerSrc = readFileSync(join(here, 'MediaViewerComposer.jsx'), 'utf8');
    assert.doesNotMatch(previewSrc, /移除背景|擦除|调整大小/);
    assert.match(composerSrc, /!isFullscreenPreview\s*\?\s*\(\s*<div className="omx-external-mode-rail"/s);
    assert.match(composerSrc, /a\.isCanvasModel && a\.type === 'image' && url\.startsWith\('blob:'\)/);
  });

  it('rejects protocol-relative // and unsafe URLs while allowing safe relative, http(s), blob, and raster data downloads', () => {
    assert.equal(getSafeExternalUrl('//evil.example/x'), '');
    assert.equal(getSafeExternalUrl(' ///evil.example/x '), '');
    assert.equal(getSafeExternalUrl('javascript:alert(1)'), '');
    assert.equal(getSafeExternalUrl('data:image/png;base64,AAAA'), '');
    assert.equal(getSafeExternalUrl(' /api/file?id=1 '), '/api/file?id=1');
    assert.equal(getSafeExternalUrl(' https://example.test/a.png '), 'https://example.test/a.png');
    assert.equal(getSafeExternalUrl('blob:https://app.local/1'), 'blob:https://app.local/1');

    assert.equal(getSafeDownloadUrl('//evil.example/x'), '');
    assert.equal(getSafeDownloadUrl('data:image/svg+xml;base64,AAAA'), '');
    assert.equal(getSafeDownloadUrl(' data:image/png;base64,iVBORw0KGgo= '), 'data:image/png;base64,iVBORw0KGgo=');
    assert.equal(getSafeDownloadUrl('/api/file?id=1'), '/api/file?id=1');
  });

  it('strips annotation markers cleanly even when quoted comment text contains closing brackets', () => {
    assert.equal(
      formatDisplayTitle('把背景改暖 [区域重绘 标记1: 坐标(x: 10.0%, y: 20.0%) 要求: "保留[徽标]"]', '图片'),
      '把背景改暖',
    );
    assert.equal(
      formatDisplayTitle('[画面标注区域 x:0.1-0.4]', '图片'),
      '图片',
    );
  });

  it('reports allFailed when every generation task fails with HTTP error', async () => {
    const store = createMediaViewerStore();
    store.registerFullscreenHost();
    store.openFullscreenPreview({ item: { id: 'orig', url: 'https://example.test/orig.png' } });
    const result = await submitDirectMediaGeneration({
      store,
      sessionId: 'sess-test',
      appendToFullscreen: true,
      fetchImpl: async () => ({
        ok: false,
        status: 500,
        text: async () => 'upstream error',
        json: async () => ({ error: 'upstream error' }),
      }),
      sleep: async () => {},
      payload: {
        prompt: '改暖色 [区域重绘 标记1: 要求: "包含]括号"]',
        kind: 'image',
        operation: 'generate',
        model: 'gpt-image-2.5',
        channel: 'standard',
        params: { batch: 1, aspectRatio: '1:1' },
        assets: [],
        annotations: [],
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.allFailed, true);
    assert.equal(result.failedCount, 1);
    assert.equal(result.completedCount, 0);
    const created = store.getSnapshot().mediaList.find((m) => m.id === result.taskIds[0]);
    assert.equal(created?.title, '改暖色');
  });

  it('passes non-tainted composite fallbackHint and registers non-passive wheel listener', () => {
    const previewSrc = readFileSync(join(here, 'FullscreenImagePreview.jsx'), 'utf8');
    assert.match(previewSrc, /extraPromptHint=\{compositeResult\.dataUrl \? '' : compositeResult\.fallbackHint\}/);
    assert.match(previewSrc, /addEventListener\('wheel',\s*handleStageWheel,\s*\{\s*passive:\s*false\s*\}\)/);
    assert.doesNotMatch(previewSrc, /onWheel=\{handleStageWheel\}/);
    assert.doesNotMatch(previewSrc, /addEventListener\('keydown',\s*onKeyDown,\s*true\)/);
  });
});
