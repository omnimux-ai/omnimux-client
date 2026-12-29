/**
 * JSDOM DOM contract tests for upgraded image-tool control panels:
 * - MultiAnglePanel: 3D wireframe sphere paths, 3-stop shot-scale slider + scale card transform, pill switch, no redundant subtitle.
 * - RelightPanel: volumetric cone polygon, segmented view toggle, pill switches, neutral-white swatch class, 3x2 direction cards.
 * - EmotionAdjustOverlay: real cropped portrait preview without stick-figure smiley SVG when imageUrl is present, faceBox zoom transform, clean matrix dots.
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
const GLOBAL_KEYS = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'HTMLElement', 'SVGElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent'];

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
  for (const name of ['HTMLElement', 'SVGElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent']) {
    if (window[name]) globalThis[name] = window[name];
  }
  return dom;
}

async function bundlePanels() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { MultiAnglePanel } from './src/canvas/editor/components/ImageTools/MultiAnglePanel.tsx';
        export { RelightPanel } from './src/canvas/editor/components/ImageTools/RelightPanel.tsx';
        export { EmotionAdjustOverlay } from './src/canvas/editor/components/ImageTools/EmotionAdjustOverlay.tsx';
        export { EmotionFacePreview } from './src/canvas/editor/components/ImageTools/EmotionFacePreview.tsx';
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
              ArrowDown: Icon, ArrowLeft: Icon, ArrowRight: Icon, ArrowUp: Icon,
              RotateCcw: Icon, Smile: Icon, Sparkles: Icon, Sun: Icon, UserRound: Icon, X: Icon,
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

test('MultiAnglePanel renders 3D wireframe paths, unified 3-stop scale slider, and pill switch without subtitle', async () => {
  activeDom = installDom();
  const { MultiAnglePanel, useCanvasStore } = await bundlePanels();
  useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

  const host = document.getElementById('root');
  activeRoot = createRoot(host);
  let submitted = null;

  await act(async () => {
    activeRoot.render(React.createElement(MultiAnglePanel, {
      open: true,
      imageUrl: 'data:image/png;base64,AAAA',
      onSubmit: (payload) => { submitted = payload; },
      onClose: () => {},
    }));
  });

  const backdrop = document.body.querySelector('.wf-imgtool-backdrop');
  assert.ok(backdrop);
  assert.equal(backdrop.querySelector('.wf-imgtool-modal__desc'), null, 'redundant subtitle must be removed');
  assert.ok(backdrop.querySelector('.wf-imgtool-sphere-wire-front'));
  assert.ok(backdrop.querySelector('.wf-imgtool-sphere-wire-back'));

  const scaleTicks = backdrop.querySelectorAll('.wf-imgtool-scale-tick');
  assert.equal(scaleTicks.length, 3);
  await act(async () => {
    scaleTicks[0].click();
  });
  const cardImg = backdrop.querySelector('.wf-imgtool-sphere-card');
  assert.match(cardImg.style.transform, /scale\(1\.10\)/);

  const promptSwitch = backdrop.querySelector('[data-testid="multi-angle-prompt-switch"]');
  assert.ok(promptSwitch);
  assert.equal(promptSwitch.getAttribute('role'), 'switch');
  assert.equal(promptSwitch.getAttribute('aria-checked'), 'false');
  await act(async () => {
    promptSwitch.click();
  });
  assert.equal(promptSwitch.getAttribute('aria-checked'), 'true');
  assert.ok(backdrop.querySelector('textarea.wf-imgtool-textarea'));

  await act(async () => {
    backdrop.querySelector('.wf-imgtool-btn--primary').click();
  });
  assert.ok(submitted?.prompt);
  assert.match(submitted.prompt, /近景/);
});

test('RelightPanel renders volumetric cone, segmented view switch, neutral swatch, pill switches, and 3x2 direction cards', async () => {
  activeDom = installDom();
  const { RelightPanel, useCanvasStore } = await bundlePanels();
  useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

  const host = document.getElementById('root');
  activeRoot = createRoot(host);
  let submitted = null;

  await act(async () => {
    activeRoot.render(React.createElement(RelightPanel, {
      open: true,
      imageUrl: 'data:image/png;base64,AAAA',
      onSubmit: (payload) => { submitted = payload; },
      onClose: () => {},
    }));
  });

  const backdrop = document.body.querySelector('.wf-imgtool-backdrop');
  assert.ok(backdrop);
  assert.equal(backdrop.querySelector('.wf-imgtool-modal__desc'), null, 'redundant subtitle must be removed');
  assert.ok(backdrop.querySelector('polygon.wf-imgtool-relight-cone'), 'volumetric light cone polygon must exist');
  assert.equal(backdrop.querySelector('.wf-imgtool-sphere-ring').getAttribute('fill'), 'none', 'relight sphere ring must stay transparent');
  const bulbEl = backdrop.querySelector('.wf-imgtool-relight-bulb');
  assert.ok(bulbEl);
  assert.match(bulbEl.style.fill, /--dsw-alias-label-on-color/, 'default neutral light must use constant white token');
  assert.ok(backdrop.querySelector('.wf-imgtool-sphere-svg--front .wf-imgtool-relight-bulb'), 'front-hemisphere bulb must render above subject card');
  assert.ok(backdrop.querySelector('.wf-imgtool-segmented'));
  assert.ok(backdrop.querySelector('.wf-imgtool-swatch--neutral'), 'neutral white swatch class must exist');

  const dirCards = backdrop.querySelectorAll('.wf-imgtool-relight-dir-card');
  assert.equal(dirCards.length, 6);
  const rimSwitch = backdrop.querySelector('[data-testid="relight-rim-switch"]');
  assert.equal(rimSwitch.getAttribute('aria-checked'), 'false');
  await act(async () => {
    rimSwitch.click();
    dirCards[0].click();
  });
  assert.equal(rimSwitch.getAttribute('aria-checked'), 'true');
  assert.ok(dirCards[0].classList.contains('wf-imgtool-relight-dir-card--on'));

  await act(async () => {
    backdrop.querySelector('.wf-imgtool-btn--primary').click();
  });
  assert.ok(submitted?.prompt);
  assert.match(submitted.prompt, /轮廓光/);
});

test('EmotionAdjustOverlay and EmotionFacePreview render real cropped portrait without stick-figure SVG', async () => {
  activeDom = installDom();
  const { EmotionAdjustOverlay, EmotionFacePreview, useCanvasStore } = await bundlePanels();
  useCanvasStore.setState({ catalogRuntime: makeEditCatalog() });

  const host = document.getElementById('root');
  activeRoot = createRoot(host);

  await act(async () => {
    activeRoot.render(React.createElement(EmotionAdjustOverlay, {
      open: true,
      imageUrl: 'data:image/png;base64,AAAA',
      onSubmit: () => {},
      onClose: () => {},
    }));
  });

  const skipBtn = document.body.querySelector('.wf-imgtool-emotion-stage-wrap .wf-imgtool-btn--primary');
  assert.ok(skipBtn);
  await act(async () => {
    skipBtn.click();
  });

  const backdrop = document.body.querySelector('.wf-imgtool-backdrop');
  assert.equal(backdrop.querySelector('.wf-imgtool-modal__desc'), null, 'adjust step hides redundant subtitle');
  const portraitImg = backdrop.querySelector('.wf-imgtool-emotion-portrait__img');
  assert.ok(portraitImg, 'real portrait img must render');
  assert.equal(backdrop.querySelector('.wf-imgtool-emotion-svg'), null, 'cartoon stick-figure SVG must be removed');
  assert.ok(!backdrop.querySelector('.wf-imgtool-emotion-coords').textContent.includes('·'));

  await act(async () => {
    activeRoot.render(React.createElement(EmotionFacePreview, {
      cell: { row: 0, col: 4, arousal: 2, valence: 2, zh: '狂喜', en: 'Ecstatic' },
      label: '狂喜',
      imageUrl: 'data:image/png;base64,AAAA',
      faceBox: { x: 0.3, y: 0.02, w: 0.4, h: 0.2 },
    }));
  });
  const croppedWrap = host.querySelector('.wf-imgtool-emotion-portrait');
  assert.equal(croppedWrap.getAttribute('data-cropped'), 'true');
  const croppedImg = croppedWrap.querySelector('img');
  Object.defineProperty(croppedImg, 'naturalWidth', { value: 900, configurable: true });
  Object.defineProperty(croppedImg, 'naturalHeight', { value: 1600, configurable: true });
  await act(async () => {
    croppedImg.dispatchEvent(new window.Event('load'));
  });
  assert.equal(croppedImg.style.position, 'absolute', 'non-square face crop uses unclipped absolute coordinates');
  assert.equal(croppedImg.style.top, '0px', 'top-edge portrait face clamps cleanly to top of frame');

  await act(async () => {
    activeRoot.render(React.createElement(EmotionFacePreview, {
      cell: { row: 2, col: 2, arousal: 0, valence: 0, zh: '平静', en: 'Calm' },
      label: '平静',
      faceBox: { x: 0, y: 0, w: 0, h: 0 },
    }));
  });
  assert.equal(host.querySelector('.wf-imgtool-emotion-portrait').getAttribute('data-cropped'), 'false');
  assert.ok(host.querySelector('.wf-imgtool-emotion-portrait__fallback'));
});
