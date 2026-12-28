/**
 * JSDOM DOM & CSS contract test for ImageCutoutModal:
 * - Renders unavailable banner and disables confirm when zero cutout models exist.
 * - Auto-selects defaultOutputFormat ('png') and defaultResolution when catalog hydrates after open.
 * - Preserves/restores declared defaults when switching between cutout models.
 * - Dismisses on Escape and restores focus to trigger element on close and unmount.
 * - Verifies .wf-imgtool-cutout-input explicitly sets box-sizing: border-box.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  return dom;
}

async function bundleCutoutHarness() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { ImageCutoutModal } from './src/canvas/editor/components/ImageTools/ImageCutoutModal.tsx';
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
            module.exports = { Scissors: Icon, X: Icon };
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

function makeDualCatalog() {
  return {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'cutout-a',
        label: 'Cutout A',
        visible: true,
        selectable: true,
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
            resolution: { options: [{ value: '1K' }, { value: '2K' }], defaultValue: '1K' },
            outputFormat: { options: [{ value: 'webp' }, { value: 'jpeg' }], defaultValue: 'webp' },
          },
        }],
      },
      {
        id: 'cutout-b',
        label: 'Cutout B',
        visible: true,
        selectable: true,
        operations: [{
          id: 'multi_reference',
          listed: true,
          output: { type: 'image' },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
            resolution: { options: [{ value: '4K' }], defaultValue: '4K' },
            outputFormat: { options: [{ value: 'jpeg' }, { value: 'png' }], defaultValue: 'jpeg' },
          },
        }],
      },
    ],
  };
}

let activeDom = null;
let activeRoot = null;

afterEach(async () => {
  if (activeRoot) {
    await act(async () => { activeRoot.unmount(); });
    activeRoot = null;
  }
  if (activeDom) {
    activeDom.window.close();
    activeDom = null;
  }
});

test('image-tools.css enforces box-sizing: border-box on .wf-imgtool-cutout-input', () => {
  const css = readFileSync(join(pkgRoot, 'src/canvas/theme/image-tools.css'), 'utf8');
  const block = css.match(/\.wf-imgtool-cutout-input\s*\{[^}]*\}/);
  assert.ok(block, '.wf-imgtool-cutout-input rule must exist');
  assert.match(block[0], /box-sizing:\s*border-box/);
});

test('ImageCutoutModal handles unavailable state, late catalog hydration, model switch defaults, Escape dismiss, and focus restore', async () => {
  activeDom = installDom();
  const { ImageCutoutModal, useCanvasStore } = await bundleCutoutHarness();

  const trigger = document.createElement('button');
  trigger.id = 'cutout-trigger';
  document.body.appendChild(trigger);
  trigger.focus();

  let closed = 0;
  let submitted = null;
  useCanvasStore.setState({ catalogRuntime: { source: 'omnimux', text: [], image: [], video: [], audio: [], models: [] } });

  activeRoot = createRoot(document.getElementById('root'));
  await act(async () => {
    activeRoot.render(React.createElement(ImageCutoutModal, {
      open: true,
      label: 'Test Image',
      onSubmit: (payload) => { submitted = payload; },
      onClose: () => { closed += 1; },
    }));
  });

  // 1. Unavailable banner & disabled confirm
  assert.ok(document.querySelector('[data-image-cutout-unavailable="true"]'));
  assert.equal(document.querySelector('[data-image-cutout-confirm="true"]').disabled, true);

  // 2. Late catalog hydration ranks lossless PNG model (cutout-b) first, strips jpeg
  await act(async () => {
    useCanvasStore.setState({ catalogRuntime: makeDualCatalog() });
  });
  const modelButtons = [...document.querySelectorAll('[data-image-cutout-model]')].map((el) => el.getAttribute('data-image-cutout-model'));
  assert.deepEqual(modelButtons, ['cutout-b', 'cutout-a']);
  assert.equal(document.querySelector('[data-image-cutout-fmt="jpeg"]'), null);
  assert.equal(document.querySelector('[data-image-cutout-res="4K"]').getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('[data-image-cutout-fmt="png"]').getAttribute('aria-pressed'), 'true');

  // 3. Switch to Cutout A (webp-only after jpeg stripped) -> fills Cutout A defaults (1K, webp)
  await act(async () => {
    document.querySelector('[data-image-cutout-model="cutout-a"]').click();
  });
  assert.equal(document.querySelector('[data-image-cutout-fmt="jpeg"]'), null);
  assert.equal(document.querySelector('[data-image-cutout-res="1K"]').getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('[data-image-cutout-fmt="webp"]').getAttribute('aria-pressed'), 'true');

  // Switch back to Cutout B and confirm
  await act(async () => {
    document.querySelector('[data-image-cutout-model="cutout-b"]').click();
  });
  assert.equal(document.querySelector('[data-image-cutout-res="4K"]').getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('[data-image-cutout-fmt="png"]').getAttribute('aria-pressed'), 'true');

  await act(async () => {
    document.querySelector('[data-image-cutout-confirm="true"]').click();
  });
  assert.equal(submitted.model.modelId, 'cutout-b');
  assert.deepEqual(submitted.validatedParams, { resolution: '4K', outputFormat: 'png' });

  // 4. Escape dismiss calls onClose
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  assert.equal(closed, 1);

  // 5. Unmounting while open restores focus to trigger
  await act(async () => {
    activeRoot.unmount();
    activeRoot = null;
  });
  assert.equal(document.activeElement, trigger);
});
