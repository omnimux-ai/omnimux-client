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
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  if (!React) {
    React = req('react');
    ({ createRoot } = req('react-dom/client'));
    ({ act } = React);
  }
  return dom;
}

async function loadModal(locale = 'zh') {
  const dict = locale === 'en' ? enDict : zhDict;
  const entry = join(here, 'ImageSlideshowModal.tsx');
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
        name: 'slideshow-modal-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /canvasDismissLayer/ }, () => ({ path: 'dismiss', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: 'export const X = () => null; export const AlertCircle = () => null; export const ArrowUp = () => null; export const ArrowDown = () => null; export const Trash2 = () => null;',
                loader: 'js',
              };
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
  return mod.exports.ImageSlideshowModal;
}

function setInputValue(input, value) {
  const proto = input.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}

describe('ImageSlideshowModal', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('reorders images, enforces min-2 removal, switches options & BGM volume, guards drag-out, restores focus, and submits', async () => {
    dom = installDom();
    const ImageSlideshowModal = await loadModal('zh');
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const submitted = [];
    let closed = 0;
    const images = [
      { nodeId: 'i1', imagePath: '/ws/1.png', label: '图一.png', width: 1280, height: 720 },
      { nodeId: 'i2', imagePath: '/ws/2.png', label: '图二.png', width: 1280, height: 720 },
      { nodeId: 'i3', imagePath: '/ws/3.png', label: '图三.png', width: 1280, height: 720 },
    ];
    const audioCandidates = [
      { nodeId: 'a1', audioPath: '/ws/bgm.wav', label: '木吉他.wav', durationSeconds: 8.5 },
    ];

    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(ImageSlideshowModal, {
        open: true,
        images,
        audioCandidates,
        initialAudioNodeId: 'a1',
        onConfirm: (imgs, aud, draft) => submitted.push({ imgs, aud, draft }),
        onClose: () => { closed += 1; },
      }));
    });

    assert.ok(document.querySelector('[data-testid="wf-vslideshow-est"]').textContent.includes('5.0s'));
    assert.ok(document.querySelector('[data-testid="wf-vslideshow-volume-row"]'));

    // Move first image down and remove third image
    const firstDown = document.querySelectorAll('[data-testid="wf-vslideshow-item"]')[0].querySelectorAll('button')[1];
    await act(async () => { firstDown.click(); });
    const thirdRemove = document.querySelectorAll('[data-testid="wf-vslideshow-item"]')[2].querySelectorAll('button')[2];
    await act(async () => { thirdRemove.click(); });
    assert.equal(document.querySelectorAll('[data-testid="wf-vslideshow-item"]').length, 2);
    // Min-2 removal disabled now
    assert.equal(document.querySelectorAll('[data-testid="wf-vslideshow-item"]')[0].querySelectorAll('button')[2].disabled, true);

    // Pick transition, ratio, resolution, volume
    const pills = Array.from(document.querySelectorAll('.wf-vslideshow-pill-btn'));
    await act(async () => { pills.find((b) => b.textContent === '推进').click(); });
    await act(async () => { pills.find((b) => b.textContent === '9:16').click(); });
    await act(async () => { pills.find((b) => b.textContent === '1080p').click(); });
    await act(async () => { setInputValue(document.querySelector('[data-testid="wf-vslideshow-volume-range"]'), '60'); });

    // Drag-out backdrop guard
    const dialog = document.querySelector('.wf-vslideshow-dialog');
    const backdrop = document.querySelector('.wf-video-tools-backdrop');
    await act(async () => {
      dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(closed, 0);

    await act(async () => { document.querySelector('[data-testid="wf-vslideshow-confirm-btn"]').click(); });
    assert.equal(submitted.length, 1);
    assert.deepEqual(submitted[0].imgs.map((x) => x.nodeId), ['i2', 'i1']);
    assert.equal(submitted[0].aud.nodeId, 'a1');
    assert.equal(submitted[0].draft.transitionType, 'zoom');
    assert.equal(submitted[0].draft.aspectRatio, '9:16');
    assert.equal(submitted[0].draft.resolution, '1080p');
    assert.equal(submitted[0].draft.audioVolume, 0.6);

    await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })); });
    assert.equal(closed, 1);
    await act(async () => {
      root.render(React.createElement(ImageSlideshowModal, { open: false, images, audioCandidates, onConfirm: () => {}, onClose: () => {} }));
    });
    assert.equal(document.activeElement, trigger);
  });

  it('shows localized English alert when total duration exceeds 600s and hides volume when no BGM selected', async () => {
    dom = installDom();
    const ImageSlideshowModal = await loadModal('en');
    const images = Array.from({ length: 25 }, (_, i) => ({
      nodeId: `i${i}`,
      imagePath: `/ws/${i}.png`,
      label: `img-${i}.png`,
    }));
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(ImageSlideshowModal, {
        open: true,
        images,
        audioCandidates: [],
        onConfirm: () => {},
        onClose: () => {},
      }));
    });
    assert.equal(document.querySelector('[data-testid="wf-vslideshow-volume-row"]'), null);
    await act(async () => { setInputValue(document.querySelector('[data-testid="wf-vslideshow-dur-input"]'), '30'); });
    assert.equal(document.querySelector('[data-testid="wf-vslideshow-confirm-btn"]').disabled, true);
    const alertText = document.querySelector('[data-testid="wf-vslideshow-alert"]').textContent;
    assert.ok(alertText.includes('600s'));
    assert.equal(/[\u4e00-\u9fa5]/.test(alertText), false);
  });

  it('CSS uses semantic tokens only and zh/en i18n keys match without middot', () => {
    const start = cssSrc.indexOf('/* ==================== 多图合成配乐视频弹窗 (ImageSlideshowModal) ==================== */');
    assert.ok(start >= 0, 'missing ImageSlideshowModal CSS section');
    const slice = cssSrc.slice(start);
    assert.doesNotMatch(slice, /--omnimux-accent-soft|--omnimux-accent-text/);
    assert.doesNotMatch(slice, /#[0-9a-fA-F]{3,8}\b/);
    assert.doesNotMatch(slice, /rgba?\(/i);
    assert.doesNotMatch(slice, /backdrop-filter/i);
    assert.doesNotMatch(slice, /transition:\s*all\b/i);
    assert.equal(slice.includes('·'), false);

    const keys = Object.keys(zhDict).filter((k) => k.startsWith('imageSlideshow.') || k.startsWith('group.float.slideshow') || k === 'multiSelect.toast.needTwoReadyImages');
    assert.ok(keys.length >= 30);
    for (const k of keys) {
      assert.ok(k in enDict, `missing en key ${k}`);
      assert.equal(zhDict[k].includes('·'), false, `zh key ${k} contains middot`);
      assert.equal(enDict[k].includes('·'), false, `en key ${k} contains middot`);
    }
  });
});
