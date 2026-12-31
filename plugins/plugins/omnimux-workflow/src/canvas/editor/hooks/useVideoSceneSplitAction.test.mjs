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
  const entry = join(here, 'useVideoSceneSplitAction.ts');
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
        name: 'vsplit-hook-stubs',
        setup(build) {
          build.onResolve({ filter: /bridge\/apiClient/ }, () => ({ path: 'api', namespace: 'stub' }));
          build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
          build.onResolve({ filter: /\.\.\/\.\.\/ui$/ }, () => ({ path: 'ui', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'api') {
              return {
                contents: 'export const executeVideoSceneSplit = (...a) => globalThis.__execSplit(...a);',
                loader: 'js',
              };
            }
            if (args.path === 'store') {
              return {
                contents: 'export const useCanvasStore = { getState: () => ({ nodes: globalThis.__hookNodes, edges: globalThis.__hookEdges }) };',
                loader: 'js',
              };
            }
            return {
              contents: 'export const toast = { error: (m) => globalThis.__hookToasts.push(m) };',
              loader: 'js',
            };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.useVideoSceneSplitAction;
}

describe('useVideoSceneSplitAction executeSceneSplitFromDraft', () => {
  let dom;
  let root;

  afterEach(() => {
    delete globalThis.__execSplit;
    delete globalThis.__hookNodes;
    delete globalThis.__hookEdges;
    delete globalThis.__hookToasts;
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('settles fanned-out clips even after draft node unmounts and clears its local workspace ref', async () => {
    dom = installDom();
    const useHook = await loadHook();
    globalThis.__hookToasts = [];
    globalThis.__hookNodes = [
      { id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'video', label: '源', realPath: '/ws/a.mp4', duration: 6 } },
      {
        id: 'draft_1',
        type: 'material',
        position: { x: 400, y: 0 },
        data: {
          materialType: 'video',
          origin: 'video_scene_split_draft',
          sourceVideoNodeId: 'vid_1',
          sourceVideoPath: '/ws/a.mp4',
          sourceVideoLabel: '源',
          sourceVideoDuration: 6,
          sceneSplitKeepAudio: true,
          sceneSplitSelectedSegments: [
            { index: 1, startSeconds: 0, endSeconds: 3, durationSeconds: 3 },
            { index: 2, startSeconds: 3, endSeconds: 6, durationSeconds: 3 },
          ],
        },
      },
    ];
    globalThis.__hookEdges = [{ id: 'e_draft', source: 'vid_1', target: 'draft_1' }];

    let draftWsRef = 'ws_1';
    let liveWs = 'ws_1';
    const mutations = [];
    let resolveExec;
    globalThis.__execSplit = () => new Promise((r) => { resolveExec = r; });

    let api;
    function Harness() {
      api = useHook({
        nodeId: 'draft_1',
        nodeWidth: 320,
        getWorkspaceId: () => draftWsRef,
        getLiveWorkspaceId: () => liveWs,
        isTargetActive: () => draftWsRef === 'ws_1',
        applyCanvasInputMutation: (m) => {
          mutations.push(m);
          if (m.removeNodeIds) globalThis.__hookNodes = globalThis.__hookNodes.filter((n) => !m.removeNodeIds.includes(n.id));
          if (m.addNodes) globalThis.__hookNodes = [...globalThis.__hookNodes, ...m.addNodes];
          if (m.removeEdgeIds) globalThis.__hookEdges = globalThis.__hookEdges.filter((e) => !m.removeEdgeIds.includes(e.id));
          if (m.addEdges) globalThis.__hookEdges = [...globalThis.__hookEdges, ...m.addEdges];
          return { status: 'allowed' };
        },
        onSelectTarget: () => {},
        t: (k) => k,
      });
      return null;
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(Harness)); });

    const runPromise = api.executeSceneSplitFromDraft();
    // Simulate draft node unmount immediately after atomic removeNodeIds
    draftWsRef = null;
    await act(async () => {
      resolveExec({
        ok: true,
        body: {
          data: {
            segments: [
              { index: 1, startSeconds: 0, endSeconds: 3, durationSeconds: 3, videoPath: '/out/1.mp4', mimeType: 'video/mp4', hasAudio: true },
              { index: 2, startSeconds: 3, endSeconds: 6, durationSeconds: 3, videoPath: '/out/2.mp4', mimeType: 'video/mp4', hasAudio: true },
            ],
          },
        },
      });
      await runPromise;
    });

    assert.equal(mutations.length, 2);
    assert.deepEqual(mutations[0].removeNodeIds, ['draft_1']);
    assert.equal(mutations[0].addNodes.length, 2);
    assert.equal(mutations[1].nodePatches.length, 2);
    assert.equal(mutations[1].nodePatches[0].data.status, 'completed');
    assert.equal(mutations[1].nodePatches[1].data.status, 'completed');

    // Now simulate genuine workspace switch ws_1 -> ws_2 during an in-flight failure
    globalThis.__hookNodes = [
      { id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'video', label: '源', realPath: '/ws/a.mp4', duration: 6 } },
      {
        id: 'draft_1',
        type: 'material',
        position: { x: 400, y: 0 },
        data: {
          materialType: 'video',
          origin: 'video_scene_split_draft',
          sourceVideoNodeId: 'vid_1',
          sourceVideoPath: '/ws/a.mp4',
          sceneSplitSelectedSegments: [{ index: 1, startSeconds: 0, endSeconds: 3, durationSeconds: 3 }],
        },
      },
    ];
    draftWsRef = 'ws_1';
    liveWs = 'ws_1';
    mutations.length = 0;
    const switchPromise = api.executeSceneSplitFromDraft();
    draftWsRef = null;
    liveWs = 'ws_2';
    await act(async () => {
      resolveExec({ ok: false, body: { error: 'split-failed' } });
      await switchPromise;
    });
    assert.equal(mutations.length, 1, 'stale workspace settlement must be dropped');
    assert.equal(globalThis.__hookToasts.length, 0);
  });
});
