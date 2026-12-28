import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseImageCleanRegionRequest } from './schema.ts';
import { createImageCleanRegionService, resolveStrictLocalImagePath } from './service.ts';
import { createImageCleanRegionRoutes } from '../routes/imageCleanRegionRoutes.ts';

function makeFakeStore(rootDir, workspaceId = 'ws_img_clean') {
  return {
    workspacesDir: rootDir,
    get(id) {
      if (id !== workspaceId) {
        const err = new Error('not found');
        err.code = 'workspace-not-found';
        throw err;
      }
      return { id };
    },
    resolveProjectRoot() {
      return null;
    },
  };
}

test('parseImageCleanRegionRequest enforces 1..32 boxes, valid method, and defaults', () => {
  const parsed = parseImageCleanRegionRequest({
    imagePath: '/omnimux-workflow/media/a.png',
    regions: [{ x: 0.7, y: 0.8, w: 0.2, h: 0.12 }],
  });
  assert.equal(parsed.method, 'auto');
  assert.equal(parsed.padFraction, 0.012);
  assert.equal(parsed.regions.length, 1);

  assert.throws(() => parseImageCleanRegionRequest({ imagePath: 'a.png', regions: [] }));
  assert.throws(() => parseImageCleanRegionRequest({ imagePath: 'a.png', regions: [{ x: 0.9, y: 0, w: 0.2, h: 0.1 }] }));
  assert.throws(() => parseImageCleanRegionRequest({ imagePath: 'a.png', regions: [{ x: 0, y: 0, w: 0.1, h: 0.1 }], method: 'invalid' }));
});

test('createImageCleanRegionRoutes rejects cross-origin writes with 403', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-img-clean-route-'));
  try {
    const routes = createImageCleanRegionRoutes({ store: makeFakeStore(dir) });
    const res = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_img_clean/clean-image-region', {
      origin: 'https://evil.example',
      host: '127.0.0.1:8080',
      body: { imagePath: 'a.png', regions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] },
    });
    assert.equal(res?.status, 403);
    assert.equal(res?.body.error, 'not-local');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolveStrictLocalImagePath rejects remote URLs, traversal, and escaping symlinks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-img-clean-path-'));
  const wsDir = join(dir, 'ws_img_clean');
  const outsideFile = join(dir, 'secret.png');
  const escapeLink = join(wsDir, 'escape.png');
  const mediaDir = join(dir, 'media');
  const okImg = join(mediaDir, 'sample.png');
  try {
    await mkdir(wsDir, { recursive: true });
    await mkdir(mediaDir, { recursive: true });
    await writeFile(outsideFile, Buffer.from('secret'));
    await writeFile(okImg, Buffer.from('ok'));
    await symlink(outsideFile, escapeLink);

    const deps = { store: makeFakeStore(dir), mediaDir };
    await assert.rejects(() => resolveStrictLocalImagePath(deps, 'ws_img_clean', ' https://example.com/a.png'), (e) => e.code === 'path-denied');
    await assert.rejects(() => resolveStrictLocalImagePath(deps, 'ws_img_clean', 'file:///etc/passwd'), (e) => e.code === 'path-denied');
    await assert.rejects(() => resolveStrictLocalImagePath(deps, 'ws_img_clean', '/omnimux-workflow/media/../../secret.png'), (e) => e.code === 'path-denied');
    await assert.rejects(() => resolveStrictLocalImagePath(deps, 'ws_img_clean', `/omnimux-workflow/media/sample.png?path=${encodeURIComponent(outsideFile)}`), (e) => e.code === 'path-denied');
    await assert.rejects(() => resolveStrictLocalImagePath(deps, 'ws_img_clean', escapeLink), (e) => e.code === 'path-denied');

    const resolved = await resolveStrictLocalImagePath(deps, 'ws_img_clean', '/omnimux-workflow/media/sample.png');
    assert.ok(resolved.endsWith('sample.png'));

    const noSeam = createImageCleanRegionService({ store: makeFakeStore(dir), mediaDir });
    await assert.rejects(
      () => noSeam('ws_img_clean', {
        nodeId: 'img1',
        imagePath: okImg,
        regions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
        method: 'auto',
        padFraction: 0.012,
        title: 'x',
      }),
      (e) => e.status === 503 && e.code === 'service-unavailable',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('service invokes video_clean_region with imageUrl and cleans temp dir on success and error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-img-clean-svc-'));
  const wsDir = join(dir, 'ws_img_clean');
  const imgPath = join(wsDir, 'src.jpg');
  const calls = [];
  try {
    await mkdir(wsDir, { recursive: true });
    await writeFile(imgPath, Buffer.from('fake-jpg'));

    const service = createImageCleanRegionService({
      store: makeFakeStore(dir),
      getSeam: (name) => (name !== 'videoProcess' ? undefined : {
        async execute(args) {
          calls.push(args);
          await writeFile(args.dest, Buffer.from('cleaned-jpg'));
          return {
            files: [{ path: args.dest, kind: 'image' }],
            result: { sourceKind: 'image', width: 800, height: 600, regionCount: 1, methodsUsed: ['delogo'], degraded: [] },
          };
        },
      }),
    });

    const out = await service('ws_img_clean', {
      nodeId: 'img1',
      imagePath: imgPath,
      regions: [{ x: 0.7, y: 0.8, w: 0.2, h: 0.12 }],
      method: 'delogo',
      padFraction: 0.012,
      title: '去水印',
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].capability, 'video_clean_region');
    assert.equal(calls[0].input.imageUrl.endsWith('src.jpg'), true);
    assert.equal(calls[0].input.method, 'delogo');
    assert.equal(out.mimeType, 'image/jpeg');
    assert.equal(out.cleanedRegionCount, 1);
    await assert.rejects(() => access(calls[0].dest));

    let failedDest = '';
    const failService = createImageCleanRegionService({
      store: makeFakeStore(dir),
      getSeam: () => ({
        async execute(args) {
          failedDest = args.dest;
          await writeFile(args.dest, Buffer.from('partial'));
          throw Object.assign(new Error('timeout'), { code: 'video-timeout' });
        },
      }),
    });
    await assert.rejects(
      () => failService('ws_img_clean', {
        nodeId: 'img1',
        imagePath: imgPath,
        regions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
        method: 'auto',
        padFraction: 0.012,
        title: '去水印',
      }),
      (e) => e.status === 504 && e.code === 'timeout',
    );
    await assert.rejects(() => access(failedDest));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
