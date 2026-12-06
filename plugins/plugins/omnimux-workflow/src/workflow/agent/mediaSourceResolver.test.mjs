import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveMediaSource } from './mediaSourceResolver.ts';
import { createWorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { createProjectAssetsStore } from '../workspace/ProjectAssetsStore.ts';
import { createProjectStore } from '../../projects/ProjectStore.ts';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const MP4_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
]);
const MP3_BYTES = Buffer.from([
  0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x21, 0x54, 0x49, 0x54, 0x32,
]);
const SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>', 'utf8');

function setupProjectEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-media-resolver-'));
  const workspacesDir = join(dir, 'workspaces');
  const libraryRoot = join(dir, 'library');
  mkdirSync(workspacesDir, { recursive: true });
  mkdirSync(libraryRoot, { recursive: true });

  const projectStore = createProjectStore({ libraryRoot });
  const resolveProjectRoot = (workspaceId) => projectStore.findByCanvasWorkspaceId(workspaceId);
  const store = createWorkspaceStore({ workspacesDir, resolveProjectRoot });
  const ws = store.create('Resolver测试');
  const projectRoot = join(libraryRoot, ws.id);
  mkdirSync(projectRoot, { recursive: true });
  projectStore.create('Resolver测试', { projectRoot, canvasWorkspaceIds: [ws.id] });
  const assetsStore = createProjectAssetsStore({
    workspacesDir,
    resolveProjectRoot,
  });

  return {
    dir,
    workspaceId: ws.id,
    assetsStore,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('resolveMediaSource: local PNG, MP4, MP3 files produce canonical import fields', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-local-media-'));
  try {
    const pngPath = join(dir, 'hero.png');
    const mp4Path = join(dir, 'clip.mp4');
    const mp3Path = join(dir, 'voice.mp3');
    writeFileSync(pngPath, PNG_BYTES);
    writeFileSync(mp4Path, MP4_BYTES);
    writeFileSync(mp3Path, MP3_BYTES);

    const img = await resolveMediaSource({ path: pngPath }, { workspaceId: 'ws_demo', materialType: 'image' });
    const expectedPngHash = createHash('sha256').update(PNG_BYTES).digest('hex');
    assert.equal(img.ok, true);
    assert.equal(img.data.nodeKind, 'import');
    assert.equal(img.data.selectedTool, 'import');
    assert.equal(img.data.status, 'ready');
    assert.equal(img.data.isMissing, false);
    assert.equal(img.data.mimeType, 'image/png');
    assert.equal(img.data.sizeBytes, PNG_BYTES.length);
    assert.equal(img.data.fileSize, PNG_BYTES.length);
    assert.equal(img.data.sha256, expectedPngHash);
    assert.match(img.data.mediaUrl, /^\/omnimux-workflow\/api\/local-file\?path=/);
    assert.equal(img.data.mediaAssets.length, 1);
    assert.equal(img.data.mediaAssets[0].type, 'image');
    assert.equal(img.data.mediaAssets[0].mimeType, 'image/png');
    assert.equal(img.data.mediaAssets[0].sizeBytes, PNG_BYTES.length);
    assert.equal(img.data.mediaAssets[0].sha256, expectedPngHash);

    // String shorthand also resolves local absolute path
    const vid = await resolveMediaSource(mp4Path, { workspaceId: 'ws_demo', materialType: 'video' });
    assert.equal(vid.ok, true);
    assert.equal(vid.data.nodeKind, 'import');
    assert.equal(vid.data.mimeType, 'video/mp4');
    assert.equal(vid.data.sizeBytes, MP4_BYTES.length);
    assert.equal(vid.data.mediaAssets[0].type, 'video');

    const aud = await resolveMediaSource({ path: mp3Path }, { workspaceId: 'ws_demo', materialType: 'audio' });
    assert.equal(aud.ok, true);
    assert.equal(aud.data.mimeType, 'audio/mpeg');
    assert.equal(aud.data.sizeBytes, MP3_BYTES.length);
    assert.equal(aud.data.mediaAssets[0].type, 'audio');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveMediaSource: blocks unsafe paths, SVG/HTML, relative paths, and modality mismatch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-media-guard-'));
  try {
    const svgPath = join(dir, 'vector.svg');
    const disguisedSvg = join(dir, 'fake.png');
    const disguisedHtml = join(dir, 'evil.png');
    const disguisedJs = join(dir, 'evil.mp4');
    const disguisedJson = join(dir, 'evil.jpg');
    const emptyPng = join(dir, 'empty.png');
    const utf16SvgMp3 = join(dir, 'utf16-svg.mp3');
    const invalidBmp = join(dir, 'tiny.bmp');
    const disguisedMp4 = join(dir, 'actually-mp4.png');
    const polyglotHtml = join(dir, 'polyglot.html');
    const mp4Path = join(dir, 'clip.mp4');
    const envDir = join(dir, '.env');
    mkdirSync(join(dir, '.ssh'), { recursive: true });
    const sshKey = join(dir, '.ssh', 'id_rsa');
    writeFileSync(svgPath, SVG_BYTES);
    writeFileSync(disguisedSvg, SVG_BYTES);
    writeFileSync(disguisedHtml, Buffer.from('<!doctype html><script>alert(1)</script>', 'utf8'));
    writeFileSync(disguisedJs, Buffer.from("const x = require('fs');", 'utf8'));
    writeFileSync(disguisedJson, Buffer.from('{"hello":"world"}', 'utf8'));
    writeFileSync(emptyPng, Buffer.alloc(0));
    writeFileSync(utf16SvgMp3, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<svg></svg>', 'utf16le')]));
    writeFileSync(invalidBmp, Buffer.concat([Buffer.from('BM', 'ascii'), Buffer.alloc(12)]));
    writeFileSync(disguisedMp4, MP4_BYTES);
    writeFileSync(polyglotHtml, Buffer.concat([PNG_BYTES, Buffer.from('<script>alert(1)</script>')]));
    writeFileSync(mp4Path, MP4_BYTES);
    writeFileSync(envDir, PNG_BYTES);
    writeFileSync(sshKey, PNG_BYTES);

    const rel = await resolveMediaSource({ path: 'relative/hero.png' }, { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(rel.ok, false);
    assert.equal(rel.error, 'invalid-args');

    const relShort = await resolveMediaSource('relative/hero.png', { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(relShort.ok, false);
    assert.equal(relShort.error, 'invalid-args');

    const sensitiveEnv = await resolveMediaSource({ path: envDir }, { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(sensitiveEnv.ok, false);
    assert.equal(sensitiveEnv.error, 'path-denied');

    const sensitiveSsh = await resolveMediaSource({ path: sshKey }, { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(sensitiveSsh.ok, false);
    assert.equal(sensitiveSsh.error, 'path-denied');

    const etcFile = await resolveMediaSource({ path: '/etc/hosts' }, { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(etcFile.ok, false);
    assert.equal(etcFile.error, 'path-denied');

    const svgRes = await resolveMediaSource({ path: svgPath }, { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(svgRes.ok, false);
    assert.equal(svgRes.error, 'unsupported-media');

    const spoofedSvg = await resolveMediaSource({ path: disguisedSvg }, { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(spoofedSvg.ok, false);
    assert.equal(spoofedSvg.error, 'unsupported-media');

    for (const [label, targetPath, targetType] of [
      ['html-as-png', disguisedHtml, 'image'],
      ['js-as-mp4', disguisedJs, 'video'],
      ['json-as-jpg', disguisedJson, 'image'],
      ['empty-png', emptyPng, 'image'],
      ['utf16-bom-mp3', utf16SvgMp3, 'audio'],
      ['tiny-bmp', invalidBmp, 'image'],
      ['polyglot-html', polyglotHtml, 'image'],
    ]) {
      const spoofed = await resolveMediaSource({ path: targetPath }, { workspaceId: 'ws_demo', materialType: targetType });
      assert.equal(spoofed.ok, false, `expected rejection for ${label}`);
      assert.equal(spoofed.error, 'unsupported-media', `expected unsupported-media for ${label}`);
    }

    const spoofedVideoAsImg = await resolveMediaSource({ path: disguisedMp4 }, { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(spoofedVideoAsImg.ok, false);
    assert.equal(spoofedVideoAsImg.error, 'invalid-args');

    const mismatch = await resolveMediaSource({ path: mp4Path }, { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.error, 'invalid-args');

    const missing = await resolveMediaSource({ path: join(dir, 'absent.png') }, { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(missing.ok, false);
    assert.equal(missing.error, 'not-found');

    const conflict = await resolveMediaSource(
      { path: mp4Path, url: 'https://example.com/a.mp4' },
      { workspaceId: 'ws_demo', materialType: 'video' },
    );
    assert.equal(conflict.ok, false);
    assert.equal(conflict.error, 'invalid-args');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveMediaSource: public URL validation and SSRF/scheme rejections', async () => {
  const valid = await resolveMediaSource(
    { url: 'https://cdn.example.com/assets/poster.png' },
    { workspaceId: 'ws_demo', materialType: 'image' },
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.data.nodeKind, 'import');
  assert.equal(valid.data.mediaUrl, 'https://cdn.example.com/assets/poster.png');
  assert.equal(valid.data.mimeType, 'image/png');
  assert.equal(valid.data.sizeBytes, null);
  assert.equal(valid.data.mediaAssets[0].url, 'https://cdn.example.com/assets/poster.png');
  assert.equal(valid.data.mediaAssets[0].mimeType, 'image/png');

  for (const badUrl of [
    'blob:https://example.com/123',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:image/png;base64,AAAA',
    'http://127.0.0.1/local.png',
    'http://169.254.169.254/latest/meta-data/a.png',
    'https://user:pass@cdn.example.com/a.png',
    '/omnimux-workflow/api/local-file?path=/tmp/a.png',
  ]) {
    const res = await resolveMediaSource({ url: badUrl }, { workspaceId: 'ws_demo', materialType: 'image' });
    assert.equal(res.ok, false, `expected rejection for ${badUrl}`);
    assert.equal(res.error, 'invalid-args');
  }

  const svgUrl = await resolveMediaSource(
    { url: 'https://cdn.example.com/icon.svg' },
    { workspaceId: 'ws_demo', materialType: 'image' },
  );
  assert.equal(svgUrl.ok, false);
  assert.equal(svgUrl.error, 'unsupported-media');

  const svgzUrl = await resolveMediaSource(
    { url: 'https://cdn.example.com/icon.svgz' },
    { workspaceId: 'ws_demo', materialType: 'image' },
  );
  assert.equal(svgzUrl.ok, false);
  assert.equal(svgzUrl.error, 'unsupported-media');

  const wrongModality = await resolveMediaSource(
    { url: 'https://cdn.example.com/clip.mp4' },
    { workspaceId: 'ws_demo', materialType: 'image' },
  );
  assert.equal(wrongModality.ok, false);
  assert.equal(wrongModality.error, 'invalid-args');
});

test('resolveMediaSource: resolves project assetId, workspace file URL, and library assetId/fileId', async () => {
  const env = setupProjectEnv();
  const srcDir = mkdtempSync(join(tmpdir(), 'omnimux-src-files-'));
  try {
    const pngPath = join(srcDir, 'scene.png');
    const mp4Path = join(srcDir, 'shot.mp4');
    const altPngPath = join(srcDir, 'alt.png');
    writeFileSync(pngPath, PNG_BYTES);
    writeFileSync(mp4Path, MP4_BYTES);
    writeFileSync(altPngPath, PNG_BYTES);

    const doc = await env.assetsStore.ingest(env.workspaceId, { paths: [pngPath] });
    const item = doc.items[0];
    assert.ok(item?.id);

    const byProjectAsset = await resolveMediaSource(
      { assetId: item.id },
      { workspaceId: env.workspaceId, materialType: 'image', assetsStore: env.assetsStore },
    );
    assert.equal(byProjectAsset.ok, true);
    assert.equal(byProjectAsset.data.nodeKind, 'import');
    assert.equal(byProjectAsset.data.assetId, item.id);
    assert.equal(byProjectAsset.data.relativePath, item.relative_path);
    assert.equal(byProjectAsset.data.relPath, item.relative_path);
    assert.equal(byProjectAsset.data.sha256, createHash('sha256').update(PNG_BYTES).digest('hex'));
    assert.equal(byProjectAsset.data.mimeType, 'image/png');
    assert.equal(byProjectAsset.data.sizeBytes, PNG_BYTES.length);
    assert.ok(byProjectAsset.data.mediaUrl.includes(`/api/workspaces/${env.workspaceId}/file?rel=`));
    assert.equal(byProjectAsset.data.mediaAssets[0].relPath, item.relative_path);
    assert.equal(byProjectAsset.data.mediaAssets[0].sha256, byProjectAsset.data.sha256);

    const byWsUrl = await resolveMediaSource(
      { url: `/omnimux-workflow/api/workspaces/${env.workspaceId}/file?rel=${encodeURIComponent(item.relative_path)}` },
      { workspaceId: env.workspaceId, materialType: 'image', assetsStore: env.assetsStore },
    );
    assert.equal(byWsUrl.ok, true);
    assert.equal(byWsUrl.data.relativePath, item.relative_path);
    assert.equal(byWsUrl.data.relPath, item.relative_path);
    assert.equal(byWsUrl.data.sha256, byProjectAsset.data.sha256);
    assert.equal(byWsUrl.data.assetId, item.id);

    // Local path inside project root promotes directly to durable relPath + sha256 without persisting realPath.
    const inProjAbs = env.assetsStore.resolveProjectFile(env.workspaceId, item.relative_path);
    const projectRootDir = join(env.dir, 'library', env.workspaceId);
    const inProjRes = await resolveMediaSource(
      { path: inProjAbs },
      {
        workspaceId: env.workspaceId,
        materialType: 'image',
        assetsStore: env.assetsStore,
        resolveProjectRoot: () => ({ path: projectRootDir }),
      },
    );
    assert.equal(inProjRes.ok, true);
    assert.equal(inProjRes.data.relativePath, item.relative_path);
    assert.equal(inProjRes.data.relPath, item.relative_path);
    assert.equal(inProjRes.data.sha256, byProjectAsset.data.sha256);
    assert.equal('realPath' in inProjRes.data, false);
    assert.ok(inProjRes.data.mediaUrl.includes(`rev=sha256%3A${byProjectAsset.data.sha256}`));

    // Symlink inside project pointing outside must NOT be treated as project-contained relPath.
    const linkInsideProj = join(projectRootDir, 'escape-link.png');
    symlinkSync(pngPath, linkInsideProj);
    const symlinkRes = await resolveMediaSource(
      { path: linkInsideProj },
      {
        workspaceId: env.workspaceId,
        materialType: 'image',
        assetsStore: env.assetsStore,
        resolveProjectRoot: () => ({ path: projectRootDir }),
      },
    );
    assert.equal(symlinkRes.ok, true);
    assert.equal('relPath' in symlinkRes.data, false);
    assert.equal('relativePath' in symlinkRes.data, false);

    const crossWs = await resolveMediaSource(
      { url: `/omnimux-workflow/api/workspaces/ws_other/file?rel=${encodeURIComponent(item.relative_path)}` },
      { workspaceId: env.workspaceId, materialType: 'image', assetsStore: env.assetsStore },
    );
    assert.equal(crossWs.ok, false);
    assert.equal(crossWs.error, 'path-denied');

    const traversalWs = await resolveMediaSource(
      { url: `/omnimux-workflow/api/workspaces/${env.workspaceId}/file?rel=${encodeURIComponent('../../etc/passwd')}` },
      { workspaceId: env.workspaceId, materialType: 'image', assetsStore: env.assetsStore },
    );
    assert.equal(traversalWs.ok, false);
    assert.equal(traversalWs.error, 'path-denied');

    const fetchLibraryDetail = async (id) => {
      if (id !== 'lib_hero') return null;
      return {
        id: 'lib_hero',
        name: 'Hero Asset',
        files: [
          { id: 'f_img_1', real_path: pngPath, original_name: 'scene.png', kind: 'file', visible: true },
          { id: 'f_img_2', real_path: altPngPath, original_name: 'alt.png', kind: 'file', visible: true },
          { id: 'f_vid_1', real_path: mp4Path, original_name: 'shot.mp4', kind: 'file', visible: true },
        ],
      };
    };

    const ambiguous = await resolveMediaSource(
      { assetId: 'lib_hero' },
      { workspaceId: env.workspaceId, materialType: 'image', assetsStore: env.assetsStore, fetchLibraryDetail },
    );
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.error, 'ambiguous-asset');

    const singleVideo = await resolveMediaSource(
      { assetId: 'lib_hero' },
      { workspaceId: env.workspaceId, materialType: 'video', assetsStore: env.assetsStore, fetchLibraryDetail },
    );
    assert.equal(singleVideo.ok, true);
    assert.equal(singleVideo.data.assetId, 'lib_hero');
    assert.equal(singleVideo.data.fileId, 'f_vid_1');
    assert.equal(singleVideo.data.mimeType, 'video/mp4');

    const explicitFile = await resolveMediaSource(
      { assetId: 'lib_hero', fileId: 'f_img_2' },
      { workspaceId: env.workspaceId, materialType: 'image', assetsStore: env.assetsStore, fetchLibraryDetail },
    );
    assert.equal(explicitFile.ok, true);
    assert.equal(explicitFile.data.assetId, 'lib_hero');
    assert.equal(explicitFile.data.fileId, 'f_img_2');
    assert.equal(explicitFile.data.mediaAssets[0].assetId, 'lib_hero');
    assert.equal(explicitFile.data.mediaAssets[0].fileId, 'f_img_2');
  } finally {
    env.cleanup();
    rmSync(srcDir, { recursive: true, force: true });
  }
});
