/**
 * JSDOM contract tests for inline mask/element editors and unmigrated outpaint card:
 * - ImageMaskEditorOverlay mounts in node-local inline slots with zero backdrop or duplicate <img>,
 *   uses .wf-imgtool-action-card (2 rows inpaint, compact 1 row erase with ArrowUp CTA),
 *   paints preview canvas with CSS accent token instead of #ff00b8, while MASK_GUIDE_COLOR
 *   in maskCanvasCompositor.ts remains '#ff00b8' for cloud guide fidelity.
 * - ElementEditOverlay mounts inline with zero backdrop or duplicate <img>, omits empty
 *   .wf-imgtool-el-list when marks.length === 0, exposes empty header + delete action in pill,
 *   and consumes Escape to cancel pending move-target mode before closing the inline session.
 * - OutpaintOverlay mounts inline with top ratio bar, 8-handle expansion frame, zero backdrop or duplicate <img>, and 2-row action card with labeled CTA.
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
  const dom = new JSDOM('<!doctype html><html><head><style>.wf-canvas-root { --dsw-alias-state-done-primary: #6757e7; }</style></head><body><div class="wf-canvas-root"><div id="root"></div></div></body></html>', {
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
        export { ImageInlineSlotsProvider } from './src/canvas/editor/components/ImageTools/ImageInlineSlotsContext.tsx';
        export { ImageNodeInlineToolHost } from './src/canvas/editor/components/ImageTools/ImageNodeInlineToolHost.tsx';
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
    external: ['react', 'react-dom', 'react-dom/client', 'lucide-react', '@xyflow/react'],
    plugins: [{
      name: 'stubs',
      setup(build) {
        build.onResolve({ filter: /^(lucide-react|@xyflow\/react)$/ }, (args) => ({
          path: args.path,
          namespace: 'stub',
        }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
          if (args.path === '@xyflow/react') {
            return { contents: 'module.exports = { useStore: (fn) => fn({ transform: [0, 0, 1] }) };', loader: 'js' };
          }
          return {
            contents: `
              const React = require('react');
              const Icon = (p) => React.createElement('svg', p);
              module.exports = {
                ArrowUp: Icon, Brush: Icon, Crosshair: Icon, Eraser: Icon, Move: Icon,
                Pencil: Icon, Redo2: Icon, Sparkles: Icon, Square: Icon, Trash2: Icon, Undo2: Icon, X: Icon,
              };
            `,
            loader: 'js',
          };
        });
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

function wrapInline(mod, mode, child, onDismiss = () => {}) {
  return React.createElement(
    mod.ImageInlineSlotsProvider,
    null,
    React.createElement(mod.ImageNodeInlineToolHost, { mode, slot: 'top-bar', acceptSlotPortal: true }),
    React.createElement(mod.ImageNodeInlineToolHost, { mode, slot: 'overlay', acceptSlotPortal: true, onDismiss }),
    React.createElement(mod.ImageNodeInlineToolHost, { mode, slot: 'bottom-panel', acceptSlotPortal: true }),
    child,
  );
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

test('ImageMaskEditorOverlay renders inline with CSS accent tint, preserves #ff00b8 cloud export, and switches erase/inpaint cards', async () => {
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

  const mod = await bundleOverlays();
  const { ImageMaskEditorOverlay, MASK_GUIDE_COLOR, useCanvasStore } = mod;
  assert.equal(MASK_GUIDE_COLOR, '#ff00b8', 'cloud guide export color must stay #ff00b8');
  useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

  const host = document.getElementById('root');
  activeRoot = createRoot(host);

  await act(async () => {
    activeRoot.render(
      wrapInline(
        mod,
        'inpaint',
        React.createElement(ImageMaskEditorOverlay, {
          open: true,
          variant: 'inpaint',
          imageUrl: 'data:image/png;base64,AAAA',
          initialSize: { width: 400, height: 400 },
          onSubmit: () => {},
          onError: () => {},
          onClose: () => {},
        }),
      ),
    );
  });

  assert.equal(document.querySelector('.wf-imgtool-backdrop'), null);
  assert.equal(host.querySelectorAll('img').length, 0);
  assert.ok(host.querySelector('[data-image-inline-top-bar="inpaint"] [data-image-mask-toolbar="inpaint"]'));
  assert.ok(host.querySelector('[data-image-inline-overlay="inpaint"] [data-image-mask-overlay="inpaint"]'));
  const inpaintPanel = host.querySelector('[data-image-inline-bottom-panel="inpaint"] .wf-imgtool-action-card');
  assert.ok(inpaintPanel);
  assert.ok(inpaintPanel.querySelector('.wf-imgtool-action-card__input'), 'inpaint has full-width prompt input row');
  assert.ok(inpaintPanel.querySelector('.wf-imgtool-action-card__row .wf-imgtool-action-card__params'));

  const stage = host.querySelector('[data-image-mask-overlay="inpaint"]');
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 400 });
  stage.setPointerCapture = () => {};

  await act(async () => {
    stage.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 100, clientY: 100 }));
  });
  assert.ok(capturedFillStyles.length > 0, 'preview canvas should draw stroke');
  assert.ok(capturedFillStyles.every((c) => c.toLowerCase() !== '#ff00b8'), 'live preview must not paint glaring magenta');
  assert.ok(capturedFillStyles.some((c) => c.toLowerCase().includes('6757e7')), 'live preview resolves --dsw-alias-state-done-primary');

  await act(async () => {
    activeRoot.render(
      wrapInline(
        mod,
        'erase',
        React.createElement(ImageMaskEditorOverlay, {
          open: true,
          variant: 'erase',
          imageUrl: 'data:image/png;base64,AAAA',
          initialSize: { width: 400, height: 400 },
          onSubmit: () => {},
          onError: () => {},
          onClose: () => {},
        }),
      ),
    );
  });
  assert.equal(host.querySelector('.wf-imgtool-action-card__input'), null, 'erase mode omits prompt row');
  assert.ok(host.querySelector('[data-image-mask-panel="erase"].wf-imgtool-action-card--compact'), 'erase uses compact single-row card');
  assert.ok(host.querySelector('[data-image-mask-panel="erase"] .wf-imgtool-btn--square'), 'erase uses compact ArrowUp submit button');
});

test('ElementEditOverlay renders inline with empty status header, omits empty list, supports action pill delete, and handles move-target Escape first', async () => {
  activeDom = installDom();
  const mod = await bundleOverlays();
  const { ElementEditOverlay, useCanvasStore } = mod;
  useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

  let dismissCount = 0;
  const host = document.getElementById('root');
  activeRoot = createRoot(host);
  await act(async () => {
    activeRoot.render(
      wrapInline(
        mod,
        'element_edit',
        React.createElement(ElementEditOverlay, {
          open: true,
          imageUrl: 'data:image/png;base64,AAAA',
          onSubmit: () => {},
          onError: () => {},
          onClose: () => { dismissCount += 1; },
        }),
        () => { dismissCount += 1; },
      ),
    );
  });

  assert.equal(document.querySelector('.wf-imgtool-backdrop'), null);
  assert.equal(host.querySelectorAll('img').length, 0);
  assert.ok(host.querySelector('[data-image-inline-top-bar="element_edit"] [data-image-element-edit-toolbar="true"]'));
  const panel = host.querySelector('[data-image-inline-bottom-panel="element_edit"] .wf-imgtool-action-card');
  assert.ok(panel);
  assert.equal(panel.querySelector('.wf-imgtool-el-list'), null, 'empty mark list must not render');
  assert.ok(panel.querySelector('.wf-imgtool-el-empty-head'), 'empty header renders when marks.length === 0');
  assert.ok(panel.querySelector('.wf-imgtool-action-card__row .wf-imgtool-action-card__params'));

  // Add a point mark and switch to move target mode
  const stage = host.querySelector('[data-image-element-edit-overlay="true"]');
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 });
  await act(async () => {
    stage.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 120, clientY: 90 }));
  });
  assert.equal(panel.querySelectorAll('.wf-imgtool-el-row').length, 1);

  const pill = stage.querySelector('.wf-imgtool-el-action-pill');
  assert.ok(pill);
  assert.match(pill.getAttribute('style') ?? '', /min\(104px, 50%\)/);
  const moveBtn = [...pill.querySelectorAll('button')].find((b) => b.textContent?.includes('移动') || b.textContent?.toLowerCase().includes('move'));
  assert.ok(moveBtn);
  await act(async () => { moveBtn.click(); });

  // IME composing, keyCode 229, and repeat Escape must not cancel move mode or close session
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true }));
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true, cancelable: true }));
  });
  assert.equal(dismissCount, 0);
  assert.ok(panel.querySelector('.wf-imgtool-el-move-hint')?.textContent?.includes('点击'), 'move-target prompt remains active after IME/repeat Escape');

  // First real Escape exits move-target selection only
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  assert.equal(dismissCount, 0);

  // Action pill delete removes mark
  const pillDeleteBtn = pill.querySelector('.wf-imgtool-icon-btn');
  assert.ok(pillDeleteBtn);
  await act(async () => { pillDeleteBtn.click(); });
  assert.equal(panel.querySelector('.wf-imgtool-el-list'), null);

  // Second Escape dismisses inline tool session
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  assert.equal(dismissCount, 1);
});

test('ImageMaskEditorOverlay falls back to stage rect when initialSize is absent and aborts compositing on unmount', async () => {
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
      get fillStyle() { return capturedFillStyles.at(-1) ?? ''; },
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
  const imageLoads = [];
  const savedImageDesc = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  class FakeImage {
    set src(_v) {
      imageLoads.push(() => {
        this.naturalWidth = 400;
        this.naturalHeight = 300;
        this.onload?.();
      });
    }
  }
  globalThis.Image = FakeImage;
  window.Image = FakeImage;
  const savedFetchDesc = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  globalThis.fetch = async () => ({
    ok: true,
    blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
  });

  try {
    const mod = await bundleOverlays();
    const { ImageMaskEditorOverlay, useCanvasStore } = mod;
    useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

    let submitted = 0;
    const errors = [];
    const host = document.getElementById('root');
    activeRoot = createRoot(host);
    await act(async () => {
      activeRoot.render(
        wrapInline(
          mod,
          'erase',
          React.createElement(ImageMaskEditorOverlay, {
            open: true,
            variant: 'erase',
            imageUrl: 'data:image/png;base64,AAAA',
            onSubmit: () => { submitted += 1; },
            onError: (msg) => { errors.push(String(msg)); },
            onClose: () => {},
          }),
        ),
      );
    });

    const stage = host.querySelector('[data-image-mask-overlay="erase"]');
    stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 240 });
    stage.setPointerCapture = () => {};

    await act(async () => {
      stage.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 80, clientY: 60 }));
    });
    await act(async () => {
      stage.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0, buttons: 0, clientX: 120, clientY: 90 }));
    });
    assert.ok(capturedFillStyles.length > 0, 'bounding-rect fallback should allow drawing without initialSize');

    const submitBtn = host.querySelector('[data-image-mask-panel="erase"] .wf-imgtool-btn--square');
    assert.equal(submitBtn.disabled, false);

    const loadsBeforeSubmit = imageLoads.length;
    await act(async () => { submitBtn.click(); });
    // Flush microtasks until compositing creates its Image instance (if any)
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const compositeLoad = imageLoads.length > loadsBeforeSubmit ? imageLoads.at(-1) : null;
    assert.ok(compositeLoad, 'compositing must start an image load before unmount');
    // Unmount before compositing completes, then resolve deferred image load
    await act(async () => {
      activeRoot.unmount();
      activeRoot = null;
    });
    await act(async () => { compositeLoad(); });
    assert.equal(submitted, 0, 'unmounted compositing must not invoke onSubmit');
    assert.equal(errors.length, 0, 'unmounted compositing must not invoke onError');
  } finally {
    if (savedImageDesc) Object.defineProperty(globalThis, 'Image', savedImageDesc);
    else delete globalThis.Image;
    if (savedFetchDesc) Object.defineProperty(globalThis, 'fetch', savedFetchDesc);
    else delete globalThis.fetch;
  }
});

test('OutpaintOverlay renders inline with top ratio bar, 8 handles, and 2-row bottom action card with labeled CTA', async () => {
  activeDom = installDom();
  const mod = await bundleOverlays();
  const { OutpaintOverlay, useCanvasStore } = mod;
  useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

  const host = document.getElementById('root');
  activeRoot = createRoot(host);
  await act(async () => {
    activeRoot.render(
      wrapInline(
        mod,
        'outpaint',
        React.createElement(OutpaintOverlay, {
          open: true,
          imageUrl: 'data:image/png;base64,AAAA',
          initialSize: { width: 800, height: 600 },
          onSubmit: () => {},
          onError: () => {},
          onClose: () => {},
        }),
      ),
    );
  });

  assert.equal(document.querySelector('.wf-imgtool-backdrop'), null);
  assert.equal(host.querySelectorAll('img').length, 0);
  const topBar = host.querySelector('[data-image-inline-top-bar="outpaint"] [data-image-outpaint-toolbar="true"]');
  assert.ok(topBar, 'top bar must exist');
  assert.ok(topBar.querySelector('.wf-imgtool-mask-title'), 'title must appear in top bar');
  assert.ok(topBar.querySelector('.wf-imgtool-crop-ratios'), 'ratio presets must appear in top bar');
  assert.equal(host.querySelectorAll('[data-outpaint-handle]').length, 8, 'all 8 expansion handles must render');

  const card = host.querySelector('[data-image-inline-bottom-panel="outpaint"] [data-image-outpaint-panel="true"]');
  assert.ok(card, 'bottom action card must exist');
  assert.ok(card.querySelector('.wf-imgtool-action-card__input'), 'prompt input must sit on row 1');
  const submitBtn = card.querySelector('.wf-imgtool-btn--primary');
  assert.ok(submitBtn?.textContent?.trim().length > 0, 'outpaint CTA must show visible label');
  assert.equal(submitBtn.disabled, true, 'zero expansion keeps submit disabled');
});

test('OutpaintOverlay preserves selected ratio margins across initialSize updates and aborts compositing on unmount', async () => {
  activeDom = installDom();
  const imageLoads = [];
  const prevGlobalImage = globalThis.Image;
  const prevWindowImage = window.Image;
  class FakeImage {
    set src(_v) {
      imageLoads.push(() => {
        this.naturalWidth = 800;
        this.naturalHeight = 600;
        this.onload?.();
      });
    }
  }
  globalThis.Image = FakeImage;
  window.Image = FakeImage;
  const prevGlobalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
  });

  try {
    const mod = await bundleOverlays();
    const { OutpaintOverlay, useCanvasStore } = mod;
    useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

    let submitted = 0;
    const errors = [];
    const host = document.getElementById('root');
    activeRoot = createRoot(host);
    const renderOutpaint = (initialSize) => wrapInline(
      mod,
      'outpaint',
      React.createElement(OutpaintOverlay, {
        open: true,
        imageUrl: 'data:image/png;base64,AAAA',
        initialSize,
        onSubmit: () => { submitted += 1; },
        onError: (msg) => { errors.push(String(msg)); },
        onClose: () => {},
      }),
    );

    await act(async () => {
      activeRoot.render(renderOutpaint({ width: 800, height: 600 }));
    });

    const ratio16x9 = [...host.querySelectorAll('.wf-imgtool-crop-ratios button')].find(
      (btn) => btn.textContent?.trim() === '16:9',
    );
    assert.ok(ratio16x9, '16:9 ratio preset must exist');
    await act(async () => { ratio16x9.click(); });
    assert.equal(ratio16x9.getAttribute('aria-pressed'), 'true');
    const submitBtn = host.querySelector('[data-image-outpaint-panel="true"] .wf-imgtool-btn--primary');
    assert.equal(submitBtn.disabled, false, 'non-zero expansion enables submit');

    // Updating initialSize mid-session must not wipe selected ratio or margins
    await act(async () => {
      activeRoot.render(renderOutpaint({ width: 1000, height: 750 }));
    });
    assert.equal(ratio16x9.getAttribute('aria-pressed'), 'true');
    assert.equal(submitBtn.disabled, false);

    // Abort in-flight compositing on unmount without invoking onSubmit or onError
    const loadsBeforeSubmit = imageLoads.length;
    await act(async () => { submitBtn.click(); });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const compositeLoad = imageLoads.length > loadsBeforeSubmit ? imageLoads.at(-1) : null;
    assert.ok(compositeLoad, 'outpaint compositing must start an image load before unmount');
    await act(async () => {
      activeRoot.unmount();
      activeRoot = null;
    });
    await act(async () => { compositeLoad(); });
    assert.equal(submitted, 0, 'unmounted outpaint compositing must not invoke onSubmit');
    assert.equal(errors.length, 0, 'unmounted outpaint compositing must not invoke onError');
  } finally {
    if (prevGlobalImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevGlobalImage;
    window.Image = prevWindowImage;
    if (prevGlobalFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevGlobalFetch;
  }
});
