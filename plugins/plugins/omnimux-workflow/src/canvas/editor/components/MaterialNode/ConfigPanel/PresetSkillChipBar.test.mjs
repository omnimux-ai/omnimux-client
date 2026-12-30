/**
 * JSDOM tests for PresetSkillChipBar:
 * - Renders skill chip, dismiss button clears presetMeta & preferredAspectRatio.
 * - Portrait group renders 3-level intensity toggle updating intensity & prompt.
 * - Reset prompt restores defaultPrompt (or intensity-wrapped portrait prompt).
 * - Shows non-blocking aspect fallback note only when actual != snappedFrom.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

function getCreateRoot() {
  return req('react-dom/client').createRoot;
}

const SAVED_GLOBALS = new Map();
const GLOBAL_KEYS = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'MutationObserver', 'HTMLElement', 'SVGElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent'];

let sharedDom = null;
let activeRoot = null;

before(() => {
  for (const key of GLOBAL_KEYS) {
    SAVED_GLOBALS.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  sharedDom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = sharedDom.window;
  globalThis.document = sharedDom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: sharedDom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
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

async function loadChipBar() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { PresetSkillChipBar, readPresetNodeMeta } from './src/canvas/editor/components/MaterialNode/ConfigPanel/PresetSkillChipBar.tsx';
        export { buildPortraitPresetPrompt } from './src/shared/imageTools/presetWorkflows.ts';
      `,
      resolveDir: pkgRoot,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['react', 'lucide-react'],
    plugins: [{
      name: 'stubs',
      setup(build) {
        build.onResolve({ filter: /^lucide-react$/ }, (args) => ({ path: args.path, namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `const React = require('react'); const I = (p) => React.createElement('svg', p); module.exports = { RotateCcw: I, Sparkles: I, X: I };`,
          loader: 'js',
        }));
      },
    }],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)((id) => (id === 'react' ? React : req(id)), mod, mod.exports);
  return mod.exports;
}

test('PresetSkillChipBar handles dismiss, portrait intensity toggle, reset prompt, and aspect fallback note', async () => {
  const { PresetSkillChipBar, readPresetNodeMeta, buildPortraitPresetPrompt } = await loadChipBar();
  const rootEl = document.getElementById('root');
  activeRoot = getCreateRoot()(rootEl);
  const updates = [];

  assert.equal(readPresetNodeMeta({}), null);
  const portraitMeta = readPresetNodeMeta({
    presetMeta: {
      presetId: 'portrait_adjust',
      presetGroup: 'portrait',
      presetLabelKey: 'imgTool.preset.portraitAdjust',
      defaultPrompt: 'base portrait prompt',
      portraitIntensity: 'natural',
    },
  });
  assert.ok(portraitMeta);

  await act(async () => {
    activeRoot.render(React.createElement(PresetSkillChipBar, {
      presetMeta: portraitMeta,
      onUpdateNodeData: (u) => updates.push(u),
    }));
  });
  assert.ok(rootEl.querySelector('[data-preset-skill-chip="portrait_adjust"]'));
  assert.ok(rootEl.querySelector('[data-preset-intensity-group="true"]'));
  assert.equal(rootEl.querySelector('[data-preset-aspect-fallback="true"]'), null);

  await act(async () => {
    rootEl.querySelector('[data-preset-intensity="hd"]').click();
  });
  const hdMeta = updates.at(-1).presetMeta;
  assert.equal(hdMeta.portraitIntensity, 'hd');
  assert.equal(updates.at(-1).prompt, buildPortraitPresetPrompt('base portrait prompt', 'hd'));

  // Re-render with updated hdMeta, toggle to light twice -> never duplicates intensity clause
  await act(async () => {
    activeRoot.render(React.createElement(PresetSkillChipBar, {
      presetMeta: hdMeta,
      onUpdateNodeData: (u) => updates.push(u),
    }));
  });
  await act(async () => {
    rootEl.querySelector('[data-preset-reset-prompt="true"]').click();
  });
  assert.equal(updates.at(-1).prompt, buildPortraitPresetPrompt('base portrait prompt', 'hd'));

  await act(async () => {
    rootEl.querySelector('[data-preset-intensity="light"]').click();
  });
  const lightPrompt = updates.at(-1).prompt;
  assert.equal((lightPrompt.match(/【质感强度：/g) ?? []).length, 1);

  await act(async () => {
    rootEl.querySelector('[data-preset-chip-dismiss="true"]').click();
  });
  assert.equal(updates.at(-1).presetMeta, undefined);
  assert.equal(updates.at(-1).preferredAspectRatio, undefined);

  // Panorama fallback note shows only when snapped away
  const panoMeta = {
    presetId: 'panorama_720',
    presetGroup: 'panorama',
    presetLabelKey: 'imgTool.preset.panorama720',
    defaultPrompt: 'pano prompt',
    preferredAspectRatio: '2:1',
    aspectRatioSnappedFrom: '2:1',
  };
  await act(async () => {
    activeRoot.render(React.createElement(PresetSkillChipBar, {
      presetMeta: panoMeta,
      actualAspectRatio: '16:9',
      onUpdateNodeData: (u) => updates.push(u),
    }));
  });
  assert.equal(rootEl.querySelector('[data-preset-intensity-group="true"]'), null);
  const note = rootEl.querySelector('[data-preset-aspect-fallback="true"]');
  assert.ok(note);
  assert.match(note.textContent, /2:1/);
  assert.match(note.textContent, /16:9/);

  // Non-portrait reset restores raw defaultPrompt
  await act(async () => {
    rootEl.querySelector('[data-preset-reset-prompt="true"]').click();
  });
  assert.equal(updates.at(-1).prompt, 'pano prompt');

  // Fallback note hides when actual matches snappedFrom or is absent
  await act(async () => {
    activeRoot.render(React.createElement(PresetSkillChipBar, {
      presetMeta: panoMeta,
      actualAspectRatio: '2:1',
      onUpdateNodeData: (u) => updates.push(u),
    }));
  });
  assert.equal(rootEl.querySelector('[data-preset-aspect-fallback="true"]'), null);
  await act(async () => {
    activeRoot.render(React.createElement(PresetSkillChipBar, {
      presetMeta: panoMeta,
      onUpdateNodeData: (u) => updates.push(u),
    }));
  });
  assert.equal(rootEl.querySelector('[data-preset-aspect-fallback="true"]'), null);
});
