import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import zhDict from '../../../i18n/dict.zh.ts';
import enDict from '../../../i18n/dict.en.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');
const cssSrc = readFileSync(join(pkgRoot, 'src/canvas/theme/videoTools.css'), 'utf8');

let React;
let createRoot;
let act;

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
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
  if (!React) {
    React = req('react');
    ({ createRoot } = req('react-dom/client'));
    ({ act } = React);
  }
  return dom;
}

async function loadComponent(fileName, exportName, locale = 'zh') {
  const dict = locale === 'en' ? enDict : zhDict;
  const entry = join(here, fileName);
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
        name: 'compare-modal-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /canvasDismissLayer/ }, () => ({ path: 'dismiss', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return { contents: 'export const X = () => null; export const AlertCircle = () => null; export const ArrowLeftRight = () => null;', loader: 'js' };
            }
            if (args.path === 'i18n') {
              return { contents: `const D = ${JSON.stringify(dict)}; export const useT = () => (k) => D[k] ?? k;`, loader: 'js' };
            }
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
  return mod.exports[exportName];
}

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

describe('VideoCompareModal & VideoSlowmoCompareModal', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('dual compare swaps A/B cleanly, toggles options, guards drag-out close, restores focus, and submits', async () => {
    dom = installDom();
    const VideoCompareModal = await loadComponent('VideoCompareModal.tsx', 'VideoCompareModal', 'zh');
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const submitted = [];
    let closed = 0;
    const clips = [
      { nodeId: 'n1', videoPath: '/ws/a.mp4', label: '原片.mp4', width: 1280, height: 720, durationSeconds: 6.4 },
      { nodeId: 'n2', videoPath: '/ws/b.mp4', label: '重拍.mp4', width: 1280, height: 720, durationSeconds: 5.2 },
    ];
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoCompareModal, {
        open: true,
        clips,
        onConfirm: (ordered, draft) => submitted.push({ ordered, draft }),
        onClose: () => { closed += 1; },
      }));
    });

    assert.ok(document.querySelector('[data-testid="wf-vcompare-card-a"]').textContent.includes('原片.mp4'));
    await act(async () => { document.querySelector('[data-testid="wf-vcompare-swap-btn"]').click(); });
    assert.ok(document.querySelector('[data-testid="wf-vcompare-card-a"]').textContent.includes('重拍.mp4'));
    assert.equal(document.querySelector('[data-testid="wf-vcompare-label-a"]').value, '新版');

    const segs = Array.from(document.querySelectorAll('.wf-vcompare-seg-btn'));
    await act(async () => { segs.find((b) => b.textContent === '上下分屏').click(); });
    await act(async () => { segs.find((b) => b.textContent === '定格对齐较长').click(); });
    await act(async () => { segs.find((b) => b.textContent === '静音').click(); });

    // Drag from dialog out onto backdrop must NOT close.
    const dialog = document.querySelector('.wf-vcompare-dialog');
    const backdrop = document.querySelector('.wf-video-tools-backdrop');
    await act(async () => {
      dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(closed, 0);

    await act(async () => { document.querySelector('[data-testid="wf-vcompare-confirm-btn"]').click(); });
    assert.equal(submitted.length, 1);
    assert.deepEqual(submitted[0].ordered.map((c) => c.nodeId), ['n2', 'n1']);
    assert.equal(submitted[0].draft.layout, 'top_bottom');
    assert.equal(submitted[0].draft.durationMode, 'longest');
    assert.equal(submitted[0].draft.audioSource, 'none');

    // Escape closes and focus restores on unmount/close.
    await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })); });
    assert.equal(closed, 1);
    await act(async () => {
      root.render(React.createElement(VideoCompareModal, { open: false, clips, onConfirm: () => {}, onClose: () => {} }));
    });
    assert.equal(document.activeElement, trigger);
  });

  it('slow-mo modal validates interval bounds, updates presets, and submits draft', async () => {
    dom = installDom();
    const VideoSlowmoCompareModal = await loadComponent('VideoSlowmoCompareModal.tsx', 'VideoSlowmoCompareModal', 'en');
    const submitted = [];
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoSlowmoCompareModal, {
        open: true,
        label: 'run.mp4',
        durationSeconds: 10,
        width: 1280,
        height: 720,
        onConfirm: (draft) => submitted.push(draft),
        onClose: () => {},
      }));
    });

    assert.ok(document.querySelector('[data-testid="wf-vslowmo-summary"]').textContent.includes('14.8s'));

    const endInput = document.querySelector('[data-testid="wf-vslowmo-end"]');
    await act(async () => { setInputValue(endInput, '12'); });
    assert.equal(document.querySelector('[data-testid="wf-vslowmo-confirm-btn"]').disabled, true);
    assert.ok(document.querySelector('[data-testid="wf-vslowmo-alert"]').textContent.includes('exceeds source video duration'));

    await act(async () => { setInputValue(endInput, '5.5'); });
    const presets = Array.from(document.querySelectorAll('.wf-vcompare-preset-btn'));
    await act(async () => { presets.find((b) => b.textContent === '2x').click(); });
    await act(async () => { presets.find((b) => b.textContent === 'None').click(); });
    assert.equal(document.querySelector('[data-testid="wf-vslowmo-confirm-btn"]').disabled, false);

    await act(async () => { document.querySelector('[data-testid="wf-vslowmo-confirm-btn"]').click(); });
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].zoomFactor, 2);
    assert.equal(submitted[0].freezeSeconds, 0);
    assert.equal(submitted[0].revealEndSeconds, 5.5);
  });

  it('videoCompare CSS uses semantic tokens only and zh/en keys have parity without middot', () => {
    const start = cssSrc.indexOf('/* ==================== 视频分屏与慢放对比弹窗 (VideoCompareModal) ==================== */');
    assert.ok(start >= 0, 'missing VideoCompareModal CSS section');
    const slice = cssSrc.slice(start);
    assert.doesNotMatch(slice, /--omnimux-accent-soft|--omnimux-accent-text/);
    assert.doesNotMatch(slice, /#[0-9a-fA-F]{3,8}\b/);
    assert.doesNotMatch(slice, /rgba?\(/i);
    assert.doesNotMatch(slice, /backdrop-filter/i);
    assert.doesNotMatch(slice, /transition:\s*all\b/i);
    assert.equal(slice.includes('·'), false);

    const keys = Object.keys(zhDict).filter((k) => k.startsWith('videoCompare.') || k.startsWith('group.float.compareVideos') || k === 'pill.videoCompareSlowmo');
    assert.ok(keys.length >= 40);
    for (const k of keys) {
      assert.ok(k in enDict, `missing en key ${k}`);
      assert.equal(zhDict[k].includes('·'), false, `zh key ${k} contains middot`);
      assert.equal(enDict[k].includes('·'), false, `en key ${k} contains middot`);
    }
  });
});
