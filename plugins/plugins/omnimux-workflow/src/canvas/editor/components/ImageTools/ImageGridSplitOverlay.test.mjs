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
const GLOBAL_KEYS = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'HTMLElement', 'SVGElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent'];

function installDom() {
  for (const key of GLOBAL_KEYS) {
    if (!SAVED_GLOBALS.has(key)) {
      SAVED_GLOBALS.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
  }
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const name of ['HTMLElement', 'SVGElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent']) {
    if (window[name]) globalThis[name] = window[name];
  }
  return dom;
}

async function bundleComponents() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { ImageGridSplitOverlay } from './src/canvas/editor/components/ImageTools/ImageGridSplitOverlay.tsx';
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
              module.exports = { Check: Icon, ChevronDown: Icon, Group: Icon, Maximize2: Icon, Send: Icon, X: Icon };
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

function makeUpscaleCatalog() {
  return {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [{
      id: 'upscaler-live',
      label: 'Live Upscaler',
      visible: true,
      selectable: true,
      operations: [{
        id: 'image_upscale',
        listed: true,
        output: { type: 'image' },
        inputs: [],
        parameters: {
          resolution: {
            options: [
              { value: '2K', label: '2K' },
              { value: '4K', label: '4K' },
            ],
          },
        },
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

test('ImageGridSplitOverlay renders selectable inline cells, toggles count, disables actions at 0, and gates upscale by live catalog', async () => {
  activeDom = installDom();
  const { ImageGridSplitOverlay, ImageInlineSlotsProvider, ImageNodeInlineToolHost, useCanvasStore } = await bundleComponents();
  useCanvasStore.setState({ catalogRuntime: { source: 'omnimux', text: [], image: [], video: [], audio: [], models: [] } });

  const confirmed = [];
  const host = document.getElementById('root');
  activeRoot = createRoot(host);
  await act(async () => {
    activeRoot.render(
      React.createElement(
        ImageInlineSlotsProvider,
        null,
        React.createElement(ImageNodeInlineToolHost, { mode: 'grid_split', slot: 'overlay', acceptSlotPortal: true }),
        React.createElement(ImageNodeInlineToolHost, { mode: 'grid_split', slot: 'bottom-panel', acceptSlotPortal: true }),
        React.createElement(ImageGridSplitOverlay, {
          open: true,
          rows: 2,
          cols: 2,
          onConfirm: (p) => confirmed.push(p),
          onClose: () => {},
        }),
      ),
    );
  });

  assert.equal(document.querySelector('.wf-imgtool-backdrop'), null);
  assert.equal(host.querySelectorAll('[data-grid-tile-index]').length, 4);
  assert.equal(host.querySelector('[data-image-gridsplit-count]').getAttribute('data-image-gridsplit-count'), '4');
  assert.equal(host.querySelector('[data-image-gridsplit-upscale]').disabled, true);

  // Deselect tile 0 and tile 2 -> 2 left (canGroup true)
  await act(async () => {
    host.querySelector('[data-grid-tile-index="0"]').click();
    host.querySelector('[data-grid-tile-index="2"]').click();
  });
  assert.equal(host.querySelector('[data-image-gridsplit-count]').getAttribute('data-image-gridsplit-count'), '2');

  // Create group with subset [1, 3]
  await act(async () => {
    host.querySelector('[data-image-gridsplit-group]').click();
  });
  assert.equal(confirmed.length, 1);
  assert.deepEqual(confirmed[0].selectedIndices, [1, 3]);
  assert.equal(confirmed[0].createGroup, true);

  // Deselect down to 1 tile -> createGroup disabled, sendToCanvas still enabled
  await act(async () => {
    host.querySelector('[data-grid-tile-index="1"]').click();
  });
  assert.equal(host.querySelector('[data-image-gridsplit-count]').getAttribute('data-image-gridsplit-count'), '1');
  assert.equal(host.querySelector('[data-image-gridsplit-group]').disabled, true);
  assert.equal(host.querySelector('[data-image-gridsplit-send]').disabled, false);

  // Deselect last tile -> all actions disabled
  await act(async () => {
    host.querySelector('[data-grid-tile-index="3"]').click();
  });
  assert.equal(host.querySelector('[data-image-gridsplit-count]').getAttribute('data-image-gridsplit-count'), '0');
  assert.equal(host.querySelector('[data-image-gridsplit-group]').disabled, true);
  assert.equal(host.querySelector('[data-image-gridsplit-send]').disabled, true);
});

test('ImageGridSplitOverlay Escape closes upscale menu before dismissing session and passes live upscale model', async () => {
  activeDom = installDom();
  const { ImageGridSplitOverlay, ImageInlineSlotsProvider, ImageNodeInlineToolHost, useCanvasStore } = await bundleComponents();
  useCanvasStore.setState({ catalogRuntime: makeUpscaleCatalog() });

  let closes = 0;
  const confirmed = [];
  const host = document.getElementById('root');
  activeRoot = createRoot(host);
  await act(async () => {
    activeRoot.render(
      React.createElement(
        ImageInlineSlotsProvider,
        null,
        React.createElement(ImageNodeInlineToolHost, {
          mode: 'grid_split',
          slot: 'overlay',
          acceptSlotPortal: true,
          onDismiss: () => { closes += 1; },
        }),
        React.createElement(ImageNodeInlineToolHost, { mode: 'grid_split', slot: 'bottom-panel', acceptSlotPortal: true }),
        React.createElement(ImageGridSplitOverlay, {
          open: true,
          rows: 2,
          cols: 2,
          onConfirm: (p) => confirmed.push(p),
          onClose: () => { closes += 1; },
        }),
      ),
    );
  });

  const upscaleBtn = host.querySelector('[data-image-gridsplit-upscale]');
  assert.equal(upscaleBtn.disabled, false);
  await act(async () => { upscaleBtn.click(); });
  assert.ok(host.querySelector('[data-image-gridsplit-upscale-menu]'));

  // 1st Escape closes menu only
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  assert.equal(host.querySelector('[data-image-gridsplit-upscale-menu]'), null);
  assert.equal(closes, 0);

  // Re-open menu, deselect all tiles -> menu auto-closes
  await act(async () => { upscaleBtn.click(); });
  assert.ok(host.querySelector('[data-image-gridsplit-upscale-menu]'));
  await act(async () => {
    for (const i of [0, 1, 2, 3]) host.querySelector(`[data-grid-tile-index="${i}"]`).click();
  });
  assert.equal(host.querySelector('[data-image-gridsplit-upscale-menu]'), null);
  // Restore tile 0 and confirm 4K upscale
  await act(async () => { host.querySelector('[data-grid-tile-index="0"]').click(); });
  await act(async () => { upscaleBtn.click(); });
  await act(async () => {
    host.querySelector('[data-image-gridsplit-upscale-option="upscaler-live:4K"]').click();
  });
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].upscale?.model.modelId, 'upscaler-live');
  assert.deepEqual(confirmed[0].upscale?.validatedParams, { resolution: '4K' });

  // 2nd Escape after menu closed dismisses the session
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  assert.equal(closes, 1);
});
