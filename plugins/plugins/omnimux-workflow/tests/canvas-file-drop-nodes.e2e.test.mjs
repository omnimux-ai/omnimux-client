/**
 * E2E 回归：无限画布拖入文件自动创建对应节点全链路（JSDOM 真实 Hook + Store + tableDocumentCache + 真实 HTTP 路由与落盘）。
 *
 * 覆盖：
 * 1. 桌面原生路径（__DSH_HOST_PATHS__.pathFor）拖入图片/视频/音频/JSON -> 零上传直接创建 ready 导入节点；
 * 2. 无磁盘路径图片/视频/音频/.tiff 字节拖入 -> POST /assets/media-bytes (201) ->
 *    assets/imported/ 落盘 + assets.json 登记 + /file?rel=...&rev=sha256:... 读取 200（零 blob: URL）；
 * 3. .txt / .md / .srt 拖入 -> ready 文本/字幕节点（.srt 带 contentFormat: 'srt'）；
 * 4. .csv / .tsv / .htable 拖入 -> PUT /tables/:tableId 原子落盘 + tableDocumentCache 立即可读 + readNodeInputSource ready；
 * 5. 混合批次（合法图片 + 合法 CSV + 目录 + .svg + .zip）-> 跳过非法项告警，合法项单步 Undo 原子撤回；
 * 6. 切换 workspaceId 中止在途上传与写表请求，迟到回执不污染新画布；
 * 7. 内部 application/json（omnimux-asset / omnimux-canvas-node）拖拽兼容，不触发外部文件拖入层。
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const temp = mkdtempSync(join(tmpdir(), 'omnimux-canvas-file-drop-e2e-'));
after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

const serverBundle = join(temp, 'server.mjs');
buildSync({
  stdin: {
    contents: `
      export { createMediaBytesRoutes } from './src/workflow/routes/mediaBytesRoutes.ts';
      export { createProjectAssetsRoutes } from './src/workflow/routes/projectAssetsRoutes.ts';
      export { createTableRoutes } from './src/workflow/routes/tableRoutes.ts';
      export { createProjectAssetsStore } from './src/workflow/workspace/ProjectAssetsStore.ts';
      export { serveFile } from './src/workflow/routes/serveFile.ts';
      export { WORKFLOW_ROUTE_PREFIX } from './src/shared/api.ts';
      export { readNodeInputSource } from './src/shared/graph/nodeInputSource.ts';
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
      export { tableDocumentCache } from './src/canvas/store/tableDocumentCache.ts';
      export { useAsyncInstanceGuard } from './src/canvas/editor/hooks/useAsyncInstanceGuard.ts';
      export { useCanvasFileDrop } from './src/canvas/editor/hooks/useCanvasFileDrop.ts';
      export { sanitizeNodes, sanitizeEdges } from './src/canvas/bridge/persistSanitize.ts';
      export { readNodeInputSource } from './src/shared/graph/nodeInputSource.ts';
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
  createTableRoutes,
  createProjectAssetsStore,
  serveFile,
  WORKFLOW_ROUTE_PREFIX,
} = await import(pathToFileURL(serverBundle).href);

const clientMod = { exports: {} };
new Function('require', 'module', 'exports', readFileSync(clientBundle, 'utf8'))(
  (spec) => workflowRequire(spec),
  clientMod,
  clientMod.exports,
);

const {
  useCanvasStore,
  tableDocumentCache,
  useAsyncInstanceGuard,
  useCanvasFileDrop,
  sanitizeNodes,
  readNodeInputSource,
} = clientMod.exports;

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);
const TIFF_BYTES = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]);
const HEIF_BYTES = Buffer.from('\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic', 'latin1');
const WAV_BYTES = (() => {
  const b = new Uint8Array(44);
  b.set([0x52, 0x49, 0x46, 0x46], 0);
  b.set([0x57, 0x41, 0x56, 0x45], 8);
  b.set([0x66, 0x6d, 0x74, 0x20], 12);
  return b;
})();
const MP4_BYTES = Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41', 'latin1');

async function startFixtureServer() {
  const wsId = 'ws_drop_e2e';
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
  const tableRoutes = createTableRoutes({
    workspacesDir,
    resolveProjectRoot: () => ({ path: projectDir }),
  });

  let uploadRequests = 0;
  let tableSaveRequests = 0;
  let delayNextUploadMs = 0;
  let delayNextTableSaveMs = 0;

  const readJsonBody = async (req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw ? JSON.parse(raw) : undefined;
  };

  const server = createServer(async (req, res) => {
    const method = req.method || 'GET';
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (method === 'POST' && pathname.endsWith('/assets/media-bytes')) {
      uploadRequests += 1;
      if (delayNextUploadMs > 0) {
        const wait = delayNextUploadMs;
        delayNextUploadMs = 0;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    if (method === 'PUT' && pathname.includes('/tables/')) {
      tableSaveRequests += 1;
      if (delayNextTableSaveMs > 0) {
        const wait = delayNextTableSaveMs;
        delayNextTableSaveMs = 0;
        await new Promise((r) => setTimeout(r, wait));
      }
    }

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });

    if (await mediaBytesRoute.handle(req, res)) return;

    let reqBody;
    if (method === 'PUT' || method === 'POST') {
      try {
        reqBody = await readJsonBody(req);
      } catch (err) {
        if (ac.signal.aborted || res.destroyed || err?.code === 'ECONNRESET') return;
        throw err;
      }
    }
    if (ac.signal.aborted || res.destroyed) return;
    const dispatchReq = {
      url: req.url || pathname,
      method,
      headers: req.headers,
      origin: req.headers.origin,
      host: req.headers.host,
      body: reqBody,
      signal: ac.signal,
      streamFiles: true,
    };

    const tableRes = await tableRoutes.tryHandle(method, pathname, dispatchReq);
    if (tableRes) {
      const payload = JSON.stringify(tableRes.body ?? {});
      res.writeHead(tableRes.status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(payload),
      });
      res.end(payload);
      return;
    }

    const result = await assetsRoutes.tryHandle(method, pathname, dispatchReq);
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
  const addr = server.address();
  return {
    wsId,
    projectDir,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    getUploadCount: () => uploadRequests,
    getTableSaveCount: () => tableSaveRequests,
    setDelayNextUploadMs: (ms) => { delayNextUploadMs = ms; },
    setDelayNextTableSaveMs: (ms) => { delayNextTableSaveMs = ms; },
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(resolve);
    }),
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

function makeDropEvent(dom, { files = [], entries = null, data = {}, target = null, clientX = 400, clientY = 300 } = {}) {
  const map = new Map(Object.entries(data));
  const items = entries ?? files.map((file) => ({
    kind: 'file',
    type: file.type,
    getAsFile: () => file,
    webkitGetAsEntry: () => ({ isDirectory: false }),
  }));
  const types = Array.from(map.keys());
  if (items.some((item) => item.kind === 'file') && !types.includes('Files')) {
    types.push('Files');
  }
  const ev = new dom.window.Event('drop', { bubbles: true, cancelable: true });
  ev.clientX = clientX;
  ev.clientY = clientY;
  ev.dataTransfer = {
    types,
    files,
    items,
    dropEffect: 'none',
    getData: (fmt) => map.get(fmt) ?? '',
    setData: (fmt, val) => { map.set(fmt, String(val)); },
  };
  if (target) Object.defineProperty(ev, 'target', { value: target });
  return ev;
}

afterEach(() => {
  useCanvasStore.getState().resetStore();
  tableDocumentCache.resetAll();
  delete globalThis.__DSH_HOST_PATHS__;
});

describe('E2E: 无限画布拖入全支持格式文件自动创建节点', () => {
  it('覆盖原生零拷贝/字节上传/文本字幕/JSON/表格落盘/混合撤销/切工作区取消/内部拖拽兼容', async () => {
    const srv = await startFixtureServer();
    const dom = new JSDOM(
      '<!doctype html><html><body><div class="wf-canvas-editor" tabindex="-1"><div id="mount"></div></div></body></html>',
      { url: `${srv.baseUrl}/`, pretendToBeVisual: true },
    );
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const prevSetTimeout = globalThis.setTimeout;
    const prevClearTimeout = globalThis.clearTimeout;
    const testTimers = new Set();
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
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
    const recordedTableSignals = [];
    globalThis.fetch = (input, init = {}) => {
      const target = typeof input === 'string' && input.startsWith('/') ? `${srv.baseUrl}${input}` : input;
      if (typeof target === 'string' && target.includes('/tables/') && init.method === 'PUT') {
        recordedTableSignals.push(init.signal ?? null);
      }
      const headers = new Headers(init.headers || {});
      if (!headers.has('origin')) headers.set('origin', srv.baseUrl);
      return prevFetch(target, { ...init, headers });
    };

    const focusedIds = [];
    const mountedAssets = [];
    let controller = null;
    let currentWsSetter = null;

    function Harness() {
      const [wsId, setWsId] = React.useState(srv.wsId);
      currentWsSetter = setWsId;
      const importGuard = useAsyncInstanceGuard(wsId);
      const applyCanvasInputMutation = useCanvasStore((s) => s.applyCanvasInputMutation);
      const setSelectedElement = useCanvasStore((s) => s.setSelectedElement);
      controller = useCanvasFileDrop({
        workspaceId: wsId,
        screenToFlowPosition: (p) => ({ x: p.x, y: p.y }),
        applyCanvasInputMutation,
        setSelectedElement,
        importGuard,
        onFocusCanvasNode: (id) => focusedIds.push(id),
        onMountAsset: (asset, pos) => { mountedAssets.push({ asset, pos }); return true; },
        t: (k) => k,
      });
      return React.createElement('div', { 'data-drag': String(controller.isFileDragOver) });
    }

    const root = createRoot(dom.window.document.getElementById('mount'));
    await act(async () => {
      root.render(React.createElement(Harness));
    });

    try {
      const paneEl = dom.window.document.querySelector('.wf-canvas-editor');

      // 1. 内部 application/json 拖拽兼容（不触发外部文件逻辑）
      await act(async () => {
        controller.handleDrop({
          ...makeDropEvent(dom, { data: { 'application/json': JSON.stringify({ type: 'omnimux-canvas-node', nodeId: 'n-1' }) }, target: paneEl }),
          preventDefault: () => {},
          stopPropagation: () => {},
        });
        controller.handleDrop({
          ...makeDropEvent(dom, { data: { 'application/json': JSON.stringify({ type: 'omnimux-asset', asset: { id: 'a1' } }) }, target: paneEl, clientX: 222, clientY: 333 }),
          preventDefault: () => {},
          stopPropagation: () => {},
        });
      });
      assert.deepEqual(focusedIds, ['n-1']);
      assert.equal(mountedAssets.length, 1);
      assert.deepEqual(mountedAssets[0].pos, { x: 222, y: 333 });

      // 2. 桌面原生路径同样拷贝进项目 assets/imported/（JSON 走内联文档文本）
      const nativePng = new File([PNG_BYTES], 'local-shot.png', { type: 'image/png' });
      const nativeJson = new File([JSON.stringify({ prompt: '海边日落', duration: 5 })], 'params.json', { type: 'application/json' });
      globalThis.__DSH_HOST_PATHS__ = {
        pathFor: (file) => {
          if (file === nativePng) return '/fixtures/local-shot.png';
          if (file === nativeJson) return '/fixtures/params.json';
          return '';
        },
      };
      await act(async () => {
        controller.handleDrop({
          ...makeDropEvent(dom, { files: [nativePng, nativeJson], target: paneEl }),
          preventDefault: () => {},
          stopPropagation: () => {},
        });
      });
      await waitFor(() => useCanvasStore.getState().nodes.length === 2);
      assert.equal(srv.getUploadCount(), 1, 'dropped native media must copy into project assets');
      const droppedNativeNode = useCanvasStore.getState().nodes.find((n) => n.data?.materialType === 'image');
      assert.equal(droppedNativeNode.data.realPath, undefined);
      assert.match(droppedNativeNode.data.relativePath, /^assets\/imported\/.+/);
      for (const n of useCanvasStore.getState().nodes) {
        assert.equal(readNodeInputSource(n).availability, 'ready');
      }

      // 3. 浏览器无路径媒体（PNG / TIFF / HEIF / MP4 / WAV）+ 文本（.md / .srt）+ inline JSON + 表格（.csv / .tsv / .htable）+ 伪造 .htable 拒收
      delete globalThis.__DSH_HOST_PATHS__;
      const browserFiles = [
        new File([PNG_BYTES], 'upload.png', { type: 'image/png' }),
        new File([TIFF_BYTES], 'scan.tiff', { type: 'image/tiff' }),
        new File([HEIF_BYTES], 'photo.heif', { type: 'image/heif' }),
        new File([MP4_BYTES], 'clip.mp4', { type: 'video/mp4' }),
        new File([WAV_BYTES], 'voice.wav', { type: 'audio/wav' }),
        new File(['# 分镜稿\n开场镜头'], 'script.md', { type: 'text/markdown' }),
        new File(['1\n00:00:00,000 --> 00:00:02,000\n你好世界'], 'caption.srt', { type: 'application/x-subrip' }),
        new File([JSON.stringify({ prompt: '浏览器内联文档', duration: 4 })], 'inline-doc.json', { type: 'application/json' }),
        new File(['镜号,画面\n1,推镜进入咖啡馆\n'], 'shots.csv', { type: 'text/csv' }),
        new File(['字段\t值\n时长\t5\n'], 'meta.tsv', { type: 'text/tab-separated-values' }),
        new File([JSON.stringify({ version: 1, title: '导入表', columns: [{ id: 'c1', title: '文案', type: 'text' }], rows: [{ id: 'r1', cells: { c1: '第一条' } }] })], 'board.htable', { type: 'application/json' }),
        new File(['{"hello":"world"}'], 'fake.htable', { type: 'application/json' }),
      ];
      await act(async () => {
        controller.handleDrop({
          ...makeDropEvent(dom, { files: browserFiles, target: paneEl }),
          preventDefault: () => {},
          stopPropagation: () => {},
        });
      });
      await waitFor(() => useCanvasStore.getState().nodes.length === 13);
      assert.equal(srv.getUploadCount(), 6);
      assert.equal(srv.getTableSaveCount(), 3);
      assert.equal(useCanvasStore.getState().nodes.some((n) => n.data?.label === 'fake'), false, 'arbitrary JSON renamed to .htable must be rejected');
      const inlineDoc = useCanvasStore.getState().nodes.find((n) => n.data?.label === 'inline-doc');
      assert.equal(inlineDoc?.data?.materialType, 'document');
      assert.equal(readNodeInputSource(inlineDoc).availability, 'ready');

      const allNodes = useCanvasStore.getState().nodes;
      const sanitized = sanitizeNodes(allNodes, { workspaceId: srv.wsId });
      assert.equal(JSON.stringify(sanitized).includes('blob:'), false, 'zero blob URLs allowed');

      const srtNode = allNodes.find((n) => n.data?.label === 'caption');
      assert.equal(srtNode?.data?.contentFormat, 'srt');
      assert.equal(readNodeInputSource(srtNode).availability, 'ready');

      const tableNodes = allNodes.filter((n) => n.type === 'table');
      assert.equal(tableNodes.length, 3);
      for (const tbl of tableNodes) {
        const diskPath = join(srv.projectDir, tbl.data.tablePath);
        assert.equal(existsSync(diskPath), true, `missing persisted table ${diskPath}`);
        assert.equal(tableDocumentCache.getSession(tbl.data.tableId)?.loadState, 'ready');
        assert.equal(readNodeInputSource(tbl).availability, 'ready');
      }

      // 校验上传媒体 URL 真实可读 200
      const uploadedImg = allNodes.find((n) => n.data?.label === 'upload');
      assert.match(uploadedImg.data.mediaUrl, /rev=sha256%3A[a-f0-9]{64}/);
      const imgRes = await fetch(uploadedImg.data.mediaUrl);
      assert.equal(imgRes.status, 200);

      // 4. 混合批次（含目录 + SVG + zip + 合法图片与文本）+ 单步 Undo
      const countBeforeBatch = useCanvasStore.getState().nodes.length;
      const mixedPng = new File([PNG_BYTES], 'mixed.png', { type: 'image/png' });
      const mixedTxt = new File(['合法文本内容'], 'mixed.txt', { type: 'text/plain' });
      const svgFile = new File(['<svg><script>alert(1)</script></svg>'], 'bad.svg', { type: 'image/svg+xml' });
      const zipFile = new File([new Uint8Array(16)], 'archive.zip', { type: 'application/zip' });
      const mixedEntries = [
        { kind: 'file', getAsFile: () => mixedPng, webkitGetAsEntry: () => ({ isDirectory: false }) },
        { kind: 'file', getAsFile: () => mixedTxt, webkitGetAsEntry: () => ({ isDirectory: false }) },
        { kind: 'file', getAsFile: () => svgFile, webkitGetAsEntry: () => ({ isDirectory: false }) },
        { kind: 'file', getAsFile: () => zipFile, webkitGetAsEntry: () => ({ isDirectory: false }) },
        { kind: 'file', getAsFile: () => new File([], 'dir'), webkitGetAsEntry: () => ({ isDirectory: true }) },
      ];
      await act(async () => {
        controller.handleDrop({
          ...makeDropEvent(dom, { files: [mixedPng, mixedTxt, svgFile, zipFile], entries: mixedEntries, target: paneEl }),
          preventDefault: () => {},
          stopPropagation: () => {},
        });
      });
      await waitFor(() => useCanvasStore.getState().nodes.length === countBeforeBatch + 2);
      assert.equal(useCanvasStore.getState().nodes.some((n) => n.data?.label === 'bad'), false);

      act(() => {
        useCanvasStore.getState().undo();
      });
      assert.equal(useCanvasStore.getState().nodes.length, countBeforeBatch, 'single undo removes whole dropped batch');

      // 5. 切换 workspaceId 中止在途上传，迟到回执不污染新工作区
      const beforeSwitchCount = useCanvasStore.getState().nodes.length;
      srv.setDelayNextUploadMs(180);
      const latePng = new File([PNG_BYTES], 'late.png', { type: 'image/png' });
      await act(async () => {
        controller.handleDrop({
          ...makeDropEvent(dom, { files: [latePng], target: paneEl }),
          preventDefault: () => {},
          stopPropagation: () => {},
        });
        await new Promise((r) => setTimeout(r, 25));
        currentWsSetter('ws_drop_other');
      });
      await new Promise((r) => setTimeout(r, 240));
      assert.equal(useCanvasStore.getState().nodes.length, beforeSwitchCount, 'aborted drop must not pollute new workspace');

      // 6. 切换 workspaceId 中止在途 PUT /tables/:tableId（验证 AbortSignal 真正触发且无残留节点）
      const tableSignalsBefore = recordedTableSignals.length;
      srv.setDelayNextTableSaveMs(180);
      const lateCsv = new File(['列1,列2\n值1,值2\n'], 'late-table.csv', { type: 'text/csv' });
      await act(async () => {
        controller.handleDrop({
          ...makeDropEvent(dom, { files: [lateCsv], target: paneEl }),
          preventDefault: () => {},
          stopPropagation: () => {},
        });
        await waitFor(() => recordedTableSignals.length === tableSignalsBefore + 1);
        currentWsSetter('ws_drop_third');
      });
      const abortedTableSignal = recordedTableSignals[tableSignalsBefore];
      assert.ok(abortedTableSignal, 'saveWorkspaceTable must receive AbortSignal');
      assert.equal(abortedTableSignal.aborted, true, 'in-flight table PUT signal must abort on workspace switch');
      await new Promise((r) => setTimeout(r, 240));
      assert.equal(useCanvasStore.getState().nodes.length, beforeSwitchCount, 'aborted table drop must not add node');
    } finally {
      for (const id of testTimers) {
        prevClearTimeout(id);
      }
      testTimers.clear();
      await act(async () => {
        root.unmount();
      });
      dom.window.close();
      globalThis.setTimeout = prevSetTimeout;
      globalThis.clearTimeout = prevClearTimeout;
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      delete globalThis.IS_REACT_ACT_ENVIRONMENT;
      await srv.close();
      rmSync(dirname(srv.projectDir), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
});
