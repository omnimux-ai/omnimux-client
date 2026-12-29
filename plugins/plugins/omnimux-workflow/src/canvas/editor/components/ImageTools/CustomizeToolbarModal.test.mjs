/**
 * JSDOM DOM contract test for CustomizeToolbarModal:
 * - Portals directly onto document.body (not a nested .wf-canvas-root) with wf-canvas-root token scope.
 * - Supports drag-and-drop reordering and persists the reordered IDs on save.
 * - Reset button restores the updated default pinned tools list without duplicate replace.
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

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div class="wf-canvas-root" id="canvas-trap"></div><div id="root"></div></body></html>', {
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

function createDragEvent(type) {
  const ev = new window.Event(type, { bubbles: true, cancelable: true });
  const store = new Map();
  Object.defineProperty(ev, 'dataTransfer', {
    value: {
      effectAllowed: 'none',
      dropEffect: 'none',
      setData: (k, v) => store.set(k, v),
      getData: (k) => store.get(k) ?? '',
    },
  });
  return ev;
}

async function bundleHarness() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { CustomizeToolbarModal } from './src/canvas/editor/components/ImageTools/CustomizeToolbarModal.tsx';
        export { DEFAULT_PINNED_IMAGE_TOOL_IDS } from './src/shared/imageTools/registry.ts';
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
            module.exports = { ArrowLeft: Icon, ArrowRight: Icon, GripVertical: Icon, Plus: Icon, RotateCcw: Icon, X: Icon };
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
});

test('CustomizeToolbarModal portals to document.body, reorders via drag-and-drop, and resets to defaults', async () => {
  activeDom = installDom();
  const { CustomizeToolbarModal, DEFAULT_PINNED_IMAGE_TOOL_IDS } = await bundleHarness();
  const host = document.getElementById('root');
  activeRoot = createRoot(host);

  let savedIds = null;
  let closedCount = 0;

  await act(async () => {
    activeRoot.render(React.createElement(CustomizeToolbarModal, {
      open: true,
      pinnedIds: ['element_edit', 'hd_upscale', 'multi_angle', 'grid_split'],
      onSave: (ids) => { savedIds = ids; },
      onClose: () => { closedCount += 1; },
    }));
  });

  const canvasTrap = document.getElementById('canvas-trap');
  assert.equal(canvasTrap.children.length, 0, 'modal must not mount inside nested .wf-canvas-root');

  const backdrop = document.body.querySelector('.wf-imgtool-backdrop');
  assert.ok(backdrop, 'backdrop must render on document.body');
  assert.equal(backdrop.parentElement, document.body);
  assert.ok(backdrop.classList.contains('wf-canvas-root'), 'backdrop must carry wf-canvas-root for tokens');

  assert.ok(backdrop.querySelector('.wf-imgtool-slot-pill-preview'), 'pill preview frame must exist');
  assert.ok(backdrop.querySelector('.wf-imgtool-slot-more-tail'), 'more preview indicator must exist');

  const firstChip = backdrop.querySelector('[data-tool-id="element_edit"]');
  const thirdChip = backdrop.querySelector('[data-tool-id="multi_angle"]');
  assert.ok(firstChip && thirdChip);

  await act(async () => {
    firstChip.dispatchEvent(createDragEvent('dragstart'));
    thirdChip.dispatchEvent(createDragEvent('dragenter'));
    thirdChip.dispatchEvent(createDragEvent('dragover'));
    thirdChip.dispatchEvent(createDragEvent('drop'));
  });

  const saveBtn = backdrop.querySelector('.wf-imgtool-btn--primary');
  assert.ok(saveBtn);
  await act(async () => {
    saveBtn.click();
  });

  assert.deepEqual(savedIds, ['hd_upscale', 'multi_angle', 'element_edit', 'grid_split']);
  assert.equal(closedCount, 1);

  await act(async () => {
    activeRoot.render(React.createElement(CustomizeToolbarModal, {
      open: true,
      pinnedIds: ['element_edit', 'hd_upscale', 'multi_angle'],
      onSave: (ids) => { savedIds = ids; },
      onClose: () => { closedCount += 1; },
    }));
  });

  const chipBtns = document.body.querySelectorAll('[data-tool-id="element_edit"] .wf-imgtool-chip-btn');
  assert.equal(chipBtns.length, 3);
  assert.equal(chipBtns[0].getAttribute('draggable'), 'false');
  await act(async () => {
    chipBtns[1].click();
  });
  await act(async () => {
    document.body.querySelector('.wf-imgtool-btn--primary').click();
  });
  assert.deepEqual(savedIds, ['hd_upscale', 'element_edit', 'multi_angle']);

  await act(async () => {
    activeRoot.render(React.createElement(CustomizeToolbarModal, {
      open: true,
      pinnedIds: ['crop', 'replace'],
      onSave: (ids) => { savedIds = ids; },
      onClose: () => { closedCount += 1; },
    }));
  });

  const resetBtn = document.body.querySelector('.wf-imgtool-modal__foot .wf-imgtool-btn--ghost');
  assert.ok(resetBtn);
  await act(async () => {
    resetBtn.click();
  });
  const saveBtn2 = document.body.querySelector('.wf-imgtool-btn--primary');
  await act(async () => {
    saveBtn2.click();
  });
  assert.deepEqual(savedIds, [...DEFAULT_PINNED_IMAGE_TOOL_IDS]);
  assert.deepEqual(savedIds, ['element_edit', 'hd_upscale', 'multi_angle', 'grid_split']);
});
