/**
 * E2E test for canvas node toolbar "Save" action and context-menu "Show in Folder"
 * backend route (real dispatcher via esbuild bundle + built canvas/host bundles + i18n parity).
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import zh from '../src/canvas/i18n/dict.zh.ts';
import en from '../src/canvas/i18n/dict.en.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');

const buildDir = mkdtempSync(join(tmpdir(), 'omnimux-save-reveal-e2e-'));
after(() => rmSync(buildDir, { recursive: true, force: true }));

const bundlePath = join(buildDir, 'runtime.mjs');
buildSync({
  stdin: {
    contents: `
      export { createWorkflowDispatcher, registerWorkflowRoutes } from './src/workflow/routes/canvasRoutes.ts';
      export { createNodeFileRevealRoutes } from './src/workflow/routes/nodeFileRevealRoutes.ts';
      export { createWorkspaceStore } from './src/workflow/workspace/WorkspaceStore.ts';
      export { createProjectStore } from './src/projects/ProjectStore.ts';
    `,
    resolveDir: pluginRoot,
    sourcefile: 'save-reveal-e2e-runtime.ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
});

const {
  createWorkflowDispatcher,
  registerWorkflowRoutes,
  createNodeFileRevealRoutes,
  createWorkspaceStore,
  createProjectStore,
} = await import(pathToFileURL(bundlePath).href);

function invokeRegisteredHandler(handler, reqInput, peer) {
  return new Promise((resolve) => {
    const payload = reqInput.body !== undefined ? [Buffer.from(JSON.stringify(reqInput.body))] : [];
    const req = Object.assign(Readable.from(payload), {
      method: reqInput.method ?? 'POST',
      url: reqInput.url,
      headers: reqInput.headers ?? {},
      socket: { encrypted: false },
    });
    const resHeaders = new Map();
    const chunks = [];
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      headersSent: false,
      destroyed: false,
      writableFinished: false,
      setHeader(key, value) { resHeaders.set(String(key).toLowerCase(), value); },
      getHeader(key) { return resHeaders.get(String(key).toLowerCase()); },
      writeHead(code, headers) {
        this.statusCode = code;
        this.headersSent = true;
        if (headers) {
          for (const [k, v] of Object.entries(headers)) resHeaders.set(k.toLowerCase(), v);
        }
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        this.writableFinished = true;
        this.emit('close');
        let body = null;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({ status: this.statusCode, body });
      },
      destroy() { this.destroyed = true; this.emit('close'); },
    });
    void handler(req, res, peer);
  });
}

test('E2E: real dispatcher routes /omnimux-workflow and /dsh-workflow node-file-reveal with strict origin guard', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wf-reveal-e2e-')));
  const workspacesDir = join(root, 'workspaces');
  const libraryRoot = join(root, 'library');
  const mediaDir = join(root, 'media');
  mkdirSync(workspacesDir, { recursive: true });
  mkdirSync(libraryRoot, { recursive: true });
  mkdirSync(join(mediaDir, 'videos'), { recursive: true });

  try {
    const store = createWorkspaceStore({ workspacesDir });
    const projectStore = createProjectStore({ libraryRoot });
    const ws = store.create('E2E Canvas');
    const videoFile = join(mediaDir, 'videos', 'demo.mp4');
    writeFileSync(videoFile, 'mp4-bytes');
    store.save(ws.id, {
      expectedVersion: ws.version,
      nodes: [
        {
          id: 'n_vid_1',
          type: 'material',
          position: { x: 0, y: 0 },
          data: {
            materialType: 'video',
            status: 'ready',
            mediaUrl: '/omnimux-workflow/media/videos/demo.mp4',
          },
        },
      ],
      edges: [],
    });

    const dispatcher = createWorkflowDispatcher({
      store,
      projectStore,
      mediaDir,
      gateway: { capabilities: async () => ({ models: [], defaults: {} }) },
      executionManager: {
        list: () => [],
        get: () => undefined,
        create: () => { throw new Error('unused'); },
      },
    });

    const noOrigin = await dispatcher.dispatch({
      method: 'POST',
      url: `http://127.0.0.1:43210/omnimux-workflow/api/workspaces/${ws.id}/node-file-reveal`,
      host: '127.0.0.1:43210',
      body: { nodeId: 'n_vid_1' },
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.body?.error, 'not-local');

    const legacyCross = await dispatcher.dispatch({
      method: 'POST',
      url: `http://127.0.0.1:43210/dsh-workflow/api/workspaces/${ws.id}/node-file-reveal`,
      host: '127.0.0.1:43210',
      origin: 'https://evil.example',
      secFetchSite: 'cross-site',
      body: { nodeId: 'n_vid_1' },
    });
    assert.equal(legacyCross.status, 403);

    const badPath = await dispatcher.dispatch({
      method: 'POST',
      url: `http://127.0.0.1:43210/omnimux-workflow/api/workspaces/${ws.id}/node-file-reveal`,
      host: '127.0.0.1:43210',
      origin: 'http://127.0.0.1:43210',
      secFetchSite: 'same-origin',
      body: { nodeId: 'missing_node', mediaPath: '/omnimux-workflow/media/../../etc/passwd' },
    });
    assert.equal(badPath.status, 400);

    const seen = [];
    const route = createNodeFileRevealRoutes(store, undefined, {
      mediaDir,
      platform: 'darwin',
      run: async (command, args) => { seen.push({ command, args }); },
    });
    const ok = await route.tryHandle('POST', `/omnimux-workflow/api/workspaces/${ws.id}/node-file-reveal`, {
      method: 'POST',
      url: `/omnimux-workflow/api/workspaces/${ws.id}/node-file-reveal`,
      host: '127.0.0.1:43210',
      origin: 'http://127.0.0.1:43210',
      secFetchSite: 'same-origin',
      body: { nodeId: 'n_vid_1' },
    });
    assert.deepEqual(ok, { status: 200, body: { ok: true } });
    assert.deepEqual(seen, [{ command: '/usr/bin/open', args: ['-R', '--', videoFile] }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E2E: registerWorkflowRoutes fails closed with 503 (missing connection) and 401 (unauthenticated) on node-file-reveal', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wf-reveal-auth-')));
  const workspacesDir = join(root, 'workspaces');
  const libraryRoot = join(root, 'library');
  const mediaDir = join(root, 'media');
  mkdirSync(workspacesDir, { recursive: true });
  mkdirSync(libraryRoot, { recursive: true });
  mkdirSync(mediaDir, { recursive: true });

  try {
    const store = createWorkspaceStore({ workspacesDir });
    const projectStore = createProjectStore({ libraryRoot });
    const ws = store.create('Auth Canvas');
    let connectionSeam;

    const dispatcher = createWorkflowDispatcher({
      store,
      projectStore,
      mediaDir,
      getSeam: (name) => (name === 'connection' ? connectionSeam : undefined),
      gateway: { capabilities: async () => ({ models: [], defaults: {} }) },
      executionManager: { list: () => [], get: () => undefined, create: () => { throw new Error('unused'); } },
    });
    const registered = [];
    const dispose = registerWorkflowRoutes(
      { register: (route) => { registered.push(route); return () => {}; } },
      dispatcher,
    );
    try {
      const canonical = registered.find((r) => r.path === '/omnimux-workflow');
      assert.ok(canonical && canonical.auth === 'required');
      const targetUrl = `/omnimux-workflow/api/workspaces/${ws.id}/node-file-reveal`;

      // Missing connection seam -> 503 fail-closed
      const missingConn = await invokeRegisteredHandler(canonical.handler, {
        url: targetUrl,
        headers: { host: '127.0.0.1:43210', origin: 'http://127.0.0.1:43210', 'content-type': 'application/json' },
        body: { nodeId: 'n1' },
      });
      assert.equal(missingConn.status, 503);
      assert.equal(missingConn.body?.error, 'auth-unavailable');

      // Unauthenticated request -> 401
      connectionSeam = { requestRejection: () => 401 };
      const unauth = await invokeRegisteredHandler(canonical.handler, {
        url: targetUrl,
        headers: { host: '127.0.0.1:43210', origin: 'http://127.0.0.1:43210', 'content-type': 'application/json' },
        body: { nodeId: 'n1' },
      });
      assert.equal(unauth.status, 401);
      assert.equal(unauth.body?.error, 'unauthorized');

      // Valid admitted peer passes auth & origin gates and reaches route logic (404 for unknown node, not 401/403/503).
      const validPeer = { signal: new AbortController().signal };
      const allowed = await invokeRegisteredHandler(
        canonical.handler,
        {
          url: targetUrl,
          headers: { host: '127.0.0.1:43210', origin: 'http://127.0.0.1:43210', 'content-type': 'application/json' },
          body: { nodeId: 'missing_node' },
        },
        validPeer,
      );
      assert.equal(allowed.status, 404);
      assert.equal(allowed.body?.error, 'not-found');
    } finally {
      dispose();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E2E: built canvas/host bundles and zh/en dictionaries expose save-file and reveal-file-location', () => {
  const canvasBundle = readFileSync(join(pluginRoot, 'lib', 'canvas.js'), 'utf8');
  const hostBundle = readFileSync(join(pluginRoot, 'dist', 'index.js'), 'utf8');
  assert.ok(canvasBundle.includes('save-file'), 'canvas.js must bundle save-file toolbar action');
  assert.ok(canvasBundle.includes('reveal-file-location'), 'canvas.js must bundle reveal-file-location menu action');
  assert.ok(canvasBundle.includes('menu.revealFileLocation'), 'canvas.js must bundle menu.revealFileLocation key');
  const decodedCanvas = canvasBundle.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
  assert.ok(decodedCanvas.includes('打开文件位置'), 'canvas.js must bundle Chinese reveal menu label');
  assert.ok(canvasBundle.includes('node-file-reveal'), 'canvas.js must call node-file-reveal endpoint');
  assert.ok(hostBundle.includes('node-file-reveal'), 'dist/index.js must mount node-file-reveal route');

  const keys = [
    'pill.save',
    'pill.saving',
    'menu.revealFileLocation',
    'menu.revealFileLocationUnavailable',
    'nodeFile.saved',
    'nodeFile.saveFailed',
    'nodeFile.noContent',
    'nodeFile.revealFailed',
    'nodeFile.revealNotFound',
    'nodeFile.revealUnsupported',
    'nodeFile.revealBusy',
  ];
  for (const key of keys) {
    assert.ok(typeof zh[key] === 'string' && zh[key].trim(), `zh missing ${key}`);
    assert.ok(typeof en[key] === 'string' && en[key].trim(), `en missing ${key}`);
  }
});
