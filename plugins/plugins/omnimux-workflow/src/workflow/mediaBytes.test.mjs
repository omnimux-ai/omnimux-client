import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';

import { MEDIA_BYTES_SAVE_LIMITS } from '../shared/projectAssets.ts';
import { createMediaBytesRoutes } from './routes/mediaBytesRoutes.ts';
import { createProjectAssetsStore } from './workspace/ProjectAssetsStore.ts';
import { identifyPastedMedia, ingestMediaBytes } from './ingest/MediaBytesIngest.ts';
import { createProjectAssetsRoutes } from './routes/projectAssetsRoutes.ts';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const GIF_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00');
const WEBP_BYTES = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ');
const BMP_BYTES = Buffer.from('BM\x36\x00\x00\x00\x00\x00\x00\x00\x36\x00\x00\x00');
const TIFF_BYTES = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
const AVIF_BYTES = Buffer.from('\x00\x00\x00\x18ftypavif\x00\x00\x00\x00avifmif1', 'latin1');
const HEIC_BYTES = Buffer.from('\x00\x00\x00\x18ftypheic\x00\x00\x00\x00heicmif1', 'latin1');
const MP4_BYTES = Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41', 'latin1');
const MOV_BYTES = Buffer.from('\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00qt  ', 'latin1');
const WEBM_BYTES = Buffer.from('\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\x82\x84webm', 'latin1');
const MKV_BYTES = Buffer.from('\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\x82\x88matroska', 'latin1');
const AVI_BYTES = Buffer.from('RIFF\x20\x00\x00\x00AVI LIST', 'latin1');
const WAV_BYTES = (() => {
  const b = Buffer.alloc(44);
  b.write('RIFF');
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  return b;
})();
const FLAC_BYTES = Buffer.from('fLaC\x00\x00\x00\x22');
const MP3_BYTES = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00');
const AAC_BYTES = Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x01, 0x3f, 0xfc]);
const M4A_BYTES = Buffer.from('\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A ', 'latin1');
const OGG_OPUS_BYTES = Buffer.from('OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00OpusHead');
const SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const HTML_BYTES = Buffer.from('<!doctype html><html><script>alert(1)</script></html>');

const ENDPOINT = '/omnimux-workflow/api/workspaces/ws_media/assets/media-bytes';

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wf-media-bytes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const other = join(root, 'other');
  const workspacesDir = join(root, 'workspaces');
  mkdirSync(project);
  mkdirSync(other);
  mkdirSync(join(workspacesDir, 'ws_media'), { recursive: true });
  writeFileSync(join(workspacesDir, 'ws_media', 'canvas.json'), '{}');
  let bound = project;
  const store = createProjectAssetsStore({
    workspacesDir,
    resolveProjectRoot: () => ({ path: bound }),
  });
  return {
    root,
    project,
    other,
    store,
    bind: (next) => {
      bound = next;
    },
  };
}

function makeReq(body = PNG_BYTES, url = ENDPOINT, headers = {}, method = 'POST') {
  const req = body instanceof PassThrough ? body : Readable.from(body === null ? [] : [body]);
  return Object.assign(req, {
    method,
    url,
    socket: {},
    headers: {
      host: 'localhost:44201',
      origin: 'http://localhost:44201',
      'content-type': 'application/octet-stream',
      ...headers,
    },
  });
}

function makeRes() {
  const res = new EventEmitter();
  res.destroyed = false;
  res.headersSent = false;
  res.status = 0;
  res.body = null;
  res.writeHead = (status) => {
    res.status = status;
    res.headersSent = true;
  };
  res.end = (text) => {
    res.body = text ? JSON.parse(text) : {};
  };
  return res;
}

const signal = () => new AbortController().signal;

test('identifyPastedMedia: sniffs raster images, videos, and audios while rejecting SVG/HTML/text/empty', () => {
  assert.deepEqual(identifyPastedMedia(PNG_BYTES), { type: 'image', extension: '.png', mimeType: 'image/png' });
  assert.deepEqual(identifyPastedMedia(JPEG_BYTES), { type: 'image', extension: '.jpg', mimeType: 'image/jpeg' });
  assert.deepEqual(identifyPastedMedia(GIF_BYTES), { type: 'image', extension: '.gif', mimeType: 'image/gif' });
  assert.deepEqual(identifyPastedMedia(WEBP_BYTES), { type: 'image', extension: '.webp', mimeType: 'image/webp' });
  assert.deepEqual(identifyPastedMedia(BMP_BYTES), { type: 'image', extension: '.bmp', mimeType: 'image/bmp' });
  assert.deepEqual(identifyPastedMedia(TIFF_BYTES), { type: 'image', extension: '.tiff', mimeType: 'image/tiff' });
  assert.deepEqual(identifyPastedMedia(AVIF_BYTES), { type: 'image', extension: '.avif', mimeType: 'image/avif' });
  assert.deepEqual(identifyPastedMedia(HEIC_BYTES), { type: 'image', extension: '.heic', mimeType: 'image/heic' });
  assert.deepEqual(identifyPastedMedia(MP4_BYTES), { type: 'video', extension: '.mp4', mimeType: 'video/mp4' });
  assert.deepEqual(identifyPastedMedia(MOV_BYTES), { type: 'video', extension: '.mov', mimeType: 'video/quicktime' });
  assert.deepEqual(identifyPastedMedia(WEBM_BYTES), { type: 'video', extension: '.webm', mimeType: 'video/webm' });
  assert.deepEqual(identifyPastedMedia(MKV_BYTES), { type: 'video', extension: '.mkv', mimeType: 'video/x-matroska' });
  assert.deepEqual(identifyPastedMedia(AVI_BYTES), { type: 'video', extension: '.avi', mimeType: 'video/x-msvideo' });
  assert.deepEqual(identifyPastedMedia(WAV_BYTES), { type: 'audio', extension: '.wav', mimeType: 'audio/wav' });
  assert.deepEqual(identifyPastedMedia(FLAC_BYTES), { type: 'audio', extension: '.flac', mimeType: 'audio/flac' });
  assert.deepEqual(identifyPastedMedia(MP3_BYTES), { type: 'audio', extension: '.mp3', mimeType: 'audio/mpeg' });
  assert.deepEqual(identifyPastedMedia(AAC_BYTES), { type: 'audio', extension: '.aac', mimeType: 'audio/aac' });
  assert.deepEqual(identifyPastedMedia(M4A_BYTES), { type: 'audio', extension: '.m4a', mimeType: 'audio/mp4' });
  assert.deepEqual(identifyPastedMedia(OGG_OPUS_BYTES), { type: 'audio', extension: '.ogg', mimeType: 'audio/ogg' });

  assert.equal(identifyPastedMedia(SVG_BYTES), null);
  assert.equal(identifyPastedMedia(HTML_BYTES), null);
  assert.equal(identifyPastedMedia(Buffer.from('{"hello":"world"}')), null);
  assert.equal(identifyPastedMedia(Buffer.from('plain text')), null);
  assert.equal(identifyPastedMedia(Buffer.alloc(0)), null);
});

test('mediaBytesRoutes: enforces dual auth admission (503/401/403/peer) and exact origin guards before consuming body', async (t) => {
  const { store } = makeFixture(t);

  // Missing connection seat -> 503 fail-closed
  const noAuthRoutes = createMediaBytesRoutes(store, () => undefined);
  const noAuthReq = makeReq();
  const noAuthRes = makeRes();
  assert.equal(await noAuthRoutes.handle(noAuthReq, noAuthRes), true);
  assert.equal(noAuthRes.status, 503);
  assert.equal(noAuthReq.readableDidRead, false);

  // Connection rejection -> 401/403
  const rejectRoutes = createMediaBytesRoutes(store, () => ({ requestRejection: () => 401 }));
  for (const url of [ENDPOINT, ENDPOINT.replace('omnimux-workflow', 'dsh-workflow')]) {
    const req = makeReq(PNG_BYTES, url);
    const res = makeRes();
    assert.equal(await rejectRoutes.handle(req, res), true);
    assert.equal(res.status, 401);
    assert.equal(req.readableDidRead, false);
  }

  // Aborted peer -> 401
  const peerRoutes = createMediaBytesRoutes(store, () => undefined);
  const abortedReq = makeReq();
  const abortedRes = makeRes();
  await peerRoutes.handle(abortedReq, abortedRes, { signal: { aborted: true } });
  assert.equal(abortedRes.status, 401);
  assert.equal(abortedReq.readableDidRead, false);

  // Cross-origin / same-site / missing origin / userinfo -> 403
  for (const headers of [
    { origin: 'null' },
    { referer: 'http://localhost:44202/' },
    { origin: 'http://user:pass@localhost:44201' },
    { host: 'localhost:44201/other' },
    { 'sec-fetch-site': 'same-site' },
    { 'sec-fetch-site': 'cross-site' },
    { origin: undefined, referer: undefined },
  ]) {
    const req = makeReq(PNG_BYTES, ENDPOINT, headers);
    const res = makeRes();
    await peerRoutes.handle(req, res, { signal: { aborted: false } });
    assert.equal(res.status, 403);
    assert.equal(req.readableDidRead, false);
  }

  // Active peer + valid origin -> 201
  const okReq = makeReq(PNG_BYTES, ENDPOINT, { 'x-media-name': encodeURIComponent('../evil/clip-shot.webp') });
  const okRes = makeRes();
  await peerRoutes.handle(okReq, okRes, { signal: { aborted: false } });
  assert.equal(okRes.status, 201);
  assert.equal(okRes.body.item.type, 'image');
  assert.equal(okRes.body.item.mimeType, 'image/png');
  assert.match(okRes.body.item.relative_path, /^assets\/imported\/clip-shot-[a-f0-9]{8}\.png$/);
});

test('mediaBytesRoutes: rejects method/query/header/oversize/SVG/symlink/disconnect cleanly', async (t) => {
  const { root, project, store } = makeFixture(t);
  const routes = createMediaBytesRoutes(store, () => ({ requestRejection: () => undefined }));

  // Non-POST
  const getRes = makeRes();
  await routes.handle(makeReq(PNG_BYTES, ENDPOINT, {}, 'GET'), getRes);
  assert.equal(getRes.status, 405);

  // Query string forbidden
  const queryRes = makeRes();
  await routes.handle(makeReq(PNG_BYTES, `${ENDPOINT}?foo=bar`), queryRes);
  assert.equal(queryRes.status, 400);

  // Wrong Content-Type / Content-Encoding
  const jsonTypeRes = makeRes();
  await routes.handle(makeReq(PNG_BYTES, ENDPOINT, { 'content-type': 'application/json' }), jsonTypeRes);
  assert.equal(jsonTypeRes.status, 415);

  const gzipRes = makeRes();
  await routes.handle(makeReq(PNG_BYTES, ENDPOINT, { 'content-encoding': 'gzip' }), gzipRes);
  assert.equal(gzipRes.status, 415);

  // Claimed oversized Content-Length
  const overLenRes = makeRes();
  await routes.handle(makeReq(PNG_BYTES, ENDPOINT, { 'content-length': String(MEDIA_BYTES_SAVE_LIMITS.bytes + 1) }), overLenRes);
  assert.equal(overLenRes.status, 413);

  // SVG disguised as PNG filename -> 415
  const svgRes = makeRes();
  await routes.handle(makeReq(SVG_BYTES, ENDPOINT, { 'x-media-name': 'fake.png' }), svgRes);
  assert.equal(svgRes.status, 415);
  assert.equal(store.get('ws_media').items.length, 0);

  // Streamed byte cap enforcement
  await assert.rejects(
    ingestMediaBytes({
      projectRoot: project,
      source: Readable.from([Buffer.alloc(1024, 1)]),
      signal: signal(),
      maxBytes: 512,
      register: () => {},
    }),
    { code: 'media-save-budget', status: 413 },
  );
  assert.deepEqual(readdirSync(join(project, 'assets/imported')), []);

  // Client disconnect aborts stream and removes temp file
  const stream = new PassThrough();
  const abortRes = makeRes();
  const pending = routes.handle(makeReq(stream), abortRes);
  stream.write(PNG_BYTES);
  abortRes.destroyed = true;
  abortRes.emit('close');
  await pending;
  assert.deepEqual(readdirSync(join(project, 'assets/imported')), []);

  // Symlink escape refusal in .omnimux
  const outside = join(root, 'outside');
  mkdirSync(outside);
  mkdirSync(join(project, '.omnimux'), { recursive: true });
  rmSync(join(project, '.omnimux'), { recursive: true, force: true });
  symlinkSync(outside, join(project, '.omnimux'));
  await assert.rejects(
    ingestMediaBytes({
      projectRoot: project,
      source: Readable.from([PNG_BYTES]),
      signal: signal(),
      register: () => {},
    }),
    { code: 'path-denied' },
  );
  assert.deepEqual(readdirSync(outside), []);
});

test('mediaBytesRoutes: concurrent uploads persist all items safely, reject >maxConcurrent, and stream via workspace file route', async (t) => {
  const { project, store } = makeFixture(t);
  const routes = createMediaBytesRoutes(store, () => ({ requestRejection: () => undefined }));

  // Concurrent PNG + MP4 + WAV uploads all succeed and remain in assets.json
  const resPng = makeRes();
  const resMp4 = makeRes();
  const resWav = makeRes();
  await Promise.all([
    routes.handle(makeReq(PNG_BYTES, ENDPOINT, { 'x-media-name': 'screenshot.png' }), resPng),
    routes.handle(makeReq(MP4_BYTES, ENDPOINT, { 'x-media-name': 'clip.mp4' }), resMp4),
    routes.handle(makeReq(WAV_BYTES, ENDPOINT, { 'x-media-name': 'voice.wav' }), resWav),
  ]);
  assert.equal(resPng.status, 201);
  assert.equal(resMp4.status, 201);
  assert.equal(resWav.status, 201);
  assert.equal(resPng.body.item.type, 'image');
  assert.equal(resMp4.body.item.type, 'video');
  assert.equal(resWav.body.item.type, 'audio');

  const doc = store.get('ws_media');
  assert.equal(doc.items.length, 3);
  assert.equal(doc.rev, 3);
  for (const item of doc.items) {
    assert.equal(existsSync(join(project, item.relative_path)), true);
  }

  // Verify persisted image can be resolved via projectAssetsRoutes with sha256 rev
  const assetsRoutes = createProjectAssetsRoutes(store);
  const fileRes = await assetsRoutes.tryHandle('GET', '/omnimux-workflow/api/workspaces/ws_media/file', {
    method: 'GET',
    url: `/omnimux-workflow/api/workspaces/ws_media/file?rel=${encodeURIComponent(resPng.body.item.relative_path)}&rev=${encodeURIComponent(`sha256:${resPng.body.item.sha256}`)}`,
    signal: signal(),
  });
  assert.equal(fileRes.status, 200);
  assert.deepEqual(readFileSync(fileRes.file), PNG_BYTES);

  // Exceeding maxConcurrent (4) triggers 409 media-save-busy
  const activeStreams = Array.from({ length: MEDIA_BYTES_SAVE_LIMITS.maxConcurrent }, () => new PassThrough());
  const activeResponses = activeStreams.map(() => makeRes());
  const inflight = activeStreams.map((s, idx) => routes.handle(makeReq(s), activeResponses[idx]));
  const busyRes = makeRes();
  await routes.handle(makeReq(PNG_BYTES), busyRes);
  assert.equal(busyRes.status, 409);
  assert.equal(busyRes.body.error, 'media-save-busy');
  for (const s of activeStreams) s.end(PNG_BYTES);
  await Promise.all(inflight);
  for (const r of activeResponses) assert.equal(r.status, 201);
});

test('ingestMediaBytes: rejects mid-stream workspace rebind and temp inode substitution', async (t) => {
  const { project, other, store, bind } = makeFixture(t);
  const stream = new PassThrough();
  const pending = store.ingestMediaBytes('ws_media', stream, signal());
  stream.write(PNG_BYTES);
  bind(other);
  stream.end();
  await assert.rejects(pending, { code: 'path-denied' });
  assert.equal(store.get('ws_media').items.length, 0);
  assert.deepEqual(readdirSync(join(project, 'assets/imported')), []);

  const f2 = makeFixture(t);
  const s2 = new PassThrough();
  const p2 = f2.store.ingestMediaBytes('ws_media', s2, signal());
  // Wait for temp file creation inside importedDir
  const importedDir = join(f2.project, 'assets/imported');
  let tmpName = '';
  for (let i = 0; i < 40; i += 1) {
    if (existsSync(importedDir)) {
      const files = readdirSync(importedDir);
      if (files.length > 0) {
        tmpName = files[0];
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(tmpName.startsWith('.media-'));
  renameSync(join(importedDir, tmpName), join(importedDir, 'held-original'));
  writeFileSync(join(importedDir, tmpName), 'intruder');
  s2.end(PNG_BYTES);
  await assert.rejects(p2, { code: 'media-file-changed' });
  assert.equal(readFileSync(join(importedDir, tmpName), 'utf8'), 'intruder');
});

test('canvasRoutes wires handleMediaBytesRequest before readJsonBody', () => {
  const src = readFileSync(new URL('./routes/canvasRoutes.ts', import.meta.url), 'utf8');
  assert.ok(src.indexOf('await dispatcher.handleMediaBytesRequest(req, res, peer)') > 0);
  assert.ok(src.indexOf('await dispatcher.handleMediaBytesRequest(req, res, peer)') < src.indexOf('body = await readJsonBody(req)'));
});

test('MEDIA_BYTES_SAVE_LIMITS is 500 MB / 300s and declaredLength drives disk space precheck', async (t) => {
  assert.equal(MEDIA_BYTES_SAVE_LIMITS.bytes, 500 * 1024 * 1024);
  assert.equal(MEDIA_BYTES_SAVE_LIMITS.timeoutMs, 300_000);
  const { project } = makeFixture(t);
  await assert.rejects(
    ingestMediaBytes({
      projectRoot: project,
      source: Readable.from([PNG_BYTES]),
      signal: signal(),
      declaredLength: 200 * 1024 * 1024,
      statfs: () => ({ bavail: 100, bsize: 1024 }),
      register: () => {},
    }),
    { code: 'disk-space-insufficient' },
  );
});
