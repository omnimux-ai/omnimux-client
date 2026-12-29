/**
 * JSDOM contract tests for PR 3 mask preview tint and unified floating action cards:
 * - ImageMaskEditorOverlay uses .wf-imgtool-action-card (2 rows inpaint, 1 row erase),
 *   paints preview canvas with CSS accent token instead of #ff00b8, while MASK_GUIDE_COLOR
 *   in maskCanvasCompositor.ts remains '#ff00b8' for cloud guide fidelity.
 * - ElementEditOverlay omits empty .wf-imgtool-el-list when marks.length === 0 and uses .wf-imgtool-action-card__row.
 * - OutpaintOverlay renders a top ratio bar and 2-row bottom .wf-imgtool-action-card with labeled CTA.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { createRoot } = req('react-dom/client');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

const SAVED_GLOBALS = new Map();
const GLOBAL_KEYS = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'MutationObserver', 'HTMLElement', 'SVGElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent'];

function installDom() {
  for (const key of GLOBAL_KEYS) {
    if (!SAVED_GLOBALS.has(key)) {
      SAVED_GLOBALS.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
  }
  const dom = new JSDOM('<!doctype html><html><head><style>.wf-canvas-root { --dsw-alias-state-done-primary: #6757e7; }</style></head><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const name of ['MutationObserver', 'HTMLElement', 'SVGElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent']) {
    if (window[name]) globalThis[name] = window[name];
  }
  return dom;
}

async function bundleOverlays() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { ImageMaskEditorOverlay } from './src/canvas/editor/components/ImageTools/ImageMaskEditorOverlay.tsx';
        export { ElementEditOverlay } from './src/canvas/editor/components/ImageTools/ElementEditOverlay.tsx';
        export { OutpaintOverlay } from './src/canvas/editor/components/ImageTools/OutpaintOverlay.tsx';
        export { MASK_GUIDE_COLOR } from './src/canvas/editor/components/ImageTools/maskCanvasCompositor.ts';
        export { useCanvasStore } from './src/canvas/store/canvasStore.ts';
      `,
      resolveDir: pkgRoot,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    plugins: [{
      name: 'stub-lucide',
      setup(build) {
        build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide-stub', namespace: 'lucide-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'lucide-stub' }, () => ({
          contents: `
            const React = require('react');
            const Icon = (p) => React.createElement('svg', p);
            module.exports = {
              ArrowUp: Icon, Brush: Icon, Crosshair: Icon, Eraser: Icon, Move: Icon,
              Pencil: Icon, Redo2: Icon, Sparkles: Icon, Square: Icon, Trash2: Icon, Undo2: Icon, X: Icon,
            };
          `,
          loader: 'js',
        }));
      },
    }],
  });
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', built.outputFiles[0].text);
  fn((id) => (id === 'react' ? React : req(id)), mod, mod.exports);
  return mod.exports;
}

function makeEditCatalog() {
  return {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [{
      id: 'edit-model-1',
      label: 'Edit Model 1',
      visible: true,
      selectable: true,
      operations: [{
        id: 'image_to_image',
        listed: true,
        output: { type: 'image' },
        inputs: [],
        parameters: {},
      }],
    }],
  };
}

let activeDom = null;
let activeRoot = null;

afterEach(() => {
  if (activeRoot) {
    act(() => { activeRoot.unmount(); });
    activeRoot = null;
  }
  if (activeDom) {
    activeDom.window.close();
    activeDom = null;
  }
  for (const [key, desc] of SAVED_GLOBALS.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete globalThis[key];
  }
  SAVED_GLOBALS.clear();
});

test('ImageMaskEditorOverlay uses CSS accent tint on preview canvas, preserves #ff00b8 cloud export, and uses unified action card', async () => {
  activeDom = installDom();
  const capturedFillStyles = [];
  window.HTMLCanvasElement.prototype.getContext = function getContext() {
    return {
      globalCompositeOperation: 'source-over',
      strokeStyle: '',
      lineWidth: 0,
      lineCap: 'round',
      lineJoin: 'round',
      set fillStyle(v) { capturedFillStyles.push(String(v)); },
      get fillStyle() { return capturedFillStyles[capturedFillStyles.length - 1] ?? ''; },
      clearRect() {},
      fillRect() {},
      beginPath() {},
      arc() {},
      fill() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
    };
  };

  const { ImageMaskEditorOverlay, MASK_GUIDE_COLOR, useCanvasStore } = await bundleOverlays();
  assert.equal(MASK_GUIDE_COLOR, '#ff00b8', 'cloud guide export color must stay #ff00b8');
  useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

  const host = document.getElementById('root');
  activeRoot = createRoot(host);

  await act(async () => {
    activeRoot.render(React.createElement(ImageMaskEditorOverlay, {
      open: true,
      variant: 'inpaint',
      imageUrl: 'data:image/png;base64,AAAA',
      onSubmit: () => {},
      onError: () => {},
      onClose: () => {},
    }));
  });

  const backdrop = document.body.querySelector('.wf-imgtool-backdrop');
  assert.ok(backdrop.querySelector('.wf-imgtool-action-card'));
  assert.ok(backdrop.querySelector('.wf-imgtool-action-card__input'), 'inpaint has full-width prompt input row');
  assert.ok(backdrop.querySelector('.wf-imgtool-action-card__row .wf-imgtool-action-card__params'));

  const img = backdrop.querySelector('img.wf-imgtool-crop-img');
  Object.defineProperty(img, 'naturalWidth', { value: 400, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: 400, configurable: true });
  const stage = backdrop.querySelector('.wf-imgtool-annotate-board');
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 400 });
  stage.setPointerCapture = () => {};

  await act(async () => {
    img.dispatchEvent(new window.Event('load'));
  });
  await act(async () => {
    stage.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 100, clientY: 100 }));
  });
  assert.ok(capturedFillStyles.length > 0, 'preview canvas should draw stroke');
  assert.ok(capturedFillStyles.every((c) => c.toLowerCase() !== '#ff00b8'), 'live preview must not paint glaring magenta');
  assert.ok(capturedFillStyles.some((c) => c.toLowerCase().includes('6757e7')), 'live preview resolves --dsw-alias-state-done-primary');

  await act(async () => {
    activeRoot.render(React.createElement(ImageMaskEditorOverlay, {
      open: true,
      variant: 'erase',
      imageUrl: 'data:image/png;base64,AAAA',
      onSubmit: () => {},
      onError: () => {},
      onClose: () => {},
    }));
  });
  assert.equal(document.body.querySelector('.wf-imgtool-action-card__input'), null, 'erase mode omits prompt row');
});

test('ElementEditOverlay omits empty list when zero marks and renders action card row', async () => {
  activeDom = installDom();
  const { ElementEditOverlay, useCanvasStore } = await bundleOverlays();
  useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

  activeRoot = createRoot(document.getElementById('root'));
  await act(async () => {
    activeRoot.render(React.createElement(ElementEditOverlay, {
      open: true,
      imageUrl: 'data:image/png;base64,AAAA',
      onSubmit: () => {},
      onError: () => {},
      onClose: () => {},
    }));
  });

  const backdrop = document.body.querySelector('.wf-imgtool-backdrop');
  assert.ok(backdrop.querySelector('.wf-imgtool-action-card'));
  assert.equal(backdrop.querySelector('.wf-imgtool-el-list'), null, 'empty mark list must not render');
  assert.ok(backdrop.querySelector('.wf-imgtool-action-card__row .wf-imgtool-action-card__params'));
});

test('OutpaintOverlay renders top ratio bar and 2-row bottom action card with labeled CTA', async () => {
  activeDom = installDom();
  const { OutpaintOverlay, useCanvasStore } = await bundleOverlays();
  useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

  activeRoot = createRoot(document.getElementById('root'));
  await act(async () => {
    activeRoot.render(React.createElement(OutpaintOverlay, {
      open: true,
      imageUrl: 'data:image/png;base64,AAAA',
      onSubmit: () => {},
      onError: () => {},
      onClose: () => {},
    }));
  });

  const backdrop = document.body.querySelector('.wf-imgtool-backdrop');
  const topBar = backdrop.querySelector('.wf-imgtool-crop-bar');
  assert.ok(topBar, 'top bar must exist');
  assert.ok(topBar.querySelector('.wf-imgtool-mask-title'), 'title must appear in top bar');
  assert.ok(topBar.querySelector('.wf-imgtool-crop-ratios'), 'ratio presets must move to top bar');

  const card = backdrop.querySelector('.wf-imgtool-action-card');
  assert.ok(card, 'bottom action card must exist');
  assert.ok(card.querySelector('.wf-imgtool-action-card__input'), 'prompt input must sit on row 1');
  const submitBtn = card.querySelector('.wf-imgtool-btn--primary');
  assert.ok(submitBtn?.textContent?.trim().length > 0, 'outpaint CTA must show visible label');
});
