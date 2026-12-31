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
  const entry = join(here, 'useImageSlideshowAction.ts');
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
        name: 'vslideshow-hook-stubs',
        setup(build) {
          build.onResolve({ filter: /bridge\/apiClient/ }, () => ({ path: 'api', namespace: 'stub' }));
          build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
          build.onResolve({ filter: /\.\.\/\.\.\/ui$/ }, () => ({ path: 'ui', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'api') {
              return { contents: 'export const runImageSlideshow = (...a) => globalThis.__runSlideshow(...a);', loader: 'js' };
            }
            if (args.path === 'store') {
              return { contents: 'export const useCanvasStore = { getState: () => ({ nodes: globalThis.__ssHookNodes, edges: globalThis.__ssHookEdges }) };', loader: 'js' };
            }
            return { contents: 'export const toast = { error: (m) => globalThis.__ssHookToasts.push(m), info: (m) => globalThis.__ssHookToasts.push(m) };', loader: 'js' };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.useImageSlideshowAction;
}

describe('useImageSlideshowAction live-store safety', () => {
  let dom;
  let root;

  afterEach(() => {
    delete globalThis.__runSlideshow;
    delete globalThis.__ssHookNodes;
    delete globalThis.__ssHookEdges;
    delete globalThis.__ssHookToasts;
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('rejects retrySlideshow when live image or audio source is offline, remote, or missing data', async () => {
    dom = installDom();
    const useHook = await loadHook();
    const mutations = [];
    const apiCalls = [];
    globalThis.__runSlideshow = async (ws, payload) => {
      apiCalls.push({ ws, payload });
      return { ok: true, body: { data: { videoPath: '/out.mp4', mimeType: 'video/mp4', durationSeconds: 4 } } };
    };
    globalThis.__ssHookToasts = [];
    globalThis.__ssHookEdges = [];

    let api;
    function Harness() {
      api = useHook({
        nodeId: 'ss1',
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

    const cases = [
      {
        name: 'image offline',
        i2: { id: 'i2', type: 'material', data: { status: 'offline', realPath: '/i2.png' } },
        aud: { id: 'a1', type: 'material', data: { status: 'completed', realPath: '/a1.wav' } },
        expected: 'imageSlideshow.err.sourceNotReady',
      },
      {
        name: 'image remote',
        i2: { id: 'i2', type: 'material', data: { status: 'completed', realPath: 'https://cdn.example.com/i2.png' } },
        aud: { id: 'a1', type: 'material', data: { status: 'completed', realPath: '/a1.wav' } },
        expected: 'imageSlideshow.err.remoteSource',
      },
      {
        name: 'image undefined data',
        i2: { id: 'i2', type: 'material', data: undefined },
        aud: { id: 'a1', type: 'material', data: { status: 'completed', realPath: '/a1.wav' } },
        expected: 'imageSlideshow.err.sourceNotReady',
      },
      {
        name: 'audio undefined data',
        i2: { id: 'i2', type: 'material', data: { status: 'completed', realPath: '/i2.png' } },
        aud: { id: 'a1', type: 'material', data: undefined },
        expected: 'imageSlideshow.err.sourceNotReady',
      },
    ];

    for (const c of cases) {
      mutations.length = 0;
      apiCalls.length = 0;
      globalThis.__ssHookToasts.length = 0;
      globalThis.__ssHookNodes = [
        { id: 'i1', type: 'material', data: { status: 'completed', realPath: '/i1.png' } },
        c.i2,
        c.aud,
        {
          id: 'ss1',
          type: 'material',
          data: {
            origin: 'image_slideshow',
            sourceImageNodeIds: ['i1', 'i2'],
            sourceImagePaths: ['/i1.png', '/i2.png'],
            sourceAudioNodeId: 'a1',
            sourceAudioPath: '/a1.wav',
            slideshowDraft: { durationPerImage: 2, resolution: '720p', aspectRatio: 'auto', transitionType: 'fade', audioVolume: 1, frameRate: 30 },
          },
        },
      ];
      await act(async () => { await api.retrySlideshow(); });
      assert.equal(apiCalls.length, 0, `${c.name}: must not call backend`);
      assert.equal(mutations.length, 0, `${c.name}: must not mutate draft node`);
      assert.deepEqual(globalThis.__ssHookToasts, [c.expected], c.name);
    }
  });

  it('guards spawnSlideshowDraft with undoStep, __workspaceId, and applied.status check', async () => {
    dom = installDom();
    const useHook = await loadHook();
    const selected = [];
    const recorded = [];
    let statusToReturn = 'rejected';
    globalThis.__runSlideshow = async () => ({ ok: true, body: { data: {} } });
    globalThis.__ssHookToasts = [];
    globalThis.__ssHookEdges = [];
    globalThis.__ssHookNodes = [
      { id: 'i1', type: 'material', selected: true, position: { x: 0, y: 0 }, data: { materialType: 'image', realPath: '/i1.png', dimensions: { width: 1280, height: 720 } } },
      { id: 'i2', type: 'material', selected: true, position: { x: 0, y: 200 }, data: { materialType: 'image', realPath: '/i2.png', dimensions: { width: 1280, height: 720 } } },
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

    const images = [
      { nodeId: 'i1', imagePath: '/i1.png', label: 'I1', width: 1280, height: 720 },
      { nodeId: 'i2', imagePath: '/i2.png', label: 'I2', width: 1280, height: 720 },
    ];
    let ok = true;
    await act(async () => { ok = api.spawnSlideshowDraft(images, null); });
    assert.equal(ok, false);
    assert.equal(selected.length, 0);
    assert.equal(recorded[0].opts.undoStep, true);
    assert.equal(recorded[0].m.addNodes[0].data.__workspaceId, 'ws_1');

    statusToReturn = 'allowed';
    await act(async () => { ok = api.spawnSlideshowDraft(images, null); });
    assert.equal(ok, true);
    assert.equal(selected.length, 1);
  });
});
