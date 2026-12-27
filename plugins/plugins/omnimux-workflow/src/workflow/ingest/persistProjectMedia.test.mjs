import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProjectAssetsStore } from '../workspace/ProjectAssetsStore.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';
import { createProjectMediaPersister } from './persistProjectMedia.ts';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);

const MP4_ISOM_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
  0x00, 0x00, 0x00, 0x08, 0x66, 0x72, 0x65, 0x65,
]);

const LARGE_ENOUGH_STATFS = () => ({ bavail: 10_000_000, bsize: 4096 });

function makeFixture(t, opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'persist-project-media-'));
  const projectRoot = join(root, 'project');
  const stagingDir = join(root, 'staging');
  const workspacesDir = join(root, 'workspaces');
  mkdirSync(projectRoot, { recursive: true });
  mkdirSync(stagingDir, { recursive: true });
  mkdirSync(workspacesDir, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const wsId = 'ws_persist_1';
  mkdirSync(join(workspacesDir, wsId), { recursive: true });
  writeFileSync(join(workspacesDir, wsId, 'canvas.json'), JSON.stringify({ id: wsId, nodes: [], edges: [] }));
  const assetsStore = createProjectAssetsStore({
    workspacesDir,
    resolveProjectRoot: (id) => (id === wsId ? { path: projectRoot } : null),
  });
  const persist = createProjectMediaPersister({
    resolveProjectRoot: (id) => (id === wsId && !opts.unbound ? { path: projectRoot } : null),
    assetsStore,
    statfs: opts.statfs ?? LARGE_ENOUGH_STATFS,
  });
  return { root, projectRoot, stagingDir, wsId, assetsStore, persist };
}

test('moves file into assets/imported and artifacts/subdir, records digest, and unlinks staging', async (t) => {
  const { projectRoot, stagingDir, wsId, assetsStore, persist } = makeFixture(t);
  const srcImg = join(stagingDir, 'cover.png');
  writeFileSync(srcImg, PNG_BYTES);
  const expectedSha = createHash('sha256').update(PNG_BYTES).digest('hex');

  const imported = await persist({
    workspaceId: wsId,
    sourcePath: srcImg,
    mode: 'move',
    bucket: 'imported',
    materialType: 'image',
    filename: 'cover.png',
  });
  assert.ok(imported);
  assert.equal(existsSync(srcImg), false, 'move mode must remove staging file');
  assert.match(imported.relativePath, /^assets\/imported\/cover\.png$/);
  assert.equal(imported.relPath, imported.relativePath);
  assert.equal(imported.sha256, expectedSha);
  assert.equal(imported.mimeType, 'image/png');
  assert.equal(imported.sizeBytes, PNG_BYTES.length);
  assert.ok(imported.assetId);
  assert.ok(imported.url.includes(`rel=${encodeURIComponent(imported.relativePath)}`));
  assert.ok(imported.url.includes(`rev=sha256%3A${expectedSha}`));
  assert.deepEqual(readFileSync(join(projectRoot, imported.relativePath)), PNG_BYTES);

  const srcFrame = join(stagingDir, 'shot_1.png');
  writeFileSync(srcFrame, PNG_BYTES);
  const artifact = await persist({
    workspaceId: wsId,
    sourcePath: srcFrame,
    mode: 'copy',
    bucket: 'artifacts',
    subdir: 'storyboard/tbl_1',
    materialType: 'image',
    filename: 'shot_1.png',
  });
  assert.ok(artifact);
  assert.equal(existsSync(srcFrame), true, 'copy mode must keep source file');
  assert.match(artifact.relativePath, /^artifacts\/storyboard\/tbl_1\/shot_1\.png$/);
  assert.equal(assetsStore.get(wsId).items.length, 2);
});

test('dedupes identical content inside the same bucket and unlinks staging on move', async (t) => {
  const { stagingDir, wsId, assetsStore, persist } = makeFixture(t);
  const firstSrc = join(stagingDir, 'a.png');
  const secondSrc = join(stagingDir, 'b.png');
  writeFileSync(firstSrc, PNG_BYTES);
  writeFileSync(secondSrc, PNG_BYTES);

  const first = await persist({
    workspaceId: wsId,
    sourcePath: firstSrc,
    mode: 'move',
    bucket: 'imported',
    materialType: 'image',
    filename: 'a.png',
  });
  const second = await persist({
    workspaceId: wsId,
    sourcePath: secondSrc,
    mode: 'move',
    bucket: 'imported',
    materialType: 'image',
    filename: 'b.png',
  });

  assert.equal(second.assetId, first.assetId);
  assert.equal(second.relativePath, first.relativePath);
  assert.equal(existsSync(secondSrc), false);
  assert.equal(assetsStore.get(wsId).items.length, 1);
});

test('handles TikTok-style MP4 ftyp=isom container with audio/mp4 hint or .m4a extension', async (t) => {
  const { stagingDir, wsId, persist } = makeFixture(t);
  const srcAudio = join(stagingDir, 'bgm.m4a');
  writeFileSync(srcAudio, MP4_ISOM_BYTES);

  const saved = await persist({
    workspaceId: wsId,
    sourcePath: srcAudio,
    mode: 'move',
    bucket: 'imported',
    materialType: 'audio',
    filename: 'bgm.m4a',
    mimeType: 'audio/mp4',
  });
  assert.ok(saved);
  assert.equal(saved.mimeType, 'audio/mp4');
  assert.ok(saved.relativePath.endsWith('.m4a'));
});

test('rejects symlinks, traversal subdirs, imported subdirs, spoofed HTML/SVG/UTF-16 BOM, and low disk space', async (t) => {
  const { root, projectRoot, stagingDir, wsId, persist } = makeFixture(t);
  const validSrc = join(stagingDir, 'real.png');
  writeFileSync(validSrc, PNG_BYTES);

  const linkSrc = join(stagingDir, 'link.png');
  symlinkSync(validSrc, linkSrc);
  await assert.rejects(
    () => persist({ workspaceId: wsId, sourcePath: linkSrc, bucket: 'imported', materialType: 'image', filename: 'link.png' }),
    (err) => err instanceof WorkflowStoreError && err.code === 'not-a-file',
  );

  await assert.rejects(
    () => persist({ workspaceId: wsId, sourcePath: validSrc, bucket: 'artifacts', subdir: '../escape', materialType: 'image', filename: 'x.png' }),
    (err) => err instanceof WorkflowStoreError && err.code === 'path-denied',
  );

  await assert.rejects(
    () => persist({ workspaceId: wsId, sourcePath: validSrc, bucket: 'imported', subdir: 'nested', materialType: 'image', filename: 'x.png' }),
    (err) => err instanceof WorkflowStoreError && err.code === 'path-denied',
  );

  const badPayloads = [
    ['fake-html.png', Buffer.from('<!doctype html><html><body>no</body></html>')],
    ['fake-svg.png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['fake-bom.png', Buffer.from([0xff, 0xfe, 0x3c, 0x00, 0x73, 0x00])],
  ];
  for (const [name, bytes] of badPayloads) {
    const src = join(stagingDir, name);
    writeFileSync(src, bytes);
    await assert.rejects(
      () => persist({ workspaceId: wsId, sourcePath: src, bucket: 'imported', materialType: 'image', filename: name }),
      (err) => err instanceof WorkflowStoreError && err.code === 'unsupported-media',
    );
  }

  // Symlink inside target directory rejected
  const outsideDir = join(root, 'outside');
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(join(projectRoot, 'assets'), { recursive: true });
  symlinkSync(outsideDir, join(projectRoot, 'assets', 'imported'));
  await assert.rejects(
    () => persist({ workspaceId: wsId, sourcePath: validSrc, bucket: 'imported', materialType: 'image', filename: 'real.png' }),
  );

  // Disk headroom failure
  const lowDisk = makeFixture(t, { statfs: () => ({ bavail: 100, bsize: 1024 }) });
  const lowSrc = join(lowDisk.stagingDir, 'disk.png');
  writeFileSync(lowSrc, PNG_BYTES);
  await assert.rejects(
    () => lowDisk.persist({ workspaceId: lowDisk.wsId, sourcePath: lowSrc, bucket: 'imported', materialType: 'image', filename: 'disk.png' }),
    (err) => err instanceof WorkflowStoreError && err.code === 'disk-space-insufficient',
  );
});

test('returns null cleanly without removing source when workspace has no bound project root', async (t) => {
  const { stagingDir, wsId, persist } = makeFixture(t, { unbound: true });
  const src = join(stagingDir, 'keep.png');
  writeFileSync(src, PNG_BYTES);
  const res = await persist({ workspaceId: wsId, sourcePath: src, mode: 'move', bucket: 'imported', materialType: 'image', filename: 'keep.png' });
  assert.equal(res, null);
  assert.equal(existsSync(src), true);
});
