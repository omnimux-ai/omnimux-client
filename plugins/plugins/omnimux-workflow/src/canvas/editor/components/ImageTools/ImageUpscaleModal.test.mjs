/**
 * JSDOM DOM contract test for ImageUpscaleModal:
 * - Handles unavailable state and disables confirm when zero image_upscale models exist.
 * - Initializes declared defaults (2K, PNG) after late catalog hydration.
 * - Hides resolution/outputFormat controls when switching to zero-param volc-image-upscale.
 * - Restores declared defaults (2K, PNG) when switching back to nano-banana-3.
 * - Preserves explicit "default" (unset) outputFormat selection on the active model.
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

async function bundleUpscaleHarness() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { ImageUpscaleModal } from './src/canvas/editor/components/ImageTools/ImageUpscaleModal.tsx';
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
            module.exports = { Maximize2: Icon, X: Icon };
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

function makeDualUpscaleCatalog() {
  return {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'nano-banana-3',
        label: 'Nano Banana 3',
        visible: true,
        selectable: true,
        operations: [{
          id: 'image_upscale',
          listed: true,
          output: { type: 'image' },
          inputs: [],
          parameters: {
            resolution: {
              options: [{ value: '2K', label: '2K' }, { value: '4K', label: '4K' }, { value: '8K', label: '8K' }],
              defaultValue: '2K',
            },
            outputFormat: {
              options: [{ value: 'png', label: 'png' }, { value: 'jpeg', label: 'jpeg' }],
              defaultValue: 'png',
            },
          },
        }],
      },
      {
        id: 'volc-image-upscale',
        label: 'Volc Image Upscale',
        visible: true,
        selectable: true,
        operations: [{
          id: 'image_upscale',
          listed: true,
          output: { type: 'image' },
          inputs: [],
          parameters: {},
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

test('ImageUpscaleModal handles late hydration, multi-model switch default restoration, and preserves explicit default format', async () => {
  activeDom = installDom();
  const { ImageUpscaleModal, useCanvasStore } = await bundleUpscaleHarness();

  const trigger = document.createElement('button');
  trigger.id = 'upscale-trigger';
  document.body.appendChild(trigger);
  trigger.focus();

  let submitted = null;
  let closed = 0;
  useCanvasStore.setState({ catalogRuntime: { source: 'omnimux', text: [], image: [], video: [], audio: [], models: [] } });

  activeRoot = createRoot(document.getElementById('root'));
  await act(async () => {
    activeRoot.render(React.createElement(ImageUpscaleModal, {
      open: true,
      label: 'Portrait',
      width: 1448,
      height: 1086,
      onSubmit: (payload) => { submitted = payload; },
      onClose: () => { closed += 1; },
    }));
  });

  // 1. Unavailable banner & disabled confirm
  assert.ok(document.querySelector('[data-image-upscale-unavailable="true"]'));
  assert.equal(document.querySelector('[data-image-upscale-confirm="true"]').disabled, true);

  // 2. Late catalog hydration initializes nano-banana-3 defaults (2K, png)
  await act(async () => {
    useCanvasStore.setState({ catalogRuntime: makeDualUpscaleCatalog() });
  });
  const modelButtons = [...document.querySelectorAll('[data-image-upscale-model]')].map((el) => el.getAttribute('data-image-upscale-model'));
  assert.deepEqual(modelButtons, ['nano-banana-3', 'volc-image-upscale']);
  assert.equal(document.querySelector('[data-image-upscale-res="2K"]').getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('[data-image-upscale-fmt="png"]').getAttribute('aria-pressed'), 'true');

  // 3. Switch to volc-image-upscale: hides resolution & outputFormat, submits empty params
  await act(async () => {
    document.querySelector('[data-image-upscale-model="volc-image-upscale"]').click();
  });
  assert.equal(document.querySelectorAll('[data-image-upscale-res]').length, 0);
  assert.equal(document.querySelectorAll('[data-image-upscale-fmt]').length, 0);
  await act(async () => {
    document.querySelector('[data-image-upscale-confirm="true"]').click();
  });
  assert.equal(submitted.model.modelId, 'volc-image-upscale');
  assert.deepEqual(submitted.validatedParams, {});

  // 4. Switch back to nano-banana-3: restores 2K + png defaults
  await act(async () => {
    document.querySelector('[data-image-upscale-model="nano-banana-3"]').click();
  });
  assert.equal(document.querySelector('[data-image-upscale-res="2K"]').getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('[data-image-upscale-fmt="png"]').getAttribute('aria-pressed'), 'true');

  // 5. Explicit "default" outputFormat stays unset across catalog re-renders
  const fmtSectionButtons = [...document.querySelector('[data-image-upscale-fmt="png"]').parentElement.querySelectorAll('button')];
  const defaultFmtBtn = fmtSectionButtons.find((btn) => !btn.hasAttribute('data-image-upscale-fmt'));
  assert.ok(defaultFmtBtn, 'default output format button must exist');
  await act(async () => {
    defaultFmtBtn.click();
  });
  assert.equal(defaultFmtBtn.getAttribute('aria-pressed'), 'true');
  await act(async () => {
    useCanvasStore.setState({ catalogRuntime: makeDualUpscaleCatalog() });
  });
  assert.equal(defaultFmtBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('[data-image-upscale-res="2K"]').getAttribute('aria-pressed'), 'true');
  await act(async () => {
    document.querySelector('[data-image-upscale-confirm="true"]').click();
  });
  assert.equal(submitted.model.modelId, 'nano-banana-3');
  assert.deepEqual(submitted.validatedParams, { resolution: '2K' });

  // 6. Escape dismiss calls onClose
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  assert.equal(closed, 1);

  // 7. Unmounting while open restores focus to trigger
  await act(async () => {
    activeRoot.unmount();
    activeRoot = null;
  });
  assert.equal(document.activeElement, trigger);
});
