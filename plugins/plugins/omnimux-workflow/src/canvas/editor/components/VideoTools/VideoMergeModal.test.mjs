import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { zh, en } from '../../../i18n/domains/videoTools.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { createRoot } = req('react-dom/client');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');
const cssSrc = readFileSync(join(here, '../../../theme/videoTools.css'), 'utf8');

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div><button id="opener">open</button></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadModal(locale = 'zh') {
  const dict = locale === 'en' ? en : zh;
  const entry = join(here, 'VideoMergeModal.tsx');
  const i18nStub = `
    const dict = ${JSON.stringify(dict)};
    export const useT = () => (key) => dict[key] ?? key;
  `;
  const compiled = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    plugins: [
      {
        name: 'merge-modal-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /canvasDismissLayer/ }, () => ({ path: 'dismiss', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: 'export const AlertCircle = () => null; export const ArrowDown = () => null; export const ArrowUp = () => null; export const Trash2 = () => null; export const X = () => null;',
                loader: 'js',
              };
            }
            if (args.path === 'i18n') return { contents: i18nStub, loader: 'js' };
            return {
              contents: `
                import { useEffect } from 'react';
                export function useCanvasDismissLayer({ open, onDismiss }) {
                  useEffect(() => {
                    if (!open) return;
                    const fn = (e) => { if (e.key === 'Escape') onDismiss(); };
                    window.addEventListener('keydown', fn);
                    return () => window.removeEventListener('keydown', fn);
                  }, [open, onDismiss]);
                }
              `,
              loader: 'js',
            };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.VideoMergeModal;
}

describe('VideoMergeModal', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('reorders clips, enforces min-2 removal, switches mode & keepAudio, and submits updated payload', async () => {
    dom = installDom();
    const VideoMergeModal = await loadModal('zh');
    const submitted = [];
    const clips = [
      { nodeId: 'c1', label: 'A.mp4', videoPath: '/a.mp4', durationSeconds: 2, width: 640, height: 360 },
      { nodeId: 'c2', label: 'B.mp4', videoPath: '/b.mp4', durationSeconds: 3, width: 640, height: 360 },
      { nodeId: 'c3', label: 'C.mp4', videoPath: '/c.mp4', durationSeconds: 4, width: 640, height: 360 },
    ];
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoMergeModal, {
        open: true,
        clips,
        onConfirm: (ordered, draft) => submitted.push({ ids: ordered.map((c) => c.nodeId), draft }),
        onClose: () => {},
      }));
    });

    const getNames = () => Array.from(document.querySelectorAll('[data-testid="wf-vmerge-item"] .wf-vmerge-name')).map((el) => el.textContent);
    assert.deepEqual(getNames(), ['A.mp4', 'B.mp4', 'C.mp4']);

    await act(async () => {
      document.querySelectorAll('[data-testid="wf-vmerge-item"]')[1].querySelector('button[aria-label="上移"]').click();
    });
    assert.deepEqual(getNames(), ['B.mp4', 'A.mp4', 'C.mp4']);

    // Remove third clip -> 2 remain, remove buttons become disabled
    await act(async () => {
      document.querySelectorAll('[data-testid="wf-vmerge-item"]')[2].querySelector('button[aria-label="移除"]').click();
    });
    assert.deepEqual(getNames(), ['B.mp4', 'A.mp4']);
    const removeButtons = Array.from(document.querySelectorAll('button[aria-label="移除"]'));
    assert.ok(removeButtons.every((b) => b.disabled));

    // Toggle copy mode and mute audio
    await act(async () => {
      const copyBtn = Array.from(document.querySelectorAll('.wf-vmerge-seg-btn')).find((b) => b.textContent === '仅无损直拼');
      copyBtn.click();
      document.querySelector('input[type="checkbox"]').click();
    });

    await act(async () => {
      document.querySelector('[data-testid="wf-vmerge-confirm-btn"]').click();
    });
    assert.deepEqual(submitted, [{ ids: ['c2', 'c1'], draft: { mode: 'copy', keepAudio: false } }]);
  });

  it('blocks auto-mode over-limit duration in English locale with localized alert and guards backdrop drag-out', async () => {
    dom = installDom();
    const VideoMergeModal = await loadModal('en');
    const opener = document.getElementById('opener');
    opener.focus();
    let closed = 0;
    const clips = [
      { nodeId: 'l1', label: 'Long1.mp4', videoPath: '/l1.mp4', durationSeconds: 360 },
      { nodeId: 'l2', label: 'Long2.mp4', videoPath: '/l2.mp4', durationSeconds: 300 },
    ];
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoMergeModal, {
        open: true,
        clips,
        onConfirm: () => {},
        onClose: () => { closed += 1; },
      }));
    });

    const alertText = document.querySelector('[data-testid="wf-vmerge-alert"]')?.textContent ?? '';
    assert.equal(alertText, en['videoMerge.err.tooLongAuto']);
    assert.equal(/[\u4e00-\u9fff]/.test(alertText), false, 'English alert must not contain Chinese');
    assert.equal(document.querySelector('[data-testid="wf-vmerge-confirm-btn"]').disabled, true);

    // Drag originating inside dialog and releasing on backdrop must not close
    const dialog = document.querySelector('[role="dialog"]');
    const backdrop = document.querySelector('.wf-video-tools-backdrop');
    await act(async () => {
      dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(closed, 0);

    // Real backdrop mousedown + click closes
    await act(async () => {
      backdrop.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(closed, 1);

    await act(async () => {
      root.render(React.createElement(VideoMergeModal, { open: false, clips, onConfirm: () => {}, onClose: () => {} }));
    });
    assert.equal(document.activeElement, opener);
  });

  it('uses distinct track/active tokens in light mode without bare hex or rgba, and symmetrical zh/en i18n', () => {
    const start = cssSrc.indexOf('/* ==================== 多选视频拼接弹窗 (VideoMergeModal) ==================== */');
    assert.ok(start >= 0);
    const section = cssSrc.slice(start);
    assert.match(section, /\.wf-vmerge-segmented\s*\{[^}]*--dsw-alias-bg-module-platform/s);
    assert.match(section, /\.wf-vmerge-seg-btn--active\s*\{[^}]*border-color:\s*var\(--dsw-alias-border-l2\)/s);
    assert.match(section, /\.wf-vmerge-btn--primary:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--omnimux-accent-hover/s);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(section), false);
    assert.equal(/\brgba?\(/.test(section), false);
    assert.match(section, /@media \(max-width: 480px\)/);

    const zhKeys = Object.keys(zh).filter((k) => k.startsWith('videoMerge.'));
    assert.ok(zhKeys.length >= 23);
    for (const key of zhKeys) {
      assert.ok(key in en, `missing en key ${key}`);
      assert.equal(zh[key].includes('\u00b7'), false);
      assert.equal(en[key].includes('\u00b7'), false);
    }
  });
});
