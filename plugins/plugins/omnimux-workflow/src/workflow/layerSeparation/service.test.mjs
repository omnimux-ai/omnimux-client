import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLayerSeparationRoutes } from '../routes/layerSeparationRoutes.ts';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);

function makeStore(rootDir, knownIds = new Set(['ws-1'])) {
  return {
    workspacesDir: rootDir,
    get: (id) => {
      if (!knownIds.has(id)) throw new Error(`Workspace ${id} not found`);
      return { id };
    },
    resolveProjectRoot: () => null,
  };
}

test('createLayerSeparationRoutes rejects cross-origin writes with 403', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layer-sep-route-403-'));
  try {
    const routes = createLayerSeparationRoutes({
      store: makeStore(dir),
      mediaDir: dir,
    });
    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws-1/layer-separation',
      {
        method: 'POST',
        url: '/omnimux-workflow/api/workspaces/ws-1/layer-separation',
        origin: 'https://evil.example',
        secFetchSite: 'cross-site',
        body: { imagePath: 'a.png', model: 'm1' },
      },
    );
    assert.equal(res?.status, 403);
    assert.equal(res?.body?.error, 'not-local');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createLayerSeparationRoutes rejects malformed workspaceId encoding with 400', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layer-sep-route-400-'));
  try {
    const routes = createLayerSeparationRoutes({
      store: makeStore(dir),
      mediaDir: dir,
    });
    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/%E0%A4%A/layer-separation',
      {
        method: 'POST',
        url: '/omnimux-workflow/api/workspaces/%E0%A4%A/layer-separation',
        body: { imagePath: 'a.png', model: 'm1' },
      },
    );
    assert.equal(res?.status, 400);
    assert.equal(res?.body?.error, 'invalid-workspace');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createLayerSeparationRoutes rejects nonexistent workspaceId with 404 before calling seam', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layer-sep-route-404-'));
  try {
    let executed = false;
    const routes = createLayerSeparationRoutes({
      store: makeStore(dir, new Set(['ws-1'])),
      mediaDir: dir,
      getSeam: (name) => (name === 'imageGenerate' ? {
        execute: async () => {
          executed = true;
          return { mode: 'live', urls: ['https://cdn.example/l0.png'] };
        },
      } : undefined),
    });
    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/missing-ws/layer-separation',
      {
        method: 'POST',
        url: '/omnimux-workflow/api/workspaces/missing-ws/layer-separation',
        body: { imagePath: '/omnimux-workflow/media/source.png', model: 'm1' },
      },
    );
    assert.equal(res?.status, 404);
    assert.equal(res?.body?.error, 'workspace-not-found');
    assert.equal(executed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createLayerSeparationRoutes persists succeeded layers and isolates per-layer download failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layer-sep-route-ok-'));
  try {
    const sourcePath = join(dir, 'source.png');
    writeFileSync(sourcePath, PNG_BYTES);

    let capturedReq = null;
    const routes = createLayerSeparationRoutes({
      store: makeStore(dir),
      mediaDir: dir,
      getSeam: (name) => (name === 'imageGenerate' ? {
        execute: async (req) => {
          capturedReq = req;
          writeFileSync(req.dest, PNG_BYTES);
          return {
            mode: 'live',
            taskId: 'task-layer-1',
            url: 'https://cdn.example/l0.png',
            urls: [
              'https://cdn.example/l0.png',
              'https://cdn.example/l1.png',
              'https://cdn.example/l2-fail.png',
            ],
            dest: req.dest,
          };
        },
      } : undefined),
      fetcher: async (url, init) => {
        assert.equal(init?.redirect, 'error');
        if (String(url).includes('l2-fail')) {
          return { ok: false, status: 500, headers: { get: () => 'text/plain' }, arrayBuffer: async () => Buffer.alloc(0) };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/png' },
          arrayBuffer: async () => PNG_BYTES,
        };
      },
    });

    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws-1/layer-separation',
      {
        method: 'POST',
        url: '/omnimux-workflow/api/workspaces/ws-1/layer-separation',
        body: {
          imagePath: '/omnimux-workflow/media/source.png',
          model: 'live-layer-model',
          resolution: '2K',
          prompt: 'split subject',
          boxes: [{ id: 'b1', x: 0.1, y: 0.2, width: 0.4, height: 0.5 }],
          routing: {
            strategy: 'auto',
            channelGroupId: 'official-pro',
            allowedGroups: ['official-pro'],
            extraUntrusted: 'drop-me',
          },
        },
      },
    );
    assert.equal(res?.status, 200, JSON.stringify(res));
    assert.equal(capturedReq.operation, 'layer_decomposition');
    assert.equal(capturedReq.resolution, '2K');
    assert.equal(capturedReq.strategy, 'auto');
    assert.deepEqual(capturedReq.allowedGroups, ['official-pro']);
    assert.equal(capturedReq.routing, undefined);
    assert.match(capturedReq.prompt, /split subject/);
    assert.equal(res.body.data.taskId, 'task-layer-1');
    assert.equal(res.body.data.layers.length, 3);
    assert.equal(res.body.data.layers[0].ok, true);
    assert.equal(res.body.data.layers[1].ok, true);
    assert.equal(res.body.data.layers[2].ok, false);
    assert.match(res.body.data.layers[0].mediaUrl, /layer-separation\/ws-1\//);
    assert.match(res.body.data.layers[1].mediaUrl, /layer-separation\/ws-1\//);
    assert.match(res.body.data.layers[2].error, /500/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createLayerSeparationRoutes blocks svg data urls, private remote urls, oversized bodies, and non-raster payloads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layer-sep-route-sec-'));
  try {
    const sourcePath = join(dir, 'source.png');
    writeFileSync(sourcePath, PNG_BYTES);
    let fetchCalls = 0;

    const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64');
    const routes = createLayerSeparationRoutes({
      store: makeStore(dir),
      mediaDir: dir,
      getSeam: (name) => (name === 'imageGenerate' ? {
        execute: async () => ({
          mode: 'live',
          taskId: 'task-sec-1',
          urls: [
            `data:image/svg+xml;base64,${svgB64}`,
            'http://127.0.0.1/internal.png',
            'http://169.254.169.254/latest/meta-data',
            'https://cdn.example/too-big.png',
            'https://cdn.example/fake-png.png',
          ],
        }),
      } : undefined),
      fetcher: async (url) => {
        fetchCalls += 1;
        if (String(url).includes('too-big')) {
          return {
            ok: true,
            status: 200,
            headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(40 * 1024 * 1024) : 'image/png') },
            arrayBuffer: async () => { throw new Error('must not buffer oversized body'); },
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/png' },
          arrayBuffer: async () => Buffer.from('not-a-real-png'),
        };
      },
    });

    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws-1/layer-separation',
      {
        method: 'POST',
        url: '/omnimux-workflow/api/workspaces/ws-1/layer-separation',
        body: { imagePath: '/omnimux-workflow/media/source.png', model: 'live-layer-model' },
      },
    );
    assert.equal(res?.status, 200, JSON.stringify(res));
    assert.equal(res.body.data.layers.length, 5);
    for (const item of res.body.data.layers) {
      assert.equal(item.ok, false, JSON.stringify(item));
    }
    // Loopback and metadata URLs must be rejected before calling fetcher.
    assert.equal(fetchCalls, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createLayerSeparationRoutes propagates mid-loop abort instead of returning HTTP 200', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layer-sep-route-abort-'));
  try {
    const sourcePath = join(dir, 'source.png');
    writeFileSync(sourcePath, PNG_BYTES);
    const controller = new AbortController();
    let fetchCount = 0;

    const routes = createLayerSeparationRoutes({
      store: makeStore(dir),
      mediaDir: dir,
      getSeam: (name) => (name === 'imageGenerate' ? {
        execute: async () => ({
          mode: 'live',
          taskId: 'task-abort-1',
          urls: ['https://cdn.example/l0.png', 'https://cdn.example/l1.png'],
        }),
      } : undefined),
      fetcher: async () => {
        fetchCount += 1;
        controller.abort();
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      },
    });

    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws-1/layer-separation',
      {
        method: 'POST',
        url: '/omnimux-workflow/api/workspaces/ws-1/layer-separation',
        signal: controller.signal,
        body: { imagePath: '/omnimux-workflow/media/source.png', model: 'live-layer-model' },
      },
    );
    assert.notEqual(res?.status, 200);
    assert.equal(fetchCount, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
