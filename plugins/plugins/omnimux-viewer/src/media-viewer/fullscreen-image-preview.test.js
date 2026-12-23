import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FULLSCREEN_PREVIEW_CSS } from './fullscreen-preview-styles.js';
import { materializeAssetFile } from './direct-submit.js';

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
    assert.match(FULLSCREEN_PREVIEW_CSS, /\.omx-fp-zoom-menu\s*\{[^}]*background:\s*var\(--dsw-specific-menu/s);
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
});
