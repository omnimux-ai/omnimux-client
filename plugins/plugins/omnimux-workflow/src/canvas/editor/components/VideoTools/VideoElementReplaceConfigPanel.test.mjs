import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { en as videoToolsEn, zh as videoToolsZh } from '../../../i18n/domains/videoTools.ts';
import {
  VIDEO_ELEMENT_REPLACE_ORIGIN,
  VIDEO_MOTION_TRANSFER_ORIGIN,
  planVideoElementReplaceDraft,
} from '../../utils/planVideoElementReplaceDownstream.ts';
import { planCanvasInputMutation } from '../../../../shared/graph/canvasInputMutationGateway.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { createRoot } = req('react-dom/client');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

const cssSrc = readFileSync(join(pkgRoot, 'src/canvas/theme/videoTools.css'), 'utf8');
const materialNodeSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'), 'utf8');
const configPanelSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx'), 'utf8');
const originPanelSrc = readFileSync(join(here, 'VideoElementReplaceOriginPanel.tsx'), 'utf8');

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadPanel() {
  const entry = join(here, 'VideoElementReplaceConfigPanel.tsx');
  const compiled = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    plugins: [
      {
        name: 'elrep-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: [
              'export const ArrowLeftRight = () => null;',
              'export const ArrowUp = () => null;',
              'export const Check = () => null;',
            ].join('\n'),
            loader: 'js',
          }));
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.VideoElementReplaceConfigPanel;
}

describe('VideoElementReplaceConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('syncs ref edges up to maxRefs, trims and clears stale model params across tabs, populates default prompt, and calls onGenerate', async () => {
    dom = installDom();
    const Panel = await loadPanel();
    const candidates = [
      { id: 'img-a', label: '人物 A', url: 'https://example.invalid/a.png' },
      { id: 'img-b', label: '产品 B', url: 'https://example.invalid/b.png' },
      { id: 'img-c', label: '服装 C', url: 'https://example.invalid/c.png' },
    ];
    const replaceModel = {
      modelId: 'rep-m',
      label: 'Replace Model',
      operationId: 'video_edit',
      maxImageRefs: 2,
      defaultParams: {},
      routing: { mode: 'gateway', groupId: 'g1' },
    };
    const motionModel = {
      modelId: 'mot-m',
      label: 'Motion Model',
      operationId: 'video_multi_ref',
      maxImageRefs: 1,
      defaultParams: {},
      routing: { mode: 'gateway', groupId: 'g2' },
    };

    const syncCalls = [];
    const patches = [];
    let gens = 0;

    function Harness({ models, busy = false }) {
      const [nd, setNd] = React.useState({
        materialType: 'video',
        origin: VIDEO_ELEMENT_REPLACE_ORIGIN,
        referenceImageNodeIds: [],
        prompt: '',
        params: { model: 'rep-m', operation: 'video_edit' },
      });
      return React.createElement(Panel, {
        nodeData: nd,
        candidates,
        models,
        execBusy: busy,
        onUpdateNodeData: (patch) => {
          patches.push(patch);
          setNd((prev) => ({ ...prev, ...patch }));
        },
        onSyncReferenceEdges: (nextIds, extraPatch) => {
          syncCalls.push({ nextIds, extraPatch });
          setNd((prev) => ({ ...prev, ...(extraPatch ?? {}), referenceImageNodeIds: nextIds }));
        },
        onGenerate: () => { gens += 1; },
      });
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Harness, { models: { element_replace: replaceModel, motion_transfer: motionModel } }));
    });

    const region = document.querySelector('[data-video-elrep-panel="true"]');
    assert.ok(region);
    assert.equal(region.getAttribute('role'), 'region');
    assert.equal(region.textContent.includes('·'), false);
    assert.equal(document.querySelector('[data-elrep-confirm="true"]').disabled, true);

    await act(async () => {
      document.querySelector('[data-elrep-img="img-a"]').click();
    });
    await act(async () => {
      document.querySelector('[data-elrep-img="img-b"]').click();
    });
    assert.equal(document.querySelector('[data-elrep-img="img-c"]').disabled, true);
    assert.equal(document.querySelector('[data-elrep-count="true"]').textContent, '2 / 2');

    // Submit with blank prompt auto-generates safe prompt and invokes onGenerate
    await act(async () => {
      document.querySelector('[data-elrep-confirm="true"]').click();
    });
    assert.equal(gens, 1);
    assert.ok(patches.at(-1).prompt.includes('人物 A'));

    // Switch to motion_transfer (cap 1) -> trims ref list & switches origin/model
    await act(async () => {
      document.querySelector('[data-elrep-tab="motion_transfer"]').click();
    });
    assert.deepEqual(syncCalls.at(-1).nextIds, ['img-a']);
    assert.equal(syncCalls.at(-1).extraPatch.origin, VIDEO_MOTION_TRANSFER_ORIGIN);
    assert.equal(syncCalls.at(-1).extraPatch.params.model, 'mot-m');
    assert.equal(document.querySelector('[data-elrep-count="true"]').textContent, '1 / 1');

    // Switch back when element_replace has NO live model -> clears stale params & blocks submit
    await act(async () => {
      root.render(React.createElement(Harness, { models: { element_replace: null, motion_transfer: motionModel } }));
    });
    await act(async () => {
      document.querySelector('[data-elrep-tab="element_replace"]').click();
    });
    assert.equal(syncCalls.at(-1).extraPatch.params.model, undefined);
    assert.equal(syncCalls.at(-1).extraPatch.params.operation, undefined);
    assert.ok(document.querySelector('[data-elrep-unavailable="true"]'));
    assert.equal(document.querySelector('[data-elrep-confirm="true"]').disabled, true);

    // Busy disables all controls
    await act(async () => {
      root.render(React.createElement(Harness, { models: { element_replace: replaceModel, motion_transfer: motionModel }, busy: true }));
    });
    for (const el of document.querySelectorAll('button, textarea')) {
      assert.equal(el.disabled, true);
    }
  });

  it('planVideoElementReplaceDraft provisions empty idle node without model fallback', () => {
    const srcNodes = [
      { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: {} },
      { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 20, y: 20 }, width: 350, data: { materialType: 'video' } },
    ];
    const plan = planVideoElementReplaceDraft({
      mode: 'element_replace',
      sourceVideoNodeId: 'vid_1',
      sourcePosition: { x: 20, y: 20 },
      sourceNodeWidth: 350,
      parentGroupId: 'grp_1',
      label: '片头 元素替换',
      model: null,
      currentNodes: srcNodes,
      createNodeId: () => 'elrep_draft_1',
    });

    assert.equal(plan.targetNodeId, 'elrep_draft_1');
    assert.deepEqual(plan.attachedImageNodeIds, []);
    const created = plan.addNodes[0];
    assert.equal(created.parentId, 'grp_1');
    assert.equal(created.data.origin, VIDEO_ELEMENT_REPLACE_ORIGIN);
    assert.equal(created.data.status, 'empty');
    assert.equal(created.data.executionStatus, 'idle');
    assert.deepEqual(created.data.referenceImageNodeIds, []);
    assert.deepEqual(created.data.params, {});
    assert.equal(plan.addEdges.length, 1);
    assert.equal(plan.addEdges[0].source, 'vid_1');
    assert.equal(plan.nodePatches.length, 1);
  });

  it('prevents planCanvasInputMutation from auto-adapting unrelated default video models on empty or stripped elrep/motion drafts', () => {
    const catalogWithUnrelatedDefault = {
      source: 'omnimux',
      fingerprint: 'fp-elrep-no-auto-adapt',
      defaultOperations: {
        video: { modelId: 't2v-only', operationId: 'text_to_video' },
      },
      models: [
        {
          id: 't2v-only',
          displayName: 'Unrelated T2V',
          operations: [
            {
              id: 'text_to_video',
              label: 'Text to Video',
              listed: true,
              inputs: [],
              output: { type: 'video' },
              parameters: {},
            },
          ],
          parameters: {},
        },
        {
          id: 'rep-m',
          displayName: 'Replace Model',
          operations: [
            {
              id: 'video_edit',
              label: 'Video Edit',
              listed: true,
              inputs: [
                { slot: 'source_video', type: 'video', role: 'reference_video', min: 1, max: 1 },
              ],
              output: { type: 'video' },
              parameters: {},
            },
          ],
          parameters: {},
        },
      ],
    };

    const baseNodes = [
      { id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { materialType: 'video', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.invalid/v.mp4' } },
    ];
    const plan = planVideoElementReplaceDraft({
      mode: 'element_replace',
      sourceVideoNodeId: 'vid_1',
      sourcePosition: { x: 0, y: 0 },
      sourceNodeWidth: 350,
      label: '片头 元素替换',
      model: null,
      currentNodes: baseNodes,
      createNodeId: () => 'elrep_draft_no_model',
    });

    const createdResult = planCanvasInputMutation(
      { nodes: baseNodes, edges: [] },
      { addNodes: plan.addNodes, addEdges: plan.addEdges, nodePatches: plan.nodePatches },
      { catalog: catalogWithUnrelatedDefault },
    );
    assert.equal(createdResult.status, 'allowed');
    const createdNode = createdResult.nodes.find((n) => n.id === 'elrep_draft_no_model');
    assert.ok(createdNode);
    assert.equal(createdNode.data.params.model, undefined);
    assert.equal(createdNode.data.params.operation, undefined);
    assert.equal(createdNode.data.compat.readyToSubmit, false);

    // Existing element_replace node switched to motion_transfer with stripped params stays model-less.
    const existingWithModel = {
      id: 'elrep_draft_live',
      type: 'material',
      position: { x: 400, y: 0 },
      width: 350,
      data: {
        materialType: 'video',
        nodeKind: 'generate',
        origin: VIDEO_ELEMENT_REPLACE_ORIGIN,
        status: 'empty',
        params: { model: 'rep-m', operation: 'video_edit' },
      },
    };
    const switchedResult = planCanvasInputMutation(
      { nodes: [...baseNodes, existingWithModel], edges: [] },
      {
        nodePatches: [
          {
            nodeId: 'elrep_draft_live',
            data: {
              origin: VIDEO_MOTION_TRANSFER_ORIGIN,
              params: {},
              referenceImageNodeIds: [],
            },
          },
        ],
      },
      { catalog: catalogWithUnrelatedDefault },
    );
    assert.equal(switchedResult.status, 'allowed');
    const patchedNode = switchedResult.nodes.find((n) => n.id === 'elrep_draft_live');
    assert.ok(patchedNode);
    assert.equal(patchedNode.data.params.model, undefined);
    assert.equal(patchedNode.data.params.operation, undefined);
    assert.equal(patchedNode.data.compat.readyToSubmit, false);
  });

  it('unchecking an image when storedIds exceed maxRefs drops trimmed ids cleanly', async () => {
    dom = installDom();
    const Panel = await loadPanel();
    const candidates = [
      { id: 'img-a', label: '人物 A', url: 'https://example.invalid/a.png' },
      { id: 'img-b', label: '产品 B', url: 'https://example.invalid/b.png' },
    ];
    const motionModel = {
      modelId: 'mot-m',
      label: 'Motion Model',
      operationId: 'video_multi_ref',
      maxImageRefs: 1,
      defaultParams: {},
      routing: { mode: 'gateway', groupId: 'g2' },
    };
    let latestSynced = null;
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Panel, {
        nodeData: {
          materialType: 'video',
          origin: VIDEO_MOTION_TRANSFER_ORIGIN,
          referenceImageNodeIds: ['img-a', 'img-b'],
          prompt: '',
          params: { model: 'mot-m', operation: 'video_multi_ref' },
        },
        candidates,
        models: { element_replace: null, motion_transfer: motionModel },
        execBusy: false,
        onUpdateNodeData: () => {},
        onSyncReferenceEdges: (ids) => { latestSynced = ids; },
        onGenerate: () => {},
      }));
    });
    await act(async () => {
      document.querySelector('[data-elrep-img="img-a"]').click();
    });
    assert.deepEqual(latestSynced, []);
  });

  it('retires VideoElementReplaceModal, wires MaterialNode draft + ConfigPanelShell, and keeps CSS/i18n clean', () => {
    assert.equal(existsSync(join(here, 'VideoElementReplaceModal.tsx')), false);
    assert.equal(materialNodeSrc.includes('VideoElementReplaceModal'), false);
    assert.equal(materialNodeSrc.includes('videoElementReplaceOpen'), false);
    assert.equal(materialNodeSrc.includes('spawnElementReplaceDraft'), true);
    assert.equal(materialNodeSrc.includes('<VideoElementReplaceConfigPanel'), false);
    assert.equal(configPanelSrc.includes("import '../../VideoTools/VideoElementReplaceOriginPanel'"), true);
    assert.equal(originPanelSrc.includes('syncReferenceImageEdges'), true);
    assert.equal(originPanelSrc.includes('origin: VIDEO_ELEMENT_REPLACE_ORIGIN'), true);
    assert.equal(originPanelSrc.includes('origin: VIDEO_MOTION_TRANSFER_ORIGIN'), true);

    const start = cssSrc.indexOf('/* 元素替换与动作迁移底部配置面板');
    assert.ok(start >= 0, 'missing elrep panel css section');
    const end = cssSrc.indexOf('@media (prefers-reduced-motion: reduce)', start);
    const block = cssSrc.slice(start, end > start ? end : start + 2500);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false);
    assert.equal(/rgba?\(/.test(block), false);
    assert.equal(block.includes('·'), false);

    for (const [dictName, dict] of [['zh', videoToolsZh], ['en', videoToolsEn]]) {
      for (const [k, v] of Object.entries(dict)) {
        if (k.startsWith('videoElRep.')) {
          assert.equal(String(v).includes('·'), false, `${dictName}:${k} must not contain middot`);
        }
      }
    }
  });
});
