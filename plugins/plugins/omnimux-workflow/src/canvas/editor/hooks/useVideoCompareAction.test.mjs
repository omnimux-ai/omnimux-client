import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

let React;
let createRoot;
let act;

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  if (!React) {
    React = req('react');
    ({ createRoot } = req('react-dom/client'));
    ({ act } = React);
  }
  return dom;
}

async function loadHook() {
  const entry = join(here, 'useVideoCompareAction.ts');
  const compiled = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client'],
    plugins: [
      {
        name: 'vcompare-hook-stubs',
        setup(build) {
          build.onResolve({ filter: /bridge\/apiClient/ }, () => ({ path: 'api', namespace: 'stub' }));
          build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
          build.onResolve({ filter: /\.\.\/\.\.\/ui$/ }, () => ({ path: 'ui', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'api') {
              return { contents: 'export const runVideoCompare = (...a) => globalThis.__runCompare(...a);', loader: 'js' };
            }
            if (args.path === 'store') {
              return { contents: 'export const useCanvasStore = { getState: () => ({ nodes: globalThis.__compareNodes, edges: globalThis.__compareEdges }) };', loader: 'js' };
            }
            return { contents: 'export const toast = { error: (m) => globalThis.__compareToasts.push(m), info: (m) => globalThis.__compareToasts.push(m), warning: (m) => globalThis.__compareToasts.push(m) };', loader: 'js' };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.useVideoCompareAction;
}

describe('useVideoCompareAction dual live-store safety', () => {
  let dom;
  let root;

  afterEach(() => {
    delete globalThis.__runCompare;
    delete globalThis.__compareNodes;
    delete globalThis.__compareEdges;
    delete globalThis.__compareToasts;
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('rejects dual retry when a live source node is offline, remote, or has undefined data instead of falling back to savedPaths', async () => {
    dom = installDom();
    const useHook = await loadHook();
    const mutations = [];
    const apiCalls = [];
    globalThis.__runCompare = async (ws, payload) => {
      apiCalls.push({ ws, payload });
      return { ok: true, body: { data: { videoPath: '/out.mp4', mimeType: 'video/mp4', durationSeconds: 5 } } };
    };
    globalThis.__compareToasts = [];
    globalThis.__compareEdges = [
      { id: 'e1', source: 'va', target: 'cmp1' },
      { id: 'e2', source: 'vb', target: 'cmp1' },
    ];

    let api;
    function Harness() {
      api = useHook({
        nodeId: 'cmp1',
        getWorkspaceId: () => 'ws_1',
        isTargetActive: () => true,
        applyCanvasInputMutation: (m) => { mutations.push(m); return { status: 'allowed' }; },
        onSelectTarget: () => {},
        t: (k) => k,
      });
      return null;
    }
    root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(Harness)); });

    const badStates = [
      { id: 'vb', type: 'material', data: { status: 'offline', realPath: '/vb.mp4', duration: 5 } },
      { id: 'vb', type: 'material', data: { status: 'completed', realPath: 'https://cdn.example.com/vb.mp4', duration: 5 } },
      { id: 'vb', type: 'material', data: undefined },
    ];

    for (const badB of badStates) {
      mutations.length = 0;
      apiCalls.length = 0;
      globalThis.__compareToasts.length = 0;
      globalThis.__compareNodes = [
        { id: 'va', type: 'material', data: { status: 'completed', realPath: '/va.mp4', duration: 5 } },
        badB,
        {
          id: 'cmp1',
          type: 'material',
          data: {
            origin: 'video_compare',
            compareMode: 'compare',
            sourceVideoNodeIds: ['va', 'vb'],
            sourceVideoPaths: ['/va.mp4', '/vb.mp4'],
            compareDraft: { mode: 'compare', layout: 'side_by_side', audioSource: 'original', durationMode: 'shortest', showLabels: true, originalLabel: 'A', remakeLabel: 'B' },
          },
        },
      ];
      await act(async () => { await api.retryCompareVideo(); });
      assert.equal(apiCalls.length, 0, 'must not call backend when live source is unavailable');
      assert.equal(mutations.length, 0, 'must not overwrite draft node');
      assert.deepEqual(globalThis.__compareToasts, ['videoCompare.err.needTwoClips']);
    }
  });

  it('merges deselection with group patch and skips onSelectTarget when spawnCompareDualDraft mutation is rejected', async () => {
    dom = installDom();
    const useHook = await loadHook();
    const selected = [];
    const recorded = [];
    let statusToReturn = 'rejected';
    globalThis.__runCompare = async () => ({ ok: true, body: { data: {} } });
    globalThis.__compareToasts = [];
    globalThis.__compareEdges = [];
    globalThis.__compareNodes = [
      { id: 'g1', type: 'group', position: { x: 0, y: 0 }, data: { label: 'G', width: 500, height: 400 } },
      { id: 'va', type: 'material', parentId: 'g1', selected: true, position: { x: 20, y: 40 }, data: { materialType: 'video', label: 'A', realPath: '/a.mp4', nodeWidth: 260, dimensions: { width: 1280, height: 720 } } },
      { id: 'vb', type: 'material', parentId: 'g1', selected: true, position: { x: 20, y: 240 }, data: { materialType: 'video', label: 'B', realPath: '/b.mp4', nodeWidth: 260, dimensions: { width: 1280, height: 720 } } },
    ];

    let api;
    function Harness() {
      api = useHook({
        getWorkspaceId: () => 'ws_1',
        isTargetActive: () => true,
        applyCanvasInputMutation: (m, opts) => { recorded.push({ m, opts }); return { status: statusToReturn }; },
        onSelectTarget: (id) => selected.push(id),
        t: (k) => k,
      });
      return null;
    }
    root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(Harness)); });

    const clips = [
      { nodeId: 'va', videoPath: '/a.mp4', label: 'A', width: 1280, height: 720, durationSeconds: 5 },
      { nodeId: 'vb', videoPath: '/b.mp4', label: 'B', width: 1280, height: 720, durationSeconds: 5 },
    ];
    let ok = true;
    await act(async () => { ok = api.spawnCompareDualDraft(clips); });
    assert.equal(ok, false);
    assert.equal(selected.length, 0);
    assert.equal(recorded[0].opts.undoStep, true);
    assert.equal(recorded[0].m.addNodes[0].data.__workspaceId, 'ws_1');
    const vaPatch = recorded[0].m.nodePatches.find((p) => p.nodeId === 'va');
    assert.equal(vaPatch.node.selected, false);

    statusToReturn = 'allowed';
    await act(async () => { ok = api.spawnCompareDualDraft(clips); });
    assert.equal(ok, true);
    assert.equal(selected.length, 1);
  });
});
