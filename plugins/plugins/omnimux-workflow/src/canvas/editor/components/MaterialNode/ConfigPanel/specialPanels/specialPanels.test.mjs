/**
 * JSDOM & contract tests for C-class output-card ConfigPanels:
 * - Registry widths for image_hd_upscale (420), image_remove_background (420),
 *   and video_lip_sync (480).
 * - ImageUpscaleConfigPanel: zero prompt box, unavailable, stale model,
 *   resolution/outputFormat chips, late hydration default seeding, Generate.
 * - ImageCutoutConfigPanel: transparent PNG badge, subjectHint syncs
 *   cutoutSubjectHint & prompt, unavailable, stale model, Generate.
 * - LipSyncConfigPanel: Video output badge, bound [1] image slot, audio dropdown
 *   atomically wires edge + slotBindings + sourceAudioNodeId, Generate gated
 *   on image + audio + live digital_human model.
 * - Pure planners accept `model: null` without inventing model IDs.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

function getCreateRoot() {
  return req('react-dom/client').createRoot;
}

const SAVED_GLOBALS = new Map();
const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'IS_REACT_ACT_ENVIRONMENT',
  'MutationObserver',
  'HTMLElement',
  'SVGElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'HTMLSelectElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'PointerEvent',
  'KeyboardEvent',
  'FocusEvent',
];

function installDom() {
  for (const key of GLOBAL_KEYS) {
    if (!SAVED_GLOBALS.has(key)) {
      SAVED_GLOBALS.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
  }
  const dom = new JSDOM('<!doctype html><html><body><div class="wf-canvas-root"><div id="root"></div></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const name of GLOBAL_KEYS) {
    if (name === 'window' || name === 'document' || name === 'navigator' || name === 'IS_REACT_ACT_ENVIRONMENT') continue;
    if (window[name]) globalThis[name] = window[name];
  }
  return dom;
}

let activeRoot = null;
let sharedDom = null;

before(() => {
  sharedDom = installDom();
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

async function bundleSpecialPanels() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        import './src/canvas/editor/components/MaterialNode/ConfigPanel/specialPanels/registerImageSpecialPanels.ts';
        export { resolveOriginConfigPanel, resolveConfigPanelShellWidth } from './src/canvas/editor/components/MaterialNode/ConfigPanel/originPanelRegistry.ts';
        export { ImageUpscaleConfigPanel } from './src/canvas/editor/components/MaterialNode/ConfigPanel/specialPanels/ImageUpscaleConfigPanel.tsx';
        export { ImageCutoutConfigPanel } from './src/canvas/editor/components/MaterialNode/ConfigPanel/specialPanels/ImageCutoutConfigPanel.tsx';
        export { LipSyncConfigPanel } from './src/canvas/editor/components/MaterialNode/ConfigPanel/specialPanels/LipSyncConfigPanel.tsx';
        export { planImageUpscaleNode } from './src/shared/imageTools/planImageUpscaleDownstream.ts';
        export { planImageCutoutNode } from './src/shared/imageTools/planImageCutoutDownstream.ts';
        export { planLipSyncDownstreamNode } from './src/canvas/editor/utils/planLipSyncDownstream.ts';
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
              module.exports = { ArrowUp: Icon, Check: Icon, ChevronDown: Icon, Maximize2: Icon, Mic: Icon, Scissors: Icon, Upload: Icon };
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
      id: 'upscaler-a',
      label: 'Upscaler A',
      visible: true,
      selectable: true,
      operations: [{
        id: 'image_upscale',
        listed: true,
        output: { type: 'image' },
        inputs: [],
        parameters: {
          resolution: {
            defaultValue: '2K',
            options: [{ value: '2K', label: '2K' }, { value: '4K', label: '4K' }],
          },
          outputFormat: {
            options: [{ value: 'png', label: 'png' }, { value: 'webp', label: 'webp' }],
          },
        },
      }],
    }, {
      id: 'upscaler-b',
      label: 'Upscaler B',
      visible: true,
      selectable: true,
      operations: [{
        id: 'image_upscale',
        listed: true,
        output: { type: 'image' },
        inputs: [],
        parameters: {
          resolution: {
            defaultValue: '2K',
            options: [{ value: '2K', label: '2K' }],
          },
        },
      }],
    }],
  };
}

function makeCutoutCatalog() {
  return {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [{
      id: 'cutout-alpha-1',
      label: 'Cutout Alpha',
      visible: true,
      selectable: true,
      operations: [{
        id: 'image_to_image',
        listed: true,
        output: { type: 'image', mimeTypes: ['image/png'] },
        inputs: [],
        parameters: {
          background: { options: [{ value: 'opaque' }, { value: 'transparent' }] },
          outputFormat: { defaultValue: 'png', options: [{ value: 'png', label: 'png' }] },
          resolution: { defaultValue: '1K', options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }] },
        },
      }],
    }],
  };
}

function makeLipSyncCatalog() {
  return {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [{
      id: 'dh-model-1',
      label: 'Digital Human 1',
      visible: true,
      selectable: true,
      operations: [{
        id: 'digital_human',
        listed: true,
        output: { type: 'video' },
        inputs: [
          { slot: 'reference_image', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 1 },
          { slot: 'reference_audio', type: 'audio', role: 'reference', source: 'upstream_edge', min: 1, max: 1 },
        ],
        parameters: {
          resolution: { defaultValue: '768p', options: [{ value: '768p', label: '768p' }, { value: '1080p', label: '1080p' }] },
          aspectRatio: { defaultValue: '16:9', options: [{ value: '16:9', label: '16:9' }] },
          duration: { defaultValue: 5, options: [{ value: '5', label: '5s' }, { value: '10', label: '10s' }] },
        },
      }],
      channelGroups: [{ id: 'default', label: 'Default', enabled: true, default: true }],
    }],
  };
}

function emptyCatalog() {
  return { source: 'omnimux', text: [], image: [], video: [], audio: [], models: [] };
}

function setInputValue(el, value) {
  const proto = el.tagName === 'SELECT'
    ? globalThis.HTMLSelectElement.prototype
    : globalThis.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  const eventType = el.tagName === 'SELECT' ? 'change' : 'input';
  el.dispatchEvent(new globalThis.Event(eventType, { bubbles: true }));
}

async function pickCustomSelectOption(rootEl, triggerSelector, matchText) {
  await act(async () => {
    rootEl.querySelector(triggerSelector).click();
  });
  const options = [...document.querySelectorAll('.wf-custom-select-dropdown [role="option"]')];
  const option = matchText === ''
    ? options[0]
    : options.find((el) => el.textContent.includes(matchText));
  assert.ok(option, `expected CustomSelect option "${matchText}" for ${triggerSelector}`);
  await act(async () => {
    option.click();
  });
}

test('registerImageSpecialPanels binds expected panel widths and planners tolerate model: null', async () => {
  const mod = await bundleSpecialPanels();
  assert.equal(mod.resolveConfigPanelShellWidth({ origin: 'image_hd_upscale' }), 420);
  assert.equal(mod.resolveConfigPanelShellWidth({ origin: 'image_remove_background' }), 420);
  assert.equal(mod.resolveConfigPanelShellWidth({ origin: 'video_lip_sync' }), 480);
  assert.equal(mod.resolveOriginConfigPanel('image_hd_upscale')?.component, mod.ImageUpscaleConfigPanel);
  assert.equal(mod.resolveOriginConfigPanel('image_remove_background')?.component, mod.ImageCutoutConfigPanel);
  assert.equal(mod.resolveOriginConfigPanel('video_lip_sync')?.component, mod.LipSyncConfigPanel);

  const upscalePlan = mod.planImageUpscaleNode({
    sourceImageNodeId: 'img-1',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    label: 'HD',
    model: null,
    validatedParams: {},
    currentNodes: [],
    createNodeId: () => 'iup-1',
  });
  assert.equal(upscalePlan.addNodes[0].data.origin, 'image_hd_upscale');
  assert.equal(upscalePlan.addNodes[0].data.status, 'empty');
  assert.equal(upscalePlan.addNodes[0].data.params.model, undefined);
  assert.equal(upscalePlan.addNodes[0].data.params.operation, 'image_upscale');

  const cutoutPlan = mod.planImageCutoutNode({
    sourceImageNodeId: 'img-1',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    label: 'Cutout',
    model: null,
    validatedParams: {},
    subjectHint: 'person',
    currentNodes: [],
    createNodeId: () => 'icut-1',
  });
  assert.equal(cutoutPlan.addNodes[0].data.origin, 'image_remove_background');
  assert.equal(cutoutPlan.addNodes[0].data.cutoutSubjectHint, 'person');
  assert.equal(cutoutPlan.addNodes[0].data.params.model, undefined);
  assert.equal(cutoutPlan.addNodes[0].data.params.background, 'transparent');

  const lipPlan = mod.planLipSyncDownstreamNode({
    imageSource: { nodeId: 'img-1', position: { x: 0, y: 0 }, width: 350 },
    label: 'Lip Sync',
    model: null,
    validatedParams: {},
    currentNodes: [],
    createNodeId: () => 'lip-1',
  });
  assert.ok(lipPlan);
  assert.equal(lipPlan.addNodes[0].data.materialType, 'video');
  assert.equal(lipPlan.addNodes[0].data.origin, 'video_lip_sync');
  assert.equal(lipPlan.addNodes[0].data.params.model, undefined);
  assert.equal(lipPlan.addNodes[0].data.params.operation, 'digital_human');
  assert.equal(lipPlan.addNodes[0].data.slotBindings.reference_image?.[0]?.sourceNodeId, 'img-1');
});

test('ImageUpscaleConfigPanel has no prompt box, handles unavailable/stale states, chips, late hydration, and Generate', async () => {
  const { ImageUpscaleConfigPanel } = await bundleSpecialPanels();
  const rootEl = document.getElementById('root');
  activeRoot = getCreateRoot()(rootEl);

  const updates = [];
  let generateCount = 0;

  // 1. Unavailable catalog
  await act(async () => {
    activeRoot.render(React.createElement(ImageUpscaleConfigPanel, {
      nodeId: 'iup-1',
      nodeData: { label: 'HD', materialType: 'image', origin: 'image_hd_upscale', params: { operation: 'image_upscale' } },
      catalog: emptyCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });
  assert.ok(rootEl.querySelector('[data-image-upscale-unavailable="true"]'));
  assert.equal(rootEl.querySelector('textarea'), null);
  assert.equal(rootEl.querySelector('input[type="text"]'), null);
  assert.equal(rootEl.querySelector('[data-image-upscale-submit="true"]').disabled, true);

  // 2. Stale model
  await act(async () => {
    activeRoot.render(React.createElement(ImageUpscaleConfigPanel, {
      nodeId: 'iup-1',
      nodeData: { label: 'HD', materialType: 'image', origin: 'image_hd_upscale', params: { operation: 'image_upscale', model: 'removed-model' } },
      catalog: makeUpscaleCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });
  assert.ok(rootEl.querySelector('[data-image-upscale-stale-model="true"]'));
  assert.equal(rootEl.querySelector('[data-image-upscale-submit="true"]').disabled, true);

  // 3. Late hydration (empty model id) seeds default 2K and commits on Generate
  await act(async () => {
    activeRoot.render(React.createElement(ImageUpscaleConfigPanel, {
      nodeId: 'iup-1',
      nodeData: { label: 'HD', materialType: 'image', origin: 'image_hd_upscale', params: { operation: 'image_upscale' } },
      catalog: makeUpscaleCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });
  const chip2k = rootEl.querySelector('[data-image-upscale-res="2K"]');
  assert.equal(chip2k.getAttribute('aria-pressed'), 'true');
  const submitBtn = rootEl.querySelector('[data-image-upscale-submit="true"]');
  assert.equal(submitBtn.disabled, false);

  await act(async () => {
    rootEl.querySelector('[data-image-upscale-res="4K"]').click();
  });
  assert.equal(updates.at(-1).params.resolution, '4K');
  assert.equal(updates.at(-1).params.model, 'upscaler-a');

  await act(async () => {
    submitBtn.click();
  });
  assert.equal(generateCount, 1);

  // 4. Multi-model switch prunes unsupported outputFormat and restores target default resolution
  await act(async () => {
    activeRoot.render(React.createElement(ImageUpscaleConfigPanel, {
      nodeId: 'iup-1',
      nodeData: {
        label: 'HD',
        materialType: 'image',
        origin: 'image_hd_upscale',
        params: { operation: 'image_upscale', model: 'upscaler-a', resolution: '4K', outputFormat: 'webp' },
      },
      catalog: makeUpscaleCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });
  await act(async () => {
    rootEl.querySelector('[data-image-upscale-model-select="true"]').click();
  });
  const upscalerBOption = [...document.querySelectorAll('.wf-custom-select-dropdown [role="option"]')]
    .find((el) => el.textContent.includes('Upscaler B'));
  assert.ok(upscalerBOption, 'expected Upscaler B option in open CustomSelect dropdown');
  await act(async () => {
    upscalerBOption.click();
  });
  assert.equal(updates.at(-1).params.model, 'upscaler-b');
  assert.equal(updates.at(-1).params.resolution, '2K');
  assert.equal(updates.at(-1).params.outputFormat, undefined);

  // 5. Clearing optional outputFormat via Default chip omits outputFormat and persists model
  await act(async () => {
    activeRoot.render(React.createElement(ImageUpscaleConfigPanel, {
      nodeId: 'iup-1',
      nodeData: {
        label: 'HD',
        materialType: 'image',
        origin: 'image_hd_upscale',
        params: { operation: 'image_upscale', model: 'upscaler-a', resolution: '2K', outputFormat: 'webp' },
      },
      catalog: makeUpscaleCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });
  const formatGroup = rootEl.querySelectorAll('[role="group"]')[1];
  await act(async () => {
    formatGroup.querySelector('button').click();
  });
  assert.equal(updates.at(-1).params.model, 'upscaler-a');
  assert.equal(updates.at(-1).params.outputFormat, undefined);
});

test('ImageCutoutConfigPanel renders transparent PNG badge, syncs subject hint and prompt, and handles unavailable state', async () => {
  const { ImageCutoutConfigPanel } = await bundleSpecialPanels();
  const rootEl = document.getElementById('root');
  activeRoot = getCreateRoot()(rootEl);

  const updates = [];
  let generateCount = 0;

  await act(async () => {
    activeRoot.render(React.createElement(ImageCutoutConfigPanel, {
      nodeId: 'icut-1',
      nodeData: { label: 'Cutout', materialType: 'image', origin: 'image_remove_background', params: { background: 'transparent' } },
      catalog: emptyCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });
  assert.ok(rootEl.querySelector('[data-image-cutout-badge="true"]'));
  assert.ok(rootEl.querySelector('[data-image-cutout-unavailable="true"]'));
  assert.equal(rootEl.querySelector('[data-image-cutout-submit="true"]').disabled, true);

  await act(async () => {
    activeRoot.render(React.createElement(ImageCutoutConfigPanel, {
      nodeId: 'icut-1',
      nodeData: { label: 'Cutout', materialType: 'image', origin: 'image_remove_background', params: { background: 'transparent' } },
      catalog: makeCutoutCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });
  const subjectInput = rootEl.querySelector('[data-image-cutout-subject="true"]');
  await act(async () => {
    setInputValue(subjectInput, 'keep coffee cup');
  });
  assert.equal(updates.at(-1).cutoutSubjectHint, 'keep coffee cup');
  assert.match(updates.at(-1).prompt, /keep coffee cup/);

  await act(async () => {
    rootEl.querySelector('[data-image-cutout-submit="true"]').click();
  });
  assert.equal(generateCount, 1);
  assert.equal(updates.at(-1).params.background, 'transparent');
  assert.equal(updates.at(-1).params.model, 'cutout-alpha-1');

  // Stale model disables submit and surfaces alert
  await act(async () => {
    activeRoot.render(React.createElement(ImageCutoutConfigPanel, {
      nodeId: 'icut-1',
      nodeData: {
        label: 'Cutout',
        materialType: 'image',
        origin: 'image_remove_background',
        params: { background: 'transparent', model: 'removed-cutout-model' },
      },
      catalog: makeCutoutCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });
  assert.ok(rootEl.querySelector('[data-image-cutout-stale-model="true"]'));
  assert.equal(rootEl.querySelector('[data-image-cutout-submit="true"]').disabled, true);
});

test('LipSyncConfigPanel shows [1] image slot, Video output badge, gates Generate on audio, and wires edge + slotBindings', async () => {
  const { LipSyncConfigPanel, useCanvasStore } = await bundleSpecialPanels();
  const rootEl = document.getElementById('root');
  activeRoot = getCreateRoot()(rootEl);

  const imgNode = {
    id: 'img-src',
    type: 'material',
    position: { x: 0, y: 0 },
    data: {
      label: 'Portrait',
      materialType: 'image',
      status: 'completed',
      mediaUrl: 'https://example.com/p.png',
    },
  };
  const audNode = {
    id: 'aud-src',
    type: 'material',
    position: { x: 0, y: 200 },
    data: {
      label: 'Voiceover',
      materialType: 'audio',
      status: 'completed',
      mediaUrl: 'https://example.com/v.mp3',
      durationSeconds: 8.2,
    },
  };
  const audNode2 = {
    id: 'aud-src-2',
    type: 'material',
    position: { x: 0, y: 340 },
    data: {
      label: 'Voiceover 2',
      materialType: 'audio',
      status: 'completed',
      mediaUrl: 'https://example.com/v2.mp3',
      durationSeconds: 4.1,
    },
  };
  const lipNode = {
    id: 'lip-1',
    type: 'material',
    position: { x: 420, y: 0 },
    data: {
      label: 'Lip Sync',
      materialType: 'video',
      nodeKind: 'generate',
      tool: 'video-generation',
      origin: 'video_lip_sync',
      status: 'empty',
      executionStatus: 'idle',
      inputBindingVersion: 1,
      sourceImageNodeId: 'img-src',
      slotBindings: {
        reference_image: [{
          edgeId: 'edge-img-lip',
          sourceNodeId: 'img-src',
          use: 'active',
          role: 'reference',
          pinned: true,
          ordinal: 0,
        }],
      },
      params: { operation: 'digital_human' },
    },
  };

  useCanvasStore.setState({
    nodes: [imgNode, audNode, audNode2, lipNode],
    edges: [{ id: 'edge-img-lip', source: 'img-src', target: 'lip-1', sourceHandle: 'out', targetHandle: 'in' }],
    catalogRuntime: makeLipSyncCatalog(),
  });

  let generateCount = 0;
  const pickerCalls = [];
  const updates = [];

  // Empty catalog disables Add audio and Generate
  await act(async () => {
    activeRoot.render(React.createElement(LipSyncConfigPanel, {
      nodeId: 'lip-1',
      nodeData: lipNode.data,
      catalog: emptyCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
      onOpenResourcePicker: (req) => { pickerCalls.push(req); },
    }));
  });
  assert.ok(rootEl.querySelector('[data-lipsync-unavailable="true"]'));
  assert.equal(rootEl.querySelector('[data-lipsync-upload-audio="true"]').disabled, true);
  assert.equal(rootEl.querySelector('[data-image-lipsync-submit="true"]').disabled, true);

  // Stale model shows alert and disables Generate
  await act(async () => {
    activeRoot.render(React.createElement(LipSyncConfigPanel, {
      nodeId: 'lip-1',
      nodeData: { ...lipNode.data, params: { operation: 'digital_human', model: 'removed-dh' } },
      catalog: makeLipSyncCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
      onOpenResourcePicker: (req) => { pickerCalls.push(req); },
    }));
  });
  assert.ok(rootEl.querySelector('[data-lipsync-stale-model="true"]'));
  assert.equal(rootEl.querySelector('[data-image-lipsync-submit="true"]').disabled, true);

  // Stale sourceAudioNodeId must NOT satisfy v1 slotBindings when audio slot is empty
  await act(async () => {
    activeRoot.render(React.createElement(LipSyncConfigPanel, {
      nodeId: 'lip-1',
      nodeData: { ...lipNode.data, sourceAudioNodeId: 'aud-src' },
      catalog: makeLipSyncCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
      onOpenResourcePicker: (req) => { pickerCalls.push(req); },
    }));
  });

  assert.match(rootEl.querySelector('.wf-imgtool-lipsync-badge').textContent, /视频|Video/);
  assert.match(rootEl.querySelector('[data-lipsync-image-slot="true"]').textContent, /\[1\]/);
  assert.match(rootEl.querySelector('[data-lipsync-image-slot="true"]').textContent, /Portrait/);
  assert.equal(rootEl.querySelector('[data-image-lipsync-submit="true"]').disabled, true);

  // Add audio persists params.model synchronously before opening named ResourcePicker
  await act(async () => {
    rootEl.querySelector('[data-lipsync-upload-audio="true"]').click();
  });
  assert.equal(useCanvasStore.getState().nodes.find((n) => n.id === 'lip-1').data.params.model, 'dh-model-1');
  assert.equal(pickerCalls.length, 1);
  assert.deepEqual(pickerCalls[0], {
    targetSlot: 'reference_audio',
    operationId: 'digital_human',
    slotRole: 'reference',
    acceptedTypes: ['audio'],
    max: 1,
  });

  // Reset params back to unseeded default duration=5 to assert auto-duration on 8.2s audio pick
  await act(async () => {
    useCanvasStore.setState({
      nodes: [
        imgNode,
        audNode,
        audNode2,
        { ...lipNode, data: { ...lipNode.data, params: { operation: 'digital_human', model: 'dh-model-1', duration: 5 } } },
      ],
    });
  });
  await act(async () => {
    activeRoot.render(React.createElement(LipSyncConfigPanel, {
      nodeId: 'lip-1',
      nodeData: useCanvasStore.getState().nodes.find((n) => n.id === 'lip-1').data,
      catalog: makeLipSyncCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });

  assert.equal(rootEl.querySelectorAll('select').length, 0, 'LipSyncConfigPanel must not render native <select>');
  await pickCustomSelectOption(rootEl, '[data-lipsync-audio-select="true"]', 'Voiceover (8.2s)');

  const afterState = useCanvasStore.getState();
  const updatedLip = afterState.nodes.find((n) => n.id === 'lip-1');
  assert.equal(updatedLip.data.sourceAudioNodeId, 'aud-src');
  assert.equal(updatedLip.data.slotBindings.reference_audio?.[0]?.sourceNodeId, 'aud-src');
  assert.equal(updatedLip.data.params.model, 'dh-model-1');
  assert.equal(updatedLip.data.params.duration, 10);
  assert.ok(afterState.edges.some((e) => e.source === 'aud-src' && e.target === 'lip-1'));

  await act(async () => {
    activeRoot.render(React.createElement(LipSyncConfigPanel, {
      nodeId: 'lip-1',
      nodeData: updatedLip.data,
      catalog: makeLipSyncCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });
  assert.equal(rootEl.querySelector('[data-image-lipsync-submit="true"]').disabled, false);
  await act(async () => {
    rootEl.querySelector('[data-image-lipsync-submit="true"]').click();
  });
  assert.equal(generateCount, 1);

  // Switching audio after explicit user duration edit keeps manual duration=5
  const editedLipData = {
    ...updatedLip.data,
    lipSyncDurationEdited: true,
    params: { ...updatedLip.data.params, duration: 5 },
  };
  await act(async () => {
    useCanvasStore.setState({
      nodes: useCanvasStore.getState().nodes.map((n) => (n.id === 'lip-1' ? { ...n, data: editedLipData } : n)),
    });
  });
  await act(async () => {
    activeRoot.render(React.createElement(LipSyncConfigPanel, {
      nodeId: 'lip-1',
      nodeData: editedLipData,
      catalog: makeLipSyncCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
    }));
  });
  await pickCustomSelectOption(rootEl, '[data-lipsync-audio-select="true"]', 'Voiceover 2');
  const switchedLip = useCanvasStore.getState().nodes.find((n) => n.id === 'lip-1');
  assert.equal(switchedLip.data.sourceAudioNodeId, 'aud-src-2');
  assert.equal(switchedLip.data.params.duration, 5);
  assert.equal(useCanvasStore.getState().edges.some((e) => e.source === 'aud-src' && e.target === 'lip-1'), false);
  assert.equal(useCanvasStore.getState().edges.some((e) => e.source === 'aud-src-2' && e.target === 'lip-1'), true);

  // Clearing audio removes edge, slotBindings, and sourceAudioNodeId without touching image edge
  await pickCustomSelectOption(rootEl, '[data-lipsync-audio-select="true"]', '');
  const clearedLip = useCanvasStore.getState().nodes.find((n) => n.id === 'lip-1');
  assert.equal(clearedLip.data.sourceAudioNodeId, undefined);
  assert.deepEqual(clearedLip.data.slotBindings.reference_audio ?? [], []);
  assert.equal(useCanvasStore.getState().edges.some((e) => e.source === 'aud-src-2' && e.target === 'lip-1'), false);
  assert.equal(useCanvasStore.getState().edges.some((e) => e.source === 'img-src' && e.target === 'lip-1'), true);

  // Clearing image via symmetric handlePickImage removes only image edge and leaves upload picker accessible
  const imgNode2 = {
    id: 'img-src-2',
    type: 'material',
    position: { x: 0, y: 480 },
    data: { label: 'Portrait 2', materialType: 'image', status: 'completed', mediaUrl: 'https://example.com/p2.png' },
  };
  await act(async () => {
    useCanvasStore.setState({ nodes: [...useCanvasStore.getState().nodes, imgNode2] });
  });
  await act(async () => {
    activeRoot.render(React.createElement(LipSyncConfigPanel, {
      nodeId: 'lip-1',
      nodeData: clearedLip.data,
      catalog: makeLipSyncCatalog(),
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => { generateCount += 1; },
      execBusy: false,
      onOpenResourcePicker: (req) => { pickerCalls.push(req); },
    }));
  });
  await pickCustomSelectOption(rootEl, '[data-lipsync-image-select="true"]', 'Portrait 2');
  const swappedImgLip = useCanvasStore.getState().nodes.find((n) => n.id === 'lip-1');
  assert.equal(swappedImgLip.data.sourceImageNodeId, 'img-src-2');
  assert.equal(useCanvasStore.getState().edges.some((e) => e.source === 'img-src' && e.target === 'lip-1'), false);
  assert.equal(useCanvasStore.getState().edges.some((e) => e.source === 'img-src-2' && e.target === 'lip-1'), true);
  await act(async () => {
    rootEl.querySelector('[data-lipsync-upload-image="true"]').click();
  });
  assert.equal(pickerCalls.at(-1).targetSlot, 'reference_image');
  assert.deepEqual(pickerCalls.at(-1).acceptedTypes, ['image']);

  // Finite durationRange uses DurationControl and multi-model selector uses CustomSelect
  const rangeCatalog = makeLipSyncCatalog();
  rangeCatalog.models[0].operations[0].parameters.duration = { type: 'integer', range: { min: 1, max: 15, step: 1 }, defaultValue: 5 };
  rangeCatalog.models.push({
    ...rangeCatalog.models[0],
    id: 'dh-model-2',
    label: 'Digital Human 2',
  });
  await act(async () => {
    activeRoot.render(React.createElement(LipSyncConfigPanel, {
      nodeId: 'lip-1',
      nodeData: { ...swappedImgLip.data, params: { operation: 'digital_human', model: 'dh-model-1', duration: 6 } },
      catalog: rangeCatalog,
      onUpdateNodeData: (u) => updates.push(u),
      onGenerate: () => {},
      execBusy: false,
    }));
  });
  assert.ok(Boolean(rootEl.querySelector('[data-testid="wf-lipsync-duration-input"]')));
  await pickCustomSelectOption(rootEl, '[data-lipsync-model-select="true"]', 'Digital Human 2');
  assert.equal(updates.at(-1).params.model, 'dh-model-2');
});

test('image-tools.css keeps box-sizing: border-box on .wf-imgtool-cutout-input and qualifies cutout card specificity', () => {
  const css = readFileSync(join(pkgRoot, 'src/canvas/theme/image-tools.css'), 'utf8');
  const inputBlock = css.match(/\.wf-imgtool-cutout-input\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(inputBlock, /box-sizing:\s*border-box;/);
  assert.match(css, /\.wf-material-node__card\.wf-material-node__card--cutout\s*\{/);
});
