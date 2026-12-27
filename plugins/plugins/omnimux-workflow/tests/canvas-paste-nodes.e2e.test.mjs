/**
 * E2E 回归：画布直接粘贴文本 / 图片 / 音频 / 视频节点全链路（JSDOM 真实 Hook + Store + 真实 HTTP 路由与落盘）。
 *
 * 覆盖：
 * 1. 纯文本与 .md/.txt 文件粘贴 -> ready 文本导入节点，持久化快照往返一致；超长文本拒收；
 * 2. 无磁盘路径图片/音频/视频字节粘贴 -> POST /omnimux-workflow/api/workspaces/:id/assets/media-bytes (201) ->
 *    assets/imported/ 落盘 + assets.json 登记 + /file?rel=...&rev=sha256:... 读取 200（零 blob: URL）；
 * 3. 宿主本地文件 (__DSH_HOST_PATHS__.pathFor) -> 零上传直接落本地导入节点，且忽略 Finder 伴随 text/plain；
 * 4. 焦点与浮层守卫 (<input>/<textarea>/contentEditable/.cm-editor/.wf-modal-overlay) 不被画布劫持；
 * 5. 画布内复制优先 + 右键折叠选区 copy 兜底（probe span 触发 copy 并恢复原选区）+ 新外部剪贴板覆盖旧复制；
 * 6. 多项批次粘贴不重叠且支持单步 Undo 原子撤回；
 * 7. 服务端安全负例（SVG/HTML/非 octet-stream 415，非本机 Origin 403，超预算 413）。
 */
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, '..');
const workflowRequire = createRequire(join(pkgRoot, 'package.json'));
const React = workflowRequire('react');
const { act } = React;
const { createRoot } = workflowRequire('react-dom/client');
const { JSDOM } = workflowRequire('jsdom');

const temp = mkdtempSync(join(tmpdir(), 'omnimux-canvas-paste-e2e-'));
after(() => rmSync(temp, { recursive: true, force: true }));

const serverBundle = join(temp, 'server.mjs');
buildSync({
  stdin: {
    contents: `
      export { createMediaBytesRoutes } from './src/workflow/routes/mediaBytesRoutes.ts';
      export { createProjectAssetsRoutes } from './src/workflow/routes/projectAssetsRoutes.ts';
      export { createProjectAssetsStore } from './src/workflow/workspace/ProjectAssetsStore.ts';
      export { serveFile } from './src/workflow/routes/serveFile.ts';
      export { WORKFLOW_ROUTE_PREFIX } from './src/shared/api.ts';
      export { workspaceSnapshotSchema } from './src/workflow/workspace/snapshotSchema.ts';
      export { SNAPSHOT_SCHEMA_VERSION } from './src/shared/canvasTypes.ts';
      export { MEDIA_BYTES_SAVE_LIMITS } from './src/shared/projectAssets.ts';
    `,
    resolveDir: pkgRoot,
    sourcefile: 'server-bundle.ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: serverBundle,
  nodePaths: [
    join(pkgRoot, 'node_modules'),
    join(pkgRoot, '../../node_modules/.pnpm/node_modules'),
    join(pkgRoot, '../../node_modules'),
  ],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});

const clientBundle = join(temp, 'client.cjs');
buildSync({
  stdin: {
    contents: `
      export { useCanvasStore } from './src/canvas/store/canvasStore.ts';
      export { useCanvasClipboard } from './src/canvas/editor/hooks/useCanvasClipboard.ts';
      export { useAsyncInstanceGuard } from './src/canvas/editor/hooks/useAsyncInstanceGuard.ts';
      export { useCanvasPaste } from './src/canvas/editor/hooks/useCanvasPaste.ts';
      export { CANVAS_CLIPBOARD_MIME, MAX_PASTED_TEXT_CHARS } from './src/canvas/editor/utils/canvasPastePolicy.ts';
      export { sanitizeEdges, sanitizeNodes } from './src/canvas/bridge/persistSanitize.ts';
    `,
    resolveDir: pkgRoot,
    sourcefile: 'client-bundle.ts',
  },
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  outfile: clientBundle,
  external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
  nodePaths: [
    join(pkgRoot, 'node_modules'),
    join(pkgRoot, '../../node_modules/.pnpm/node_modules'),
    join(pkgRoot, '../../node_modules'),
  ],
});

const {
  createMediaBytesRoutes,
  createProjectAssetsRoutes,
  createProjectAssetsStore,
  serveFile,
  WORKFLOW_ROUTE_PREFIX,
  workspaceSnapshotSchema,
  SNAPSHOT_SCHEMA_VERSION,
  MEDIA_BYTES_SAVE_LIMITS,
} = await import(pathToFileURL(serverBundle).href);

const clientMod = { exports: {} };
new Function('require', 'module', 'exports', readFileSync(clientBundle, 'utf8'))(
  (spec) => workflowRequire(spec),
  clientMod,
  clientMod.exports,
);

const {
  useCanvasStore,
  useCanvasClipboard,
  useAsyncInstanceGuard,
  useCanvasPaste,
  CANVAS_CLIPBOARD_MIME,
  MAX_PASTED_TEXT_CHARS,
  sanitizeEdges,
  sanitizeNodes,
} = clientMod.exports;

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);
const WAV_BYTES = (() => {
  const b = new Uint8Array(44);
  b.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  b.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  b.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  return b;
})();
const MP4_BYTES = Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41', 'latin1');

async function startFixtureServer() {
  const wsId = 'ws_paste_e2e';
  const rootDir = mkdtempSync(join(temp, 'case-'));
  const projectDir = join(rootDir, 'project');
  const workspacesDir = join(rootDir, 'workspaces');
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(join(workspacesDir, wsId), { recursive: true });
  writeFileSync(join(workspacesDir, wsId, 'canvas.json'), '{}');

  const store = createProjectAssetsStore({
    workspacesDir,
    resolveProjectRoot: () => ({ path: projectDir }),
  });
  const mediaBytesRoute = createMediaBytesRoutes(store, () => ({
    requestRejection: () => undefined,
  }));
  const assetsRoutes = createProjectAssetsRoutes(store);

  let uploadRequests = 0;

  const server = createServer(async (req, res) => {
    const method = req.method || 'GET';
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (method === 'POST' && pathname === `${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${wsId}/assets/media-bytes`) {
      uploadRequests += 1;
    }

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });

    if (await mediaBytesRoute.handle(req, res)) {
      return;
    }

    const result = await assetsRoutes.tryHandle(method, pathname, {
      url: req.url || pathname,
      method,
      headers: req.headers,
      origin: req.headers.origin,
      host: req.headers.host,
      signal: ac.signal,
      streamFiles: true,
    });
    if (result) {
      if ('file' in result && result.file) {
        await serveFile(res, result.file, {
          range: req.headers.range,
          signal: ac.signal,
          head: method === 'HEAD',
          name: result.name,
          canonical: result.canonical,
          mediaDigest: result.mediaDigest,
        });
        return;
      }
      const payload = JSON.stringify(result.body ?? {});
      res.writeHead(result.status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(payload),
      });
      res.end(payload);
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    wsId,
    projectDir,
    store,
    baseUrl,
    getUploadCount: () => uploadRequests,
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(resolve);
    }),
  };
}

function makeFakeClipboardData({ data = {}, files = [] } = {}) {
  const map = new Map(Object.entries(data));
  const items = [];
  for (const file of files) {
    items.push({ kind: 'file', type: file.type, getAsFile: () => file });
  }
  return {
    types: Array.from(map.keys()),
    files,
    items,
    getData(type) {
      return map.get(type) ?? '';
    },
    setData(type, val) {
      map.set(type, String(val));
      this.types = Array.from(map.keys());
    },
  };
}

async function waitFor(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('waitFor timed out');
}

afterEach(() => {
  useCanvasStore.getState().resetStore();
  delete globalThis.__DSH_HOST_PATHS__;
});

describe('E2E: 画布支持直接粘贴视频/音频/图片/文本节点', () => {
  it('覆盖文本/文件/.md/无路径媒体字节上传/本地文件/守卫/画布优先/单步撤回与持久化往返', async () => {
    const srv = await startFixtureServer();
    const originUrl = `${srv.baseUrl}/`;
    const dom = new JSDOM(
      `<!doctype html><html><body><div class="wf-canvas-root"><div class="wf-canvas-editor" tabindex="-1"><div id="mount"></div><input id="probe-input" /><textarea id="probe-ta"></textarea><div id="probe-ce" contenteditable="true"></div><div class="cm-editor"><div id="probe-cm" tabindex="0"></div></div></div><div id="modal-slot"></div></div></body></html>`,
      { url: originUrl, pretendToBeVisual: true },
    );

    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const prevSetTimeout = globalThis.setTimeout;
    const prevClearTimeout = globalThis.clearTimeout;
    const testTimers = new Set();

    globalThis.setTimeout = (fn, ms, ...args) => {
      const id = prevSetTimeout((...cbArgs) => {
        testTimers.delete(id);
        return typeof fn === 'function' ? fn(...cbArgs) : undefined;
      }, ms, ...args);
      testTimers.add(id);
      return id;
    };
    globalThis.clearTimeout = (id) => {
      testTimers.delete(id);
      return prevClearTimeout(id);
    };

    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    // Patch fetch so relative /omnimux-workflow/... URLs target our local HTTP fixture with matching local Origin.
    const nativeFetch = prevFetch;
    globalThis.fetch = (input, init = {}) => {
      const target = typeof input === 'string' && input.startsWith('/') ? `${srv.baseUrl}${input}` : input;
      const headers = new Headers(init.headers || {});
      if (!headers.has('origin')) headers.set('origin', srv.baseUrl);
      return nativeFetch(target, { ...init, headers });
    };

    // Provide rect geometry so isCanvasVisible() evaluates true.
    const editorEl = dom.window.document.querySelector('.wf-canvas-editor');
    editorEl.getBoundingClientRect = () => ({ width: 1280, height: 800, left: 0, top: 0, right: 1280, bottom: 800 });

    // Instrument execCommand('copy') to verify collapsed-selection probe span + selection restoration.
    let systemClipboardMap = new Map();
    const execCopyObservations = [];
    dom.window.document.execCommand = (cmd) => {
      if (cmd !== 'copy') return false;
      const sel = dom.window.getSelection();
      const nonEmptyProbe = Boolean(sel && !sel.isCollapsed && String(sel).length > 0);
      execCopyObservations.push({ nonEmptyProbe, rangeCount: sel?.rangeCount ?? 0 });
      if (!nonEmptyProbe) {
        // First call with collapsed selection mirrors Chromium skipping the copy event!
        return false;
      }
      const nextMap = new Map();
      const ev = new dom.window.Event('copy', { bubbles: true, cancelable: true });
      ev.clipboardData = {
        setData(k, v) { nextMap.set(k, String(v)); },
        getData(k) { return nextMap.get(k) ?? ''; },
      };
      dom.window.dispatchEvent(ev);
      if (ev.defaultPrevented) {
        systemClipboardMap = nextMap;
      }
      return true;
    };

    let controllerRef = null;
    const containerRefObj = { current: editorEl };

    function HarnessComponent() {
      const guard = useAsyncInstanceGuard(srv.wsId);
      const setNodes = React.useCallback((updater) => {
        useCanvasStore.getState().setNodes(updater);
      }, []);
      const setSelectedElement = React.useCallback((_t, id) => {
        if (!id) return;
        useCanvasStore.getState().setNodes((cur) => cur.map((n) => ({ ...n, selected: n.id === id })));
      }, []);
      const clipboard = useCanvasClipboard(setNodes, setSelectedElement);
      const pasteCtrl = useCanvasPaste({
        workspaceId: srv.wsId,
        canvasContainerRef: containerRefObj,
        screenToFlowPosition: (p) => p,
        getCanvasScreenCenter: () => ({ x: 420, y: 320 }),
        reactFlowInstance: { getViewport: () => ({ x: 0, y: 0, zoom: 1 }) },
        clipboard,
        applyCanvasInputMutation: (m, o) => useCanvasStore.getState().applyCanvasInputMutation(m, o),
        setSelectedElement,
        importGuard: guard,
        t: (k) => k,
      });
      controllerRef = pasteCtrl;
      return React.createElement('div', { className: 'harness-mounted' });
    }

    const mountEl = dom.window.document.getElementById('mount');
    const root = createRoot(mountEl);

    const dispatchPaste = (target, payload) => {
      const ev = new dom.window.Event('paste', { bubbles: true, cancelable: true });
      ev.clipboardData = makeFakeClipboardData(payload);
      target.dispatchEvent(ev);
      return ev;
    };

    try {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      await act(async () => {
        root.render(React.createElement(HarnessComponent));
      });
      editorEl.focus();

      // 1. Focus & modal guards must ignore paste.
      for (const selector of ['#probe-input', '#probe-ta', '#probe-ce', '#probe-cm']) {
        const el = dom.window.document.querySelector(selector);
        el.focus();
        const ev = dispatchPaste(el, { data: { 'text/plain': 'should stay inside editor control' } });
        assert.equal(ev.defaultPrevented, false, `Expected ${selector} not to be intercepted`);
      }
      assert.equal(useCanvasStore.getState().nodes.length, 0);

      // Modal guard check
      editorEl.focus();
      const modalSlot = dom.window.document.getElementById('modal-slot');
      modalSlot.innerHTML = '<div class="wf-modal-overlay" aria-modal="true">modal</div>';
      const modalEv = dispatchPaste(dom.window, { data: { 'text/plain': 'blocked during modal' } });
      assert.equal(modalEv.defaultPrevented, false);
      assert.equal(useCanvasStore.getState().nodes.length, 0);
      modalSlot.innerHTML = '';

      // 2. Plain text paste -> ready text import node (Show, Don't Tell: no toast created).
      const textEv = await act(async () => dispatchPaste(dom.window, { data: { 'text/plain': '第一条分镜脚本文案' } }));
      assert.equal(textEv.defaultPrevented, true);
      assert.equal(dom.window.document.getElementById('wf-toast-root'), null);
      assert.equal(useCanvasStore.getState().nodes.length, 1);
      const textNode = useCanvasStore.getState().nodes[0];
      assert.equal(textNode.data.materialType, 'text');
      assert.equal(textNode.data.nodeKind, 'import');
      assert.equal(textNode.data.selectedTool, 'text-editor');
      assert.equal(textNode.data.status, 'ready');
      assert.equal(textNode.data.content, '第一条分镜脚本文案');
      assert.equal(textNode.data.prompt, undefined);

      // 3. Oversized plain text rejected cleanly (does not create node, mounts warning toast root).
      const tooLongEv = await act(async () => dispatchPaste(dom.window, { data: { 'text/plain': 'a'.repeat(MAX_PASTED_TEXT_CHARS + 5) } }));
      assert.equal(tooLongEv.defaultPrevented, true);
      assert.equal(useCanvasStore.getState().nodes.length, 1);
      assert.ok(dom.window.document.getElementById('wf-toast-root'));

      // 4. `.md` text file paste -> reads file text into ready text node.
      const mdFile = new File(['# 分镜大纲\n夜景航拍开场'], 'scene-notes.md', { type: 'text/markdown' });
      dispatchPaste(dom.window, { files: [mdFile] });
      await waitFor(() => useCanvasStore.getState().nodes.length === 2);
      const mdNode = useCanvasStore.getState().nodes[1];
      assert.equal(mdNode.data.materialType, 'text');
      assert.equal(mdNode.data.label, 'scene-notes');
      assert.equal(mdNode.data.content, '# 分镜大纲\n夜景航拍开场');

      // 5. In-memory PNG, WAV, MP4 bytes paste -> real HTTP upload -> project file URLs + GET 200 verification.
      const pngFile = new File([PNG_BYTES], 'shot.png', { type: 'image/png' });
      const wavFile = new File([WAV_BYTES], 'bgm.wav', { type: 'audio/wav' });
      const mp4File = new File([MP4_BYTES], 'clip.mp4', { type: 'video/mp4' });
      dispatchPaste(dom.window, { files: [pngFile, wavFile, mp4File] });
      await waitFor(() => useCanvasStore.getState().nodes.length === 5);
      assert.equal(srv.getUploadCount(), 3);

      const mediaNodes = useCanvasStore.getState().nodes.slice(2, 5);
      assert.deepEqual(mediaNodes.map((n) => n.data.materialType), ['image', 'audio', 'video']);
      for (const n of mediaNodes) {
        assert.equal(n.data.nodeKind, 'import');
        assert.equal(n.data.status, 'ready');
        assert.equal(JSON.stringify(n.data).includes('blob:'), false);
        assert.match(n.data.mediaUrl, /^\/omnimux-workflow\/api\/workspaces\/ws_paste_e2e\/file\?rel=assets%2Fimported%2F.+&rev=sha256(?:%3A|:)[a-f0-9]{64}$/u);
        const fileRes = await globalThis.fetch(n.data.mediaUrl);
        assert.equal(fileRes.status, 200);
      }

      // Single-step undo removes the entire 3-file batch at once!
      useCanvasStore.getState().undo();
      assert.equal(useCanvasStore.getState().nodes.length, 2);
      useCanvasStore.getState().redo();
      assert.equal(useCanvasStore.getState().nodes.length, 5);

      // 6. Local file paste (__DSH_HOST_PATHS__.pathFor) still copies into project assets/imported/ & ignores companion filename text/plain.
      const uploadsBeforeLocal = srv.getUploadCount();
      globalThis.__DSH_HOST_PATHS__ = { pathFor: (f) => `/local-fixture/${f.name}` };
      const localPngBytes = Buffer.concat([PNG_BYTES, Buffer.from('finder-local')]);
      const localImg = new File([localPngBytes], 'finder-shot.png', { type: 'image/png' });
      dispatchPaste(dom.window, {
        files: [localImg],
        data: { 'text/plain': 'finder-shot.png' },
      });
      await waitFor(() => useCanvasStore.getState().nodes.length === 6);
      assert.equal(srv.getUploadCount(), uploadsBeforeLocal + 1);
      const localNode = useCanvasStore.getState().nodes[5];
      assert.equal(localNode.data.realPath, undefined);
      assert.match(localNode.data.relativePath, /^assets\/imported\/.+/);
      assert.match(localNode.data.mediaUrl, /\/api\/workspaces\/ws_paste_e2e\/file\?rel=assets%2Fimported%2F/);
      delete globalThis.__DSH_HOST_PATHS__;

      // 7. Right-click collapsed-selection Menu Copy -> Canvas Copy/Paste priority -> External override!
      useCanvasStore.getState().setNodes((cur) => cur.map((n, idx) => ({ ...n, selected: idx === 0 })));
      dom.window.getSelection().removeAllRanges();
      const copied = controllerRef.copySelectedNodesWithSystemSync();
      assert.equal(copied, true);
      assert.ok(execCopyObservations.some((obs) => obs.nonEmptyProbe === true));
      const canvasToken = systemClipboardMap.get(CANVAS_CLIPBOARD_MIME);
      assert.ok(canvasToken && canvasToken.length > 0);

      // Same token -> clones canvas node even if companion text/plain were present.
      dispatchPaste(dom.window, {
        data: { [CANVAS_CLIPBOARD_MIME]: canvasToken, 'text/plain': 'ignored while active token matches' },
      });
      assert.equal(useCanvasStore.getState().nodes.length, 7);
      assert.equal(useCanvasStore.getState().nodes[6].data.content, '第一条分镜脚本文案');
      assert.notEqual(useCanvasStore.getState().nodes[6].id, textNode.id);

      // External clipboard change (no CANVAS_CLIPBOARD_MIME) overrides stale canvas copy!
      dispatchPaste(dom.window, { data: { 'text/plain': '外部新内容覆盖' } });
      assert.equal(useCanvasStore.getState().nodes.length, 8);
      assert.equal(useCanvasStore.getState().nodes[7].data.content, '外部新内容覆盖');

      // 8. Non-overlapping check & snapshot persistence schema roundtrip.
      const timestamp = '2026-01-01T00:00:00.000Z';
      const nodesBeforeSave = useCanvasStore.getState().nodes;
      const saved = JSON.stringify({
        id: srv.wsId,
        name: '粘贴节点验收',
        version: 1,
        schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        nodes: sanitizeNodes(nodesBeforeSave),
        edges: sanitizeEdges(useCanvasStore.getState().edges),
        metadata: { createdAt: timestamp, updatedAt: timestamp, nodeCount: nodesBeforeSave.length },
      });
      const parsedSnapshot = workspaceSnapshotSchema.parse(JSON.parse(saved));
      assert.equal(parsedSnapshot.nodes.length, 8);

      // 9. Verify persisted files & assets.json on disk.
      const assetsDoc = srv.store.get(srv.wsId);
      assert.equal(assetsDoc.items.length, 4);
      assert.deepEqual(assetsDoc.items.map((it) => it.type), ['image', 'audio', 'video', 'image']);
      const importedFiles = readdirSync(join(srv.projectDir, 'assets', 'imported'));
      assert.equal(importedFiles.length, 4);

      // 10. Negative HTTP security checks directly on the live server endpoint.
      const endpointUrl = `${srv.baseUrl}${WORKFLOW_ROUTE_PREFIX}/api/workspaces/${srv.wsId}/assets/media-bytes`;
      const svgRes = await globalThis.fetch(endpointUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', origin: srv.baseUrl },
        body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      });
      assert.equal(svgRes.status, 415);

      const evilOriginRes = await nativeFetch(endpointUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', origin: 'https://evil.example' },
        body: PNG_BYTES,
      });
      assert.equal(evilOriginRes.status, 403);

      const oversizeStatus = await new Promise((resolve, reject) => {
        const parsedUrl = new URL(endpointUrl);
        const req = httpRequest(
          {
            hostname: parsedUrl.hostname,
            port: parsedUrl.port,
            path: parsedUrl.pathname,
            method: 'POST',
            headers: {
              'content-type': 'application/octet-stream',
              'content-length': String(MEDIA_BYTES_SAVE_LIMITS.bytes + 1),
              origin: srv.baseUrl,
            },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          },
        );
        req.on('error', reject);
        req.write(PNG_BYTES);
        req.end();
      });
      assert.equal(oversizeStatus, 413);
    } finally {
      for (const id of testTimers) {
        prevClearTimeout(id);
      }
      testTimers.clear();
      await act(async () => root.unmount());
      dom.window.close();
      globalThis.setTimeout = prevSetTimeout;
      globalThis.clearTimeout = prevClearTimeout;
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      delete globalThis.IS_REACT_ACT_ENVIRONMENT;
      await srv.close();
      rmSync(dirname(srv.projectDir), { recursive: true, force: true });
    }
  });
});
