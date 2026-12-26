import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { planCanvasInputMutation } from '../../../../../../shared/graph/canvasInputMutationGateway.ts';
import { recomputeCanvasSlots } from '../../../../../../shared/graph/canvasSlotRecompute.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../../../../..');
const { JSDOM } = createRequire(new URL('../../../../../../omnimux/package.json', import.meta.url))('jsdom');
const dom = new JSDOM('<!doctype html><html><body><main></main><button id="anchor">well</button></body></html>', { url: 'https://example.test' });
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

const stubToasts = [];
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
globalThis.__slotRemoveStore = stubStoreState;
globalThis.__slotRemoveToasts = stubToasts;

const stubMap = new Map([
  ['useUpstreamMedia', `
    export const useUpstreamMedia = (targetId) => {
      const s = globalThis.__slotRemoveStore;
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
            textContent: n.data.content,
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
      (selector) => selector(globalThis.__slotRemoveStore),
      {
        getState: () => globalThis.__slotRemoveStore,
        subscribe: (fn) => {
          globalThis.__slotRemoveStore.listeners.add(fn);
          return () => globalThis.__slotRemoveStore.listeners.delete(fn);
        },
      },
    );
  `],
  ['generationPreferencesStore', 'export const rememberGenerationModel = async () => {};'],
  ['i18n', `import zh from ${JSON.stringify(resolve(root, 'src/canvas/i18n/dict.zh.ts'))}; export const useT = () => (key) => new Map(Object.entries(zh)).get(key) ?? key;`],
  ['ui', 'export const CustomSelect = () => null; export const CustomSlider = () => null; export const toast = { error: (m) => globalThis.__slotRemoveToasts.push(m), warning: () => {}, info: (m) => globalThis.__slotRemoveToasts.push(m), success: (m) => globalThis.__slotRemoveToasts.push(m) };'],
]);

function makePlugins() {
  return [{
    name: 'slot-remove-stubs',
    setup(b) {
      b.onResolve({ filter: /(?:useUpstreamMedia|useModelParameterSchema|\/canvasStore|generationPreferencesStore|\/i18n|\/ui)$/ }, (args) => {
        const name = args.path.split('/').pop() ?? '';
        return stubMap.has(name) ? { path: name, namespace: 'slot-remove-stubs' } : undefined;
      });
      b.onLoad({ filter: /.*/, namespace: 'slot-remove-stubs' }, (args) => ({
        contents: stubMap.get(args.path) ?? '',
        loader: 'tsx',
        resolveDir: root,
      }));
    },
  }];
}

async function loadBundle(entryPath) {
  const out = await build({
    absWorkingDir: root,
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    jsx: 'automatic',
    platform: 'node',
    format: 'cjs',
    external: ['react', 'react-dom', 'react-dom/client'],
    logLevel: 'silent',
    plugins: makePlugins(),
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', out.outputFiles[0].text)(
    createRequire(import.meta.url),
    mod,
    mod.exports,
  );
  return mod.exports.default;
}

const SlotHoverPreview = await loadBundle(resolve(here, 'SlotHoverPreview.tsx'));
const ConfigPanel = await loadBundle(resolve(here, '../index.tsx'));

const catalog = {
  source: 'omnimux',
  defaults: { video: 'vid-multi', image: 'img-gen', text: 'txt-gen' },
  video: [{ id: 'vid-multi', label: 'vid-multi', family: 'seedance', operations: [] }],
  image: [{ id: 'img-gen', label: 'img-gen', family: 'openai', operations: [] }],
  text: [{ id: 'txt-gen', label: 'txt-gen', family: 'google', operations: [] }],
  models: [
    {
      id: 'vid-multi',
      label: 'vid-multi',
      family: 'seedance',
      listed: true,
      operations: [{
        id: 'video_multi_ref',
        label: '全能参考',
        listed: true,
        output: { type: 'video' },
        inputs: [
          { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', valueSources: ['local_field', 'upstream_output'], composition: { kind: 'content_with_instruction', localRole: 'instruction' }, min: 1, max: 1 },
          { slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 0, max: 4 },
        ],
        execution: { status: 'live' },
      }],
    },
    {
      id: 'img-gen',
      label: 'img-gen',
      family: 'openai',
      listed: true,
      operations: [
        {
          id: 'text_to_image',
          label: '文生图',
          listed: true,
          output: { type: 'image' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 },
          ],
          execution: { status: 'live' },
        },
        {
          id: 'image_to_image',
          label: '图生图',
          listed: true,
          output: { type: 'image' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 },
            { slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 4 },
          ],
          execution: { status: 'live' },
        },
      ],
    },
    {
      id: 'txt-gen',
      label: 'txt-gen',
      family: 'google',
      listed: true,
      operations: [{
        id: 'chat',
        label: '对话',
        listed: true,
        output: { type: 'text' },
        inputs: [
          { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 },
        ],
        execution: { status: 'live' },
      }],
    },
  ],
};

let reactRoot;
after(async () => {
  if (reactRoot) await act(() => reactRoot.unmount());
  dom.window.close();
});

async function mountConfigPanel() {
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
  };
  await renderNow();
  const listener = () => { void renderNow(); };
  stubStoreState.listeners.add(listener);
  return { renderNow, unsub: () => stubStoreState.listeners.delete(listener) };
}

function labelsOfPreview() {
  return [...document.querySelectorAll('.wf-slot-hover-preview__actions button')].map((b) => b.textContent?.trim());
}

describe('SlotHoverPreview remove action', () => {
  test('renders [替换, 移除] for active slots and [替换, 使用, 移除] for legacy inactive slots', async () => {
    if (!reactRoot) reactRoot = createRoot(document.querySelector('main'));
    const anchor = document.querySelector('#anchor');
    anchor.getBoundingClientRect = () => ({ x: 400, y: 500, left: 400, right: 447, top: 500, bottom: 547, width: 47, height: 47 });
    const upstream = { nodeId: 'img-1', edgeId: 'e-1', label: 'a.png', materialType: 'image', availability: 'ready', hasMedia: true, url: 'https://example.test/a.png' };

    let removed = 0;
    let reactivated = 0;
    await act(async () => {
      reactRoot.render(React.createElement(SlotHoverPreview, {
        anchor, upstream, use: 'active', onReplace() {}, onSetUse() {}, onRemove() { removed += 1; }, onClose() {},
      }));
    });
    assert.deepEqual(labelsOfPreview(), ['替换', '移除']);
    await act(async () => {
      document.querySelector('.wf-slot-hover-preview button[aria-label="移除"]').click();
    });
    assert.equal(removed, 1);

    await act(async () => {
      reactRoot.render(React.createElement(SlotHoverPreview, {
        anchor, upstream, use: 'inactive', onReplace() {}, onSetUse(next) { if (next === 'active') reactivated += 1; }, onRemove() { removed += 1; }, onClose() {},
      }));
    });
    assert.deepEqual(labelsOfPreview(), ['替换', '使用', '移除']);
    await act(async () => {
      [...document.querySelectorAll('.wf-slot-hover-preview button')].find((b) => b.textContent?.trim() === '使用').click();
    });
    assert.equal(reactivated, 1);
  });

  test('clicking 移除 disconnects upstream edge, syncs @ref (tail degrade + lead reorder), keeps node, emits no toast, and undoes atomically', async () => {
    stubToasts.length = 0;
    const img1 = { id: 'img-1', type: 'material', position: { x: 0, y: 0 }, data: { label: 'scene.png', materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.test/1.png', mimeType: 'image/png' } };
    const img2 = { id: 'img-2', type: 'material', position: { x: 0, y: 120 }, data: { label: 'char.png', materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.test/2.png', mimeType: 'image/png' } };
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
        prompt: '以 @ref[img-1:0:scene.png] 为底，融合 @ref[img-2:1:char.png]。',
      },
    };
    stubStoreState.catalogRuntime = catalog;
    stubStoreState.past = [];
    stubStoreState.future = [];
    const init = planCanvasInputMutation(
      { nodes: [img1, img2, target], edges: [] },
      { addEdges: [{ id: 'e-1', source: 'img-1', target: 'target' }, { id: 'e-2', source: 'img-2', target: 'target' }] },
      { catalog },
    );
    stubStoreState.nodes = init.nodes;
    stubStoreState.edges = init.edges;

    const { renderNow, unsub } = await mountConfigPanel();
    try {
      // Tail remove: img-2
      const well2 = document.querySelector('[data-slot-edge="e-2"]');
      assert.ok(well2);
      await act(async () => { well2.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: false })); });
      await act(async () => { well2.focus(); });
      assert.deepEqual(labelsOfPreview(), ['替换', '移除']);
      await act(async () => {
        document.querySelector('.wf-slot-hover-preview button[aria-label="移除"]').click();
      });
      await renderNow();

      assert.deepEqual(stubStoreState.edges.map((e) => e.id), ['e-1']);
      assert.ok(stubStoreState.nodes.some((n) => n.id === 'img-2'), 'upstream node must remain');
      assert.equal(document.querySelector('[data-slot-edge="e-2"]'), null);
      assert.equal(stubStoreState.nodes.find((n) => n.id === 'target').data.prompt, '以 @ref[img-1:0:scene.png] 为底，融合 @图片2。');
      assert.equal(stubToasts.length, 0, 'successful removal must not emit toast');

      // Single undo restores edge, well, and prompt
      await act(async () => { stubStoreState.undo(); });
      await renderNow();
      assert.deepEqual(stubStoreState.edges.map((e) => e.id), ['e-1', 'e-2']);
      assert.equal(stubStoreState.nodes.find((n) => n.id === 'target').data.prompt, '以 @ref[img-1:0:scene.png] 为底，融合 @ref[img-2:1:char.png]。');

      // Lead remove: img-1 -> orphan stripped, surviving img-2 index shifts to 0
      const well1 = document.querySelector('[data-slot-edge="e-1"]');
      await act(async () => { well1.focus(); });
      await act(async () => {
        document.querySelector('.wf-slot-hover-preview button[aria-label="移除"]').click();
      });
      await renderNow();
      assert.deepEqual(stubStoreState.edges.map((e) => e.id), ['e-2']);
      assert.equal(stubStoreState.nodes.find((n) => n.id === 'target').data.prompt, '以 为底，融合 @ref[img-2:0:char.png]。');
    } finally {
      unsub();
    }
  });

  test('image node switches back to text_to_image when last reference image is removed', async () => {
    const img1 = { id: 'img-1', type: 'material', position: { x: 0, y: 0 }, data: { label: 'ref.png', materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.test/ref.png', mimeType: 'image/png' } };
    const target = {
      id: 'target',
      type: 'material',
      position: { x: 300, y: 0 },
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        selectedTool: 'image-generation',
        inputBindingVersion: 1,
        params: { model: 'img-gen', operation: 'text_to_image' },
        prompt: '画一只猫',
      },
    };
    stubStoreState.catalogRuntime = catalog;
    stubStoreState.past = [];
    stubStoreState.future = [];
    const init = planCanvasInputMutation(
      { nodes: [img1, target], edges: [] },
      { addEdges: [{ id: 'e-ref', source: 'img-1', target: 'target' }] },
      { catalog },
    );
    assert.equal(init.nodes.find((n) => n.id === 'target').data.params.operation, 'image_to_image');
    stubStoreState.nodes = init.nodes;
    stubStoreState.edges = init.edges;

    const { renderNow, unsub } = await mountConfigPanel();
    try {
      await act(async () => { document.querySelector('[data-slot-edge="e-ref"]').focus(); });
      await act(async () => {
        document.querySelector('.wf-slot-hover-preview button[aria-label="移除"]').click();
      });
      await renderNow();
      assert.equal(stubStoreState.edges.length, 0);
      assert.equal(stubStoreState.nodes.find((n) => n.id === 'target').data.params.operation, 'text_to_image');
    } finally {
      unsub();
    }
  });

  test('removes orphaned pinned dead-edge binding cleanly and supports undo', async () => {
    const target = {
      id: 'target',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'video',
        nodeKind: 'generate',
        selectedTool: 'video-generation',
        inputBindingVersion: 1,
        params: { model: 'vid-multi', operation: 'video_multi_ref' },
        slotBindings: { reference_images: [{ edgeId: 'e-dead', sourceNodeId: 'gone', pinned: true }] },
        slotConflicts: [{ slot: 'reference_images', occupant: { edgeId: 'e-dead', sourceNodeId: 'gone', pinned: true }, reason: 'input_unavailable' }],
        slotStandbyEdgeIds: ['e-other'],
        slotDisplayOrder: ['e-dead'],
        videoSlotDrafts: { video_multi_ref: { reference_images: [{ edgeId: 'e-dead', sourceNodeId: 'gone', pinned: true }] } },
        prompt: '',
      },
    };
    stubStoreState.catalogRuntime = catalog;
    stubStoreState.nodes = [target];
    stubStoreState.edges = [];
    stubStoreState.past = [];
    stubStoreState.future = [];

    const { renderNow, unsub } = await mountConfigPanel();
    try {
      const deadWell = document.querySelector('[data-slot-edge="e-dead"]');
      assert.ok(deadWell);
      await act(async () => { deadWell.focus(); });
      assert.deepEqual(labelsOfPreview(), ['替换', '移除']);
      await act(async () => {
        document.querySelector('.wf-slot-hover-preview button[aria-label="移除"]').click();
      });
      await renderNow();

      const cleaned = stubStoreState.nodes[0].data;
      assert.deepEqual(cleaned.slotBindings?.reference_images ?? [], []);
      assert.deepEqual(cleaned.slotConflicts, []);
      assert.deepEqual(cleaned.slotStandbyEdgeIds, ['e-other']);
      assert.equal(Object.hasOwn(cleaned, 'slotDisplayOrder') ? cleaned.slotDisplayOrder : undefined, undefined);
      assert.deepEqual(cleaned.videoSlotDrafts.video_multi_ref.reference_images, []);

      await act(async () => { stubStoreState.undo(); });
      await renderNow();
      assert.equal(stubStoreState.nodes[0].data.slotBindings.reference_images.length, 1);
    } finally {
      unsub();
    }
  });

  test('textOnlySources sibling textPreview also offers 移除 and disconnects upstream text edge', async () => {
    const txt = { id: 'txt-1', type: 'material', position: { x: 0, y: 0 }, data: { label: '脚本节点', materialType: 'text', nodeKind: 'import', status: 'ready', content: '一段正文' } };
    const target = {
      id: 'target',
      type: 'material',
      position: { x: 300, y: 0 },
      data: {
        materialType: 'text',
        nodeKind: 'generate',
        selectedTool: 'text-generation',
        inputBindingVersion: 1,
        params: { model: 'txt-gen', operation: 'chat' },
        prompt: '',
      },
    };
    stubStoreState.catalogRuntime = catalog;
    stubStoreState.nodes = [txt, target];
    stubStoreState.edges = [{ id: 'e-txt', source: 'txt-1', target: 'target' }];
    stubStoreState.past = [];
    stubStoreState.future = [];

    const { renderNow, unsub } = await mountConfigPanel();
    try {
      const chip = document.querySelector('[data-testid="wf-text-inputs"] [data-source-node-id="txt-1"]');
      assert.ok(chip);
      await act(async () => { chip.focus(); });
      assert.deepEqual(labelsOfPreview(), ['移除']);
      await act(async () => {
        document.querySelector('.wf-slot-hover-preview button[aria-label="移除"]').click();
      });
      await renderNow();
      assert.equal(stubStoreState.edges.length, 0);
      assert.ok(stubStoreState.nodes.some((n) => n.id === 'txt-1'));
    } finally {
      unsub();
    }
  });

  test('recomputeCanvasSlots prunes disconnected refs on unresolved visual draft early return', () => {
    const unresolvedCatalog = {
      source: 'omnimux',
      models: [{
        id: 'managed-img',
        label: 'managed-img',
        listed: true,
        channelGroups: [{ id: 'g1', label: '线路1', enabled: true }],
        operations: [{ id: 'image_to_image', listed: true, output: { type: 'image' }, inputs: [{ slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 4 }] }],
      }],
      image: [], video: [], text: [], audio: [],
    };
    const node = {
      id: 'target',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        params: { model: 'managed-img', operation: 'image_to_image', routing: { allowedGroups: ['retired'] } },
        slotBindings: { reference_images: [{ edgeId: 'e-gone', sourceNodeId: 'src-gone', pinned: true }] },
        slotConflicts: [{ slot: 'reference_images', occupant: { edgeId: 'e-gone', sourceNodeId: 'src-gone', pinned: true }, reason: 'input_unavailable' }],
        slotStandbyEdgeIds: ['e-gone', 'e-keep'],
        slotDisplayOrder: ['e-gone'],
        videoSlotDrafts: { image_to_image: { reference_images: [{ edgeId: 'e-gone', sourceNodeId: 'src-gone', pinned: true }] } },
      },
    };
    const result = recomputeCanvasSlots(node, { nodes: [node], edges: [] }, { catalog: unresolvedCatalog }, node, new Set(), new Set(['e-gone']));
    assert.deepEqual(result.data.slotBindings.reference_images, []);
    assert.deepEqual(result.data.slotConflicts, []);
    assert.deepEqual(result.data.slotStandbyEdgeIds, ['e-keep']);
    assert.equal(Object.hasOwn(result.data, 'slotDisplayOrder'), false);
    assert.deepEqual(result.data.videoSlotDrafts.image_to_image.reference_images, []);
  });

  test('recomputeCanvasSlots prunes disconnected refs on unsupported group operation early return without leaving slotDisplayOrder key', () => {
    const groupCatalog = {
      source: 'omnimux',
      models: [{
        id: 'grouped-img',
        label: 'grouped-img',
        listed: true,
        channelGroups: [{
          id: 'g1',
          label: '线路1',
          enabled: true,
          constraints: { operations: ['text_to_image'] },
        }],
        operations: [
          { id: 'text_to_image', listed: true, output: { type: 'image' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }] },
          { id: 'image_to_image', listed: true, output: { type: 'image' }, inputs: [{ slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 4 }] },
        ],
      }],
      image: [], video: [], text: [], audio: [],
    };
    const node = {
      id: 'target',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        params: { model: 'grouped-img', operation: 'image_to_image', routing: { allowedGroups: ['g1'] } },
        slotBindings: { reference_images: [{ edgeId: 'e-gone', sourceNodeId: 'src-gone', pinned: true }] },
        slotConflicts: [{ slot: 'reference_images', occupant: { edgeId: 'e-gone', sourceNodeId: 'src-gone', pinned: true }, reason: 'input_unavailable' }],
        slotStandbyEdgeIds: ['e-gone', 'e-keep'],
        slotDisplayOrder: ['e-gone'],
        videoSlotDrafts: { image_to_image: { reference_images: [{ edgeId: 'e-gone', sourceNodeId: 'src-gone', pinned: true }] } },
      },
    };
    const result = recomputeCanvasSlots(node, { nodes: [node], edges: [] }, { catalog: groupCatalog }, node, new Set(), new Set(['e-gone']));
    assert.deepEqual(result.data.slotBindings.reference_images, []);
    assert.deepEqual(result.data.slotConflicts, []);
    assert.deepEqual(result.data.slotStandbyEdgeIds, ['e-keep']);
    assert.equal(Object.hasOwn(result.data, 'slotDisplayOrder'), false);
    assert.deepEqual(result.data.videoSlotDrafts.image_to_image.reference_images, []);
  });

  test('shows error toast when removing occupant is rejected by mutation gateway', async () => {
    stubToasts.length = 0;
    const img1 = { id: 'img-1', type: 'material', position: { x: 0, y: 0 }, data: { label: 'a.png', materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.test/1.png', mimeType: 'image/png' } };
    const target = {
      id: 'target',
      type: 'material',
      position: { x: 400, y: 0 },
      data: {
        materialType: 'video',
        nodeKind: 'generate',
        selectedTool: 'video-generation',
        inputBindingVersion: 1,
        params: { model: 'vid-multi', operation: 'video_multi_ref' },
        prompt: '',
      },
    };
    stubStoreState.catalogRuntime = catalog;
    const init = planCanvasInputMutation(
      { nodes: [img1, target], edges: [] },
      { addEdges: [{ id: 'e-fail', source: 'img-1', target: 'target' }] },
      { catalog },
    );
    stubStoreState.nodes = init.nodes;
    stubStoreState.edges = init.edges;
    const originalApply = stubStoreState.applyCanvasInputMutation;
    stubStoreState.applyCanvasInputMutation = () => ({ status: 'rejected', reasonCode: 'input_unavailable', nodes: stubStoreState.nodes, edges: stubStoreState.edges });
    const { unsub } = await mountConfigPanel();
    try {
      await act(async () => { document.querySelector('[data-slot-edge="e-fail"]').focus(); });
      await act(async () => { document.querySelector('.wf-slot-hover-preview button[aria-label="移除"]').click(); });
      assert.equal(stubToasts.length, 1);
      assert.equal(stubToasts[0], '素材不可用，请替换或移除');
      assert.deepEqual(stubStoreState.edges.map((e) => e.id), ['e-fail']);
    } finally {
      stubStoreState.applyCanvasInputMutation = originalApply;
      unsub();
    }
  });
});
