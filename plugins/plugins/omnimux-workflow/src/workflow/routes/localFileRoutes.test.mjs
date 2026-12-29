/**
 * Native pick + local-file probe/stream. Picker is injected; no osascript.
 * Import TS sources directly (no dist build required).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalFileRoutes } from './localFileRoutes.ts';
import { parseByteRange } from '../byteRange.ts';

const local = { origin: 'http://127.0.0.1:43120' };

function getReq(path) {
  return {
    method: 'GET',
    url: `/omnimux-workflow/api/local-file?path=${encodeURIComponent(path)}`,
    origin: local.origin,
  };
}

test('parseByteRange：bytes=0-1 与 suffix / 越界', () => {
  assert.deepEqual(parseByteRange('bytes=0-1', 10), { start: 0, end: 1 });
  assert.deepEqual(parseByteRange('bytes=8-', 10), { start: 8, end: 9 });
  assert.deepEqual(parseByteRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.equal(parseByteRange('bytes=20-30', 10).invalid, true);
  assert.equal(parseByteRange(undefined, 10), null);
});

test('POST /api/pick：默认从 hub nativeFilePicker seam 取选择器并转发本域 prompt', async () => {
  const calls = [];
  const routes = createLocalFileRoutes({
    getService: (name) => name === 'nativeFilePicker'
      ? {
          pick: async (kind, options) => {
            calls.push({ kind, options });
            return { path: '/tmp/a.png', paths: ['/tmp/a.png', '/tmp/b.mp4'] };
          },
        }
      : undefined,
  });
  const picked = await routes.tryHandle('POST', '/omnimux-workflow/api/pick', {
    method: 'POST',
    url: '/omnimux-workflow/api/pick',
    origin: local.origin,
    body: { kind: 'file' },
  });
  assert.equal(picked.status, 200);
  assert.deepEqual(picked.body, { path: '/tmp/a.png', paths: ['/tmp/a.png', '/tmp/b.mp4'] });
  assert.deepEqual(calls, [{ kind: 'file', options: { prompt: '选择要导入的素材' } }]);
});

test('POST /api/pick：seam 缺失时明确 503 picker-unavailable', async () => {
  const routes = createLocalFileRoutes({ getService: () => undefined });
  const missing = await routes.tryHandle('POST', '/omnimux-workflow/api/pick', {
    method: 'POST',
    url: '/omnimux-workflow/api/pick',
    origin: local.origin,
    body: { kind: 'file' },
  });
  assert.equal(missing.status, 503);
  assert.equal(missing.body.error, 'picker-unavailable');
});

test('file-picker extensions and single selection are forwarded only for file requests', async () => {
  const calls = [];
  const routes = createLocalFileRoutes({ getService: () => ({ pick: async (...args) => {
    calls.push(args);
    return { path: null, paths: [] };
  } }) });
  const pick = body => routes.tryHandle('POST', '/omnimux-workflow/api/pick', { ...local, body });
  const valid = await pick({ kind: 'file', extensions: ['wav', 'mp3'], multiple: false });
  assert.deepEqual(valid, { status: 200, body: { path: null, paths: [] } });
  assert.deepEqual(calls, [['file', { prompt: '选择要导入的素材', extensions: ['wav', 'mp3'], multiple: false }]]);
  assert.equal((await pick({ kind: 'file', extensions: ['*.wav'] })).status, 400);
  assert.equal((await pick({ kind: 'directory', multiple: false })).status, 400);
  assert.equal(calls.length, 1);
});

test('native file options for a named slot match the MIME and filename filters', async () => {
  const calls = [];
  const routes = createLocalFileRoutes({ picker: async (...args) => {
    calls.push(args);
    return { path: null, paths: [] };
  } });
  const pick = body => routes.tryHandle('POST', '/omnimux-workflow/api/pick', { ...local, body });
  const slotFilter = { slot: 'reference_audios', materialType: 'audio', allowedMimes: ['audio/wav', 'audio/mpeg'] };
  assert.equal((await pick({ kind: 'file', multiple: true, slotFilter })).status, 200);
  assert.deepEqual(calls, [['file', { extensions: ['mp3', 'wav'], multiple: true }]]);
  assert.equal((await pick({ kind: 'file', extensions: ['wav', 'flac'], multiple: false, slotFilter })).status, 200);
  assert.deepEqual(calls[1], ['file', { extensions: ['wav'], multiple: false }]);
  assert.deepEqual(await pick({ kind: 'file', extensions: ['flac'], slotFilter }), { status: 200, body: { path: null, paths: [] } });
  assert.equal((await pick({ kind: 'directory', slotFilter })).status, 400);
  assert.equal(calls.length, 2);
});

test('named picker probe distinguishes FLAC data from a WAV filename', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-probe-mime-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'renamed.wav');
  writeFileSync(file, 'fLaC');
  const routes = createLocalFileRoutes();
  const probe = contentMime => routes.tryHandle('POST', '/omnimux-workflow/api/local-file/probe', {
    ...local, body: { paths: [file], contentMime },
  });
  const declared = (await probe(false)).body.items[0];
  assert.equal(declared.mime, 'audio/wav');
  assert.equal(declared.revision, undefined);
  const inspected = (await probe(true)).body.items[0];
  assert.equal(inspected.mime, 'audio/flac');
  assert.equal(inspected.size, 4);
  assert.ok(inspected.revision);
  assert.equal((await probe(true)).body.items[0].revision, inspected.revision);
  writeFileSync(file, 'RIFF1111WAVE');
  const edited = (await probe(true)).body.items[0];
  assert.equal(edited.mime, 'audio/wav');
  assert.notEqual(edited.revision, inspected.revision);
});

test('POST /api/pick 注入 picker：取消 / 多选 / invalid-kind / unsupported', async () => {
  const cancelled = await createLocalFileRoutes({
    picker: async () => ({ path: null, paths: [] }),
  }).tryHandle('POST', '/omnimux-workflow/api/pick', {
    method: 'POST',
    url: '/omnimux-workflow/api/pick',
    origin: local.origin,
    body: { kind: 'file' },
  });
  assert.equal(cancelled.status, 200);
  assert.deepEqual(cancelled.body, { path: null, paths: [] });

  const picked = await createLocalFileRoutes({
    picker: async (kind) => {
      assert.equal(kind, 'file');
      return { path: '/tmp/a.png', paths: ['/tmp/a.png', '/tmp/b.mp4'] };
    },
  }).tryHandle('POST', '/omnimux-workflow/api/pick', {
    method: 'POST',
    url: '/omnimux-workflow/api/pick',
    origin: local.origin,
    body: { kind: 'file' },
  });
  assert.equal(picked.status, 200);
  assert.deepEqual(picked.body, { path: '/tmp/a.png', paths: ['/tmp/a.png', '/tmp/b.mp4'] });

  const invalid = await createLocalFileRoutes({
    picker: async () => ({ path: null, paths: [] }),
  }).tryHandle('POST', '/omnimux-workflow/api/pick', {
    method: 'POST',
    url: '/omnimux-workflow/api/pick',
    origin: local.origin,
    body: { kind: 'folder' },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error, 'picker-invalid-kind');

  const unsupported = await createLocalFileRoutes({
    picker: async () => {
      throw Object.assign(new Error('native picker not supported on linux'), { code: 'picker-unsupported' });
    },
  }).tryHandle('POST', '/omnimux-workflow/api/pick', {
    method: 'POST',
    url: '/omnimux-workflow/api/pick',
    origin: local.origin,
    body: { kind: 'file' },
  });
  assert.equal(unsupported.status, 501);
  assert.equal(unsupported.body.error, 'picker-unsupported');
});

test('GET /api/local-file：存在 200、缺文件 404、目录拒绝、非白名单、NUL/相对路径、跨域 403', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-local-file-'));
  const png = join(dir, 'hero.png');
  const pdf = join(dir, 'notes.pdf');
  writeFileSync(png, 'PNG');
  writeFileSync(pdf, 'PDF');
  const routes = createLocalFileRoutes({ picker: async () => ({ path: null, paths: [] }) });

  const ok = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', getReq(png));
  assert.equal(ok.status, 200);
  assert.equal(ok.file, realpathSync(png));

  const missing = await routes.tryHandle(
    'GET',
    '/omnimux-workflow/api/local-file',
    getReq(join(dir, 'gone.png')),
  );
  assert.equal(missing.status, 404);

  const relative = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', getReq('hero.png'));
  assert.equal(relative.status, 400);

  const nulPath = await routes.tryHandle(
    'GET',
    '/omnimux-workflow/api/local-file',
    getReq(`/tmp/a\0.png`),
  );
  assert.equal(nulPath.status, 400);

  const folder = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', getReq(dir));
  assert.equal(folder.status, 400);

  const deniedType = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', getReq(pdf));
  assert.equal(deniedType.status, 415);

  const remote = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', {
    ...getReq(png),
    origin: 'https://evil.example',
  });
  assert.equal(remote.status, 403);

  const noOrigin = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', {
    method: 'GET',
    url: `/omnimux-workflow/api/local-file?path=${encodeURIComponent(png)}`,
  });
  assert.equal(noOrigin.status, 200);

  rmSync(dir, { recursive: true, force: true });
});

test('POST /api/local-file/probe exists/missing，上限 64', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-probe-'));
  const png = join(dir, 'hero.png');
  writeFileSync(png, 'PNG');
  const routes = createLocalFileRoutes({ picker: async () => ({ path: null, paths: [] }) });
  const result = await routes.tryHandle('POST', '/omnimux-workflow/api/local-file/probe', {
    method: 'POST',
    url: '/omnimux-workflow/api/local-file/probe',
    origin: local.origin,
    body: { paths: [png, join(dir, 'gone.mp4')] },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.items[0].exists, true);
  assert.equal(result.body.items[0].path, png);
  assert.equal(result.body.items[0].name, 'hero.png');
  assert.equal(result.body.items[1].exists, false);

  const overflow = Array.from({ length: 80 }, (_, i) => `${png}-${i}`);
  const capped = await routes.tryHandle('POST', '/omnimux-workflow/api/local-file/probe', {
    method: 'POST',
    url: '/omnimux-workflow/api/local-file/probe',
    origin: local.origin,
    body: { paths: overflow },
  });
  assert.equal(capped.status, 200);
  assert.equal(capped.body.items.length, 64);
  rmSync(dir, { recursive: true, force: true });
});

test('GET /api/local-file 不把文件 copy 进 mediaDir（只返回 file 路径）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-local-no-copy-'));
  mkdirSync(join(dir, 'media'));
  const png = join(dir, 'hero.png');
  writeFileSync(png, 'PNG');
  const routes = createLocalFileRoutes({ picker: async () => ({ path: null, paths: [] }) });
  const ok = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', getReq(png));
  assert.equal(ok.file, realpathSync(png));
  assert.equal(String(ok.file).includes(`${dir}/media/`), false);
  rmSync(dir, { recursive: true, force: true });
});

test('local-file routes reject secFetchSite: same-site without Origin/Referer and cross-port Origin vs Host (issue #611)', async () => {
  const routes = createLocalFileRoutes({ picker: async () => ({ path: null, paths: [] }) });
  const cases = [
    ['POST', '/omnimux-workflow/api/pick', { kind: 'file' }],
    ['POST', '/omnimux-workflow/api/local-file/probe', { paths: [] }],
    ['GET', '/omnimux-workflow/api/local-file', undefined],
  ];
  for (const [method, path, body] of cases) {
    const resSameSite = await routes.tryHandle(method, path, {
      method,
      url: method === 'GET' ? `${path}?path=${encodeURIComponent('/tmp/missing.png')}` : path,
      secFetchSite: 'same-site',
      body,
    });
    assert.equal(resSameSite.status, 403);
    assert.equal(resSameSite.body.error, 'not-local');

    const resCrossPort = await routes.tryHandle(method, path, {
      method,
      url: method === 'GET' ? `${path}?path=${encodeURIComponent('/tmp/missing.png')}` : path,
      origin: 'http://127.0.0.1:5173',
      host: '127.0.0.1:43120',
      secFetchSite: 'same-origin',
      body,
    });
    assert.equal(resCrossPort.status, 403);
    assert.equal(resCrossPort.body.error, 'not-local');
  }
});

test('POST /api/local-file/probe computes sha256 only when includeDigest is true', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-probe-sha-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
  const png = join(dir, 'sample.png');
  writeFileSync(png, payload);
  const expectedSha = createHash('sha256').update(payload).digest('hex');

  const routes = createLocalFileRoutes();
  const withoutDigest = await routes.tryHandle('POST', '/omnimux-workflow/api/local-file/probe', {
    ...local,
    body: { paths: [png] },
  });
  assert.equal(withoutDigest.status, 200);
  assert.equal(withoutDigest.body.items[0].sha256, undefined);

  const withDigest = await routes.tryHandle('POST', '/omnimux-workflow/api/local-file/probe', {
    ...local,
    body: { paths: [png], includeDigest: true },
  });
  assert.equal(withDigest.status, 200);
  assert.equal(withDigest.body.items[0].exists, true);
  assert.equal(withDigest.body.items[0].sha256, expectedSha);
});

test('GET /api/local-file rejects sensitive paths (403), symlinks (403), and SVG (415)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-local-sec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const envFile = join(dir, '.env');
  const svgFile = join(dir, 'icon.svg');
  const realPng = join(dir, 'real.png');
  const symPng = join(dir, 'link.png');
  writeFileSync(envFile, 'SECRET=1');
  writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  writeFileSync(realPng, 'PNG');
  symlinkSync(realPng, symPng);

  const routes = createLocalFileRoutes();
  const resEnv = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', getReq(envFile));
  assert.equal(resEnv.status, 403);
  assert.equal(resEnv.body.error, 'path-denied');

  const resEtc = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', getReq('/etc/hosts'));
  assert.equal(resEtc.status, 403);

  const resSvg = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', getReq(svgFile));
  assert.equal(resSvg.status, 415);

  const resSym = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', getReq(symPng));
  assert.equal(resSym.status, 403);
  assert.equal(resSym.body.error, 'path-denied');

  if (process.platform === 'darwin') {
    const prevDsh = process.env.DSH_HOME;
    try {
      process.env.DSH_HOME = `/private${dir.replace(/^\/private/, '')}`;
      const aliasTarget = join(dir.replace(/^\/private/, ''), 'tokens.json');
      const resAlias = await routes.tryHandle('GET', '/omnimux-workflow/api/local-file', getReq(aliasTarget));
      assert.equal(resAlias.status, 403);
    } finally {
      if (prevDsh === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = prevDsh;
    }
  }
});
