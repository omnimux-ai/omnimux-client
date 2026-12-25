import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { canSwapWells, findDropTargetAtPoint } from './slotDragPolicy.ts';
import { planCanvasInputMutation } from '../../../../../../shared/graph/canvasInputMutationGateway.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../../../../..');
const { JSDOM } = createRequire(new URL('../../../../../../omnimux/package.json', import.meta.url))('jsdom');
const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', { url: 'https://example.test' });
for (const name of ['window', 'document', 'Node', 'HTMLElement', 'Element', 'MouseEvent', 'KeyboardEvent', 'Event']) {
  globalThis[name] = dom.window[name];
}
globalThis.PointerEvent = dom.window.MouseEvent;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
dom.window.Range.prototype.getBoundingClientRect = () => ({ left: 100, top: 200, bottom: 218, width: 1, height: 18 });
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');

const stubStoreState = {
  nodes: [],
  edges: [],
  catalogRuntime: null,
  past: [],
  future: [],
  listeners: new Set(),
  emit() {
    for (const fn of this.listeners) fn();
  },
  pushHistory() {
    this.past.push(JSON.stringify({ nodes: this.nodes, edges: this.edges }));
    this.future = [];
  },
  undo() {
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(JSON.stringify({ nodes: this.nodes, edges: this.edges }));
    const parsed = JSON.parse(prev);
    this.nodes = parsed.nodes;
    this.edges = parsed.edges;
    this.emit();
  },
  applyCanvasInputMutation(mutation, options = {}) {
    const plan = planCanvasInputMutation(
      { nodes: this.nodes, edges: this.edges },
      mutation,
      { catalog: this.catalogRuntime },
    );
    if (plan.status !== 'allowed') return plan;
    if (options.undoStep) this.pushHistory();
    this.nodes = plan.nodes;
    this.edges = plan.edges;
    this.emit();
    return plan;
  },
};
globalThis.__slotDragStore = stubStoreState;

const stubMap = new Map([
  ['useUpstreamMedia', `
    export const useUpstreamMedia = (targetId) => {
      const s = globalThis.__slotDragStore;
      return s.edges
        .filter((e) => e.target === targetId)
        .map((e) => {
          const n = s.nodes.find((item) => item.id === e.source);
          if (!n) return null;
          return {
            edgeId: e.id,
            nodeId: n.id,
            label: n.data.label,
            materialType: n.data.materialType,
            availability: 'ready',
            hasMedia: true,
            url: n.data.mediaUrl,
            mimeType: n.data.mimeType,
          };
        })
        .filter(Boolean);
    };
    export const toUpstreamSnapshots = (items) => items;
  `],
  ['useModelParameterSchema', 'export const getCachedCatalog = () => null; export const useModelParameterSchema = (kind, id, catalog) => ({ schema: {}, modelItem: catalog?.models?.find((m) => m.id === id), aspectRatioOptions: [], defaultAspectRatio: "16:9", isAspectRatioValid: () => true, defaultDuration: 5, isDurationValid: () => true });'],
  ['canvasStore', `
    export const useCanvasStore = Object.assign(
      (selector) => selector(globalThis.__slotDragStore),
      {
        getState: () => globalThis.__slotDragStore,
        subscribe: (fn) => {
          globalThis.__slotDragStore.listeners.add(fn);
          return () => globalThis.__slotDragStore.listeners.delete(fn);
        },
      },
    );
  `],
  ['generationPreferencesStore', 'export const rememberGenerationModel = async () => {};'],
  ['i18n', `import zh from ${JSON.stringify(resolve(root, 'src/canvas/i18n/dict.zh.ts'))}; export const useT = () => (key) => new Map(Object.entries(zh)).get(key) ?? key;`],
  ['ui', 'export const CustomSelect = () => null; export const CustomSlider = () => null; export const toast = { error: () => {}, warning: () => {}, info: () => {}, success: () => {} };'],
]);

const bundle = await build({
  absWorkingDir: root,
  entryPoints: [resolve(here, '../index.tsx')],
  bundle: true,
  write: false,
  jsx: 'automatic',
  platform: 'node',
  format: 'cjs',
  external: ['react', 'react-dom', 'react-dom/client'],
  logLevel: 'silent',
  plugins: [
    {
      name: 'slot-drag-stubs',
      setup(b) {
        b.onResolve({ filter: /(?:useUpstreamMedia|useModelParameterSchema|\/canvasStore|generationPreferencesStore|\/i18n|\/ui)$/ }, (args) => {
          const name = args.path.split('/').pop() ?? '';
          return stubMap.has(name) ? { path: name, namespace: 'slot-drag-stubs' } : undefined;
        });
        b.onLoad({ filter: /.*/, namespace: 'slot-drag-stubs' }, (args) => ({
          contents: stubMap.get(args.path) ?? '',
          loader: 'tsx',
          resolveDir: root,
        }));
      },
    },
  ],
});
const loadedMod = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
  createRequire(import.meta.url),
  loadedMod,
  loadedMod.exports,
);
const ConfigPanel = loadedMod.exports.default;

const catalog = {
  source: 'omnimux',
  defaults: { video: 'vid-multi' },
  video: [{ id: 'vid-multi', label: 'vid-multi', family: 'seedance', operations: [] }],
  models: [
    {
      id: 'vid-multi',
      label: 'vid-multi',
      family: 'seedance',
      listed: true,
      operations: [
        {
          id: 'video_multi_ref',
          label: '全能参考',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', valueSources: ['local_field', 'upstream_output'], composition: { kind: 'content_with_instruction', localRole: 'instruction' }, min: 1, max: 1 },
            { slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 0, max: 4 },
            { slot: 'reference_videos', type: 'video', role: 'reference', source: 'upstream_edge', min: 0, max: 2 },
          ],
          execution: { status: 'live' },
        },
        {
          id: 'first_last_frame',
          label: '首尾帧',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 0, max: 1 },
            { slot: 'first_frame', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 1, max: 1 },
            { slot: 'last_frame', type: 'image', role: 'last_frame', source: 'upstream_edge', min: 1, max: 1 },
          ],
          execution: { status: 'live' },
        },
      ],
    },
  ],
};

let reactRoot;
after(async () => {
  if (reactRoot) await act(() => reactRoot.unmount());
  dom.window.close();
});

function installWellRects() {
  const wells = [...document.querySelectorAll('[data-slot-drop-id]')];
  wells.forEach((el, idx) => {
    const left = 20 + idx * 55;
    el.getBoundingClientRect = () => ({
      left,
      right: left + 47,
      top: 40,
      bottom: 87,
      width: 47,
      height: 47,
      x: left,
      y: 40,
    });
  });
  return wells;
}

async function mountPanel() {
  if (!reactRoot) reactRoot = createRoot(document.querySelector('main'));
  const renderNow = async () => {
    const target = stubStoreState.nodes.find((n) => n.id === 'target');
    await act(async () => {
      reactRoot.render(
        React.createElement(ConfigPanel, {
          nodeId: 'target',
          nodeData: target.data,
          catalog,
          onUpdateNodeData: (updates) => {
            stubStoreState.nodes = stubStoreState.nodes.map((n) => (
              n.id === 'target' ? { ...n, data: { ...n.data, ...updates } } : n
            ));
            stubStoreState.emit();
          },
          onGenerate: () => {},
          execBusy: false,
        }),
      );
    });
    installWellRects();
  };
  await renderNow();
  const unsub = () => stubStoreState.listeners.delete(listener);
  const listener = () => { void renderNow(); };
  stubStoreState.listeners.add(listener);
  return { renderNow, unsub };
}

function pointerEvent(type, clientX, clientY, extra = {}) {
  return new window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX,
    clientY,
    ...extra,
  });
}

describe('slotDragPolicy pure rules', () => {
  const imgSpec = { slot: 'reference_images', type: 'image', role: 'reference', min: 0, max: 4, labelKey: '' };
  const vidSpec = { slot: 'reference_videos', type: 'video', role: 'reference', min: 0, max: 2, labelKey: '' };
  const firstSpec = { slot: 'first_frame', type: 'image', role: 'first_frame', min: 1, max: 1, labelKey: '' };
  const lastSpec = { slot: 'last_frame', type: 'image', role: 'last_frame', min: 1, max: 1, labelKey: '' };

  test('allows strip same-slot, strip cross-modality, and pair filled→empty while rejecting incompatible named and gap misses', () => {
    const imgA = { dropId: 'i:1', slot: 'reference_images', edgeId: 'e1', spec: imgSpec, materialType: 'image', state: 'ready', isStripReference: true, remainingCapacity: 2 };
    const imgB = { dropId: 'i:2', slot: 'reference_images', edgeId: 'e2', spec: imgSpec, materialType: 'image', state: 'ready', isStripReference: true, remainingCapacity: 2 };
    const vidA = { dropId: 'v:1', slot: 'reference_videos', edgeId: 'e3', spec: vidSpec, materialType: 'video', state: 'ready', isStripReference: true, remainingCapacity: 1 };
    const badImg = { dropId: 'i:bad', slot: 'reference_images', edgeId: 'eb', spec: imgSpec, materialType: 'image', state: 'invalid', isStripReference: true, remainingCapacity: 2 };

    assert.equal(canSwapWells(imgA, imgB, 'strip'), true);
    assert.equal(canSwapWells(imgA, vidA, 'strip'), true);
    assert.equal(canSwapWells(imgA, badImg, 'strip'), false);
    assert.equal(canSwapWells(badImg, imgA, 'strip'), false);

    const pFirst = { dropId: 'f:1', slot: 'first_frame', edgeId: 'ef', spec: firstSpec, materialType: 'image', state: 'ready', isStripReference: false, remainingCapacity: 0 };
    const pLastEmpty = { dropId: 'l:e', slot: 'last_frame', spec: lastSpec, materialType: 'image', isStripReference: false, remainingCapacity: 1 };
    assert.equal(canSwapWells(pFirst, pLastEmpty, 'pair'), true);

    const namedImg = { dropId: 'n:i', slot: 'character', edgeId: 'ec', spec: { ...imgSpec, slot: 'character' }, materialType: 'image', state: 'ready', isStripReference: false, remainingCapacity: 0 };
    const namedAud = { dropId: 'n:a', slot: 'driving_audio', edgeId: 'ea', spec: { slot: 'driving_audio', type: 'audio', role: 'audio_track', min: 1, max: 1, labelKey: '' }, materialType: 'audio', state: 'ready', isStripReference: false, remainingCapacity: 0 };
    assert.equal(canSwapWells(namedImg, namedAud, 'named'), false);

    const hit = findDropTargetAtPoint(
      72, 60,
      [
        { descriptor: imgA, rect: { left: 20, right: 67, top: 40, bottom: 87 } },
        { descriptor: imgB, rect: { left: 75, right: 122, top: 40, bottom: 87 } },
      ],
      imgA,
      'strip',
      4,
    );
    assert.equal(hit?.dropId, 'i:2', '4px slack covers gap edge smoothly');
  });
});

describe('SlotWells + ConfigPanel + PromptTokenEditor drag reorder integration', () => {
  test('drag >= 5px swaps image strip wells, updates both @ref and @Image1/@Image2 chips, supports Escape cancel, Alt+Arrow and Undo', async () => {
    const imgA = { id: 'img-a', type: 'material', position: { x: 0, y: 0 }, data: { label: 'scene.png', materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.test/a.png', mimeType: 'image/png' } };
    const imgB = { id: 'img-b', type: 'material', position: { x: 0, y: 120 }, data: { label: 'char.png', materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.test/b.png', mimeType: 'image/png' } };
    const vidA = { id: 'vid-a', type: 'material', position: { x: 0, y: 240 }, data: { label: 'cam.mp4', materialType: 'video', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.test/v.mp4', mimeType: 'video/mp4' } };
    const target = {
      id: 'target',
      type: 'material',
      position: { x: 400, y: 0 },
      data: {
        materialType: 'video',
        nodeKind: 'generate',
        selectedTool: 'video-generation',
        inputBindingVersion: 1,
        autoOperationId: null,
        params: { model: 'vid-multi', operation: 'video_multi_ref' },
        prompt: 'A @ref[img-a:0:scene.png] B @Image2 C @Video3',
      },
    };
    stubStoreState.catalogRuntime = catalog;
    stubStoreState.past = [];
    stubStoreState.future = [];
    const init = planCanvasInputMutation(
      { nodes: [imgA, imgB, vidA, target], edges: [] },
      {
        addEdges: [
          { id: 'e-a', source: 'img-a', target: 'target' },
          { id: 'e-b', source: 'img-b', target: 'target' },
          { id: 'e-v', source: 'vid-a', target: 'target' },
        ],
      },
      { catalog },
    );
    stubStoreState.nodes = init.nodes;
    stubStoreState.edges = init.edges;

    const { renderNow, unsub } = await mountPanel();
    try {
      let wells = installWellRects();
      // 1. Movement < 5px does not start drag or swap.
      await act(async () => {
        wells[0].dispatchEvent(pointerEvent('pointerdown', 40, 60));
        window.dispatchEvent(pointerEvent('pointermove', 42, 61));
      });
      assert.equal(document.querySelector('.wf-slot-well-ghost'), null);
      await act(async () => {
        window.dispatchEvent(pointerEvent('pointerup', 42, 61));
      });
      assert.equal(stubStoreState.nodes.find((n) => n.id === 'target').data.prompt, 'A @ref[img-a:0:scene.png] B @Image2 C @Video3');

      // 2. Drag >= 5px then press Escape cancels cleanly.
      await act(async () => {
        wells[0].dispatchEvent(pointerEvent('pointerdown', 40, 60));
        window.dispatchEvent(pointerEvent('pointermove', 95, 60));
      });
      const ghost = document.querySelector('.wf-slot-well-ghost');
      assert.ok(ghost, 'drag ghost portal mounts');
      assert.ok(ghost.classList.contains('wf-slot-well--has-ordinal'), 'drag ghost includes has-ordinal padding class when numbered');
      assert.ok(document.querySelector('[data-slot-dragging="true"]'), 'dragging source attr set');
      assert.ok(document.querySelector('[data-slot-drop-target="true"]'), 'drop target highlight set');
      await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      assert.equal(document.querySelector('.wf-slot-well-ghost'), null);
      // Matching pointerup finishes Escape suppression cleanly (JSDOM aliases PointerEvent to MouseEvent).
      await act(async () => {
        window.dispatchEvent(pointerEvent('pointerup', 95, 60));
      });
      assert.equal(stubStoreState.nodes.find((n) => n.id === 'target').data.prompt, 'A @ref[img-a:0:scene.png] B @Image2 C @Video3');

      // 3. Complete drag from img-a (0) onto img-b (1).
      await act(async () => {
        wells[0].dispatchEvent(pointerEvent('pointerdown', 40, 60));
        window.dispatchEvent(pointerEvent('pointermove', 95, 60));
        window.dispatchEvent(pointerEvent('pointerup', 95, 60));
      });
      await renderNow();

      const afterImgSwap = stubStoreState.nodes.find((n) => n.id === 'target').data;
      assert.equal(afterImgSwap.prompt, 'A @ref[img-a:1:scene.png] B @Image2 C @Video3');
      const tokenLabels1 = [...document.querySelectorAll('.wf-prompt-token .wf-prompt-token__label')].map((el) => el.textContent);
      assert.deepEqual(tokenLabels1, ['图片 2', '图片 2', '视频 3']);
      assert.equal(document.querySelectorAll('.wf-prompt-token')[1].getAttribute('data-node-id'), 'img-a');

      // 4. Cross-modality drag: drag video (idx 2) onto first well (img-b, idx 0).
      wells = installWellRects();
      await act(async () => {
        wells[2].dispatchEvent(pointerEvent('pointerdown', 150, 60));
        window.dispatchEvent(pointerEvent('pointermove', 40, 60));
        window.dispatchEvent(pointerEvent('pointerup', 40, 60));
      });
      await renderNow();
      const afterCrossSwap = stubStoreState.nodes.find((n) => n.id === 'target').data;
      assert.deepEqual(afterCrossSwap.slotDisplayOrder, ['e-v', 'e-a', 'e-b']);
      assert.equal(afterCrossSwap.prompt, 'A @ref[img-a:1:scene.png] B @Image2 C @Video3');
      const badges = [...document.querySelectorAll('.wf-slot-well__ordinal')].map((el) => el.textContent);
      assert.deepEqual(badges, ['1', '2', '3']);
      const wellEdges = [...document.querySelectorAll('[data-slot-drop-id]')].map((el) => el.getAttribute('data-slot-edge'));
      assert.deepEqual(wellEdges, ['e-v', 'e-a', 'e-b']);

      // 5. Alt+ArrowRight keyboard reorder moves first well right.
      wells = installWellRects();
      await act(async () => {
        wells[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
      });
      await renderNow();
      assert.deepEqual(
        stubStoreState.nodes.find((n) => n.id === 'target').data.slotDisplayOrder,
        ['e-a', 'e-v', 'e-b'],
      );
      assert.equal(
        stubStoreState.nodes.find((n) => n.id === 'target').data.prompt,
        'A @ref[img-a:0:scene.png] B @Image2 C @Video3',
      );

      // 6. Single undo restores previous state atomically.
      await act(async () => {
        stubStoreState.undo();
      });
      await renderNow();
      assert.deepEqual(
        stubStoreState.nodes.find((n) => n.id === 'target').data.slotDisplayOrder,
        ['e-v', 'e-a', 'e-b'],
      );
      assert.equal(
        stubStoreState.nodes.find((n) => n.id === 'target').data.prompt,
        'A @ref[img-a:1:scene.png] B @Image2 C @Video3',
      );
    } finally {
      unsub();
    }
  });
});
