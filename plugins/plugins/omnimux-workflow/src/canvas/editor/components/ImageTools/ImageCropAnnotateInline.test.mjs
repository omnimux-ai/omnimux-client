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
const GLOBAL_KEYS = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'HTMLElement', 'SVGElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent'];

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
  for (const name of ['HTMLElement', 'SVGElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent']) {
    if (window[name]) globalThis[name] = window[name];
  }
  return dom;
}

async function bundleComponents() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { ImageCropOverlay } from './src/canvas/editor/components/ImageTools/ImageCropOverlay.tsx';
        export { ImageAnnotateOverlay } from './src/canvas/editor/components/ImageTools/ImageAnnotateOverlay.tsx';
        export { ImageInlineSlotsProvider } from './src/canvas/editor/components/ImageTools/ImageInlineSlotsContext.tsx';
        export { ImageNodeInlineToolHost } from './src/canvas/editor/components/ImageTools/ImageNodeInlineToolHost.tsx';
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
              module.exports = { Check: Icon, Pencil: Icon, Redo2: Icon, Square: Icon, Trash2: Icon, Type: Icon, Undo2: Icon, X: Icon };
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

test('ImageCropOverlay renders into node-local top-bar and overlay slots with zero modal backdrop or duplicate img', async () => {
  activeDom = installDom();
  const { ImageCropOverlay, ImageInlineSlotsProvider, ImageNodeInlineToolHost } = await bundleComponents();
  let confirmedRect = null;
  const host = document.getElementById('root');
  activeRoot = createRoot(host);
  await act(async () => {
    activeRoot.render(
      React.createElement(
        ImageInlineSlotsProvider,
        null,
        React.createElement(ImageNodeInlineToolHost, { mode: 'crop', slot: 'top-bar', acceptSlotPortal: true }),
        React.createElement(ImageNodeInlineToolHost, { mode: 'crop', slot: 'overlay', acceptSlotPortal: true }),
        React.createElement(ImageCropOverlay, {
          open: true,
          imageUrl: 'https://example.com/sample.png',
          label: 'Portrait',
          initialSize: { width: 1000, height: 800 },
          onConfirm: (r) => { confirmedRect = r; },
          onClose: () => {},
        }),
      ),
    );
  });

  assert.equal(document.querySelector('.wf-imgtool-backdrop'), null);
  assert.equal(host.querySelectorAll('img').length, 0);
  assert.ok(host.querySelector('[data-image-inline-top-bar="crop"] [data-image-crop-toolbar="true"]'));
  assert.ok(host.querySelector('[data-image-inline-overlay="crop"] [data-image-crop-overlay="true"]'));
  assert.equal(host.querySelectorAll('[data-handle]').length, 8);
  assert.equal(host.querySelector('[data-crop-pixels]')?.getAttribute('data-crop-pixels'), '800x640');

  await act(async () => {
    host.querySelector('[data-image-crop-confirm="true"]').click();
  });
  assert.ok(confirmedRect && Math.abs(confirmedRect.width - 0.8) < 1e-6);
});

test('ImageAnnotateOverlay renders inline top-bar and overlay slots without modal backdrop and saves drawn annotation', async () => {
  activeDom = installDom();
  const { ImageAnnotateOverlay, ImageInlineSlotsProvider, ImageNodeInlineToolHost } = await bundleComponents();
  let savedItems = null;
  const host = document.getElementById('root');
  activeRoot = createRoot(host);
  await act(async () => {
    activeRoot.render(
      React.createElement(
        ImageInlineSlotsProvider,
        null,
        React.createElement(ImageNodeInlineToolHost, { mode: 'annotate', slot: 'top-bar', acceptSlotPortal: true }),
        React.createElement(ImageNodeInlineToolHost, { mode: 'annotate', slot: 'overlay', acceptSlotPortal: true }),
        React.createElement(ImageAnnotateOverlay, {
          open: true,
          imageUrl: 'https://example.com/sample.png',
          label: 'Portrait',
          initialSize: { width: 800, height: 600 },
          onSave: (items) => { savedItems = items; },
          onClose: () => {},
        }),
      ),
    );
  });

  assert.equal(document.querySelector('.wf-imgtool-backdrop'), null);
  assert.equal(host.querySelectorAll('img').length, 0);
  assert.ok(host.querySelector('[data-image-inline-top-bar="annotate"] [data-image-annotate-toolbar="true"]'));
  assert.ok(host.querySelector('[data-image-inline-overlay="annotate"] [data-image-annotate-overlay="true"]'));
  const saveBtn = host.querySelector('[data-image-annotate-save="true"]');
  assert.equal(saveBtn.disabled, true);

  const board = host.querySelector('[data-image-annotate-overlay="true"]');
  board.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300 });
  await act(async () => {
    const down = new window.MouseEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, clientX: 40, clientY: 30 });
    Object.defineProperty(down, 'pointerId', { value: 1 });
    board.dispatchEvent(down);
  });
  await act(async () => {
    const move = new window.MouseEvent('pointermove', { bubbles: true, button: 0, buttons: 1, clientX: 120, clientY: 90 });
    Object.defineProperty(move, 'pointerId', { value: 1 });
    board.dispatchEvent(move);
  });
  await act(async () => {
    const up = new window.MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 120, clientY: 90 });
    Object.defineProperty(up, 'pointerId', { value: 1 });
    board.dispatchEvent(up);
  });

  assert.equal(saveBtn.disabled, false);
  await act(async () => { saveBtn.click(); });
  assert.ok(Array.isArray(savedItems) && savedItems.length >= 1);
  assert.equal(savedItems[0].type, 'brush');
});

test('ImageAnnotateOverlay Escape clears active text input before inline host closes tool session', async () => {
  activeDom = installDom();
  const { ImageAnnotateOverlay, ImageInlineSlotsProvider, ImageNodeInlineToolHost } = await bundleComponents();
  let closeCalls = 0;
  const host = document.getElementById('root');
  activeRoot = createRoot(host);
  await act(async () => {
    activeRoot.render(
      React.createElement(
        ImageInlineSlotsProvider,
        null,
        React.createElement(ImageNodeInlineToolHost, {
          mode: 'annotate',
          slot: 'overlay',
          acceptSlotPortal: true,
          onDismiss: () => { closeCalls += 1; },
        }),
        React.createElement(ImageNodeInlineToolHost, { mode: 'annotate', slot: 'top-bar', acceptSlotPortal: true }),
        React.createElement(ImageAnnotateOverlay, {
          open: true,
          imageUrl: 'https://example.com/sample.png',
          label: 'Portrait',
          initialSize: { width: 800, height: 600 },
          onSave: () => {},
          onClose: () => { closeCalls += 1; },
        }),
      ),
    );
  });

  // Switch to text tool and open inline input
  const textBtn = [...host.querySelectorAll('[data-image-annotate-toolbar="true"] button')].find(
    (b) => b.textContent?.includes('文字') || b.textContent?.toLowerCase().includes('text'),
  );
  assert.ok(textBtn);
  await act(async () => { textBtn.click(); });

  const board = host.querySelector('[data-image-annotate-overlay="true"]');
  board.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300 });
  await act(async () => {
    const down = new window.MouseEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, clientX: 50, clientY: 60 });
    Object.defineProperty(down, 'pointerId', { value: 2 });
    board.dispatchEvent(down);
  });
  assert.ok(host.querySelector('.wf-imgtool-annotate-input'));

  // First Escape closes textEntry only
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  assert.equal(host.querySelector('.wf-imgtool-annotate-input'), null);
  assert.equal(closeCalls, 0);

  // Second Escape dismisses the inline tool session
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  assert.equal(closeCalls, 1);
});

test('ImageCropOverlay preserves preset selection when initialSize updates mid-session', async () => {
  activeDom = installDom();
  const { ImageCropOverlay, ImageInlineSlotsProvider, ImageNodeInlineToolHost } = await bundleComponents();
  const host = document.getElementById('root');
  activeRoot = createRoot(host);
  const renderWithSize = (initialSize) => React.createElement(
    ImageInlineSlotsProvider,
    null,
    React.createElement(ImageNodeInlineToolHost, { mode: 'crop', slot: 'top-bar', acceptSlotPortal: true }),
    React.createElement(ImageNodeInlineToolHost, { mode: 'crop', slot: 'overlay', acceptSlotPortal: true }),
    React.createElement(ImageCropOverlay, {
      open: true,
      imageUrl: 'https://example.com/sample.png',
      label: 'Portrait',
      initialSize,
      onConfirm: () => {},
      onClose: () => {},
    }),
  );
  await act(async () => { activeRoot.render(renderWithSize(undefined)); });
  const ratioBtn = [...host.querySelectorAll('.wf-imgtool-crop-ratios button')].find((b) => b.textContent?.trim() === '1:1');
  assert.ok(ratioBtn);
  await act(async () => { ratioBtn.click(); });
  assert.equal(ratioBtn.getAttribute('aria-pressed'), 'true');
  await act(async () => { activeRoot.render(renderWithSize({ width: 1000, height: 800 })); });
  assert.equal(ratioBtn.getAttribute('aria-pressed'), 'true');
});
