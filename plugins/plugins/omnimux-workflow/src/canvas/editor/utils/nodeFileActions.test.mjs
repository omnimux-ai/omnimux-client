/**
 * Unit tests for unified canvas node save and reveal helpers.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildMaterialNodeSaveSpec,
  mapRevealErrorCodeToKey,
  resolveNodeLocalFileTarget,
  revealCanvasNodeFileLocation,
  sanitizeDownloadFilename,
  saveBlobToLocal,
  saveTableToLocal,
  saveUrlToLocal,
  serializeTableToCsv,
} from './nodeFileActions.ts';

test('sanitizeDownloadFilename: cleans illegal chars, preserves source ext, falls back by MIME/type', () => {
  assert.equal(sanitizeDownloadFilename('clip:01/final', 'video', 'mp4', 'video/mp4'), 'clip_01_final.mp4');
  assert.equal(sanitizeDownloadFilename('raw.webm', 'video', 'mp4', 'video/mp4'), 'raw.webm');
  assert.equal(sanitizeDownloadFilename('..', '成片', 'mp4', 'video/quicktime'), '成片.mov');
  assert.equal(sanitizeDownloadFilename('', 'subtitle', 'srt', null), 'subtitle.srt');
  assert.equal(sanitizeDownloadFilename('doc', 'doc', 'json', 'application/json; charset=utf-8'), 'doc.json');
  assert.equal(sanitizeDownloadFilename('v1.2', 'video', 'mp4', 'video/mp4'), 'v1.2.mp4');
  assert.equal(sanitizeDownloadFilename('镜头1.5', 'image', 'png', 'image/png'), '镜头1.5.png');
  assert.equal(sanitizeDownloadFilename('CON.mp4', 'video', 'mp4', 'video/mp4'), '_CON.mp4');
  assert.equal(sanitizeDownloadFilename(`${'a'.repeat(200)}.mp4`, 'video', 'mp4', 'video/mp4'), `${'a'.repeat(160)}.mp4`);
});

test('serializeTableToCsv: writes UTF-8 BOM and escapes commas, quotes, newlines, arrays, objects', () => {
  const csv = serializeTableToCsv(
    [
      { id: 'c1', title: '镜头' },
      { id: 'c2', title: '台词, 备注' },
      { id: 'c3', title: '标签' },
    ],
    [
      {
        cells: {
          c1: '第一镜 "开场"',
          c2: 'line1\nline2',
          c3: ['特写', { name: '角色A' }],
        },
      },
    ],
  );
  assert.ok(csv.startsWith('\uFEFF'));
  assert.equal(csv, '\uFEFF镜头,"台词, 备注",标签\r\n"第一镜 ""开场""","line1\nline2",特写; 角色A');
});

test('saveBlobToLocal: desktop saveAs creates & revokes blob URL; browser falls back to anchor download', async () => {
  const revoked = [];
  const savedRequests = [];
  const blob = new Blob(['hello'], { type: 'text/plain' });

  const desktopRes = await saveBlobToLocal(blob, 'hello.txt', 'text/plain', {
    desktopSave: async (req) => {
      savedRequests.push(req);
      return { status: 'saved', path: '/tmp/hello.txt' };
    },
    createObjectURL: () => 'blob:desktop-1',
    revokeObjectURL: (url) => revoked.push(url),
  });
  assert.deepEqual(desktopRes, { status: 'saved', path: '/tmp/hello.txt' });
  assert.deepEqual(savedRequests, [{ url: 'blob:desktop-1', name: 'hello.txt', mediaType: 'text/plain', mode: 'saveAs' }]);
  assert.deepEqual(revoked, ['blob:desktop-1']);

  const anchorCalls = [];
  const webRes = await saveBlobToLocal(blob, 'hello.txt', 'text/plain', {
    desktopSave: null,
    createObjectURL: () => 'blob:web-1',
    revokeObjectURL: () => {},
    triggerAnchorDownload: (href, name, ext) => anchorCalls.push({ href, name, ext }),
  });
  assert.deepEqual(webRes, { status: 'requested' });
  assert.deepEqual(anchorCalls, [{ href: 'blob:web-1', name: 'hello.txt', ext: false }]);
});

test('saveUrlToLocal: desktop sends external HTTPS directly, converts same-origin to Blob URL, and honors cancel', async () => {
  const desktopCalls = [];
  let fetchCalled = 0;

  const externalRes = await saveUrlToLocal(
    { url: 'https://cdn.example.com/out.mp4', filename: 'out.mp4', mediaType: 'video/mp4' },
    {
      origin: 'dsh-app://app',
      desktopSave: async (req) => {
        desktopCalls.push(req);
        return { status: 'saved', path: '/downloads/out.mp4' };
      },
      fetchImpl: async () => { fetchCalled += 1; throw new Error('must not fetch'); },
    },
  );
  assert.equal(externalRes.status, 'saved');
  assert.equal(fetchCalled, 0);
  assert.equal(desktopCalls[0].url, 'https://cdn.example.com/out.mp4');
  assert.equal(desktopCalls[0].mode, 'saveAs');

  const revoked = [];
  const sameOriginRes = await saveUrlToLocal(
    { url: '/omnimux-workflow/media/a.mp4', filename: 'clip', fallbackExt: 'mp4' },
    {
      origin: 'dsh-app://app',
      desktopSave: async (req) => {
        desktopCalls.push(req);
        return { status: 'cancelled' };
      },
      fetchImpl: async (url, init) => {
        assert.equal(url, 'dsh-app://app/omnimux-workflow/media/a.mp4');
        assert.equal(init?.credentials, 'same-origin');
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'video/webm' } });
      },
      createObjectURL: () => 'blob:same-origin',
      revokeObjectURL: (u) => revoked.push(u),
    },
  );
  assert.deepEqual(sameOriginRes, { status: 'cancelled' });
  assert.equal(desktopCalls[1].url, 'blob:same-origin');
  assert.equal(desktopCalls[1].name, 'clip.webm');
  assert.deepEqual(revoked, ['blob:same-origin']);
});

test('saveUrlToLocal: browser CORS failure on external URL falls back to anchor; non-OK throws', async () => {
  const anchorCalls = [];
  const fallback = await saveUrlToLocal(
    { url: 'https://cdn.example.com/pic.png', filename: 'pic.png' },
    {
      origin: 'http://127.0.0.1:43210',
      desktopSave: null,
      fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
      triggerAnchorDownload: (href, name, ext) => anchorCalls.push({ href, name, ext }),
    },
  );
  assert.deepEqual(fallback, { status: 'requested' });
  assert.deepEqual(anchorCalls, [{ href: 'https://cdn.example.com/pic.png', name: 'pic.png', ext: true }]);

  await assert.rejects(
    saveUrlToLocal(
      { url: '/omnimux-workflow/media/missing.mp4', filename: 'missing.mp4' },
      {
        origin: 'http://127.0.0.1:43210',
        desktopSave: null,
        fetchImpl: async () => new Response('', { status: 404 }),
      },
    ),
    /HTTP 404/,
  );

  await assert.rejects(
    saveUrlToLocal({ url: 'javascript:alert(1)', filename: 'x.txt' }, { desktopSave: null }),
    /nodeFile\.saveFailed/,
  );
});

test('saveTableToLocal & buildMaterialNodeSaveSpec cover text, srt, document, media, and empty nodes', async () => {
  let savedBlobReq;
  await saveTableToLocal(
    { columns: [{ id: 'a', title: '列A' }], rows: [{ cells: { a: '值' } }], rawName: '分镜表' },
    {
      desktopSave: async (req) => { savedBlobReq = req; return { status: 'saved', path: '/x/分镜表.csv' }; },
      createObjectURL: () => 'blob:csv',
      revokeObjectURL: () => {},
    },
  );
  assert.equal(savedBlobReq.name, '分镜表.csv');
  assert.equal(savedBlobReq.mediaType, 'text/csv');

  const srt = buildMaterialNodeSaveSpec({ materialType: 'text', contentFormat: 'srt', label: '字幕', textContent: '1\n00:00:00,000 --> 00:00:01,000\nhi' });
  assert.equal(srt?.kind, 'text');
  assert.equal(srt?.filename, '字幕.srt');

  const doc = buildMaterialNodeSaveSpec({ materialType: 'document', label: '脚本', documentText: '{"ok":true}' });
  assert.equal(doc?.kind, 'text');
  assert.equal(doc?.filename, '脚本.json');

  assert.equal(buildMaterialNodeSaveSpec({ materialType: 'text', label: '空', textContent: '   ' }), null);
  assert.equal(buildMaterialNodeSaveSpec({ materialType: 'video', label: '空' }), null);
});

test('resolveNodeLocalFileTarget & revealCanvasNodeFileLocation cover supported, enabled, disabled, and errors', async () => {
  assert.deepEqual(resolveNodeLocalFileTarget({ id: 'g1', type: 'group', data: {} }, 'ws_1'), { supported: false, target: null });
  assert.deepEqual(resolveNodeLocalFileTarget({ id: 'd1', type: 'director', data: {} }, 'ws_1'), { supported: false, target: null });
  assert.deepEqual(resolveNodeLocalFileTarget({ id: 'c1', type: 'comfy-page', data: {} }, 'ws_1'), { supported: false, target: null });

  assert.deepEqual(
    resolveNodeLocalFileTarget({ id: 'n1', type: 'material', data: { materialType: 'video', relativePath: 'assets/a.mp4' } }, 'ws_1'),
    { supported: true, target: { nodeId: 'n1', relativePath: 'assets/a.mp4' } },
  );
  assert.deepEqual(
    resolveNodeLocalFileTarget({ id: 'n2', type: 'material', data: { materialType: 'video', mediaUrl: '/omnimux-workflow/media/v.mp4' } }, 'ws_1'),
    { supported: true, target: { nodeId: 'n2', mediaPath: '/omnimux-workflow/media/v.mp4' } },
  );
  assert.deepEqual(
    resolveNodeLocalFileTarget({ id: 'n3', type: 'material', data: { materialType: 'image', mediaUrl: 'https://cdn.example.com/a.png' } }, 'ws_1'),
    { supported: true, target: null },
  );
  assert.deepEqual(
    resolveNodeLocalFileTarget({ id: 'n4', type: 'material', data: { materialType: 'video', status: 'offline', realPath: '/tmp/a.mp4' } }, 'ws_1'),
    { supported: true, target: null },
  );
  assert.deepEqual(
    resolveNodeLocalFileTarget({ id: 't1', type: 'table', data: { tableId: 'tbl_1', rowCount: 3 } }, 'ws_1'),
    { supported: true, target: { nodeId: 't1', tableId: 'tbl_1' } },
  );
  assert.deepEqual(
    resolveNodeLocalFileTarget({ id: 't2', type: 'table', data: { rowCount: 0 } }, 'ws_1'),
    { supported: true, target: null },
  );
  assert.deepEqual(
    resolveNodeLocalFileTarget({ id: 't3', type: 'table', data: { tableId: 'tbl_3', rowCount: 2, executionStatus: 'running' } }, 'ws_1'),
    { supported: true, target: null },
  );
  assert.deepEqual(
    resolveNodeLocalFileTarget({ id: 'v1', type: 'video_composition', data: { outputVideoUrl: '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fout.mp4' } }, 'ws_1'),
    { supported: true, target: { nodeId: 'v1' } },
  );
  assert.deepEqual(
    resolveNodeLocalFileTarget({ id: 'm1', type: 'material', data: { materialType: 'image', realPath: '/tmp/pic.png' } }, 'ws_1'),
    { supported: true, target: { nodeId: 'm1' } },
  );

  assert.equal(mapRevealErrorCodeToKey('not-found'), 'nodeFile.revealNotFound');
  assert.equal(mapRevealErrorCodeToKey('reveal-unsupported'), 'nodeFile.revealUnsupported');
  assert.equal(mapRevealErrorCodeToKey('reveal-busy'), 'nodeFile.revealBusy');
  assert.equal(mapRevealErrorCodeToKey('other'), 'nodeFile.revealFailed');

  const ok = await revealCanvasNodeFileLocation(
    'ws_1',
    { nodeId: 'n1', relativePath: 'assets/a.mp4' },
    async (url, init) => {
      assert.equal(url, '/omnimux-workflow/api/workspaces/ws_1/node-file-reveal');
      assert.equal(init?.method, 'POST');
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  );
  assert.deepEqual(ok, { ok: true });

  const fail = await revealCanvasNodeFileLocation(
    'ws_1',
    { nodeId: 'n1', relativePath: 'assets/a.mp4' },
    async () => new Response(JSON.stringify({ error: 'not-found' }), { status: 404 }),
  );
  assert.deepEqual(fail, { ok: false, errorCode: 'not-found', errorKey: 'nodeFile.revealNotFound' });
});
