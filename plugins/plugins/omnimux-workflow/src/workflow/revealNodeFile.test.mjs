/**
 * Unit & security-boundary tests for revealNodeFile and nodeFileRevealRoutes.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { revealNodeFile } from './revealNodeFile.ts';
import { createNodeFileRevealRoutes } from './routes/nodeFileRevealRoutes.ts';

function makeFixture() {
  const rawRoot = mkdtempSync(join(tmpdir(), 'wf-reveal-'));
  const root = realpathSync(rawRoot);
  const projectDir = join(root, 'project');
  const workspacesDir = join(root, 'workspaces');
  const mediaDir = join(root, 'media');
  const outsideDir = join(root, 'outside');
  mkdirSync(join(projectDir, 'assets', 'imported'), { recursive: true });
  mkdirSync(join(projectDir, '.omnimux', 'tables'), { recursive: true });
  mkdirSync(join(workspacesDir, 'ws_test', 'tables'), { recursive: true });
  mkdirSync(join(mediaDir, 'videos'), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(join(outsideDir, '.ssh'), { recursive: true });

  const projectVideo = join(projectDir, 'assets', 'imported', 'clip.mp4');
  writeFileSync(projectVideo, 'mp4-data');
  const tableFile = join(projectDir, '.omnimux', 'tables', 'tbl_1.htable');
  writeFileSync(tableFile, '{}');
  const mediaVideo = join(mediaDir, 'videos', 'gen.mp4');
  writeFileSync(mediaVideo, 'gen-mp4');
  const localMedia = join(outsideDir, 'sample.png');
  writeFileSync(localMedia, 'png-data');
  const outsideSecret = join(outsideDir, 'secret.png');
  writeFileSync(outsideSecret, 'secret');
  const sshKey = join(outsideDir, '.ssh', 'id_rsa');
  writeFileSync(sshKey, 'key');
  const dotEnv = join(outsideDir, '.env');
  writeFileSync(dotEnv, 'TOKEN=1');
  const scriptFile = join(outsideDir, 'run.sh');
  writeFileSync(scriptFile, '#!/bin/sh\n');
  const symlinkEscape = join(projectDir, 'assets', 'imported', 'escape.mp4');
  symlinkSync(outsideSecret, symlinkEscape);
  const localSymlink = join(outsideDir, 'link.png');
  symlinkSync(localMedia, localSymlink);

  let boundRoot = projectDir;
  let nodes = [
    {
      id: 'n_video',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'video',
        status: 'ready',
        relativePath: 'assets/imported/clip.mp4',
      },
    },
    {
      id: 'n_table',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        tableId: 'tbl_1',
        rowCount: 2,
      },
    },
    {
      id: 'n_media',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'video',
        status: 'ready',
        mediaUrl: '/omnimux-workflow/media/videos/gen.mp4',
      },
    },
    {
      id: 'n_local',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'image',
        status: 'ready',
        realPath: localMedia,
      },
    },
    {
      id: 'n_offline',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'video',
        status: 'offline',
        isMissing: true,
        realPath: localMedia,
      },
    },
  ];

  const store = {
    workspacesDir,
    resolveProjectRoot: (id) => (id === 'ws_test' && boundRoot ? { path: boundRoot } : null),
    get: (id) => {
      if (id !== 'ws_test') throw Object.assign(new Error('missing'), { code: 'workspace-not-found' });
      return { id, name: 'Test', version: 1, settings: {}, nodes, edges: [] };
    },
  };

  const assetsStore = {
    resolveProjectFile: (_id, rel) => join(boundRoot, rel),
  };

  const calls = [];
  const deps = {
    platform: 'darwin',
    env: {},
    mediaDir,
    run: async (command, args, acceptedCodes) => {
      calls.push({ command, args, acceptedCodes: [...acceptedCodes] });
    },
  };

  return {
    root,
    projectDir,
    mediaDir,
    projectVideo,
    tableFile,
    mediaVideo,
    localMedia,
    sshKey,
    dotEnv,
    scriptFile,
    symlinkEscape,
    localSymlink,
    store,
    assetsStore,
    deps,
    calls,
    setNodes: (next) => { nodes = next; },
    setBoundRoot: (next) => { boundRoot = next; },
    cleanup: () => rmSync(rawRoot, { recursive: true, force: true }),
  };
}

test('revealNodeFile: supports project file, table, mediaDir, and imported local media across darwin/win32/linux', async () => {
  const f = makeFixture();
  try {
    await revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_video' }, f.deps);
    assert.deepEqual(f.calls.at(-1), { command: '/usr/bin/open', args: ['-R', '--', f.projectVideo], acceptedCodes: [0] });

    await revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_table' }, { ...f.deps, platform: 'win32' });
    assert.deepEqual(f.calls.at(-1), { command: 'explorer.exe', args: ['/select,', f.tableFile], acceptedCodes: [0, 1] });

    await revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_media' }, { ...f.deps, platform: 'linux', env: { DISPLAY: ':0' } });
    assert.deepEqual(f.calls.at(-1), { command: 'xdg-open', args: [dirname(f.mediaVideo)], acceptedCodes: [0] });

    await revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_local' }, f.deps);
    assert.deepEqual(f.calls.at(-1), { command: '/usr/bin/open', args: ['-R', '--', f.localMedia], acceptedCodes: [0] });
  } finally {
    f.cleanup();
  }
});

test('revealNodeFile: rejects linux without GUI, unsupported platform, and offline nodes', async () => {
  const f = makeFixture();
  try {
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_video' }, { ...f.deps, platform: 'linux', env: {} }),
      { code: 'reveal-unsupported', status: 501 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_video' }, { ...f.deps, platform: 'freebsd' }),
      { code: 'reveal-unsupported', status: 501 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_offline' }, f.deps),
      { code: 'not-found', status: 404 },
    );
    assert.equal(f.calls.length, 0);
  } finally {
    f.cleanup();
  }
});

test('revealNodeFile: blocks traversal, symlink escape, sensitive paths, and non-media extensions', async () => {
  const f = makeFixture();
  try {
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { relativePath: '../../outside/secret.png' }, f.deps),
      { code: 'invalid-path', status: 400 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { mediaPath: '/omnimux-workflow/media/../../outside/secret.png' }, f.deps),
      { code: 'path-denied', status: 400 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { relativePath: 'assets/imported/escape.mp4' }, f.deps),
      { code: 'path-denied', status: 400 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { localPath: f.localSymlink }, f.deps),
      { code: 'path-denied', status: 400 },
    );
    for (const sensitive of [f.sshKey, f.dotEnv, '/etc/hosts']) {
      await assert.rejects(
        revealNodeFile(f.store, f.assetsStore, 'ws_test', { localPath: sensitive }, f.deps),
        { code: 'path-denied', status: 403 },
      );
    }
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { localPath: f.scriptFile }, f.deps),
      { code: 'unsupported-media', status: 415 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { localPath: join(f.root, 'missing.png') }, f.deps),
      { code: 'not-found', status: 404 },
    );
    assert.equal(f.calls.length, 0);
  } finally {
    f.cleanup();
  }
});

test('revealNodeFile: enforces single-flight concurrency lock', async () => {
  const f = makeFixture();
  try {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const first = revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_video' }, {
      ...f.deps,
      run: async () => { await gate; },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_video' }, f.deps),
      { code: 'reveal-busy', status: 409 },
    );
    release();
    await first;
    await revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_video' }, f.deps);
    assert.equal(f.calls.length, 1);
  } finally {
    f.cleanup();
  }
});

test('revealNodeFile: rejects TOCTOU target swap before spawn with 409 file-changed', async () => {
  const f = makeFixture();
  const secondProject = join(f.root, 'project-swap');
  try {
    mkdirSync(join(secondProject, 'assets', 'imported'), { recursive: true });
    writeFileSync(join(secondProject, 'assets', 'imported', 'clip.mp4'), 'swapped-mp4');
    let lookupCount = 0;
    const swappableStore = {
      ...f.store,
      resolveProjectRoot: () => {
        lookupCount += 1;
        return { path: lookupCount <= 1 ? f.projectDir : secondProject };
      },
    };
    await assert.rejects(
      revealNodeFile(swappableStore, f.assetsStore, 'ws_test', { nodeId: 'n_video' }, f.deps),
      { code: 'file-changed', status: 409 },
    );
    assert.equal(f.calls.length, 0);
  } finally {
    f.cleanup();
  }
});

test('nodeFileRevealRoutes: rejects cross-origin, missing origin, wrong method, and accepts exact same-origin POST', async () => {
  const f = makeFixture();
  try {
    const route = createNodeFileRevealRoutes(f.store, f.assetsStore, f.deps);
    const path = '/omnimux-workflow/api/workspaces/ws_test/node-file-reveal';

    const wrongMethod = await route.tryHandle('GET', path, { method: 'GET', url: path });
    assert.equal(wrongMethod?.status, 404);

    const noOrigin = await route.tryHandle('POST', path, {
      method: 'POST', url: path, host: '127.0.0.1:43210', body: { nodeId: 'n_video' },
    });
    assert.equal(noOrigin?.status, 403);
    assert.equal(noOrigin?.body?.error, 'not-local');

    const crossOrigin = await route.tryHandle('POST', path, {
      method: 'POST',
      url: path,
      host: '127.0.0.1:43210',
      origin: 'https://evil.example',
      secFetchSite: 'cross-site',
      body: { nodeId: 'n_video' },
    });
    assert.equal(crossOrigin?.status, 403);

    const ok = await route.tryHandle('POST', path, {
      method: 'POST',
      url: path,
      host: '127.0.0.1:43210',
      origin: 'http://127.0.0.1:43210',
      secFetchSite: 'same-origin',
      body: { nodeId: 'n_video' },
    });
    assert.deepEqual(ok, { status: 200, body: { ok: true } });
    assert.equal(f.calls.length, 1);
  } finally {
    f.cleanup();
  }
});
