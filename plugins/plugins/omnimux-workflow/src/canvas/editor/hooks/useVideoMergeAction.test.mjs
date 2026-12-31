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
  const entry = join(here, 'useVideoMergeAction.ts');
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
        name: 'vmerge-hook-stubs',
        setup(build) {
          build.onResolve({ filter: /bridge\/apiClient/ }, () => ({ path: 'api', namespace: 'stub' }));
          build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
          build.onResolve({ filter: /\.\.\/\.\.\/ui$/ }, () => ({ path: 'ui', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'api') {
              return { contents: 'export const runVideoMerge = (...a) => globalThis.__runMerge(...a);', loader: 'js' };
            }
            if (args.path === 'store') {
              return { contents: 'export const useCanvasStore = { getState: () => ({ nodes: globalThis.__mergeNodes, edges: globalThis.__mergeEdges }) };', loader: 'js' };
            }
            return { contents: 'export const toast = { error: (m) => globalThis.__mergeToasts.push(m) };', loader: 'js' };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.useVideoMergeAction;
}

describe('useVideoMergeAction retryMergeVideos', () => {
  let dom;
  let root;

  afterEach(() => {
    delete globalThis.__runMerge;
    delete globalThis.__mergeNodes;
    delete globalThis.__mergeEdges;
    delete globalThis.__mergeToasts;
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('rejects 3-clip draft merge when any live source is offline, pathless, or missing data instead of silently dropping it', async () => {
    dom = installDom();
    const useHook = await loadHook();
    const mutations = [];
    const apiCalls = [];
    globalThis.__runMerge = async (ws, payload) => {
      apiCalls.push({ ws, payload });
      return { ok: true, body: { data: { videoPath: '/out.mp4', mimeType: 'video/mp4', durationSeconds: 9, appliedMode: 'reencode', normalized: true, clipCount: 3, keepAudio: true, hasAudio: true } } };
    };
    globalThis.__mergeToasts = [];
    globalThis.__mergeEdges = [
      { id: 'e1', source: 'c1', target: 'm1' },
      { id: 'e2', source: 'c2', target: 'm1' },
      { id: 'e3', source: 'c3', target: 'm1' },
    ];

    let api;
    function Harness() {
      api = useHook({
        nodeId: 'm1',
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
      { id: 'c2', type: 'material', data: { status: 'offline', realPath: '/c2.mp4' } },
      { id: 'c2', type: 'material', data: { status: 'completed', realPath: 'https://cdn.example.com/c2.mp4' } },
      { id: 'c2', type: 'material', data: undefined },
    ];

    for (const badC2 of badStates) {
      mutations.length = 0;
      apiCalls.length = 0;
      globalThis.__mergeToasts.length = 0;
      globalThis.__mergeNodes = [
        { id: 'c1', type: 'material', data: { status: 'completed', realPath: '/c1.mp4', duration: 3 } },
        badC2,
        { id: 'c3', type: 'material', data: { status: 'completed', realPath: '/c3.mp4', duration: 3 } },
        {
          id: 'm1',
          type: 'material',
          data: {
            origin: 'video_merge',
            sourceVideoNodeIds: ['c1', 'c2', 'c3'],
            sourceVideoPaths: ['/c1.mp4', '/c2.mp4', '/c3.mp4'],
            mergeDraft: { mode: 'auto', keepAudio: true },
          },
        },
      ];
      await act(async () => { await api.retryMergeVideos(); });
      assert.equal(apiCalls.length, 0, 'must not silently merge remaining 2 clips');
      assert.equal(mutations.length, 0, 'must not overwrite draft node or leave dangling edge');
      assert.deepEqual(globalThis.__mergeToasts, ['videoMerge.toast.needTwoSources']);
    }
  });
});
