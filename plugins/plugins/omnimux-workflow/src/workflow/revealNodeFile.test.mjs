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
  mkdirSync(join(workspacesDir, 'ws_test', 'assets'), { recursive: true });
  mkdirSync(join(workspacesDir, 'ws_test', 'tables'), { recursive: true });
  mkdirSync(join(mediaDir, 'videos'), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(join(outsideDir, '.ssh'), { recursive: true });
  mkdirSync(join(outsideDir, '.config'), { recursive: true });

  const projectVideo = join(projectDir, 'assets', 'imported', 'clip.mp4');
  writeFileSync(projectVideo, 'mp4-data');
  const dotDotPrefixVideo = join(projectDir, 'assets', 'imported', '..clip.mp4');
  writeFileSync(dotDotPrefixVideo, 'mp4-data');
  const tableFile = join(projectDir, '.omnimux', 'tables', 'tbl_1.htable');
  writeFileSync(tableFile, '{}');
  const freeWsFile = join(workspacesDir, 'ws_test', 'assets', 'free.png');
  writeFileSync(freeWsFile, 'png-free');
  const freeWsSibling = join(workspacesDir, 'ws_test', 'assets', 'real.png');
  writeFileSync(freeWsSibling, 'png-real');
  const freeWsInternalLink = join(workspacesDir, 'ws_test', 'assets', 'inner-link.png');
  symlinkSync(freeWsSibling, freeWsInternalLink);
  const mediaVideo = join(mediaDir, 'videos', 'gen.mp4');
  writeFileSync(mediaVideo, 'gen-mp4');
  const localMedia = join(outsideDir, 'sample.png');
  writeFileSync(localMedia, 'png-data');
  const outsideSecret = join(outsideDir, 'secret.png');
  writeFileSync(outsideSecret, 'secret');
  const sshKey = join(outsideDir, '.ssh', 'id_rsa');
  writeFileSync(sshKey, 'key');
  const configToken = join(outsideDir, '.config', 'token.json');
  writeFileSync(configToken, '{}');
  const pemFile = join(outsideDir, 'cert.pem');
  writeFileSync(pemFile, 'pem');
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
      id: 'n_dotdot_name',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'video',
        status: 'ready',
        relativePath: 'assets/imported/..clip.mp4',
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
      id: 'n_table_busy',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        tableId: 'tbl_1',
        rowCount: 2,
        executionStatus: 'running',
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
    {
      id: 'n_group',
      type: 'group',
      position: { x: 0, y: 0 },
      data: { label: 'G' },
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

  // Must never be called on the reveal hot path (would be synchronous I/O).
  const assetsStore = {
    resolveProjectFile: () => { throw new Error('sync resolveProjectFile must not be called'); },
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
    workspacesDir,
    mediaDir,
    projectVideo,
    dotDotPrefixVideo,
    tableFile,
    freeWsFile,
    mediaVideo,
    localMedia,
    sshKey,
    configToken,
    pemFile,
    dotEnv,
    scriptFile,
    symlinkEscape,
    localSymlink,
    store,
    assetsStore,
    deps,
    calls,
    getNodes: () => nodes,
    setNodes: (next) => { nodes = next; },
    setBoundRoot: (next) => { boundRoot = next; },
    cleanup: () => rmSync(rawRoot, { recursive: true, force: true }),
  };
}

test('revealNodeFile: supports project file, ..-prefixed filename, table, mediaDir, and imported local media across darwin/win32/linux', async () => {
  const f = makeFixture();
  try {
    await revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_video' }, f.deps);
    assert.deepEqual(f.calls.at(-1), { command: '/usr/bin/open', args: ['-R', '--', f.projectVideo], acceptedCodes: [0] });

    await revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_dotdot_name' }, f.deps);
    assert.deepEqual(f.calls.at(-1), { command: '/usr/bin/open', args: ['-R', '--', f.dotDotPrefixVideo], acceptedCodes: [0] });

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

test('revealNodeFile: B1 refuses request-supplied localPath and never falls back for offline/busy/non-file nodes', async () => {
  const f = makeFixture();
  try {
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { localPath: f.localMedia }, f.deps),
      { code: 'not-found', status: 404 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'unknown', localPath: f.localMedia }, f.deps),
      { code: 'not-found', status: 404 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_offline', relativePath: 'assets/imported/clip.mp4' }, f.deps),
      { code: 'not-found', status: 404 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_group', relativePath: 'assets/imported/clip.mp4' }, f.deps),
      { code: 'not-found', status: 404 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_table_busy', relativePath: 'assets/imported/clip.mp4' }, f.deps),
      { code: 'not-found', status: 404 },
    );
    assert.equal(f.calls.length, 0);
  } finally {
    f.cleanup();
  }
});

test('revealNodeFile: B3 unbound free-canvas stays async, rejects internal symlinks, and returns 404 on missing files', async () => {
  const f = makeFixture();
  try {
    f.setBoundRoot(null);
    await revealNodeFile(f.store, f.assetsStore, 'ws_test', { relativePath: 'assets/free.png' }, f.deps);
    assert.deepEqual(f.calls.at(-1), { command: '/usr/bin/open', args: ['-R', '--', f.freeWsFile], acceptedCodes: [0] });

    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { relativePath: 'assets/missing.png' }, f.deps),
      { code: 'not-found', status: 404 },
    );
    await assert.rejects(
      revealNodeFile(f.store, f.assetsStore, 'ws_test', { relativePath: 'assets/inner-link.png' }, f.deps),
      { code: 'path-denied', status: 400 },
    );
  } finally {
    f.cleanup();
  }
});

test('revealNodeFile: rejects linux without GUI and unsupported platform', async () => {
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
    assert.equal(f.calls.length, 0);
  } finally {
    f.cleanup();
  }
});

test('revealNodeFile: blocks traversal, symlink escape, UNC, sensitive paths, and non-media extensions on persisted nodes', async () => {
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

    const checkPersistedLocal = async (realPath, expected) => {
      f.setNodes([
        ...f.getNodes().filter((n) => n.id !== 'n_probe'),
        { id: 'n_probe', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', status: 'ready', realPath } },
      ]);
      await assert.rejects(
        revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_probe' }, f.deps),
        expected,
      );
    };

    await checkPersistedLocal(f.localSymlink, { code: 'path-denied', status: 400 });
    await checkPersistedLocal('\\\\server\\share\\pic.png', { code: 'invalid-path', status: 400 });
    await checkPersistedLocal(f.sshKey, { code: 'path-denied', status: 403 });
    await checkPersistedLocal(f.configToken, { code: 'path-denied', status: 403 });
    await checkPersistedLocal(f.pemFile, { code: 'path-denied', status: 403 });
    await checkPersistedLocal(f.dotEnv, { code: 'path-denied', status: 403 });
    await checkPersistedLocal('/etc/hosts', { code: 'path-denied', status: 403 });
    await checkPersistedLocal(f.scriptFile, { code: 'unsupported-media', status: 415 });
    await checkPersistedLocal(join(f.root, 'missing.png'), { code: 'not-found', status: 404 });
    assert.equal(f.calls.length, 0);
  } finally {
    f.cleanup();
  }
});

test('revealNodeFile: B2 acquires single-flight lock synchronously before TOCTOU recheck (same-tick race)', async () => {
  const f = makeFixture();
  try {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const runSlow = async () => {
      f.calls.push('run');
      await gate;
    };
    const p1 = revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_video' }, { ...f.deps, run: runSlow });
    const p2 = revealNodeFile(f.store, f.assetsStore, 'ws_test', { nodeId: 'n_video' }, { ...f.deps, run: runSlow });
    // Let the first call settle into runSlow before releasing gate.
    setTimeout(() => release(), 20);
    const results = await Promise.allSettled([p1, p2]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'reveal-busy');
    assert.equal(rejected[0].reason.status, 409);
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

test('nodeFileRevealRoutes: rejects cross-origin, same-site, missing/malformed origin, wrong method, and accepts exact same-origin POST', async () => {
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

    const sameSite = await route.tryHandle('POST', path, {
      method: 'POST',
      url: path,
      host: '127.0.0.1:43210',
      origin: 'http://127.0.0.1:43210',
      secFetchSite: 'same-site',
      body: { nodeId: 'n_video' },
    });
    assert.equal(sameSite?.status, 403);

    const crossOrigin = await route.tryHandle('POST', path, {
      method: 'POST',
      url: path,
      host: '127.0.0.1:43210',
      origin: 'https://evil.example',
      secFetchSite: 'cross-site',
      body: { nodeId: 'n_video' },
    });
    assert.equal(crossOrigin?.status, 403);

    const badEncoding = await route.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_%25bad/node-file-reveal', {
      method: 'POST',
      url: '/omnimux-workflow/api/workspaces/ws_%25bad/node-file-reveal',
      host: '127.0.0.1:43210',
      origin: 'http://127.0.0.1:43210',
      secFetchSite: 'same-origin',
      body: { nodeId: 'n_video' },
    });
    assert.equal(badEncoding?.status, 400);
    assert.equal(badEncoding?.body?.error, 'invalid-id');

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
