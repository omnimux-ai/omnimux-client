import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';
import {
  isPublicRemoteAudioUrl,
  resolveStrictAudioSource,
} from './resolveSafeAudioSource.ts';

let rootDir;
let workspacesDir;
let mediaDir;
let workspaceDir;
let validAudio;
let outsideAudio;
let escapingLink;
let importedAudio;

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'omnimux-audio-src-'));
  workspacesDir = join(rootDir, 'workspaces');
  mediaDir = join(rootDir, 'media');
  workspaceDir = join(workspacesDir, 'ws_ok');
  await mkdir(join(workspaceDir, 'audio'), { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  validAudio = join(workspaceDir, 'audio', 'voice.mp3');
  outsideAudio = join(rootDir, 'outside.mp3');
  escapingLink = join(workspaceDir, 'audio', 'escape.mp3');
  importedAudio = join(rootDir, 'imported.wav');
  await writeFile(validAudio, 'fake-mp3');
  await writeFile(outsideAudio, 'secret');
  await writeFile(importedAudio, 'imported-wav');
  await symlink(outsideAudio, escapingLink);
});

after(async () => {
  if (rootDir) await rm(rootDir, { recursive: true, force: true });
});

function makeDeps(extra = {}) {
  return {
    store: {
      workspacesDir,
      get: () => ({ id: 'ws_ok', nodes: [], edges: [] }),
      resolveProjectRoot: () => null,
    },
    mediaDir,
    ...extra,
  };
}

test('isPublicRemoteAudioUrl blocks loopback, private ranges, credentials, and non-http schemes', () => {
  assert.equal(isPublicRemoteAudioUrl('https://cdn.example.com/a.mp3'), true);
  assert.equal(isPublicRemoteAudioUrl('https://[2606:2800:220:1:248:1893:25c8:1946]/a.mp3'), true);
  for (const blocked of [
    'http://127.0.0.1:8080/a.mp3',
    'http://10.0.0.5/a.mp3',
    'http://172.16.0.1/a.mp3',
    'http://192.168.1.1/a.mp3',
    'http://169.254.169.254/a.mp3',
    'http://100.64.0.1/a.mp3',
    'http://0.0.0.0/a.mp3',
    'http://[::1]/a.mp3',
    'http://[::]/a.mp3',
    'http://[fc00::1]/a.mp3',
    'http://[fd12:3456::1]/a.mp3',
    'http://[fe80::1]/a.mp3',
    'http://[::ffff:127.0.0.1]/a.mp3',
    'http://[::ffff:169.254.169.254]/a.mp3',
    'http://[::ffff:192.168.1.1]/a.mp3',
    'http://[::ffff:10.0.0.1]/a.mp3',
    'http://[::ffff:172.16.0.1]/a.mp3',
    'http://[::ffff:100.64.0.1]/a.mp3',
    'http://[::ffff:0.0.0.0]/a.mp3',
    'http://[0:0:0:0:0:ffff:127.0.0.1]/a.mp3',
    'http://[::ffff:7f00:1]/a.mp3',
    'http://[::ffff:a9fe:a9fe]/a.mp3',
    'http://[::127.0.0.1]/a.mp3',
    'https://user:pass@example.com/a.mp3',
    'file:///etc/passwd',
  ]) {
    assert.equal(isPublicRemoteAudioUrl(blocked), false, `expected block for ${blocked}`);
  }
});

test('resolveStrictAudioSource rejects smuggling, escaping symlinks, and directory rel paths', async () => {
  const deps = makeDeps({
    resolveProjectFile: () => {
      throw new WorkflowStoreError('not-a-file', 'dir');
    },
  });

  const ok = await resolveStrictAudioSource(deps, 'ws_ok', 'a1', validAudio, { nodes: [] });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.pathOrUrl, await realpath(validAudio));

  for (const bad of [
    '/omnimux-workflow/media/a.mp3?path=/etc/passwd',
    'file:///etc/passwd',
    'http://127.0.0.1:9000/a.mp3',
    outsideAudio,
    escapingLink,
  ]) {
    const res = await resolveStrictAudioSource(deps, 'ws_ok', 'a1', bad, { nodes: [] });
    assert.equal(res.ok, false, `expected reject for ${bad}`);
    if (!res.ok) assert.equal(res.code, 'path-denied');
  }

  const dirRel = await resolveStrictAudioSource(
    deps,
    'ws_ok',
    'a1',
    '/omnimux-workflow/api/file?rel=audio',
    { nodes: [] },
  );
  assert.equal(dirRel.ok, false);
  if (!dirRel.ok) assert.equal(dirRel.code, 'path-denied');

  // Persisted imported node outside workspace is allowed when realPath matches node snapshot and is not a symlink.
  const realImported = await realpath(importedAudio);
  const persisted = await resolveStrictAudioSource(
    deps,
    'ws_ok',
    'a_imp',
    realImported,
    { nodes: [{ id: 'a_imp', data: { realPath: realImported } }] },
  );
  assert.equal(persisted.ok, true);
});
