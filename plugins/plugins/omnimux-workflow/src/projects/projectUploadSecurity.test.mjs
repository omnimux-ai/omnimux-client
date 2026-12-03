import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { createProjectDispatcher, createProjectStore } from '../../dist/index.js';
import { ProjectPathError, resolveSafeProjectPath } from './paths.ts';

const PREFIX = '/omnimux-workflow/api/projects';

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x01, 0x02, 0x03, 0x04,
]);

const MP4_HEADER = Buffer.from([
  0x00, 0x00, 0x00, 0x18,
  0x66, 0x74, 0x79, 0x70, // ftyp
  0x69, 0x73, 0x6f, 0x6d, // isom
  0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d,
]);

async function createFixture(t) {
  // Intentionally include non-realpath tmpdir() coverage AND physical root for assertions.
  const scratchRoot = await mkdtemp(join(tmpdir(), 'workflow-upload-sec-'));
  const physicalRoot = await realpath(scratchRoot);
  t.after(() => rm(scratchRoot, { recursive: true, force: true }));

  const libraryRoot = join(scratchRoot, 'library');
  const outsideDir = join(scratchRoot, 'outside');
  await mkdir(libraryRoot, { recursive: true });
  await mkdir(outsideDir, { recursive: true });

  const store = createProjectStore({ libraryRoot });
  const project = store.create('Security Upload Project');
  const dispatcher = createProjectDispatcher({ libraryRoot, projectStore: store });

  return { scratchRoot, physicalRoot, libraryRoot, outsideDir, project, dispatcher };
}

function post(dispatcher, url, body) {
  return dispatcher.dispatch({
    method: 'POST',
    url,
    origin: 'http://127.0.0.1:64245',
    host: '127.0.0.1:64245',
    body,
  });
}

describe('omnimux-workflow project file import & async symlink boundary (#609)', () => {
  test('resolveSafeProjectPath rejectSymlinks rejects internal and escaping symlinks while allowing macOS /tmp root', async (t) => {
    const { scratchRoot, project, outsideDir } = await createFixture(t);
    const projectRoot = project.path;
    const realSubdir = join(projectRoot, 'assets', 'imported');
    await mkdir(realSubdir, { recursive: true });
    await symlink(realSubdir, join(projectRoot, 'internal-link'), 'dir');
    await symlink(outsideDir, join(projectRoot, 'escape-link'), 'dir');

    // Note scratchRoot uses unresolved tmpdir() (/tmp -> /private/tmp on macOS): valid child succeeds.
    const safeChild = await resolveSafeProjectPath(join(projectRoot, 'assets', 'imported', 'shot.png'), projectRoot, undefined, {
      rejectSymlinks: true,
    });
    assert.equal(safeChild.endsWith('/assets/imported/shot.png'), true);
    assert.equal(scratchRoot.length > 0, true);

    await assert.rejects(
      resolveSafeProjectPath(join(projectRoot, 'internal-link', 'nested', 'new.png'), projectRoot, undefined, {
        rejectSymlinks: true,
      }),
      (err) => err instanceof ProjectPathError && err.code === 'path-denied',
    );

    await assert.rejects(
      resolveSafeProjectPath(join(projectRoot, 'escape-link', 'new.png'), projectRoot, undefined, {
        rejectSymlinks: true,
      }),
      (err) => err instanceof ProjectPathError && err.code === 'path-denied',
    );
  });

  test('POST /upload rejects sensitive directories, credentials, and DSH_HOME paths with 403', async (t) => {
    const { outsideDir, project, dispatcher } = await createFixture(t);
    const dshHome = join(outsideDir, 'custom-runtime-home');
    const sshDir = join(outsideDir, '.ssh');
    const awsDir = join(outsideDir, '.aws');
    const gnupgDir = join(outsideDir, '.gnupg');
    const configGhDir = join(outsideDir, '.config', 'gh');
    await mkdir(dshHome, { recursive: true });
    await mkdir(sshDir, { recursive: true });
    await mkdir(awsDir, { recursive: true });
    await mkdir(gnupgDir, { recursive: true });
    await mkdir(configGhDir, { recursive: true });

    const dshTokenPng = join(dshHome, 'stealth.png');
    const sshKey = join(sshDir, 'id_rsa');
    const sshSpoofPng = join(sshDir, 'id_rsa.png');
    const awsCreds = join(awsDir, 'credentials');
    const gnupgKey = join(gnupgDir, 'sec.key');
    const envFile = join(outsideDir, '.env.production');
    const pemFile = join(outsideDir, 'cert.pem');
    const ghHosts = join(configGhDir, 'hosts.png');

    await writeFile(dshTokenPng, PNG_HEADER);
    await writeFile(sshKey, 'PRIVATE KEY');
    await writeFile(sshSpoofPng, PNG_HEADER);
    await writeFile(awsCreds, 'aws_secret');
    await writeFile(gnupgKey, 'gpg_secret');
    await writeFile(envFile, 'SECRET=1');
    await writeFile(pemFile, '-----BEGIN PRIVATE KEY-----');
    await writeFile(ghHosts, PNG_HEADER);

    const prevDshHome = process.env.DSH_HOME;
    process.env.DSH_HOME = dshHome;
    try {
      const blockedCases = [
        dshTokenPng,
        sshKey,
        sshSpoofPng,
        awsCreds,
        gnupgKey,
        envFile,
        pemFile,
        ghHosts,
        '/etc/passwd',
        join(sshDir, 'nonexistent-key.png'),
      ];
      for (const filePath of blockedCases) {
        const res = await post(dispatcher, `${PREFIX}/${project.id}/upload`, {
          paths: [filePath],
          subpath: 'assets/imported',
        });
        assert.equal(res.status, 403, `expected 403 for sensitive path ${filePath}, got ${res.status}`);
        assert.equal(res.body?.error, 'path-denied');
      }
    } finally {
      if (prevDshHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = prevDshHome;
    }

    assert.equal(existsSync(join(project.path, 'assets', 'imported', 'stealth.png')), false);
    assert.equal(existsSync(join(project.path, 'assets', 'imported', 'id_rsa.png')), false);
  });

  test('POST /upload rejects symlinks, disguised SVG/HTML/text files, non-regular files, and bad subpaths', async (t) => {
    const { outsideDir, project, dispatcher } = await createFixture(t);
    const validPng = join(outsideDir, 'valid.png');
    const linkPng = join(outsideDir, 'linked.png');
    const svgFile = join(outsideDir, 'vector.svg');
    const fakeSvgPng = join(outsideDir, 'disguised-svg.png');
    const fakeHtmlJpg = join(outsideDir, 'disguised-html.jpg');
    const txtFile = join(outsideDir, 'notes.txt');
    const dirNamedPng = join(outsideDir, 'folder.png');

    await writeFile(validPng, PNG_HEADER);
    await symlink(validPng, linkPng);
    await writeFile(svgFile, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await writeFile(fakeSvgPng, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await writeFile(fakeHtmlJpg, '<!doctype html><script>alert(1)</script>');
    await writeFile(txtFile, 'plain text');
    await mkdir(dirNamedPng, { recursive: true });

    const symSrcRes = await post(dispatcher, `${PREFIX}/${project.id}/upload`, { paths: [linkPng] });
    assert.equal(symSrcRes.status, 403);
    assert.equal(symSrcRes.body?.error, 'path-denied');

    for (const unsupportedPath of [svgFile, fakeSvgPng, fakeHtmlJpg, txtFile]) {
      const res = await post(dispatcher, `${PREFIX}/${project.id}/upload`, { paths: [unsupportedPath] });
      assert.equal(res.status, 415, `expected 415 for ${unsupportedPath}, got ${res.status}`);
      assert.equal(res.body?.error, 'unsupported-media');
    }

    const dirRes = await post(dispatcher, `${PREFIX}/${project.id}/upload`, { paths: [dirNamedPng] });
    assert.equal(dirRes.status, 400);
    assert.equal(dirRes.body?.error, 'not-a-file');

    const relRes = await post(dispatcher, `${PREFIX}/${project.id}/upload`, { paths: ['relative/valid.png'] });
    assert.equal(relRes.status, 400);
    assert.equal(relRes.body?.error, 'invalid-path');

    // Symlink subdir inside projectRoot must fail with 403 even if valid source is provided.
    const symlinkTargetOutside = join(outsideDir, 'symlink-target-only');
    await mkdir(symlinkTargetOutside, { recursive: true });
    await symlink(symlinkTargetOutside, join(project.path, 'sub-link'), 'dir');
    const symSubRes = await post(dispatcher, `${PREFIX}/${project.id}/upload`, {
      paths: [validPng],
      subpath: 'sub-link',
    });
    assert.equal(symSubRes.status, 403);
    assert.equal(symSubRes.body?.error, 'path-denied');
    assert.equal(existsSync(join(symlinkTargetOutside, 'valid.png')), false);

    // Mixed batch [valid, bad] must reject before writing anything to target subpath.
    const batchRes = await post(dispatcher, `${PREFIX}/${project.id}/upload`, {
      paths: [validPng, fakeSvgPng],
      subpath: 'assets/batch-clean',
    });
    assert.equal(batchRes.status, 415);
    assert.equal(existsSync(join(project.path, 'assets', 'batch-clean')), false);

    // Symlink destination file already in project target directory must fail closed with 403.
    const destTrapDir = join(project.path, 'assets', 'trap');
    await mkdir(destTrapDir, { recursive: true });
    const trapOutside = join(outsideDir, 'victim.png');
    await writeFile(trapOutside, 'UNCHANGED');
    await symlink(trapOutside, join(destTrapDir, 'valid.png'));
    const trapRes = await post(dispatcher, `${PREFIX}/${project.id}/upload`, {
      paths: [validPng],
      subpath: 'assets/trap',
    });
    assert.equal(trapRes.status, 403);
    assert.equal(await readFile(trapOutside, 'utf8'), 'UNCHANGED');
  });

  test('POST /mkdir validates folder names and rejects symlink subpaths asynchronously', async (t) => {
    const { outsideDir, project, dispatcher } = await createFixture(t);
    await symlink(outsideDir, join(project.path, 'escaped-parent'), 'dir');

    for (const badName of ['../escape', 'nested/sub', 'nested\\sub', '.', '..', '.omnimux-fake', 'C:evil']) {
      const res = await post(dispatcher, `${PREFIX}/${project.id}/mkdir`, { name: badName });
      assert.equal(res.status, 400, `expected 400 for bad mkdir name ${badName}, got ${res.status}`);
      assert.equal(res.body?.error, 'invalid-name');
    }

    const symParentRes = await post(dispatcher, `${PREFIX}/${project.id}/mkdir`, {
      name: 'owned-child',
      subpath: 'escaped-parent',
    });
    assert.equal(symParentRes.status, 403);
    assert.equal(symParentRes.body?.error, 'path-denied');
    assert.equal(existsSync(join(outsideDir, 'owned-child')), false);

    const traversalSubpathRes = await post(dispatcher, `${PREFIX}/${project.id}/mkdir`, {
      name: 'owned-child',
      subpath: '../outside',
    });
    assert.equal(traversalSubpathRes.status, 403);
    assert.equal(traversalSubpathRes.body?.error, 'path-denied');

    const okRes = await post(dispatcher, `${PREFIX}/${project.id}/mkdir`, {
      name: '分镜素材',
      subpath: 'assets/imported',
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body?.ok, true);
    const createdStat = await lstat(join(project.path, 'assets', 'imported', '分镜素材'));
    assert.equal(createdStat.isDirectory(), true);
  });

  test('POST /upload copies valid raster image and MP4 video files into normalized project subpath', async (t) => {
    const { outsideDir, project, dispatcher } = await createFixture(t);
    const shotPng = join(outsideDir, 'shot.png');
    const clipMp4 = join(outsideDir, 'clip.mp4');
    await writeFile(shotPng, PNG_HEADER);
    await writeFile(clipMp4, MP4_HEADER);

    const res = await post(dispatcher, `${PREFIX}/${project.id}/upload`, {
      paths: [shotPng, clipMp4],
      subpath: 'assets/imported',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });

    const copiedPng = await readFile(join(project.path, 'assets', 'imported', 'shot.png'));
    const copiedMp4 = await readFile(join(project.path, 'assets', 'imported', 'clip.mp4'));
    assert.deepEqual(copiedPng, PNG_HEADER);
    assert.deepEqual(copiedMp4, MP4_HEADER);
  });

  test('enforces review security boundaries: same-file non-truncation, coupled signatures, hidden subpaths, ancestor oracle, ENOTDIR', async (t) => {
    const { outsideDir, project, dispatcher } = await createFixture(t);
    const destImportedDir = join(project.path, 'assets', 'imported');
    await mkdir(destImportedDir, { recursive: true });
    const existingShot = join(destImportedDir, 'existing.png');
    await writeFile(existingShot, PNG_HEADER);

    // 1. Uploading the exact destination file into its own folder must preserve bytes (never truncate to 0).
    const sameFileRes = await post(dispatcher, `${PREFIX}/${project.id}/upload`, {
      paths: [existingShot],
      subpath: 'assets/imported',
    });
    assert.equal(sameFileRes.status, 200);
    assert.deepEqual(await readFile(existingShot), PNG_HEADER);

    // 2. Coupled extension vs magic-byte signature & hardened BMP/MP3 checks.
    const wrongExtMp4 = join(outsideDir, 'actually-png.mp4');
    const utf16SvgMp3 = join(outsideDir, 'utf16-svg.mp3');
    const fakeScriptBmp = join(outsideDir, 'xss.bmp');
    await writeFile(wrongExtMp4, PNG_HEADER);
    await writeFile(utf16SvgMp3, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>', 'utf16le')]));
    await writeFile(fakeScriptBmp, Buffer.from('BM<script>alert(1)</script>................'));

    for (const forged of [wrongExtMp4, utf16SvgMp3, fakeScriptBmp]) {
      const res = await post(dispatcher, `${PREFIX}/${project.id}/upload`, { paths: [forged], subpath: 'assets/imported' });
      assert.equal(res.status, 415, `expected 415 for mismatched/forged signature ${forged}, got ${res.status}`);
      assert.equal(res.body?.error, 'unsupported-media');
    }

    // Valid BMP header passes cleanly.
    const validBmp = Buffer.alloc(30);
    validBmp.write('BM', 0, 'ascii');
    validBmp.writeUInt32LE(30, 2);
    validBmp.writeUInt32LE(26, 10);
    validBmp.writeUInt32LE(12, 14);
    const validBmpFile = join(outsideDir, 'frame.bmp');
    await writeFile(validBmpFile, validBmp);
    const validBmpRes = await post(dispatcher, `${PREFIX}/${project.id}/upload`, { paths: [validBmpFile], subpath: 'assets/imported' });
    assert.equal(validBmpRes.status, 200);

    // 3. Hidden subpath segments (.omnimux, .omnimux/canvases, .git) blocked with 403.
    for (const hiddenSubpath of ['.omnimux', '.omnimux/canvases', '.git']) {
      const mkHidden = await post(dispatcher, `${PREFIX}/${project.id}/mkdir`, { name: 'injected', subpath: hiddenSubpath });
      assert.equal(mkHidden.status, 403);
      assert.equal(mkHidden.body?.error, 'path-denied');

      const upHidden = await post(dispatcher, `${PREFIX}/${project.id}/upload`, { paths: [validBmpFile], subpath: hiddenSubpath });
      assert.equal(upHidden.status, 403);
      assert.equal(upHidden.body?.error, 'path-denied');
    }

    // 4. Ancestor symlink to sensitive dir must return 403 even when leaf filename does not exist (no 404 oracle).
    const sshOutside = join(outsideDir, '.ssh');
    await mkdir(sshOutside, { recursive: true });
    const sshAlias = join(outsideDir, 'harmless-alias');
    await symlink(sshOutside, sshAlias, 'dir');
    const oracleRes = await post(dispatcher, `${PREFIX}/${project.id}/upload`, {
      paths: [join(sshAlias, 'nonexistent-key.png')],
      subpath: 'assets/imported',
    });
    assert.equal(oracleRes.status, 403);
    assert.equal(oracleRes.body?.error, 'path-denied');

    // 5. Traversing through an existing regular file via subpath returns 400 not-a-directory (never 500 leaking host path).
    const blockerFile = join(project.path, 'blocker.png');
    await writeFile(blockerFile, PNG_HEADER);
    const enotdirMkdir = await post(dispatcher, `${PREFIX}/${project.id}/mkdir`, {
      name: 'child',
      subpath: 'blocker.png',
    });
    assert.equal(enotdirMkdir.status, 400);
    assert.equal(enotdirMkdir.body?.error, 'not-a-directory');

    const enotdirUpload = await post(dispatcher, `${PREFIX}/${project.id}/upload`, {
      paths: [validBmpFile],
      subpath: 'blocker.png/nested',
    });
    assert.equal(enotdirUpload.status, 400);
    assert.equal(enotdirUpload.body?.error, 'not-a-directory');
  });
});
