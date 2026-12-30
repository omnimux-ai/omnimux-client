import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

function getCreateRoot() {
  return req('react-dom/client').createRoot;
}

const SAVED_GLOBALS = new Map();
const GLOBAL_KEYS = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'MutationObserver', 'HTMLElement', 'SVGElement', 'HTMLButtonElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent'];

let sharedDom = null;
let activeRoot = null;

before(() => {
  for (const key of GLOBAL_KEYS) {
    SAVED_GLOBALS.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  sharedDom = new JSDOM('<!doctype html><html><body><div class="wf-canvas-root"><div id="root"></div></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = sharedDom.window;
  globalThis.document = sharedDom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: sharedDom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  for (const k of GLOBAL_KEYS) {
    if (k === 'window' || k === 'document' || k === 'navigator' || k === 'IS_REACT_ACT_ENVIRONMENT') continue;
    if (sharedDom.window[k]) globalThis[k] = sharedDom.window[k];
  }
});

beforeEach(() => {
  const rootEl = document.getElementById('root');
  if (rootEl) rootEl.innerHTML = '';
});

afterEach(async () => {
  if (activeRoot) {
    await act(async () => { activeRoot.unmount(); });
    activeRoot = null;
  }
});

after(() => {
  if (sharedDom) {
    sharedDom.window.close();
    sharedDom = null;
  }
  for (const [key, desc] of SAVED_GLOBALS.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete globalThis[key];
  }
});

async function loadHarness() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { ImageLayerSeparationOverlay } from './src/canvas/editor/components/ImageTools/ImageLayerSeparationOverlay.tsx';
        export { ImageInlineSlotsProvider } from './src/canvas/editor/components/ImageTools/ImageInlineSlotsContext.tsx';
        export { ImageNodeInlineToolHost } from './src/canvas/editor/components/ImageTools/ImageNodeInlineToolHost.tsx';
        export { useCanvasStore } from './src/canvas/store/canvasStore.ts';
      `,
      resolveDir: pkgRoot,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['react', 'lucide-react', '@xyflow/react'],
    plugins: [{
      name: 'stubs',
      setup(build) {
        build.onResolve({ filter: /^(lucide-react|@xyflow\/react)$/ }, (args) => ({ path: args.path, namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
          if (args.path === '@xyflow/react') {
            return { contents: 'module.exports = { useStore: (fn) => fn({ transform: [0, 0, 1] }) };', loader: 'js' };
          }
          return {
            contents: `const React = require('react'); const I = (p) => React.createElement('svg', p); module.exports = { Layers: I, Redo2: I, Trash2: I, Undo2: I, X: I };`,
            loader: 'js',
          };
        });
      },
    }],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)((id) => (id === 'react' ? React : req(id)), mod, mod.exports);
  return mod.exports;
}

function makePointer(type, clientX, clientY, extra = {}) {
  const evt = new globalThis.MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0, ...extra });
  Object.defineProperty(evt, 'pointerId', { value: 1 });
  return evt;
}

test('ImageLayerSeparationOverlay renders inline slots without backdrop, supports box draw/undo/redo/delete, and submits live model params', async () => {
  const { ImageLayerSeparationOverlay, ImageInlineSlotsProvider, ImageNodeInlineToolHost, useCanvasStore } = await loadHarness();
  const rootEl = document.getElementById('root');
  activeRoot = getCreateRoot()(rootEl);

  const liveCatalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [{
      id: 'layer-live-1',
      label: 'Layer Live 1',
      visible: true,
      selectable: true,
      operations: [{
        id: 'layer_decomposition',
        listed: true,
        output: { type: 'image' },
        inputs: [],
        parameters: {
          resolution: { defaultValue: '1K', options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }] },
        },
      }],
    }],
  };

  let submitted = null;
  let closed = 0;

  const renderWithCatalog = (catalog) => act(async () => {
    useCanvasStore.setState({ catalogRuntime: catalog });
    activeRoot.render(
      React.createElement(ImageInlineSlotsProvider, null,
        React.createElement(ImageNodeInlineToolHost, { mode: 'layer_separation', slot: 'top-bar', acceptSlotPortal: true }),
        React.createElement(ImageNodeInlineToolHost, { mode: 'layer_separation', slot: 'overlay', acceptSlotPortal: true }),
        React.createElement(ImageNodeInlineToolHost, { mode: 'layer_separation', slot: 'bottom-panel', acceptSlotPortal: true }),
        React.createElement(ImageLayerSeparationOverlay, {
          open: true,
          onSubmit: (p) => { submitted = p; },
          onClose: () => { closed += 1; },
        }),
      ),
    );
  });

  // 1. Unavailable catalog disables submit with explicit banner
  await renderWithCatalog({ source: 'omnimux', text: [], image: [], video: [], audio: [], models: [] });
  assert.equal(document.body.querySelector('.wf-imgtool-backdrop'), null);
  assert.equal(rootEl.querySelectorAll('img').length, 0);
  assert.ok(rootEl.querySelector('[data-layer-separation-topbar="true"]'));
  assert.ok(rootEl.querySelector('[data-layer-separation-hint="true"]'));
  assert.ok(rootEl.querySelector('[data-layer-separation-unavailable="true"]'));
  assert.equal(rootEl.querySelector('[data-layer-separation-submit="true"]').disabled, true);

  // 2. Live catalog enables submit, draws box, supports undo/redo, resolution switch, and submit
  await renderWithCatalog(liveCatalog);
  const stage = rootEl.querySelector('[data-layer-separation-overlay="true"]');
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 });

  await act(async () => {
    stage.dispatchEvent(makePointer('pointerdown', 20, 40));
    stage.dispatchEvent(makePointer('pointermove', 100, 140));
    stage.dispatchEvent(makePointer('pointerup', 100, 140));
  });
  assert.equal(rootEl.querySelectorAll('[data-layer-separation-box]').length, 1);
  assert.equal(rootEl.querySelector('[data-layer-separation-hint="true"]'), null);

  await act(async () => { rootEl.querySelector('[data-layer-separation-undo="true"]').click(); });
  assert.equal(rootEl.querySelectorAll('[data-layer-separation-box]').length, 0);
  await act(async () => { rootEl.querySelector('[data-layer-separation-redo="true"]').click(); });
  assert.equal(rootEl.querySelectorAll('[data-layer-separation-box]').length, 1);

  await act(async () => { rootEl.querySelector('[data-layer-separation-res="2K"]').click(); });
  await act(async () => { rootEl.querySelector('[data-layer-separation-submit="true"]').click(); });
  assert.ok(submitted);
  assert.equal(submitted.model.modelId, 'layer-live-1');
  assert.equal(submitted.resolution, '2K');
  assert.equal(submitted.boxes.length, 1);
  assert.deepEqual(
    { x: submitted.boxes[0].x, y: submitted.boxes[0].y, width: submitted.boxes[0].width, height: submitted.boxes[0].height },
    { x: 0.1, y: 0.2, width: 0.4, height: 0.5 },
  );

  // Escape closes cleanly (ignoring repeat)
  await act(async () => {
    window.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true }));
  });
  assert.equal(closed, 0);
  await act(async () => {
    window.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  assert.equal(closed, 1);
});
