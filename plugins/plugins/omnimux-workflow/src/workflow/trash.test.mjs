import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { createAssetTrashService } from '../../../omnimux/src/trash/store.js';

const host = await import('../../dist/index.js');

class FakeRes extends Writable {
  constructor() {
    super();
    this.state = { status: 0, headers: {}, body: '' };
  }
  writeHead(status, headers) {
    this.state.status = status;
    this.state.headers = headers ?? {};
    return this;
  }
  _write(chunk, _encoding, callback) {
    this.state.body += chunk.toString();
    callback();
  }
  end(text) {
    if (typeof text === 'string') this.state.body += text;
    super.end();
    return this;
  }
}

function fakeReq({ method = 'GET', url = '/', headers = { origin: 'http://localhost:3000' }, body = undefined }) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  return {
    method,
    url,
    headers,
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

function makeEnv() {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-wf-trash-'));
  const home = join(root, 'home');
  const libraryRoot = join(root, 'library');
  const paths = {
    root: join(root, 'wf'),
    workspacesDir: join(root, 'wf', 'w'),
    executionsDir: join(root, 'wf', 'e'),
    mediaDir: join(root, 'wf', 'm'),
  };
  mkdirSync(home, { recursive: true });
  mkdirSync(libraryRoot, { recursive: true });
  const assetTrash = createAssetTrashService({ home });
  const registered = [];
  const webServer = {
    register(route) {
      registered.push(route);
      return () => {};
    },
  };
  const dispose = host.mountWorkflowHost(
    {
      webServer,
      get: (name) => {
        if (name === 'assetTrash') return assetTrash;
        if (name === 'connection') return { requestRejection: () => undefined };
        return undefined;
      },
    },
    { paths, libraryRoot },
  );
  const route = registered.find((r) => r.path === '/omnimux-workflow');
  assert.ok(route, 'workflow route registered');
  const call = async ({ method = 'GET', url, body }) => {
    const res = new FakeRes();
    await route.handler(fakeReq({ method, url, body }), res);
    if (!res.writableEnded) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1000);
        res.once('finish', () => { clearTimeout(timer); resolve(); });
        res.once('close', () => { clearTimeout(timer); resolve(); });
      });
    }
    return { status: res.state.status, body: JSON.parse(res.state.body || '{}') };
  };
  return { root, libraryRoot, assetTrash, call, dispose };
}

test('creation_page delete moves to Trash, restores snapshot, and fails closed when parent project is gone', async () => {
  const env = makeEnv();
  try {
    const created = await env.call({
      method: 'POST',
      url: '/omnimux-workflow/api/projects',
      body: { title: '双页项目' },
    });
    assert.equal(created.status, 200);
    const project = created.body.project;

    const addedPage = await env.call({
      method: 'POST',
      url: `/omnimux-workflow/api/projects/${project.id}/pages`,
      body: { title: '分镜页' },
    });
    assert.equal(addedPage.status, 200);
    const page2 = addedPage.body.page;

    const ws2Get = await env.call({ url: `/omnimux-workflow/api/workspaces/${page2.canvasWorkspaceId}` });
    assert.equal(ws2Get.status, 200);
    const ws2Saved = await env.call({
      method: 'PUT',
      url: `/omnimux-workflow/api/workspaces/${page2.canvasWorkspaceId}`,
      body: { expectedVersion: ws2Get.body.workspace.version, name: '分镜页-已编辑' },
    });
    assert.equal(ws2Saved.status, 200);

    const delRes = await env.call({
      method: 'DELETE',
      url: `/omnimux-workflow/api/projects/${project.id}/pages/${page2.id}`,
    });
    assert.equal(delRes.status, 200);
    assert.ok(delRes.body.trashedId);
    assert.equal(delRes.body.project.pages.length, 1);
    const ws2CanvasFile = join(project.path, '.omnimux', 'canvases', `${page2.canvasWorkspaceId}.json`);
    assert.equal(existsSync(ws2CanvasFile), false, 'deleted creation_page must remove its project canvas file');

    const restored = await env.assetTrash.restore(delRes.body.trashedId);
    assert.equal(restored.ok, true);
    const projAfter = await env.call({ url: `/omnimux-workflow/api/projects/${project.id}` });
    assert.equal(projAfter.body.project.pages.length, 2);
    const ws2After = await env.call({ url: `/omnimux-workflow/api/workspaces/${page2.canvasWorkspaceId}` });
    assert.equal(ws2After.body.workspace.name, '分镜页-已编辑');

    // Delete page2 again, then delete parent project -> restoring page2 MUST fail closed.
    const delPageAgain = await env.call({
      method: 'DELETE',
      url: `/omnimux-workflow/api/projects/${project.id}/pages/${page2.id}`,
    });
    const delProj = await env.call({
      method: 'DELETE',
      url: `/omnimux-workflow/api/projects/${project.id}?mode=purge`,
    });
    assert.equal(delProj.status, 200);
    assert.ok(delProj.body.trashedId);

    await assert.rejects(
      () => env.assetTrash.restore(delPageAgain.body.trashedId),
      /所属项目已不存在/,
    );
    const listed = await env.assetTrash.list();
    assert.ok(listed.items.some((i) => i.id === delPageAgain.body.trashedId));
  } finally {
    env.dispose();
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('purged project restores project.json, canvases, and assets.json without touching user files', async () => {
  const env = makeEnv();
  try {
    const created = await env.call({
      method: 'POST',
      url: '/omnimux-workflow/api/projects',
      body: { title: '完整项目' },
    });
    const project = created.body.project;
    const ws1Id = project.pages[0].canvasWorkspaceId;
    const userNote = join(project.path, 'notes.txt');
    const assetsFile = join(project.path, '.omnimux', 'assets.json');
    writeFileSync(userNote, 'user-owned file');
    writeFileSync(assetsFile, JSON.stringify({ version: 1, items: [{ id: 'a1' }] }));

    const initWs = await env.call({
      method: 'POST',
      url: '/omnimux-workflow/api/workspaces',
      body: { id: ws1Id, name: '工程画布' },
    });
    assert.equal(initWs.status, 200);
    const ws1Get = await env.call({ url: `/omnimux-workflow/api/workspaces/${ws1Id}` });
    assert.equal(ws1Get.status, 200);
    await env.call({
      method: 'PUT',
      url: `/omnimux-workflow/api/workspaces/${ws1Id}`,
      body: { expectedVersion: ws1Get.body.workspace.version, name: '工程画布-已保存' },
    });

    const delRes = await env.call({
      method: 'DELETE',
      url: `/omnimux-workflow/api/projects/${project.id}?mode=purge`,
    });
    assert.equal(delRes.status, 200);
    assert.ok(delRes.body.trashedId);
    assert.equal(existsSync(userNote), true);
    assert.equal(existsSync(assetsFile), false);

    const restoreRes = await env.assetTrash.restore(delRes.body.trashedId);
    assert.equal(restoreRes.ok, true);
    const projAfter = await env.call({ url: `/omnimux-workflow/api/projects/${project.id}` });
    assert.equal(projAfter.status, 200);
    assert.equal(projAfter.body.project.title, '完整项目');
    const ws1After = await env.call({ url: `/omnimux-workflow/api/workspaces/${ws1Id}` });
    assert.equal(ws1After.body.workspace.name, '工程画布-已保存');
    assert.equal(existsSync(assetsFile), true);
    assert.deepEqual(JSON.parse(readFileSync(assetsFile, 'utf8')), { version: 1, items: [{ id: 'a1' }] });
    assert.equal(readFileSync(userNote, 'utf8'), 'user-owned file');
  } finally {
    env.dispose();
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('disbanded project restore preserves newer canvas edits on disk', async () => {
  const env = makeEnv();
  try {
    const created = await env.call({
      method: 'POST',
      url: '/omnimux-workflow/api/projects',
      body: { title: '解散项目' },
    });
    const project = created.body.project;
    const ws1Id = project.pages[0].canvasWorkspaceId;
    const ws1CanvasFile = join(project.path, '.omnimux', 'canvases', `${ws1Id}.json`);
    const initWs = await env.call({
      method: 'POST',
      url: '/omnimux-workflow/api/workspaces',
      body: { id: ws1Id, name: '解散前画布' },
    });
    assert.equal(initWs.status, 200);
    const ws1Get = await env.call({ url: `/omnimux-workflow/api/workspaces/${ws1Id}` });
    assert.equal(ws1Get.status, 200);
    await env.call({
      method: 'PUT',
      url: `/omnimux-workflow/api/workspaces/${ws1Id}`,
      body: { expectedVersion: ws1Get.body.workspace.version, name: '解散前画布' },
    });

    const delRes = await env.call({
      method: 'DELETE',
      url: `/omnimux-workflow/api/projects/${project.id}`,
    });
    assert.equal(delRes.status, 200);
    assert.ok(delRes.body.trashedId);
    assert.equal(existsSync(ws1CanvasFile), true);

    // Simulate newer edits written directly to the surviving canvas file after disbanding.
    const saved = JSON.parse(readFileSync(ws1CanvasFile, 'utf8'));
    saved.name = '解散后新编辑';
    writeFileSync(ws1CanvasFile, JSON.stringify(saved, null, 2));

    const restoreRes = await env.assetTrash.restore(delRes.body.trashedId);
    assert.equal(restoreRes.ok, true);
    const ws1After = JSON.parse(readFileSync(ws1CanvasFile, 'utf8'));
    assert.equal(ws1After.name, '解散后新编辑');
  } finally {
    env.dispose();
    rmSync(env.root, { recursive: true, force: true });
  }
});
