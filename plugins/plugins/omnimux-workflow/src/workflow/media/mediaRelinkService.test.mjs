/**
 * Bounded workspace content-hash media self-healing relink + route security tests (Issue #711).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { test } from 'node:test';
import { sanitizeNodes } from '../../canvas/bridge/persistSanitize.ts';
import { createProjectStore } from '../../projects/ProjectStore.ts';
import { projectFileMediaUrl } from '../../shared/localMedia.ts';
import { createProjectAssetsStore } from '../workspace/ProjectAssetsStore.ts';
import { createWorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { createMediaRelinkService } from './mediaRelinkService.ts';

const host = await import('../../../dist/index.js');

const PNG_A = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x11,
]);
const PNG_B = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x22, 0x33,
]);
const PNG_C = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x44, 0x55, 0x66,
]);
const SHA_A = createHash('sha256').update(PNG_A).digest('hex');
const SHA_B = createHash('sha256').update(PNG_B).digest('hex');
const SHA_C = createHash('sha256').update(PNG_C).digest('hex');

class FakeRes extends Writable {
  constructor() {
    super();
    this.headersSent = false;
    this.destroyed = false;
    this.status = 0;
    this.headers = {};
    this.body = '';
  }

  setHeader(name, value) {
    this.headers[name.toLowerCase()] = value;
  }

  writeHead(status, headers) {
    this.status = status;
    this.headersSent = true;
    if (headers) {
      for (const [k, v] of Object.entries(headers)) {
        this.headers[k.toLowerCase()] = v;
      }
    }
    return this;
  }

  _write(chunk, _encoding, callback) {
    this.body += chunk.toString();
    callback();
  }

  end(text) {
    if (typeof text === 'string') this.body += text;
    super.end();
    return this;
  }

  json() {
    return this.body ? JSON.parse(this.body) : {};
  }
}

function makeJsonReq({ method = 'POST', url, body, headers = {} }) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  const req = Readable.from(payload ? [payload] : []);
  req.method = method;
  req.url = url;
  req.socket = {};
  req.headers = {
    host: '127.0.0.1:45120',
    origin: 'http://127.0.0.1:45120',
    ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
    ...headers,
  };
  return req;
}

function setupWorkspaceFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wf-relink-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspacesDir = join(root, 'workspaces');
  const libraryRoot = join(root, 'library');
  const outsideDir = join(root, 'outside');
  mkdirSync(workspacesDir, { recursive: true });
  mkdirSync(libraryRoot, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  const projectStore = createProjectStore({ libraryRoot });
  const resolveAssetsRoot = (id) => projectStore.findByCanvasWorkspaceId(id);
  const store = createWorkspaceStore({ workspacesDir, resolveProjectRoot: resolveAssetsRoot });
  const ws = store.create('Relink Test');
  const project = projectStore.create('Relink Test', { canvasWorkspaceIds: [ws.id] });
  const assetsStore = createProjectAssetsStore({ workspacesDir, resolveProjectRoot: resolveAssetsRoot });

  return {
    root,
    workspacesDir,
    libraryRoot,
    outsideDir,
    projectRoot: project.path,
    workspaceId: ws.id,
    projectStore,
    store,
    assetsStore,
    resolveAssetsRoot,
  };
}

test('end-to-end self-healing relink: sanitize removes realPath, moving/renaming file inside project heals via sha256 and persists with apply=true', async (t) => {
  const env = setupWorkspaceFixture(t);
  const srcDir = mkdtempSync(join(tmpdir(), 'wf-relink-src-'));
  t.after(() => rmSync(srcDir, { recursive: true, force: true }));

  const sourceImg = join(srcDir, 'hero.png');
  writeFileSync(sourceImg, PNG_A);
  const ingested = await env.assetsStore.ingest(env.workspaceId, { paths: [sourceImg] });
  const item = ingested.items[0];
  assert.equal(item.sha256, SHA_A);

  const sanitized = sanitizeNodes(
    [
      {
        id: 'node-img',
        type: 'material',
        position: { x: 100, y: 120 },
        data: {
          label: 'Hero Shot',
          materialType: 'image',
          nodeKind: 'import',
          selectedTool: 'import',
          status: 'ready',
          isMissing: false,
          realPath: '/Users/me/old/hero.png',
          relativePath: item.relative_path,
          relPath: item.relative_path,
          sha256: item.sha256,
          assetId: item.id,
          originalName: 'hero.png',
          sizeBytes: PNG_A.length,
          mediaAssets: [{ type: 'image', path: '/Users/me/old/hero.png', url: 'blob:http://localhost/tmp' }],
        },
      },
    ],
    { workspaceId: env.workspaceId },
  );
  assert.equal('realPath' in sanitized[0].data, false);
  assert.equal(sanitized[0].data.relPath, item.relative_path);
  assert.equal(sanitized[0].data.sha256, SHA_A);
  env.store.save(env.workspaceId, { expectedVersion: 0, nodes: sanitized, edges: [] });

  // Move and rename file to a different folder inside projectRoot (without updating canvas.json).
  const oldAbs = join(env.projectRoot, item.relative_path);
  const movedDir = join(env.projectRoot, 'scenes', 'shot-01');
  mkdirSync(movedDir, { recursive: true });
  const movedAbs = join(movedDir, 'hero-renamed.png');
  renameSync(oldAbs, movedAbs);

  const service = createMediaRelinkService({
    store: env.store,
    assetsStore: env.assetsStore,
    resolveAssetsRoot: env.resolveAssetsRoot,
  });

  // Dry-run check finds the moved file without bumping version.
  const dry = await service.relinkWorkspaceMedia(env.workspaceId);
  assert.equal(dry.relinkedCount, 1);
  assert.equal(dry.items[0].status, 'relinked');
  assert.equal(dry.items[0].previousRelPath, item.relative_path);
  assert.equal(dry.items[0].relPath, 'scenes/shot-01/hero-renamed.png');
  assert.equal(dry.items[0].relativePath, 'scenes/shot-01/hero-renamed.png');
  assert.equal(dry.items[0].sha256, SHA_A);
  assert.equal(env.store.get(env.workspaceId).version, 1);

  // Stale expectedVersion returns 409 version_conflict when apply=true.
  await assert.rejects(
    () => service.relinkWorkspaceMedia(env.workspaceId, { apply: true, expectedVersion: 0 }),
    (err) => err?.code === 'version_conflict',
  );

  // apply=true persists repaired relPath, sha256, mediaUrl, and mediaAssets[].
  const applied = await service.relinkWorkspaceMedia(env.workspaceId, { apply: true, expectedVersion: 1 });
  assert.equal(applied.relinkedCount, 1);
  assert.equal(applied.workspace.version, 2);
  const persistedNode = env.store.get(env.workspaceId).nodes[0];
  assert.equal(persistedNode.data.relPath, 'scenes/shot-01/hero-renamed.png');
  assert.equal(persistedNode.data.relativePath, 'scenes/shot-01/hero-renamed.png');
  assert.equal(persistedNode.data.sha256, SHA_A);
  assert.equal(persistedNode.data.status, 'ready');
  assert.equal(persistedNode.data.isMissing, false);
  assert.equal(
    persistedNode.data.mediaUrl,
    projectFileMediaUrl(env.workspaceId, 'scenes/shot-01/hero-renamed.png', SHA_A),
  );
  assert.equal(persistedNode.data.mediaAssets[0].relPath, 'scenes/shot-01/hero-renamed.png');

  // Re-running after repair reports status: 'ok' cleanly.
  const stable = await service.relinkWorkspaceMedia(env.workspaceId);
  assert.equal(stable.relinkedCount, 0);
  assert.equal(stable.items[0].status, 'ok');
});

test('relink detects digest mismatch when overwritten in place, uses ledger fast-path, and breaks ties deterministically', async (t) => {
  const env = setupWorkspaceFixture(t);
  mkdirSync(join(env.projectRoot, 'assets', 'imported'), { recursive: true });
  mkdirSync(join(env.projectRoot, 'backup'), { recursive: true });

  // Case 1: Original file at old relPath overwritten with PNG_B, original PNG_A exists in two places.
  writeFileSync(join(env.projectRoot, 'assets', 'imported', 'overwritten.png'), PNG_B);
  writeFileSync(join(env.projectRoot, 'backup', 'other-name.png'), PNG_A);
  writeFileSync(join(env.projectRoot, 'assets', 'imported', 'wanted.png'), PNG_A);

  // Case 2: Another node overwritten in place without original anywhere -> mismatch.
  writeFileSync(join(env.projectRoot, 'assets', 'imported', 'tampered.png'), PNG_A);

  env.store.save(env.workspaceId, {
    expectedVersion: 0,
    nodes: [
      {
        id: 'tie-node',
        type: 'material',
        position: { x: 0, y: 0 },
        data: {
          materialType: 'image',
          relPath: 'assets/imported/overwritten.png',
          relativePath: 'assets/imported/overwritten.png',
          sha256: SHA_A,
          originalName: 'wanted.png',
        },
      },
      {
        id: 'tamper-node',
        type: 'material',
        position: { x: 10, y: 0 },
        data: {
          materialType: 'image',
          relPath: 'assets/imported/tampered.png',
          relativePath: 'assets/imported/tampered.png',
          sha256: SHA_C,
        },
      },
    ],
    edges: [],
  });

  const service = createMediaRelinkService({
    store: env.store,
    assetsStore: env.assetsStore,
    resolveAssetsRoot: env.resolveAssetsRoot,
  });

  const res = await service.relinkWorkspaceMedia(env.workspaceId);
  const byId = new Map(res.items.map((item) => [item.nodeId, item]));
  assert.equal(byId.get('tie-node').status, 'relinked');
  assert.equal(byId.get('tie-node').relPath, 'assets/imported/wanted.png');
  assert.equal(byId.get('tamper-node').status, 'mismatch');
  assert.equal(res.mismatchCount, 1);

  // Ledger fast-path test with tiny bounds (maxEntriesVisited=1) proving ledger lookup works without deep walk.
  const ledgerSrc = mkdtempSync(join(tmpdir(), 'wf-ledger-src-'));
  t.after(() => rmSync(ledgerSrc, { recursive: true, force: true }));
  const ledgerFile = join(ledgerSrc, 'indexed.png');
  writeFileSync(ledgerFile, PNG_B);
  const ledgerDoc = await env.assetsStore.ingest(env.workspaceId, { paths: [ledgerFile] });
  const indexed = ledgerDoc.items[0];
  env.store.save(env.workspaceId, {
    expectedVersion: 1,
    nodes: [
      {
        id: 'ledger-fast',
        type: 'material',
        position: { x: 20, y: 0 },
        data: {
          materialType: 'image',
          relPath: 'missing/elsewhere.png',
          relativePath: 'missing/elsewhere.png',
          sha256: SHA_B,
          assetId: indexed.id,
        },
      },
    ],
    edges: [],
  });
  const fastService = createMediaRelinkService({
    store: env.store,
    assetsStore: env.assetsStore,
    resolveAssetsRoot: env.resolveAssetsRoot,
    bounds: { maxEntriesVisited: 1 },
  });
  const fastRes = await fastService.relinkWorkspaceMedia(env.workspaceId);
  assert.equal(fastRes.items[0].status, 'relinked');
  assert.equal(fastRes.items[0].relPath, indexed.relative_path);
});

test('relink security: blocks symlink escapes, disguised markup, hidden/sensitive dirs, traversal relPaths, and enforces walk bounds', async (t) => {
  const env = setupWorkspaceFixture(t);
  const outsideFile = join(env.outsideDir, 'secret.png');
  const outsideTree = join(env.outsideDir, 'external-dir');
  mkdirSync(outsideTree, { recursive: true });
  writeFileSync(outsideFile, PNG_A);
  writeFileSync(join(outsideTree, 'escaped.png'), PNG_A);

  mkdirSync(join(env.projectRoot, 'assets', 'links'), { recursive: true });
  mkdirSync(join(env.projectRoot, '.git'), { recursive: true });
  mkdirSync(join(env.projectRoot, '.ssh'), { recursive: true });
  writeFileSync(join(env.projectRoot, '.git', 'leak.png'), PNG_A);
  writeFileSync(join(env.projectRoot, '.ssh', 'leak.png'), PNG_A);
  // Symlink file pointing outside projectRoot
  symlinkSync(outsideFile, join(env.projectRoot, 'assets', 'links', 'file-escape.png'));
  // Symlink directory pointing outside projectRoot
  symlinkSync(outsideTree, join(env.projectRoot, 'assets', 'dir-escape'));
  // Disguised SVG masquerading as PNG
  writeFileSync(
    join(env.projectRoot, 'assets', 'disguised.png'),
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8'),
  );

  const disguisedDigest = createHash('sha256')
    .update(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8'))
    .digest('hex');

  env.store.save(env.workspaceId, {
    expectedVersion: 0,
    nodes: [
      {
        id: 'symlink-target',
        type: 'material',
        position: { x: 0, y: 0 },
        data: {
          materialType: 'image',
          relPath: 'assets/links/file-escape.png',
          relativePath: 'assets/links/file-escape.png',
          sha256: SHA_A,
        },
      },
      {
        id: 'disguised-target',
        type: 'material',
        position: { x: 10, y: 0 },
        data: {
          materialType: 'image',
          relPath: 'assets/disguised.png',
          relativePath: 'assets/disguised.png',
          sha256: disguisedDigest,
        },
      },
    ],
    edges: [],
  });

  const service = createMediaRelinkService({
    store: env.store,
    assetsStore: env.assetsStore,
    resolveAssetsRoot: env.resolveAssetsRoot,
  });

  const res = await service.relinkWorkspaceMedia(env.workspaceId);
  assert.equal(res.relinkedCount, 0);
  assert.equal(res.items[0].status, 'missing');
  assert.equal(res.items[1].status, 'missing');

  // Traversal and absolute target relPath are rejected with path-denied.
  await assert.rejects(
    () => service.relinkWorkspaceMedia(env.workspaceId, {
      targets: [{ nodeId: 'x', relPath: '../outside/secret.png', sha256: SHA_A }],
    }),
    (err) => err?.code === 'path-denied',
  );
  await assert.rejects(
    () => service.relinkWorkspaceMedia(env.workspaceId, {
      targets: [{ nodeId: 'x', relPath: outsideFile, sha256: SHA_A }],
    }),
    (err) => err?.code === 'path-denied',
  );

  // Bounds truncation test
  for (let i = 0; i < 6; i++) {
    writeFileSync(join(env.projectRoot, 'assets', `decoy-${i}.png`), PNG_B);
  }
  const bounded = createMediaRelinkService({
    store: env.store,
    assetsStore: env.assetsStore,
    resolveAssetsRoot: env.resolveAssetsRoot,
    bounds: { maxHashCandidates: 2 },
  });
  const boundedRes = await bounded.relinkWorkspaceMedia(env.workspaceId, {
    targets: [{ nodeId: 'symlink-target', relPath: 'assets/gone.png', sha256: SHA_A, materialType: 'image' }],
  });
  assert.equal(boundedRes.truncated, true);
  assert.equal(boundedRes.items[0].truncated, true);
});

test('POST /omnimux-workflow/api/workspaces/:id/media/relink enforces auth, same-origin, strict field allowlist, and self-heals on valid peer', async (t) => {
  const mountRoot = mkdtempSync(join(tmpdir(), 'wf-relink-host-'));
  t.after(() => rmSync(mountRoot, { recursive: true, force: true }));
  const libraryRoot = join(mountRoot, 'library');
  mkdirSync(libraryRoot, { recursive: true });

  const registered = [];
  const seams = { connection: undefined };
  const webServer = {
    register(route) {
      registered.push(route);
      return () => {
        const idx = registered.indexOf(route);
        if (idx >= 0) registered.splice(idx, 1);
      };
    },
  };

  const dispose = host.mountWorkflowHost(
    { webServer, get: (name) => seams[name] },
    {
      paths: {
        root: mountRoot,
        workspacesDir: join(mountRoot, 'workspaces'),
        mediaDir: join(mountRoot, 'media'),
        executionsDir: join(mountRoot, 'executions'),
        templatesDir: join(mountRoot, 'templates'),
      },
      libraryRoot,
      gatewayMode: 'mock',
    },
  );
  t.after(() => dispose());

  const canonical = registered.find((r) => r.path === '/omnimux-workflow');
  assert.ok(canonical);
  assert.equal(canonical.auth, 'required');

  const peerOk = { id: 'peer-relink', signal: { aborted: false } };

  // Create workspace & move an imported asset via HTTP routes.
  const createRes = new FakeRes();
  await canonical.handler(
    makeJsonReq({ method: 'POST', url: '/omnimux-workflow/api/workspaces', body: { name: 'Route Relink Test' } }),
    createRes,
    peerOk,
  );
  assert.equal(createRes.status, 200);
  const workspaceId = createRes.json().workspace.id;

  const projectRoot = join(mountRoot, 'workspaces', workspaceId);
  // Seed moved file inside free-canvas workspace root
  mkdirSync(join(projectRoot, 'moved'), { recursive: true });
  writeFileSync(join(projectRoot, 'moved', 'rebound.png'), PNG_A);

  const saveRes = new FakeRes();
  await canonical.handler(
    makeJsonReq({
      method: 'PUT',
      url: `/omnimux-workflow/api/workspaces/${workspaceId}`,
      body: {
        expectedVersion: 0,
        nodes: [
          {
            id: 'moved-img',
            type: 'material',
            position: { x: 0, y: 0 },
            data: {
              materialType: 'image',
              nodeKind: 'import',
              selectedTool: 'import',
              relativePath: 'assets/imported/original.png',
              relPath: 'assets/imported/original.png',
              sha256: SHA_A,
              originalName: 'rebound.png',
              sizeBytes: PNG_A.length,
            },
          },
        ],
        edges: [],
      },
    }),
    saveRes,
    peerOk,
  );
  assert.equal(saveRes.status, 200);

  const relinkUrl = `/omnimux-workflow/api/workspaces/${workspaceId}/media/relink`;

  // 1. Missing peer & missing connection -> 503 auth-unavailable
  {
    const res = new FakeRes();
    await canonical.handler(makeJsonReq({ url: relinkUrl, body: {} }), res);
    assert.equal(res.status, 503);
    assert.equal(res.json().error, 'auth-unavailable');
  }

  // 2. connection rejection -> 401
  {
    seams.connection = { requestRejection: () => 401 };
    const res = new FakeRes();
    await canonical.handler(makeJsonReq({ url: relinkUrl, body: {} }), res);
    assert.equal(res.status, 401);
    seams.connection = undefined;
  }

  // 3. Aborted peer -> 401
  {
    const res = new FakeRes();
    await canonical.handler(makeJsonReq({ url: relinkUrl, body: {} }), res, { id: 'peer-abort', signal: { aborted: true } });
    assert.equal(res.status, 401);
  }

  // 4. Cross-origin and sec-fetch-site: same-site -> 403 not-local
  {
    const crossOrigin = new FakeRes();
    await canonical.handler(
      makeJsonReq({ url: relinkUrl, body: {}, headers: { origin: 'http://evil.example:45120' } }),
      crossOrigin,
      peerOk,
    );
    assert.equal(crossOrigin.status, 403);
    assert.equal(crossOrigin.json().error, 'not-local');

    const sameSite = new FakeRes();
    await canonical.handler(
      makeJsonReq({ url: relinkUrl, body: {}, headers: { 'sec-fetch-site': 'same-site' } }),
      sameSite,
      peerOk,
    );
    assert.equal(sameSite.status, 403);
    assert.equal(sameSite.json().error, 'not-local');
  }

  // 5. Rejects unknown / privileged body fields (searchRoot / realPath / path) with 400 invalid-args
  for (const badBody of [
    { searchRoot: mountRoot },
    { path: mountRoot },
    { targets: [{ nodeId: 'moved-img', realPath: '/tmp/a.png' }] },
    { targets: [{ nodeId: 'moved-img', searchRoot: mountRoot }] },
  ]) {
    const res = new FakeRes();
    await canonical.handler(makeJsonReq({ url: relinkUrl, body: badBody }), res, peerOk);
    assert.equal(res.status, 400);
    assert.equal(res.json().error, 'invalid-args');
  }

  // 6. Traversal in target relPath rejected cleanly
  {
    const res = new FakeRes();
    await canonical.handler(
      makeJsonReq({ url: relinkUrl, body: { targets: [{ nodeId: 'moved-img', relPath: '../etc/passwd', sha256: SHA_A }] } }),
      res,
      peerOk,
    );
    assert.equal(res.status, 400);
    assert.equal(res.json().error, 'path-denied');
  }

  // 7. Valid peer self-heals via canonical & /dsh-workflow prefix and persists when apply=true
  {
    const res = new FakeRes();
    await canonical.handler(
      makeJsonReq({ url: relinkUrl, body: { apply: true, expectedVersion: 1 } }),
      res,
      peerOk,
    );
    assert.equal(res.status, 200);
    const body = res.json();
    assert.equal(body.relinkedCount, 1);
    assert.equal(body.items[0].status, 'relinked');
    assert.equal(body.items[0].relPath, 'moved/rebound.png');
    assert.equal(body.items[0].sha256, SHA_A);
    assert.equal(body.workspace.version, 2);

    // Repeating apply=true as a no-op must not bump version when expectedVersion matches latest.
    const noopRes = new FakeRes();
    await canonical.handler(
      makeJsonReq({ url: relinkUrl, body: { apply: true, expectedVersion: 2 } }),
      noopRes,
      peerOk,
    );
    assert.equal(noopRes.status, 200);
    assert.equal(noopRes.json().workspace.version, 2);

    // Passing a stale expectedVersion on apply=true still returns 409 conflict even when no nodes changed.
    const conflictRes = new FakeRes();
    await canonical.handler(
      makeJsonReq({ url: relinkUrl, body: { apply: true, expectedVersion: 1 } }),
      conflictRes,
      peerOk,
    );
    assert.equal(conflictRes.status, 409);
  }
});

test('mediaRelinkService hardens Phase 1/2 path segments, binary MIME verification, BOM+comment markup heads, and BFS sibling traversal across depth limits', async (t) => {
  const env = setupWorkspaceFixture(t);

  // 1. Blocked directory/dotfile segments must be refused even in Phase 1 (direct rel) & Phase 2 (ledger).
  const gitImg = join(env.projectRoot, '.git', 'objects', 'secret.png');
  const envImg = join(env.projectRoot, 'config', '.env.prod.png');
  mkdirSync(join(env.projectRoot, '.git', 'objects'), { recursive: true });
  mkdirSync(join(env.projectRoot, 'config'), { recursive: true });
  mkdirSync(join(env.projectRoot, 'assets'), { recursive: true });
  writeFileSync(gitImg, PNG_A);
  writeFileSync(envImg, PNG_B);

  const hardenedService = createMediaRelinkService({
    store: env.store,
    assetsStore: {
      get: () => ({
        items: [{ id: 'ast-env', relative_path: 'config/.env.prod.png', sha256: SHA_B }],
      }),
    },
    resolveAssetsRoot: env.resolveAssetsRoot,
  });

  // 2. Fake binary payloads & UTF-8 BOM + comment-prefixed script / UTF-16 BOM payloads must be rejected.
  const fakePngPayload = Buffer.from('not-actually-a-png-header');
  const fakePngSha = createHash('sha256').update(fakePngPayload).digest('hex');
  writeFileSync(join(env.projectRoot, 'assets', 'fake.png'), fakePngPayload);

  const bomCommentScript = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('  <!-- leading comment --><script>alert(1)</script>', 'utf8'),
  ]);
  const bomCommentSha = createHash('sha256').update(bomCommentScript).digest('hex');
  writeFileSync(join(env.projectRoot, 'assets', 'bom-script.txt'), bomCommentScript);

  const utf16BomText = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from('<script>alert(2)</script>', 'utf16le'),
  ]);
  const utf16Sha = createHash('sha256').update(utf16BomText).digest('hex');
  writeFileSync(join(env.projectRoot, 'assets', 'utf16.md'), utf16BomText);

  const blockedRes = await hardenedService.relinkWorkspaceMedia(env.workspaceId, {
    targets: [
      { nodeId: 'p1-git', relPath: '.git/objects/secret.png', sha256: SHA_A, sizeBytes: PNG_A.length, materialType: 'image' },
      { nodeId: 'p2-env', relPath: 'assets/missing-b.png', sha256: SHA_B, sizeBytes: PNG_B.length, materialType: 'image' },
      { nodeId: 'fake-bin', relPath: 'assets/fake.png', sha256: fakePngSha, sizeBytes: fakePngPayload.length, materialType: 'image' },
      { nodeId: 'bom-txt', relPath: 'assets/bom-script.txt', sha256: bomCommentSha, sizeBytes: bomCommentScript.length, materialType: 'text' },
      { nodeId: 'u16-md', relPath: 'assets/utf16.md', sha256: utf16Sha, sizeBytes: utf16BomText.length, materialType: 'text' },
    ],
  });
  for (const item of blockedRes.items) {
    assert.equal(item.status, 'missing', `expected blocked candidate ${item.nodeId} to remain missing`);
  }

  // 3. Hitting maxDepth in an earlier subtree (`a/deep/nested`) must NOT abort scanning shallower sibling (`zzz/found.png`).
  mkdirSync(join(env.projectRoot, 'a', 'deep', 'nested'), { recursive: true });
  mkdirSync(join(env.projectRoot, 'zzz'), { recursive: true });
  const deepTarget = join(env.projectRoot, 'zzz', 'found.png');
  writeFileSync(deepTarget, PNG_C);

  const boundedService = createMediaRelinkService({
    store: env.store,
    assetsStore: env.assetsStore,
    resolveAssetsRoot: (id) => (id === env.workspaceId ? { path: env.projectRoot } : null),
    bounds: { maxDepth: 1 },
  });
  const siblingRes = await boundedService.relinkWorkspaceMedia(env.workspaceId, {
    targets: [
      { nodeId: 'sibling-hit', relPath: 'gone/old.png', sha256: SHA_C, sizeBytes: PNG_C.length, materialType: 'image' },
    ],
  });
  assert.equal(siblingRes.relinkedCount, 1);
  assert.equal(siblingRes.truncated, false);
  assert.equal(siblingRes.items[0].status, 'relinked');
  assert.equal(siblingRes.items[0].relPath, 'zzz/found.png');
});
