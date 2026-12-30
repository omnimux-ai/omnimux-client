import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLayerSeparationRoutes } from '../routes/layerSeparationRoutes.ts';

function makeStore(rootDir) {
  return {
    workspacesDir: rootDir,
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

test('createLayerSeparationRoutes persists succeeded layers and isolates per-layer download failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layer-sep-route-ok-'));
  try {
    const wsMediaDir = join(dir, 'ws-1', 'media');
    const sourcePath = join(dir, 'source.png');
    writeFileSync(sourcePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    let capturedReq = null;
    const routes = createLayerSeparationRoutes({
      store: makeStore(dir),
      mediaDir: dir,
      getSeam: (name) => (name === 'imageGenerate' ? {
        execute: async (req) => {
          capturedReq = req;
          writeFileSync(req.dest, Buffer.from('layer-0-png'));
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
      fetcher: async (url) => {
        if (String(url).includes('l2-fail')) {
          return { ok: false, status: 500, headers: { get: () => 'text/plain' }, arrayBuffer: async () => Buffer.alloc(0) };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/png' },
          arrayBuffer: async () => Buffer.from('layer-1-png'),
        };
      },
    });
    assert.ok(wsMediaDir);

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
