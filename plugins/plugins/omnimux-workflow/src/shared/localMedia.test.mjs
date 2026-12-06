/**
 * Local imported-media helpers: URL derivation, probe, MIME whitelist.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyLocalMediaProbe,
  applyWorkspaceMediaRelink,
  buildImportedMediaData,
  collectRealPaths,
  collectRelinkableMediaTargets,
  detectMimeFromFile,
  isAllowedImportedMedia,
  isBlobUrl,
  isLocalFileUrl,
  localFileMediaUrl,
  localFilePathFromUrl,
  looksAbsolutePath,
  materialTypeFromFilename,
  normalizeSafeRelPath,
  normalizeSha256,
  projectFileMediaUrl,
  sniffMediaExtension,
  sniffMimeType,
} from './localMedia.ts';
import { forbiddenRelativePathCode, forbiddenSourcePathCode } from './projectAssets.ts';

test('localFileMediaUrl 编码绝对路径，禁止 blob', () => {
  const url = localFileMediaUrl('/Users/me/a b.png');
  assert.match(url, /^\/omnimux-workflow\/api\/local-file\?path=/);
  assert.equal(url.includes(' '), false);
  assert.equal(localFilePathFromUrl(url), '/Users/me/a b.png');
  assert.equal(isBlobUrl('blob:http://localhost/x'), true);
  assert.equal(isBlobUrl(url), false);
  assert.equal(isLocalFileUrl(url), true);
  assert.equal(isLocalFileUrl('blob:http://localhost/x'), false);
});

test('MIME / 扩展名白名单：媒体放行，pdf 拒绝', () => {
  assert.equal(materialTypeFromFilename('hero.png'), 'image');
  assert.equal(materialTypeFromFilename('clip.mp4'), 'video');
  assert.equal(materialTypeFromFilename('voice.wav'), 'audio');
  assert.equal(isAllowedImportedMedia('notes.pdf'), false);
  assert.equal(looksAbsolutePath('/tmp/a.png'), true);
  assert.equal(looksAbsolutePath('relative.png'), false);
  assert.equal(looksAbsolutePath('C:\\clips\\a.mp4'), true);
});

test('absolute media paths include Windows shares with a server and share name', () => {
  const unc = '\\\\nas.example\\项目 素材\\剪辑.mp4';
  for (const path of ['/var/tmp/a.mp4', '///tmp/a.mp4', 'C:\\clips\\a.mp4', 'd:/clips/a.mp4', unc, '//nas.example/Share/a.mp4', '\\\\nas.example\\C$']) {
    assert.equal(looksAbsolutePath(path), true, JSON.stringify(path));
  }
  for (const path of ['a.mp4', '\\clips\\a.mp4', 'C:clips\\a.mp4', '\\\\nas', '\\\\nas\\', '\\\\nas\\\\Share\\a.mp4',
    '\\\\nas\\..\\a.mp4', '\\\\nas\\ \\a.mp4', '//nas', '\\\\.\\pipe\\a.mp4', '//./pipe/a.mp4', '\\\\?\\UNC\\nas\\Share\\a.mp4',
    '\\\\?\\C:\\clips\\a.mp4', '\\\\nas\\Share\\a\0.mp4']) {
    assert.equal(looksAbsolutePath(path), false, JSON.stringify(path));
  }
  assert.equal(localFilePathFromUrl(localFileMediaUrl(unc)), unc);
  assert.equal(forbiddenSourcePathCode(unc), null);
  assert.equal(forbiddenRelativePathCode(unc), 'path-denied');
});

test('JSON document：.json 识别为 document，可导入且派生 MIME', () => {
  assert.equal(materialTypeFromFilename('分镜脚本.json'), 'document');
  assert.equal(materialTypeFromFilename('storyboard.json', 'application/json'), 'document');
  assert.equal(isAllowedImportedMedia('分镜脚本.json'), true);
  const data = buildImportedMediaData({
    realPath: '/Users/me/分镜脚本.json',
    name: '分镜脚本.json',
    materialType: 'document',
    mime: 'application/json',
    size: 42,
  });
  assert.equal(data.materialType ?? data.mediaAssets[0].type, 'document');
  assert.equal(data.mimeType, 'application/json');
  assert.equal(data.mediaAssets[0].type, 'document');
});

test('buildImportedMediaData 写入 realPath 且 mediaUrl 派生', () => {
  const data = buildImportedMediaData({
    realPath: '/Users/me/hero.png',
    name: 'hero.png',
    materialType: 'image',
    mime: 'image/png',
    size: 12,
  });
  assert.equal(data.realPath, '/Users/me/hero.png');
  assert.equal(data.status, 'ready');
  assert.equal(data.isMissing, false);
  assert.equal(data.mediaUrl.includes('blob:'), false);
  assert.equal(data.mediaAssets[0].path, '/Users/me/hero.png');
});

test('applyLocalMediaProbe：缺失 → offline，找回 → ready', () => {
  const nodes = [
    { id: 'n1', data: { realPath: '/gone.png', status: 'ready', isMissing: false } },
    { id: 'n2', data: { realPath: '/ok.png', status: 'offline', isMissing: true } },
    { id: 'n3', data: { mediaUrl: '/media/x.png' } },
  ];
  const next = applyLocalMediaProbe(nodes, [
    { path: '/gone.png', exists: false },
    { path: '/ok.png', exists: true, size: 8 },
  ]);
  assert.equal(next[0].data.status, 'offline');
  assert.equal(next[0].data.isMissing, true);
  assert.equal(next[1].data.status, 'ready');
  assert.equal(next[1].data.isMissing, false);
  assert.equal(next[2], nodes[2]);
  assert.deepEqual(collectRealPaths(nodes), ['/gone.png', '/ok.png']);
});

function u8(...bytes) {
  return Uint8Array.from(bytes);
}

test('sniffMimeType 识别常见媒体魔数', () => {
  assert.equal(sniffMimeType(u8(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a)), 'image/png');
  assert.equal(sniffMimeType(u8(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
  assert.equal(sniffMimeType(Buffer.from('GIF89a')), 'image/gif');
  const webp = Buffer.alloc(12);
  webp.write('RIFF', 0);
  webp.write('WEBP', 8);
  assert.equal(sniffMimeType(webp), 'image/webp');
  const wav = Buffer.alloc(12);
  wav.write('RIFF', 0);
  wav.write('WAVE', 8);
  assert.equal(sniffMimeType(wav), 'audio/wav');
  const mp4 = Buffer.alloc(8);
  mp4.write('ftyp', 4);
  assert.equal(sniffMimeType(mp4), 'video/mp4');
  assert.equal(sniffMimeType(u8(0x1a, 0x45, 0xdf, 0xa3, 0x01)), 'video/webm');
  assert.equal(sniffMimeType(Buffer.from('ID3\x03\x00')), 'audio/mpeg');
  assert.equal(sniffMimeType(u8(0xff, 0xfb, 0x90, 0x00)), 'audio/mpeg');
  assert.equal(
    sniffMimeType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    'image/svg+xml',
  );
  assert.equal(
    sniffMimeType(Buffer.from('<?xml version="1.0"?><svg></svg>')),
    'image/svg+xml',
  );
  assert.equal(sniffMimeType(u8()), undefined);
  assert.equal(sniffMimeType(Buffer.from('hello world')), undefined);
});

test('container MIME detection distinguishes declared formats with related headers', () => {
  const ftyp = brand => Buffer.from(`\0\0\0\x18ftyp${brand}\0\0\0\0isom`);
  assert.equal(sniffMimeType(ftyp('qt  ')), 'video/quicktime');
  assert.equal(sniffMimeType(ftyp('M4A ')), 'audio/mp4');
  assert.equal(sniffMimeType(ftyp('avif')), 'image/avif');
  assert.equal(sniffMimeType(u8(0x49, 0x49, 0x2a, 0)), 'image/tiff');
  assert.equal(sniffMimeType(u8(0xff, 0xf1, 0x50, 0x80)), 'audio/aac');
  assert.equal(sniffMimeType(Buffer.from('{"example":"<svg/>"}')), undefined);
  assert.equal(sniffMimeType(Buffer.from('<?xml version="1.0"?><other />')), undefined);
});

test('sniffMediaExtension 返回对应扩展名', () => {
  assert.equal(sniffMediaExtension(u8(0x89, 0x50, 0x4e, 0x47)), 'png');
  assert.equal(sniffMediaExtension(u8(0xff, 0xd8, 0xff)), 'jpg');
  assert.equal(sniffMediaExtension(Buffer.from('GIF8')), 'gif');
  const webp = Buffer.alloc(12);
  webp.write('RIFF', 0);
  webp.write('WEBP', 8);
  assert.equal(sniffMediaExtension(webp), 'webp');
  assert.equal(sniffMediaExtension(Buffer.from('<svg/>')), 'svg');
  const mp4 = Buffer.alloc(8);
  mp4.write('ftyp', 4);
  assert.equal(sniffMediaExtension(mp4), 'mp4');
  assert.equal(sniffMediaExtension(Buffer.from('ID3')), 'mp3');
  const wav = Buffer.alloc(12);
  wav.write('RIFF', 0);
  wav.write('WAVE', 8);
  assert.equal(sniffMediaExtension(wav), 'wav');
  assert.equal(sniffMediaExtension(Buffer.from('not-media')), undefined);
});

test('detectMimeFromFile：魔数优先于错误扩展名，未知内容回退文件名', () => {
  const dir = mkdtempSync(join(tmpdir(), 'local-media-sniff-'));
  try {
    const pngNamedSvg = join(dir, 'artifact.svg');
    writeFileSync(pngNamedSvg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    assert.equal(detectMimeFromFile(pngNamedSvg), 'image/png');

    const jpegNamedBin = join(dir, 'photo.bin');
    writeFileSync(jpegNamedBin, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    assert.equal(detectMimeFromFile(jpegNamedBin, 'application/octet-stream'), 'image/jpeg');

    const realSvg = join(dir, 'icon.svg');
    writeFileSync(realSvg, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
    assert.equal(detectMimeFromFile(realSvg), 'image/svg+xml');

    const namedPngUnknown = join(dir, 'plain.png');
    writeFileSync(namedPngUnknown, 'not a png', 'utf8');
    assert.equal(detectMimeFromFile(namedPngUnknown, 'application/octet-stream'), 'image/png');

    const unknown = join(dir, 'notes.bin');
    writeFileSync(unknown, 'zzzz', 'utf8');
    assert.equal(detectMimeFromFile(unknown, 'application/octet-stream'), 'application/octet-stream');
    assert.equal(detectMimeFromFile(unknown), 'application/octet-stream');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildImportedMediaData mirrors relPath/relativePath and sha256 for workspace files without realPath', () => {
  const digest = 'f'.repeat(64);
  const data = buildImportedMediaData({
    realPath: '/tmp/proj/assets/imported/hero.png',
    name: 'hero.png',
    materialType: 'image',
    mime: 'image/png',
    size: 128,
    relativePath: 'assets/imported/hero.png',
    sha256: digest.toUpperCase(),
    workspaceId: 'ws_proj',
    assetId: 'ast_1',
  });
  assert.equal('realPath' in data, false);
  assert.equal(data.relativePath, 'assets/imported/hero.png');
  assert.equal(data.relPath, 'assets/imported/hero.png');
  assert.equal(data.sha256, digest);
  assert.equal(data.mediaUrl, projectFileMediaUrl('ws_proj', 'assets/imported/hero.png', digest));
  assert.equal(data.mediaAssets[0].relativePath, 'assets/imported/hero.png');
  assert.equal(data.mediaAssets[0].relPath, 'assets/imported/hero.png');
  assert.equal(data.mediaAssets[0].sha256, digest);
  assert.equal('path' in data.mediaAssets[0], false);

  assert.equal(normalizeSha256(` ${digest.toUpperCase()} `), digest);
  assert.equal(normalizeSha256('short'), undefined);
  assert.equal(normalizeSafeRelPath('../outside.png'), undefined);
  assert.equal(normalizeSafeRelPath('assets\\sub\\clip.mp4'), 'assets/sub/clip.mp4');
});

test('collectRealPaths and applyLocalMediaProbe support sanitized local-file URLs and sha256 backfill without dirtying unchanged nodes', () => {
  const digest = 'c'.repeat(64);
  const localUrl = localFileMediaUrl('/tmp/ext/clip.mp4');
  const nodes = [
    {
      id: 'ext-sanitized',
      data: {
        materialType: 'video',
        status: 'ready',
        isMissing: false,
        mediaUrl: localUrl,
        mediaAssets: [{ type: 'video', url: localUrl }],
      },
    },
    {
      id: 'proj-rel',
      data: {
        materialType: 'image',
        relativePath: 'assets/a.png',
        relPath: 'assets/a.png',
        mediaUrl: projectFileMediaUrl('ws_1', 'assets/a.png'),
      },
    },
  ];
  assert.deepEqual(collectRealPaths(nodes), ['/tmp/ext/clip.mp4']);

  // Default read-only probe keeps already-healthy external nodes untouched.
  const readOnly = applyLocalMediaProbe(nodes, [
    { path: '/tmp/ext/clip.mp4', exists: true, size: 100, sha256: digest },
  ]);
  assert.equal(readOnly[0], nodes[0]);

  const backfilled = applyLocalMediaProbe(nodes, [
    { path: '/tmp/ext/clip.mp4', exists: true, size: 100, sha256: digest },
  ], { backfillDigest: true });
  assert.notEqual(backfilled[0], nodes[0]);
  assert.equal(backfilled[0].data.sha256, digest);
  assert.equal(backfilled[0].data.mediaAssets[0].sha256, digest);
  assert.equal(backfilled[1], nodes[1]);

  // Second pass with identical digest preserves exact object reference.
  const idempotent = applyLocalMediaProbe(backfilled, [
    { path: '/tmp/ext/clip.mp4', exists: true, size: 100, sha256: digest },
  ], { backfillDigest: true });
  assert.equal(idempotent[0], backfilled[0]);
});

test('collectRelinkableMediaTargets and applyWorkspaceMediaRelink handle ok, relinked, missing, and mismatch transitions', () => {
  const digest = 'd'.repeat(64);
  const newDigest = 'e'.repeat(64);
  const nodes = [
    {
      id: 'n-ok',
      type: 'material',
      data: {
        materialType: 'image',
        nodeKind: 'import',
        status: 'ready',
        isMissing: false,
        relativePath: 'assets/stay.png',
        relPath: 'assets/stay.png',
        sha256: digest,
        mediaUrl: projectFileMediaUrl('ws_relink', 'assets/stay.png', digest),
        mediaAssets: [{ type: 'image', url: projectFileMediaUrl('ws_relink', 'assets/stay.png', digest), relativePath: 'assets/stay.png', relPath: 'assets/stay.png', sha256: digest }],
      },
    },
    {
      id: 'n-moved',
      type: 'material',
      data: {
        materialType: 'image',
        nodeKind: 'import',
        status: 'offline',
        isMissing: true,
        fileMissing: true,
        probeStatus: 'missing',
        realPath: '/tmp/old/gone.png',
        relPath: 'assets/old.png',
        sha256: newDigest,
        originalName: 'moved.png',
        label: 'Keep Label',
        mediaUrl: projectFileMediaUrl('ws_relink', 'assets/old.png', newDigest),
        mediaAssets: [{ type: 'image', url: projectFileMediaUrl('ws_relink', 'assets/old.png', newDigest), path: '/tmp/old/gone.png' }],
      },
    },
    {
      id: 'n-gen',
      type: 'material',
      data: {
        materialType: 'image',
        status: 'generating',
        relPath: 'assets/busy.png',
        sha256: digest,
      },
    },
  ];

  const targets = collectRelinkableMediaTargets(nodes, { workspaceId: 'ws_relink' });
  assert.deepEqual(targets.map((t) => t.nodeId), ['n-ok', 'n-moved']);

  const patched = applyWorkspaceMediaRelink(
    nodes,
    [
      { nodeId: 'n-ok', status: 'ok', exists: true, relinked: false, relativePath: 'assets/stay.png', relPath: 'assets/stay.png', sha256: digest },
      { nodeId: 'n-moved', status: 'relinked', exists: true, relinked: true, previousRelPath: 'assets/old.png', relativePath: 'assets/sub/moved.png', relPath: 'assets/sub/moved.png', sha256: newDigest, name: 'moved.png', sizeBytes: 42, mimeType: 'image/png' },
    ],
    'ws_relink',
  );
  assert.equal(patched[0], nodes[0], 'unchanged healthy node keeps reference');
  assert.equal(patched[1].data.status, 'ready');
  assert.equal(patched[1].data.isMissing, false);
  assert.equal('realPath' in patched[1].data, false);
  assert.equal('fileMissing' in patched[1].data, false);
  assert.equal('probeStatus' in patched[1].data, false);
  assert.equal(patched[1].data.label, 'Keep Label');
  assert.equal(patched[1].data.relativePath, 'assets/sub/moved.png');
  assert.equal(patched[1].data.relPath, 'assets/sub/moved.png');
  assert.equal(patched[1].data.sha256, newDigest);
  assert.equal(patched[1].data.mediaUrl, projectFileMediaUrl('ws_relink', 'assets/sub/moved.png', newDigest));
  assert.equal('path' in patched[1].data.mediaAssets[0], false);
  assert.equal(patched[1].data.mediaAssets[0].relPath, 'assets/sub/moved.png');

  const mismatched = applyWorkspaceMediaRelink(
    nodes,
    [{ nodeId: 'n-ok', status: 'mismatch', exists: true, relinked: false }],
    'ws_relink',
  );
  assert.equal(mismatched[0].data.status, 'offline');
  assert.equal(mismatched[0].data.fileCorrupted, true);
  assert.equal(mismatched[0].data.probeStatus, 'corrupted');
});

test('applyWorkspaceMediaRelink preserves generate nodeKind, selectedTool, and prompt content on relink', () => {
  const oldDigest = 'a'.repeat(64);
  const newDigest = 'b'.repeat(64);
  const nodes = [
    {
      id: 'gen-modern',
      type: 'material',
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        selectedTool: 'image-gen',
        content: 'cinematic portrait prompt',
        status: 'offline',
        isMissing: true,
        relativePath: 'artifacts/old-gen.png',
        relPath: 'artifacts/old-gen.png',
        sha256: oldDigest,
        mediaAssets: [{ type: 'image', url: projectFileMediaUrl('ws_gen', 'artifacts/old-gen.png', oldDigest) }],
      },
    },
    {
      id: 'gen-legacy',
      type: 'material',
      data: {
        materialType: 'video',
        selectedTool: 'video-gen',
        content: 'tracking shot prompt',
        status: 'ready',
        relativePath: 'artifacts/old-vid.mp4',
        sha256: newDigest,
      },
    },
  ];

  const relinked = applyWorkspaceMediaRelink(
    nodes,
    [
      {
        nodeId: 'gen-modern',
        status: 'relinked',
        exists: true,
        relinked: true,
        relativePath: 'artifacts/moved/gen.png',
        relPath: 'artifacts/moved/gen.png',
        sha256: oldDigest,
        name: 'gen.png',
        mimeType: 'image/png',
        sizeBytes: 128,
      },
      {
        nodeId: 'gen-legacy',
        status: 'relinked',
        exists: true,
        relinked: true,
        relativePath: 'artifacts/moved/vid.mp4',
        relPath: 'artifacts/moved/vid.mp4',
        sha256: newDigest,
        name: 'vid.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 256,
      },
    ],
    'ws_gen',
  );

  assert.equal(relinked[0].data.nodeKind, 'generate');
  assert.equal(relinked[0].data.selectedTool, 'image-gen');
  assert.equal(relinked[0].data.content, 'cinematic portrait prompt');
  assert.equal(relinked[0].data.relativePath, 'artifacts/moved/gen.png');
  assert.equal(relinked[0].data.relPath, 'artifacts/moved/gen.png');
  assert.equal(relinked[0].data.status, 'ready');
  assert.equal(relinked[0].data.isMissing, false);

  assert.equal(relinked[1].data.nodeKind, undefined);
  assert.equal(relinked[1].data.selectedTool, 'video-gen');
  assert.equal(relinked[1].data.content, 'tracking shot prompt');
  assert.equal(relinked[1].data.relPath, 'artifacts/moved/vid.mp4');
});

test('applyLocalMediaProbe and applyWorkspaceMediaRelink do not backfill healthy legacy nodes unless explicitly enabled', () => {
  const digest = 'c'.repeat(64);
  const externalNode = {
    id: 'ext-legacy',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'import',
      selectedTool: 'import',
      status: 'ready',
      isMissing: false,
      realPath: '/Users/me/legacy.png',
      mediaUrl: localFileMediaUrl('/Users/me/legacy.png'),
      mediaAssets: [{ type: 'image', url: localFileMediaUrl('/Users/me/legacy.png') }],
    },
  };
  const projectNode = {
    id: 'proj-legacy',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'import',
      selectedTool: 'import',
      status: 'ready',
      isMissing: false,
      relativePath: 'assets/imported/legacy.png',
      mediaUrl: projectFileMediaUrl('ws_legacy', 'assets/imported/legacy.png'),
      mediaAssets: [{ type: 'image', url: projectFileMediaUrl('ws_legacy', 'assets/imported/legacy.png'), relativePath: 'assets/imported/legacy.png' }],
    },
  };

  // Default read-only boot behavior keeps exact object references untouched.
  const probedDefault = applyLocalMediaProbe([externalNode], [{ path: '/Users/me/legacy.png', exists: true, sha256: digest }]);
  assert.equal(probedDefault[0], externalNode);

  const relinkOkDefault = applyWorkspaceMediaRelink(
    [projectNode],
    [{ nodeId: 'proj-legacy', status: 'ok', exists: true, relinked: false, relativePath: 'assets/imported/legacy.png', relPath: 'assets/imported/legacy.png', sha256: digest }],
    'ws_legacy',
  );
  assert.equal(relinkOkDefault[0], projectNode);

  // Explicit opt-in backfill writes digests/relPath when requested.
  const probedBackfill = applyLocalMediaProbe(
    [externalNode],
    [{ path: '/Users/me/legacy.png', exists: true, sha256: digest }],
    { backfillDigest: true },
  );
  assert.equal(probedBackfill[0].data.sha256, digest);
  assert.equal(probedBackfill[0].data.mediaAssets[0].sha256, digest);

  const relinkOkBackfill = applyWorkspaceMediaRelink(
    [projectNode],
    [{ nodeId: 'proj-legacy', status: 'ok', exists: true, relinked: false, relativePath: 'assets/imported/legacy.png', relPath: 'assets/imported/legacy.png', sha256: digest }],
    'ws_legacy',
    { backfillMetadata: true },
  );
  assert.equal(relinkOkBackfill[0].data.relPath, 'assets/imported/legacy.png');
  assert.equal(relinkOkBackfill[0].data.sha256, digest);
  assert.equal(relinkOkBackfill[0].data.mediaAssets[0].sha256, digest);
});
