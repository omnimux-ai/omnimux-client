import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { draftFromRealPath } from '../utils/localFileDraft.ts';
import { planImportNodeFill } from '../utils/resourcePickerPolicy.ts';
import { buildImportedMediaData } from '../../../shared/localMedia.ts';

const requireHub = createRequire(new URL('../../../../../omnimux/package.json', import.meta.url));
const { JSDOM } = requireHub('jsdom');
const bundle = await build({
  stdin: { contents: `
    import React from 'react';
    import { useResourcePicker } from './useResourcePicker.ts';
    import { useProjectAssets } from './useProjectAssets.ts';
    import { useDocumentHydration } from './useDocumentHydration.ts';
    export { readNodeInputSource } from '../../../shared/graph/nodeInputSource.ts';
    export { AssetsDrawer } from '../components/AssetsDrawer.tsx';
    export { default as LocalUploadPane } from '../components/ResourcePickerModal/LocalUploadPane.tsx';
    export function HookHost({ workspaceId }) {
      window.currentPicker = useResourcePicker('target', workspaceId);
      window.currentAssets = useProjectAssets(workspaceId);
      return null;
    }
    export function DocumentHost({ source }) {
      const [data, setData] = React.useState(source);
      const update = React.useCallback(patch => setData(current => ({ ...current, ...patch })), []);
      window.documentFixture = { data, update };
      useDocumentHydration(data.mediaUrl, data.mediaAssets, typeof data.documentText === 'string', update);
      return null;
    }
    export { createElement, act, StrictMode } from 'react';
    export { createRoot } from 'react-dom/client';`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'tsx' },
  bundle: true, write: false, format: 'iife', globalName: 'testApi', platform: 'browser', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [{ name: 'io-and-presentation', setup(build) {
    build.onResolve({ filter: /\/apiClient(?:\.ts)?$|\/canvasStore$|\/ui$|\/i18n$|\/assetsLibraryClient$|\/useSubjectLibrary$|\/useAddToConversation$|^\.\/assets$/ },
      ({ path }) => ({ path, namespace: 'fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'jsx', contents:
      path.endsWith('/canvasStore') ? `export const useCanvasStore = selector => selector(window.fixture.state);
        useCanvasStore.getState = () => window.fixture.state;`
      : path.endsWith('/i18n') ? 'export const useT = () => key => key;'
      : path.endsWith('/ui') ? `export const toast = Object.fromEntries(['success','error','warning','info'].map(level => [level, message => window.fixture.toasts.push({level, message})]));`
      : path.endsWith('/assetsLibraryClient') ? `export const createAssetsLibraryClient = () => ({ pickAssets: () => window.fixture.libraryPick() });`
      : path.endsWith('/useSubjectLibrary') ? `export const useSubjectLibrary = () => ({ subjects: [], error: null, createSubject: async () => null });`
      : path.endsWith('/useAddToConversation') ? `export const useAddToConversation = () => ({ addToConversation() {} });`
      : path === './assets' ? `export const extractCanvasAssets = () => [];
        export const ProjectAssetsView = props => { window.drawerAssets = props; return null; };
        export const CanvasOutlineView = () => null;
        export const SubjectLibraryView = () => null;
        export const HoverInspector = () => null;
        export const CanvasItemContextMenu = () => null;
        export const AssetItemContextMenu = () => null;
        export const FolderContextMenu = () => null;`
      : `export const pickLocalFiles = options => window.fixture.pick(options);
        export const probeLocalFiles = (paths, contentMime) => window.fixture.probe(paths, contentMime);
        export const getWorkspaceAssets = (...args) => window.fixture.get(...args);
        export const ingestWorkspaceAssets = (id, payload) => window.fixture.ingest(id, payload);
        export const importMediaBytes = (id, file, opts) => window.fixture.uploadMedia(id, file, opts);
        export const indexWorkspaceAssets = (...args) => window.fixture.mutate('index', ...args);
        export const instantiateWorkspaceAssets = (...args) => window.fixture.mutate('instantiate', ...args);
        export const mkdirWorkspaceAsset = (...args) => window.fixture.mutate('mkdir', ...args);
        export const saveWorkspaceAssets = (...args) => window.fixture.mutate('save', ...args);`,
    }));
  } }],
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const document = (rev = 1, name = 'asset') => ({ schemaVersion: 1, rev, folders: [], items: [
  { id: name, name: `${name}.png`, type: 'image', relative_path: `assets/${name}.png`, parentId: null, updatedAt: 1 },
] });
const assetsResponse = (rev, name) => ({ ok: true, body: { assets: document(rev, name) } });
const picked = path => ({ ok: true, body: { path, paths: path ? [path] : [] } });

function setup(t) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost', runScripts: 'outside-only' });
  const win = dom.window;
  win.IS_REACT_ACT_ENVIRONMENT = true;
  win.MessageChannel = class {
    port1 = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) };
  };
  const writes = [], toasts = [], picks = [], mutations = [], reads = [];
  win.fixture = {
    toasts,
    state: { nodes: [{ id: 'target', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', nodeKind: 'import' } }], edges: [],
      applyCanvasInputMutation: (plan, options) => { writes.push(plan); win.fixture.mutationOptions = options; return { status: 'allowed' }; } },
    pick: options => { const pending = deferred(); picks.push({ ...pending, options }); return pending.promise; },
    probe: () => { throw new Error('Unexpected local file probe in the async import fixture'); },
    libraryPick: () => { const pending = deferred(); picks.push(pending); return pending.promise; },
    get: (id, signal) => { reads.push({ id, signal }); return Promise.resolve(assetsResponse(1, id)); },
    ingest: (id, payload) => {
      const items = (payload.paths ?? []).map((p, idx) => {
        const name = String(p).split(/[/\\]/).pop() || `asset-${idx}.png`;
        const isAudio = /\.(mp3|wav|m4a|flac|aac|ogg|opus)$/i.test(name);
        const isVideo = /\.(mp4|mov|webm|mkv|avi)$/i.test(name);
        return {
          id: `ing_${idx}_${name}`,
          name,
          type: isAudio ? 'audio' : isVideo ? 'video' : 'image',
          relative_path: `assets/imported/${name}`,
          parentId: null,
          size: 42,
          mimeType: isAudio ? (name.endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav') : isVideo ? 'video/mp4' : 'image/png',
          updatedAt: 1,
        };
      });
      return Promise.resolve({ ok: true, status: 200, body: { assets: { schemaVersion: 1, rev: 2, folders: [], items }, ingested: items } });
    },
    uploadMedia: (_id, file, opts) => {
      const name = file.name || 'upload.bin';
      const isAudio = opts?.materialType === 'audio' || /\.(mp3|wav|m4a|flac|aac|ogg|opus)$/i.test(name);
      const isVideo = opts?.materialType === 'video' || /\.(mp4|mov|webm|mkv|avi)$/i.test(name);
      return Promise.resolve({
        rev: 2,
        item: {
          id: `up_${name}`,
          name,
          type: isAudio ? 'audio' : isVideo ? 'video' : 'image',
          relative_path: `assets/imported/${name}`,
          parentId: null,
          size: file.size || 42,
          mimeType: isAudio ? 'audio/flac' : isVideo ? 'video/mp4' : 'image/png',
          updatedAt: 1,
        },
      });
    },
    mutate: (method, id, payload) => { const pending = deferred(); mutations.push({ method, id, payload, ...pending }); return pending.promise; },
  };
  win.eval(bundle.outputFiles[0].text);
  const api = win.testApi;
  const root = api.createRoot(win.document.getElementById('root'));
  const flush = fn => api.act(async () => { fn?.(); for (let i = 0; i < 8; i++) await Promise.resolve(); });
  const render = (Component, props) => flush(() => root.render(api.createElement(api.StrictMode, null, api.createElement(Component, props))));
  t.after(async () => { await flush(() => root.unmount()); win.close(); });
  return { win, api, writes, toasts, picks, mutations, reads, flush, render,
    hooks: id => render(api.HookHost, { workspaceId: id }),
    unmount: () => flush(() => root.render(null)),
  };
}

for (const method of ['fillImportNode', 'importLocalFiles', 'relinkLocalFile']) {
  test(`${method}: late native response cannot mutate or toast in another workspace`, async t => {
    const f = setup(t); await f.hooks('A');
    const oldPicker = f.win.currentPicker;
    const pending = oldPicker[method]('image');
    await f.hooks('B');
    await f.flush(() => f.picks[0].resolve(picked('/A.png')));
    assert.equal(await pending, false);
    assert.equal(f.writes.length, 0); assert.equal(f.toasts.length, 0);
    assert.equal(await oldPicker[method]('image'), false, 'retained old callback cannot start another picker');
    assert.equal(f.picks.length, 1);
  });
}

test('native fill uses current gateway and copies picked path into project; cancellation and network error stay distinct', async t => {
  const f = setup(t); await f.hooks('B');
  let pending = f.win.currentPicker.fillImportNode();
  await f.flush(() => f.picks[0].resolve(picked('/B.png')));
  assert.equal(await pending, true); assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].nodePatches[0].nodeId, 'target');
  assert.equal(f.writes[0].nodePatches[0].data.realPath, undefined);
  assert.equal(f.writes[0].nodePatches[0].data.relativePath, 'assets/imported/B.png');
  f.toasts.length = 0;
  pending = f.win.currentPicker.fillImportNode();
  await f.flush(() => f.picks[1].resolve(picked(null)));
  assert.equal(await pending, false); assert.equal(f.toasts.length, 0);
  pending = f.win.currentPicker.fillImportNode();
  await f.flush(() => f.picks[2].reject(new Error('offline')));
  assert.equal(await pending, false); assert.equal(f.toasts[0].message, 'picker.pickFailed');
});

test('typed node import asks the native picker for matching extensions and rejects mismatches', async t => {
  const f = setup(t); await f.hooks('A');
  const examples = [
    { type: 'image', extension: 'png', wrong: 'mp4' },
    { type: 'image', extension: 'png', wrong: 'tiff' },
    { type: 'image', extension: 'png', wrong: 'heif' },
    { type: 'video', extension: 'mp4', wrong: 'wav' },
    { type: 'audio', extension: 'wav', wrong: 'png' },
  ];
  for (const { type, extension, wrong } of examples) {
    f.win.fixture.state.nodes[0].data.materialType = type;
    const pending = f.win.currentPicker.fillImportNode();
    const lastPick = f.picks.at(-1);
    assert.equal(lastPick.options?.multiple, false);
    assert.ok(lastPick.options?.extensions.includes(extension));
    assert.ok(!lastPick.options.extensions.includes(wrong));
    await f.flush(() => lastPick.resolve(picked(`/wrong.${wrong}`)));
    assert.equal(await pending, false);
    assert.equal(f.writes.length, 0);
    assert.equal(f.toasts.at(-1).message, 'picker.unsupported');
  }
});

test('node import and replacement write only one file to the existing node', async t => {
  const f = setup(t); await f.hooks('A');
  const multiple = f.win.currentPicker.fillImportNode();
  const selected = ['/first.PNG', '/second.jpg'];
  await f.flush(() => f.picks.at(-1).resolve({ ok: true, body: { path: selected[0], paths: selected } }));
  assert.equal(await multiple, false);
  assert.equal(f.writes.length, 0);
  assert.equal(f.toasts.at(-1).message, 'picker.pickFailed');

  for (const path of selected) {
    const pending = f.win.currentPicker.fillImportNode();
    await f.flush(() => f.picks.at(-1).resolve(picked(path)));
    assert.equal(await pending, true);
    const write = f.writes.at(-1);
    assert.equal(write.addNodes, undefined);
    assert.equal(write.nodePatches.length, 1);
    const patch = write.nodePatches[0];
    assert.equal(patch.nodeId, 'target');
    assert.equal(patch.data.realPath, undefined);
    assert.equal(patch.data.relativePath, `assets/imported/${path.slice(1)}`);
    assert.equal(patch.data.materialType, 'image');
    assert.equal(patch.data.nodeKind, 'import');
    Object.assign(f.win.fixture.state.nodes[0].data, patch.data);
  }
});

test('replacing a mounted JSON node with the same file path rereads its edited contents', async t => {
  const f = setup(t);
  const file = draftFromRealPath('/media/prompt.json');
  const source = { materialType: 'document', nodeKind: 'import', mediaUrl: file.previewUrl };
  const requests = [];
  let contents = '{"prompt":"original"}';
  f.win.fetch = async (url, options) => {
    requests.push({ url, cache: options.cache });
    const current = contents;
    return { ok: true, text: async () => current };
  };
  await f.render(f.api.DocumentHost, { source });
  assert.equal(f.win.documentFixture.data.documentText, contents);
  const lastRequestCount = requests.length;

  contents = '{"prompt":"edited"}';
  const nodes = [{ id: 'document', type: 'material', position: { x: 0, y: 0 }, data: f.win.documentFixture.data }];
  const plan = planImportNodeFill({ nodes, targetNodeId: 'document', files: [file] });
  await f.flush(() => f.win.documentFixture.update(plan.nodePatches[0].data));
  assert.equal(f.win.documentFixture.data.documentText, contents);
  assert.deepEqual(requests.slice(lastRequestCount), [{ url: source.mediaUrl, cache: 'no-store' }]);
});

test('reselecting a JSON source while its prior read is pending ignores the old response', async t => {
  const f = setup(t);
  const file = draftFromRealPath('/media/prompt.json');
  const source = { materialType: 'document', nodeKind: 'import', mediaUrl: file.previewUrl,
    mediaAssets: [{ type: 'document', url: file.previewUrl }] };
  const requests = [];
  f.win.fetch = (url, options) => {
    const request = deferred();
    requests.push({ ...request, url, signal: options.signal });
    return request.promise;
  };
  await f.render(f.api.DocumentHost, { source });
  const previous = requests.at(-1);
  const nodes = [{ id: 'document', type: 'material', position: { x: 0, y: 0 }, data: source }];
  const plan = planImportNodeFill({ nodes, targetNodeId: 'document', files: [file] });
  await f.flush(() => f.win.documentFixture.update(plan.nodePatches[0].data));
  const next = requests.at(-1);
  assert.notEqual(next, previous);
  assert.equal(next.url, previous.url);
  assert.equal(previous.signal.aborted, true);

  await f.flush(() => previous.resolve({ ok: true, text: async () => '{"prompt":"stale"}' }));
  assert.equal(f.win.documentFixture.data.documentText, undefined);
  await f.flush(() => next.resolve({ ok: true, text: async () => '{"prompt":"current"}' }));
  assert.equal(f.win.documentFixture.data.documentText, '{"prompt":"current"}');
});

test('reconnecting a missing JSON resource reads the replacement and clears the previous error', async t => {
  const f = setup(t);
  const source = buildImportedMediaData({ realPath: '/media/missing.json', name: 'missing.json', materialType: 'document' });
  const replacement = buildImportedMediaData({ realPath: '/media/reconnected.json', name: 'reconnected.json', materialType: 'document' });
  const requests = [];
  f.win.fetch = async url => {
    requests.push(url);
    return url === source.mediaUrl ? { ok: false, status: 404 } : { ok: true, text: async () => '{"prompt":"recovered"}' };
  };
  await f.render(f.api.DocumentHost, { source });
  assert.match(f.win.documentFixture.data.documentError, /404/);
  const failedReads = requests.length;
  await f.flush(() => f.win.documentFixture.update(replacement));
  assert.deepEqual(requests.slice(failedReads), [replacement.mediaUrl]);
  assert.equal(f.win.documentFixture.data.documentText, '{"prompt":"recovered"}');
  assert.equal(f.win.documentFixture.data.documentError, undefined);
});

test('native canvas import copies a Windows network path into project assets', async t => {
  const f = setup(t);
  await f.hooks('A');
  const path = '\\\\nas.example\\项目 素材\\网络 图像.png';
  const pending = f.win.currentPicker.fillImportNode();
  await f.flush(() => f.picks[0].resolve(picked(path)));
  assert.equal(await pending, true);
  const imported = f.writes[0].nodePatches[0].data;
  assert.equal(imported.realPath, undefined);
  assert.equal(imported.relativePath, 'assets/imported/网络 图像.png');
  assert.equal(imported.originalName, '网络 图像.png');
  assert.equal(new URL(imported.mediaUrl, 'http://localhost').searchParams.get('rel'), 'assets/imported/网络 图像.png');
});

test('close and reopen retires pending native selection and retained canvas commit callback', async t => {
  const f = setup(t); await f.hooks('A');
  await f.flush(() => f.win.currentPicker.openPicker('local'));
  const oldPicker = f.win.currentPicker;
  const pending = oldPicker.importLocalFiles();
  await f.flush(() => {
    oldPicker.closePicker();
    assert.equal(oldPicker.commit({ selectedCanvasNodeIds: [], localFiles: [] }), false);
    oldPicker.openPicker('canvas');
  });
  await f.flush(() => f.picks[0].resolve(picked('/old.png')));
  assert.equal(await pending, false);
  assert.equal(oldPicker.commit({ selectedCanvasNodeIds: [], localFiles: [] }), false);
  assert.equal(f.win.currentPicker.open, true);
  assert.equal(f.writes.length, 0); assert.equal(f.toasts.length, 0);
});

test('named local confirmation rechecks the file and live slot before one undoable write', async t => {
  const f = setup(t);
  const { state } = f.win.fixture;
  const firstFrame = 'first_frame';
  const textMode = 'text_to_video';
  const model = 'test-local-media';
  const first = { model, operation: firstFrame };
  const target = { ...state.nodes[0], data: { materialType: 'video', nodeKind: 'generate', autoOperationId: null, params: first } };
  state.nodes = [target];
  state.catalogRuntime = { models: [{ id: model, operations: [
    { id: firstFrame, listed: true, output: { type: 'video' }, inputs: [{ slot: firstFrame, type: 'image', role: firstFrame,
      source: 'upstream_output', min: 1, max: 1, allowedMimes: ['image/png'] }] },
    { id: textMode, listed: true, output: { type: 'video' }, inputs: [] },
  ] }] };
  const file = { ...draftFromRealPath('/fixtures/selected.png', { size: 32 }), fileRevision: 'original' };
  const payload = { selectedCanvasNodeIds: [], selections: [], localFiles: [file], chosenOperationId: firstFrame };
  const response = (revision = file.fileRevision) => ({ ok: true, body: { items: [
    { path: file.realPath, exists: true, mime: 'image/png', size: 32, revision },
  ] } });
  await f.hooks('A');
  await f.flush(() => f.win.currentPicker.openPicker('local', {
    slot: firstFrame, slotRole: firstFrame, operationId: firstFrame, acceptedTypes: ['image'], max: 1,
  }));
  assert.equal(f.win.currentPicker.open, true);
  assert.equal(f.win.currentPicker.slotTarget.intent.slot, firstFrame);

  f.win.fixture.probe = async () => response('edited');
  let result;
  await f.flush(() => { result = f.win.currentPicker.commit(payload); });
  assert.equal(await result, false);
  assert.equal(f.writes.length, 0);
  assert.equal(f.toasts.at(-1).message, 'input.reason.unavailable');

  const next = deferred();
  f.win.fixture.probe = () => next.promise;
  await f.flush(() => { result = f.win.currentPicker.commit(payload); });
  target.data.params = { model, operation: textMode };
  await f.flush(() => next.resolve(response()));
  assert.equal(await result, false);
  assert.equal(f.writes.length, 0);
  assert.equal(target.data.params.operation, textMode);

  target.data.params = first;
  f.win.fixture.probe = async () => response();
  await f.flush(() => { result = f.win.currentPicker.commit(payload); });
  assert.equal(await result, true);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].addNodes.length, 1);
  assert.equal(f.writes[0].addEdges.length, 1);
  assert.equal(f.writes[0].addNodes[0].data.mimeType, 'image/png');
  assert.equal(f.win.fixture.mutationOptions.undoStep, true);
  assert.equal(f.win.currentPicker.open, false);
});

for (const method of ['indexPaths', 'mkdir', 'instantiateSubject', 'persist']) {
  test(`${method}: prior workspace response cannot adopt a document or error`, async t => {
    const f = setup(t); await f.hooks('A');
    const oldAssets = f.win.currentAssets;
    const payload = method === 'persist' ? { folders: [], items: [] } : method === 'indexPaths' ? ['/A.png'] : 'name';
    const pending = oldAssets[method](payload);
    assert.equal(f.mutations[0].id, 'A'); assert.equal(f.mutations[0].payload.expectedRev, 1);
    await f.hooks('B');
    await f.flush(() => f.mutations[0].resolve(assetsResponse(8, 'A-late')));
    assert.equal(await pending, false);
    assert.equal(f.win.currentAssets.document.items[0].id, 'B');
    assert.equal(f.win.currentAssets.error, null);
    assert.equal(await oldAssets[method](payload), false, 'retained callback may not write A using B revision');
    assert.equal(f.mutations.length, 1);
    const current = f.win.currentAssets[method](payload);
    await f.flush(() => f.mutations[1].resolve(assetsResponse(2, 'B-current')));
    assert.equal(await current, true);
    assert.equal(f.win.currentAssets.document.items[0].id, 'B-current');
  });
}

test('manual refresh ignores a late success or failure after A → B → A', async t => {
  const f = setup(t); await f.hooks('A');
  const late = deferred(); f.win.fixture.get = () => late.promise;
  let refresh;
  await f.flush(() => { refresh = f.win.currentAssets.refresh(); });
  f.win.fixture.get = id => Promise.resolve(assetsResponse(4, id));
  await f.hooks('B'); await f.hooks('A');
  await f.flush(() => late.resolve(assetsResponse(99, 'obsolete')));
  await refresh;
  assert.equal(f.win.currentAssets.document.rev, 4);
  assert.equal(f.win.currentAssets.document.items[0].id, 'A');
  const pending = f.win.currentAssets.indexPaths(['/A.png']);
  await f.unmount(); await f.flush(() => f.mutations[0].reject(new Error('late failure')));
  assert.equal(await pending, false); assert.equal(f.toasts.length, 0);
});

test('local pane ignores selection after closing, while a new selection still ingests into project', async t => {
  const f = setup(t); const added = [];
  const props = { workspaceId: 'A', files: [], onAddFiles: files => { for (const file of files) added.push(file); }, onRemove() {} };
  await f.render(f.api.LocalUploadPane, { ...props, active: true });
  const openPicker = () => f.win.document.querySelector('.wf-picker-dropzone').click();
  await f.flush(openPicker);
  await f.render(f.api.LocalUploadPane, { ...props, active: false });
  await f.render(f.api.LocalUploadPane, { ...props, active: true });
  await f.flush(() => f.picks[0].resolve(picked('/old.png')));
  assert.equal(added.length, 0);
  assert.equal(f.toasts.length, 0);
  await f.flush(openPicker);
  await f.flush(() => f.picks[1].resolve(picked('/new.png')));
  assert.equal(added[0].relativePath, 'assets/imported/new.png');
});

test('named slot opens the desktop file input with its extensions and uploads selected file to project', async t => {
  const f = setup(t);
  f.win.__DSH_HOST_PATHS__ = { pathFor: () => '' };
  const namedSlot = { extensions: ['mp3', 'wav'], remaining: 1, readDuration: false, accepts: () => true };
  const added = [];
  const props = { workspaceId: 'A', files: [], active: true, onAddFiles: files => { for (const file of files) added.push(file); }, onRemove() {} };
  await f.render(f.api.LocalUploadPane, { ...props, namedSlot });
  const input = f.win.document.querySelector('input[type="file"]');
  let opened = 0;
  input.addEventListener('click', () => { opened += 1; });
  await f.flush(() => f.win.document.querySelector('.wf-picker-dropzone').click());
  assert.equal(opened, 1);
  assert.equal(f.picks.length, 0);
  assert.equal(input.accept, '.mp3,.wav');
  assert.equal(input.multiple, false);
  await f.render(f.api.LocalUploadPane, { ...props, namedSlot: { ...namedSlot, remaining: 2 } });
  assert.equal(input.multiple, true);
  await f.flush(() => {
    Object.defineProperty(input, 'files', { value: [new f.win.File(['x'], 'track.mp3')], configurable: true });
    input.dispatchEvent(new f.win.Event('change', { bubbles: true }));
  });
  assert.equal(f.picks.length, 0);
  assert.equal(added[0]?.relativePath, 'assets/imported/track.mp3');
});

test('named slot uses the shared picker with its extensions, count and project ingest metadata', async t => {
  const f = setup(t);
  const added = [];
  f.win.dshDesktop = { filePicker: { version: 1, open() {} } };
  f.win.__DSH_HOST_PATHS__ = { pathFor: () => '' };
  const filter = { slot: 'reference_audios', materialType: 'audio', allowedMimes: ['audio/mpeg', 'audio/wav'] };
  const namedSlot = { filter, extensions: ['mp3', 'wav'], remaining: 1, readDuration: false, accepts: file => file.mime === 'audio/mpeg' };
  const props = {
    workspaceId: 'A', files: [], active: true, onRemove() {},
    onAddFiles(files) {
      for (const file of files) added.push(file);
    },
  };
  await f.render(f.api.LocalUploadPane, { ...props, namedSlot });
  let inputOpens = 0;
  f.win.document.querySelector('input[type="file"]').addEventListener('click', () => { inputOpens += 1; });
  const openPicker = () => f.win.document.querySelector('.wf-picker-dropzone').click();
  await f.flush(openPicker);
  assert.equal(inputOpens, 0);
  assert.deepEqual(f.picks[0].options.extensions, ['mp3', 'wav']);
  assert.equal(f.picks[0].options.slotFilter, filter);
  assert.equal(f.picks[0].options.multiple, false);
  await f.flush(() => f.picks[0].resolve(picked('/音频 文件.mp3')));
  assert.equal(added[0].relativePath, 'assets/imported/音频 文件.mp3');
  assert.equal(added[0].size, 42);
  const renamed = new f.win.File(['fLaC'], 'renamed.wav', { type: 'audio/wav' });
  renamed.path = '/fixtures/renamed.wav';
  const drop = new f.win.Event('drop', { bubbles: true, cancelable: true });
  drop.dataTransfer = { files: [renamed] };
  await f.flush(() => f.win.document.querySelector('.wf-picker-dropzone').dispatchEvent(drop));
  assert.equal(added.length, 1);
  assert.equal(f.toasts.length, 0);
  await f.render(f.api.LocalUploadPane, { ...props, namedSlot: { ...namedSlot, remaining: 2 } });
  await f.flush(openPicker);
  assert.equal(f.picks[1].options.multiple, true);
  await f.flush(() => f.picks[1].resolve(picked(null)));
  assert.equal(added.length, 1);
  assert.equal(f.toasts.length, 0);
});

test('drawer asset-library selection and index response are isolated across workspaces', async t => {
  const f = setup(t); const inserted = [];
  const drawer = workspaceId => f.render(f.api.AssetsDrawer, { workspaceId, isOpen: true, onClose() {}, onInsertAsset: asset => inserted.push(asset), nodes: [] });
  await drawer('A');
  await f.flush(() => [...f.win.document.querySelectorAll('button')].find(button => button.textContent.trim() === '资产').click());
  await f.flush(() => f.win.drawerAssets.onImportFiles());
  await drawer('B');
  await f.flush(() => f.picks[0].resolve({ interpretation: { kind: 'ok', paths: ['/old.png'] } }));
  assert.equal(f.mutations.length, 0); assert.equal(f.toasts.length, 0);
  await f.flush(() => f.win.drawerAssets.onImportFiles());
  await f.flush(() => f.picks[1].resolve({ interpretation: { kind: 'ok', paths: ['/B.png'] } }));
  assert.equal(f.mutations[0].id, 'B');
  await drawer('C');
  await f.flush(() => f.mutations[0].resolve(assetsResponse(2, 'B-late')));
  assert.equal(f.win.drawerAssets.assets[0].id, 'C');
  assert.equal(f.toasts.length, 0); assert.equal(inserted.length, 0);
});

test('unmounted resource picker ignores native rejection without an error toast', async t => {
  const f = setup(t); await f.hooks('A');
  const pending = f.win.currentPicker.fillImportNode();
  await f.unmount();
  await f.flush(() => f.picks[0].reject(new Error('closed')));
  assert.equal(await pending, false);
  assert.equal(f.writes.length, 0); assert.equal(f.toasts.length, 0);
});

test('drawer native canvas import drops A response and inserts only B selection', async t => {
  const f = setup(t); const inserted = [];
  const drawer = workspaceId => f.render(f.api.AssetsDrawer, { workspaceId, isOpen: true, onClose() {}, onInsertAsset: asset => inserted.push(asset), nodes: [] });
  await drawer('A');
  const choose = () => f.win.document.querySelector('.wf-assets-action-primary-btn-compact').click();
  await f.flush(choose); await drawer('B');
  await f.flush(() => f.picks[0].resolve(picked('/A.png')));
  assert.equal(inserted.length, 0); assert.equal(f.toasts.length, 0);
  await f.flush(choose);
  await f.flush(() => f.picks[1].resolve(picked('/B.png')));
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].real_path, undefined);
  assert.equal(inserted[0].relative_path, 'assets/imported/B.png');
  assert.equal(inserted[0].workspaceId, 'B');
  assert.equal(f.toasts.length, 0);
});

test('named canvas video selection allows missing or unprobeable duration on uncapped slots and enforces it on capped slots', async t => {
  const f = setup(t);
  const { state } = f.win.fixture;
  const videoSlot = 'reference_videos';
  const refOp = 'video_multi_ref';
  const model = 'test-ref-video';
  const sourcePath = '/fixtures/clip.mp4';
  const sourceNode = {
    id: 'src-video',
    type: 'material',
    position: { x: 0, y: 0 },
    data: {
      materialType: 'video',
      nodeKind: 'import',
      mediaUrl: 'https://fixtures.invalid/clip.mp4',
      realPath: sourcePath,
      mimeType: 'video/mp4',
      sizeBytes: 64,
    },
  };
  const target = {
    ...state.nodes[0],
    data: {
      materialType: 'video',
      nodeKind: 'generate',
      autoOperationId: null,
      params: { model, operation: refOp },
    },
  };
  state.nodes = [target, sourceNode];
  const outputId = f.api.readNodeInputSource(sourceNode).outputId;
  assert.ok(outputId);

  const origCreateElement = f.win.document.createElement;
  let probeDuration = 8.4;
  const setSlot = extraSpec => {
    state.catalogRuntime = {
      models: [{
        id: model,
        operations: [{
          id: refOp,
          listed: true,
          output: { type: 'video' },
          inputs: [{
            slot: videoSlot,
            type: 'video',
            role: 'reference',
            source: 'upstream_output',
            min: 0,
            max: 2,
            allowedMimes: ['video/mp4'],
            ...extraSpec,
          }],
        }],
      }],
    };
  };
  f.win.fixture.probe = async () => ({
    ok: true,
    body: { items: [{ path: sourcePath, exists: true, mime: 'video/mp4', size: 64, revision: 'v1' }] },
  });

  const payload = {
    selectedCanvasNodeIds: ['src-video'],
    selections: [{ sourceNodeId: 'src-video', outputId }],
    localFiles: [],
    chosenOperationId: refOp,
  };

  await f.hooks('A');
  f.win.document.createElement = tag => {
    if (String(tag).toLowerCase() !== 'video') {
      throw new Error(`Unexpected element in video duration probe test: ${tag}`);
    }
    const el = {
      preload: '',
      onloadedmetadata: null,
      onerror: null,
      removeAttribute() {},
      load() {},
      get duration() { return probeDuration; },
      set src(_value) {
        queueMicrotask(() => {
          if (probeDuration === null) el.onerror?.();
          else el.onloadedmetadata?.();
        });
      },
    };
    return el;
  };
  try {
    // Uncapped video slot + missing stored duration + probe succeeds (8.4s) -> allowed
    setSlot({});
    probeDuration = 8.4;
    await f.flush(() => f.win.currentPicker.openPicker('canvas', {
      slot: videoSlot, slotRole: 'reference', operationId: refOp, acceptedTypes: ['video'], max: 2,
    }));
    let result;
    await f.flush(() => { result = f.win.currentPicker.commit(payload); });
    assert.equal(await result, true);
    assert.equal(f.writes.length, 1);
    assert.equal(f.toasts.length, 0);

    // Uncapped video slot + missing stored duration + probe returns null -> allowed
    probeDuration = null;
    await f.flush(() => f.win.currentPicker.openPicker('canvas', {
      slot: videoSlot, slotRole: 'reference', operationId: refOp, acceptedTypes: ['video'], max: 2,
    }));
    await f.flush(() => { result = f.win.currentPicker.commit(payload); });
    assert.equal(await result, true);
    assert.equal(f.writes.length, 2);
    assert.equal(f.toasts.length, 0);

    // Capped video slot + stored duration 8.4 + probe fails (null) -> rejected with input_unavailable
    setSlot({ maxDurationSec: 10 });
    sourceNode.data.durationSec = 8.4;
    probeDuration = null;
    await f.flush(() => f.win.currentPicker.openPicker('canvas', {
      slot: videoSlot, slotRole: 'reference', operationId: refOp, acceptedTypes: ['video'], max: 2,
    }));
    await f.flush(() => { result = f.win.currentPicker.commit(payload); });
    assert.equal(await result, false);
    assert.equal(f.writes.length, 2);
    assert.equal(f.toasts.at(-1).message, 'input.reason.unavailable');
  } finally {
    f.win.document.createElement = origCreateElement;
  }
});
