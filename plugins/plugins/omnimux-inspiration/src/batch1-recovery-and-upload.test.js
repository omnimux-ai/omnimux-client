import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  SHARE_CANCELLED_ERROR,
  SHARE_STALE_ERROR,
  activeShareControllers,
  activeShares,
  handleCancelShare,
  sweepStaleShares,
} from './share-handlers.js';
import { buildCardMenuEntries } from './client/card-actions.js';
import { createRivalAccountsService } from './rival/rival-accounts-service.js';
import { createRivalAccountsStore } from './rival/rival-accounts-store.js';
import { resolveRivalPaths } from './rival/rival-paths.js';
import { resolveInspirationPaths } from './paths.js';
import { handleGetItem, handleList } from './http-handlers.js';
import { createLocalInspirationDispatcher } from './http-routes.js';
import { Readable, Writable } from 'node:stream';
import { apply } from './index.js';
import { EXTENSION_BRIDGE_POST_PATHS, LOCAL_PREFIX } from './http-routes.js';

const here = dirname(fileURLToPath(import.meta.url));

function makeMemoryStore(initialRows = []) {
  const rows = new Map(initialRows.map((row) => [String(row.id), { ...row }]));
  return {
    rows,
    readAll: () => Array.from(rows.values()).map((r) => ({ ...r })),
    get: (id) => {
      const hit = rows.get(String(id));
      return hit ? { ...hit } : null;
    },
    update: (id, patch) => {
      const key = String(id);
      const prev = rows.get(key);
      if (!prev) throw new Error('missing');
      const next = { ...prev, ...patch };
      rows.set(key, next);
      return { ...next };
    },
    list: () => ({ items: Array.from(rows.values()), total: rows.size }),
    platforms: () => [],
  };
}

test('sweepStaleShares recovers orphaned running share rows on handleList and handleGetItem', async () => {
  activeShares.clear();
  const store = makeMemoryStore([
    { id: 'insp_orphan', title: 'Orphan', share_status: 'running', share_stage: 'uploading' },
    { id: 'insp_live', title: 'Live', share_status: 'running', share_stage: 'uploading' },
  ]);
  activeShares.add('insp_live');
  try {
    const swept = sweepStaleShares(store);
    assert.equal(swept?.size, 1);
    assert.equal(store.get('insp_orphan').share_status, 'failed');
    assert.equal(store.get('insp_orphan').share_error, SHARE_STALE_ERROR);
    assert.equal(store.get('insp_live').share_status, 'running');

    // Re-dirty and verify handleGetItem and handleList both invoke sweep
    store.update('insp_orphan', { share_status: 'running' });
    const getRes = handleGetItem({ id: 'insp_orphan', store });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.data.share_status, 'failed');

    store.update('insp_orphan', { share_status: 'running' });
    await handleList({ url: new URL('http://127.0.0.1/omnimux/inspiration/local'), store });
    assert.equal(store.get('insp_orphan').share_status, 'failed');
  } finally {
    activeShares.clear();
  }
});

test('handleCancelShare aborts running share controller and resets row to failed', async () => {
  activeShares.clear();
  activeShareControllers.clear();
  const store = makeMemoryStore([
    { id: 'insp_cancel', title: 'Cancel Me', share_status: 'running', share_stage: 'uploading' },
  ]);
  const controller = new AbortController();
  activeShares.add('insp_cancel');
  activeShareControllers.set('insp_cancel', controller);
  try {
    const res = await handleCancelShare({ id: 'insp_cancel', store });
    assert.equal(res.status, 200);
    assert.equal(controller.signal.aborted, true);
    assert.equal(activeShares.has('insp_cancel'), false);
    assert.equal(res.body.data.share_status, 'failed');
    assert.equal(res.body.data.share_error, SHARE_CANCELLED_ERROR);
  } finally {
    activeShares.clear();
    activeShareControllers.clear();
  }
});

test('explore-attachments upload endpoint is excluded from extension bridge allowlist', () => {
  assert.equal(EXTENSION_BRIDGE_POST_PATHS.has(`${LOCAL_PREFIX}/explore-attachments`), false);
});

test('buildCardMenuEntries adds retry-import only for failed local rows with sourceUrl', () => {
  let retried = 0;
  const failedMenu = buildCardMenuEntries({
    local: true,
    failed: true,
    sourceUrl: 'https://example.com/post/1',
    onRetryImport: () => { retried += 1; },
  });
  assert.ok(failedMenu.entries.some((e) => e.id === 'retry-import'));
  assert.equal(failedMenu.run('retry-import'), true);
  assert.equal(retried, 1);

  const readyMenu = buildCardMenuEntries({
    local: true,
    failed: false,
    sourceUrl: 'https://example.com/post/1',
    onRetryImport: () => { retried += 1; },
  });
  assert.equal(readyMenu.entries.some((e) => e.id === 'retry-import'), false);
});

test('rival-accounts-service localizes avatar and covers according to media_download config and reuses cached files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-rival-loc-'));
  try {
    const paths = { mediaDir: join(dir, 'media') };
    mkdirSync(join(paths.mediaDir, 'rival-accounts', 'acc_1'), { recursive: true });
    writeFileSync(join(paths.mediaDir, 'rival-accounts', 'acc_1', 'cover_cached.jpg'), Buffer.from('jpg'));

    const downloadedCalls = [];
    let cfg = { media_download: { cover: true, avatar: true } };
    const account = {
      id: 'acc_1',
      platform: 'tiktok',
      handle: 'creator',
      external_id_kind: 'handle-verified',
      avatar_url: 'https://cdn.example.com/avatar-old.jpg',
    };
    const store = {
      getConfig: () => cfg,
      listPosts: () => [{
        external_id: 'p_cached',
        cover_url: '/omnimux/inspiration/local/media/rival-accounts/acc_1/cover_cached.jpg',
      }],
      writePosts: (_accId, rows) => ({ items: rows }),
    };
    const remote = {
      supportsPlatform: () => true,
      createCycle: () => ({
        calls: () => 2,
        fetchUser: async () => ({
          status: 'ok',
          profile: { nickname: 'Creator', avatar_url: 'https://cdn.example.com/avatar.jpg' },
        }),
        fetchPosts: async () => ({
          status: 'ok',
          rows: [
            { external_id: 'p_cached', cover_url: 'https://cdn.example.com/c1.jpg' },
            { external_id: 'p_new', cover_url: 'https://cdn.example.com/c2.jpg' },
          ],
        }),
      }),
    };
    const service = createRivalAccountsService({
      store,
      remote,
      paths,
      downloadMediaImpl: async (url, targetDir, opts) => {
        downloadedCalls.push({ url, prefix: opts?.prefix });
        const out = join(targetDir, `${opts?.prefix || ''}ok.jpg`);
        mkdirSync(targetDir, { recursive: true });
        writeFileSync(out, Buffer.from('ok'));
        return out;
      },
    });
    const res1 = await service.runCycle({ account });
    assert.equal(res1.ok, true);
    assert.equal(res1.accountPatch.avatar_url, '/omnimux/inspiration/local/media/rival-accounts/acc_1/avatar_ok.jpg');
    assert.equal(downloadedCalls.some((c) => c.url.endsWith('/c1.jpg')), false, 'cached local cover must not re-download');
    assert.equal(downloadedCalls.some((c) => c.url.endsWith('/c2.jpg')), true, 'new cover must localize');
    assert.equal(existsSync(join(paths.mediaDir, 'rival-accounts', 'acc_1', 'cover_ok.jpg')), true);

    // Disable media_download flags and confirm remote URLs are preserved untouched
    downloadedCalls.length = 0;
    cfg = { media_download: { cover: false, avatar: false } };
    const res2 = await service.runCycle({ account });
    assert.equal(res2.accountPatch.avatar_url, 'https://cdn.example.com/avatar.jpg');
    assert.equal(downloadedCalls.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rival-accounts-service uses single-layer rival-accounts media dir, aligns WebP/JPEG ext, rejects HEIC, reuses readPosts cache, and heals stale .mp4 entries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'omx-rival-realpaths-'));
  const WEBP_BYTES = Buffer.concat([
    Buffer.from('RIFF', 'latin1'),
    Buffer.from([0x10, 0x00, 0x00, 0x00]),
    Buffer.from('WEBP', 'latin1'),
    Buffer.from('VP8 ', 'latin1'),
    Buffer.from([0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
  ]);
  const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const HEIC_BYTES = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypheic', 'latin1'),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.from('mif1heic', 'latin1'),
  ]);
  try {
    const inspPaths = resolveInspirationPaths({ homeDir: root });
    const rivalPaths = resolveRivalPaths({ paths: inspPaths });
    const store = createRivalAccountsStore({ paths: rivalPaths });
    const acc = store.addAccount({
      platform: 'xiaohongshu',
      external_id: 'demo_uid_12345',
      handle: 'demo_uid_12345',
      profile_url: 'https://www.xiaohongshu.com/user/profile/demo_uid_12345',
    });

    const accMediaDir = join(inspPaths.mediaDir, 'rival-accounts', acc.id);
    mkdirSync(accMediaDir, { recursive: true });
    writeFileSync(join(accMediaDir, 'cover_valid.webp'), WEBP_BYTES);
    writeFileSync(join(accMediaDir, 'cover_stale.mp4'), WEBP_BYTES);

    store.writePosts(acc.id, [
      {
        id: 'post_cached',
        url: 'https://www.xiaohongshu.com/explore/post_cached',
        cover_url: `/omnimux/inspiration/local/media/rival-accounts/${acc.id}/cover_valid.webp`,
      },
      {
        id: 'post_stale',
        url: 'https://www.xiaohongshu.com/explore/post_stale',
        cover_url: `/omnimux/inspiration/local/media/rival-accounts/${acc.id}/cover_stale.mp4`,
      },
    ], { platform: 'xiaohongshu', externalId: 'demo_uid_12345' });

    const downloaded = [];
    const remote = {
      supportsPlatform: () => true,
      createCycle: () => ({
        calls: () => 0,
        fetchUser: async () => ({
          status: 'ok',
          profile: { nickname: 'Demo XHS', avatar_url: 'https://cdn.example.com/avatar-noext' },
        }),
        fetchPosts: async () => ({
          status: 'ok',
          rows: [
            { id: 'post_cached', url: 'https://www.xiaohongshu.com/explore/post_cached', cover_url: 'https://cdn.example.com/cached' },
            { id: 'post_stale', url: 'https://www.xiaohongshu.com/explore/post_stale', cover_url: 'https://cdn.example.com/stale' },
            { id: 'post_heic', url: 'https://www.xiaohongshu.com/explore/post_heic', cover_url: 'https://cdn.example.com/heic' },
          ],
        }),
      }),
    };

    const service = createRivalAccountsService({
      store,
      remote,
      paths: rivalPaths,
      downloadMediaImpl: async (url, targetDir, opts) => {
        downloaded.push({ url, targetDir, ext: opts?.ext });
        mkdirSync(targetDir, { recursive: true });
        const name = url.endsWith('/avatar-noext')
          ? `${opts?.prefix || ''}av${opts?.ext || '.mp4'}`
          : url.endsWith('/stale')
            ? `${opts?.prefix || ''}st${opts?.ext || '.mp4'}`
            : `${opts?.prefix || ''}hc${opts?.ext || '.mp4'}`;
        const out = join(targetDir, name);
        writeFileSync(out, url.endsWith('/avatar-noext') ? JPEG_BYTES : url.endsWith('/stale') ? WEBP_BYTES : HEIC_BYTES);
        return out;
      },
    });

    const outcome = await service.runCycle({ account: acc });
    assert.equal(outcome.ok, true);
    assert.equal(existsSync(join(rivalPaths.mediaDir, 'rival-accounts')), false, 'must never double-nest rival-accounts directory');
    assert.equal(downloaded.some((d) => d.url.endsWith('/cached')), false, 'valid local cache via readPosts must be reused');
    assert.equal(downloaded.some((d) => d.url.endsWith('/stale')), true, 'stale .mp4 cache must re-download and self-heal');
    assert.ok(outcome.accountPatch.avatar_url.endsWith('.jpg'), `expected aligned .jpg avatar, got ${outcome.accountPatch.avatar_url}`);

    const savedPosts = store.readPosts(acc.id);
    const staleRow = savedPosts.find((p) => p.id === 'post_stale');
    const heicRow = savedPosts.find((p) => p.id === 'post_heic');
    assert.ok(staleRow.cover_url.endsWith('.webp'), `expected aligned .webp cover, got ${staleRow.cover_url}`);
    assert.equal(heicRow.cover_url, 'https://cdn.example.com/heic', 'unrenderable HEIC cover must fall back to remote URL');
    assert.equal(existsSync(join(accMediaDir, 'cover_hc.heic')), false, 'unrenderable HEIC file must be cleaned up');

    const localDispatcher = createLocalInspirationDispatcher({
      localStore: { paths: inspPaths },
      socialFetcher: {},
    });
    const stream = async (reqUrl) => {
      let status = 0;
      let headers = {};
      const chunks = [];
      let done;
      const finished = new Promise((resolve, reject) => {
        done = { resolve, reject };
      });
      const res = new Writable({
        write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); },
      });
      res.once('finish', done.resolve);
      res.once('error', done.reject);
      res.writeHead = (s, h = {}) => { status = s; headers = h; };
      await localDispatcher.streamLocalMedia({ method: 'GET', url: reqUrl, headers: {} }, res);
      await finished;
      return { status, headers, body: Buffer.concat(chunks) };
    };
    const avRes = await stream(outcome.accountPatch.avatar_url);
    assert.equal(avRes.status, 200);
    assert.equal(avRes.headers['Content-Type'], 'image/jpeg');
    const covRes = await stream(staleRow.cover_url);
    assert.equal(covRes.status, 200);
    assert.equal(covRes.headers['Content-Type'], 'image/webp');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('preview modal, detail sidebar, rival panel, and explore modals wire recovery and cleanup contracts', () => {
  const modalSrc = readFileSync(join(here, 'client/InspirationPreviewModal.jsx'), 'utf8');
  const sidebarSrc = readFileSync(join(here, 'client/InspirationDetailSidebar.jsx'), 'utf8');
  const rivalPanelSrc = readFileSync(join(here, 'client/RivalAccountsPanel.jsx'), 'utf8');
  const rivalRowSrc = readFileSync(join(here, 'client/RivalTimelineRow.jsx'), 'utf8');
  const cardSrc = readFileSync(join(here, 'client/InspirationCard.jsx'), 'utf8');
  const coverSrc = readFileSync(join(here, 'client/InspirationCoverCard.jsx'), 'utf8');
  const recreateSrc = readFileSync(join(here, 'explore/RecreateViralAdsModal.jsx'), 'utf8');
  const bulkSrc = readFileSync(join(here, 'explore/BulkCreateAdsModal.jsx'), 'utf8');

  assert.match(modalSrc, /cancelShareLink/);
  assert.match(modalSrc, /isImportingRow\(item\)/);
  assert.match(sidebarSrc, /cancelShareLink/);
  assert.match(sidebarSrc, /isImportingRow\(item\)/);
  assert.match(rivalPanelSrc, /deconstructBusyIds/);
  assert.match(rivalRowSrc, /loading=\{deconstructBusy === true\}/);
  assert.match(cardSrc, /hasRunningAnalysis\(row\)/);
  assert.match(coverSrc, /hasRunningAnalysis\(row\)/);
  assert.match(recreateSrc, /revokeAllPreviews/);
  assert.match(bulkSrc, /revokeAllPreviews/);
});

test('POST /explore-attachments enforces auth and MIME allowlist and streams uploaded bytes back safely', async () => {
  const prevHome = process.env.DSH_HOME;
  const fakeHome = mkdtempSync(join(tmpdir(), 'omx-explore-e2e-'));
  process.env.DSH_HOME = fakeHome;
  const routes = [];
  const cleanups = [];
  let allowAuth = false;
  const ctx = {
    tools: { register() {} },
    provide() {},
    effect(factory) {
      const cleanup = factory();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
      return cleanup;
    },
    get(name) {
      if (name === 'connection') {
        return { requestRejection: () => (allowAuth ? undefined : 401) };
      }
      return undefined;
    },
    inject(_deps, cb) {
      cb({
        webServer: {
          register(def) {
            routes.push(def);
            return () => {};
          },
        },
        get: (n) => ctx.get(n),
        effect: (f) => ctx.effect(f),
      });
    },
  };
  const callRoute = async (route, req) => {
    const chunks = [];
    let status = 0;
    let headers = {};
    let resolveDone;
    const done = new Promise((r) => { resolveDone = r; });
    const res = {
      destroyed: false,
      writableEnded: false,
      headersSent: false,
      writable: true,
      writeHead(code, hdrs = {}) {
        status = code;
        headers = hdrs;
        this.headersSent = true;
      },
      write(chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return true;
      },
      on() { return this; },
      once() { return this; },
      off() { return this; },
      emit() { return false; },
      removeListener() { return this; },
      end(chunk) {
        if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        this.writableEnded = true;
        resolveDone();
      },
    };
    await route.handler(req, res);
    if (!res.writableEnded) {
      await done;
    }
    return { status, headers, body: Buffer.concat(chunks) };
  };
  const makePost = (bytes, mime, filename) => Object.assign(Readable.from([bytes]), {
    method: 'POST',
    url: `${LOCAL_PREFIX}/explore-attachments`,
    headers: {
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      'content-type': mime,
      'x-filename': encodeURIComponent(filename),
      'content-length': String(bytes.length),
    },
    once() { return this; },
    off() { return this; },
  });
  try {
    apply(ctx);
    const localRoute = routes.find((r) => r.path === LOCAL_PREFIX);
    assert.ok(localRoute, 'local inspiration route must be registered');

    // 1. Unauthorized request must fail closed
    const unauth = await callRoute(localRoute, makePost(Buffer.from('png'), 'image/png', 'a.png'));
    assert.equal(unauth.status, 401);

    // 2. Disallowed MIME (SVG) and spoofed Content-Type: image/png with SVG bytes must both return 415
    allowAuth = true;
    const svg = await callRoute(localRoute, makePost(Buffer.from('<svg/>'), 'image/svg+xml', 'evil.svg'));
    assert.equal(svg.status, 415);
    const spoof = await callRoute(localRoute, makePost(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/png', 'evil.png'));
    assert.equal(spoof.status, 415);
    const spoofOctet = await callRoute(localRoute, makePost(Buffer.from('<html><script>alert(1)</script></html>'), 'application/octet-stream', 'fake.png'));
    assert.equal(spoofOctet.status, 415);

    // 3. Valid PNG persists and streams back with nosniff
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const okUpload = await callRoute(localRoute, makePost(pngBytes, 'image/png', 'hero.png'));
    assert.equal(okUpload.status, 201);
    const uploaded = JSON.parse(okUpload.body.toString('utf8')).data;
    assert.ok(uploaded.url.startsWith(`${LOCAL_PREFIX}/media/explore-uploads/`));
    assert.equal(existsSync(uploaded.path), true);

    const streamRes = await callRoute(localRoute, {
      method: 'GET',
      url: uploaded.url,
      headers: { host: '127.0.0.1:45120' },
      once() { return this; },
      off() { return this; },
    });
    assert.equal(streamRes.status, 200);
    assert.equal(streamRes.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(streamRes.headers['Content-Type'], 'image/png');
    assert.deepEqual(streamRes.body, pngBytes);

    // 4. Symlinked explore-uploads directory pointing inside mediaDir must be rejected with 403
    const uploadDir = dirname(uploaded.path);
    const mediaDir = dirname(uploadDir);
    const altDir = join(mediaDir, 'alt-target');
    rmSync(uploadDir, { recursive: true, force: true });
    mkdirSync(altDir, { recursive: true });
    symlinkSync(altDir, uploadDir);
    const symUpload = await callRoute(localRoute, makePost(pngBytes, 'image/png', 'sym.png'));
    assert.equal(symUpload.status, 403);
  } finally {
    for (const fn of cleanups) {
      try { fn(); } catch (err) { console.debug?.('[batch1-test] cleanup skipped:', err?.message || err); }
    }
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
