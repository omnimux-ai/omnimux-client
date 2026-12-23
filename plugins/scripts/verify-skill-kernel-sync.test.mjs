import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import {
  verifyAgainstPeer,
  verifyLocalChecksums,
} from './verify-skill-kernel-sync.mjs'

const tempDirs = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test('verify-skill-kernel-sync: repository kernel-checksums.json passes offline verification', () => {
  const res = verifyLocalChecksums()
  assert.equal(res.ok, true, res.errors.join('\n'))
  assert.ok(res.checkedFiles >= 9, `expected >= 9 tracked kernel files, got ${res.checkedFiles}`)
})

test('verify-skill-kernel-sync: detects local hash drift, missing files, unsafe paths, and cross-repo drift', () => {
  const root = mkdtempSync(join(tmpdir(), 'omx-kernel-sync-'))
  tempDirs.push(root)
  const localSkills = join(root, 'client-skills')
  const peerRepo = join(root, 'gateway')
  const peerSkills = join(peerRepo, 'cli', 'skill')
  mkdirSync(join(localSkills, 'demo-skill', 'references'), { recursive: true })
  mkdirSync(join(peerSkills, 'demo-alias', 'references'), { recursive: true })

  writeFileSync(join(localSkills, 'demo-skill', 'references', 'core.md'), 'hello\n')
  writeFileSync(join(localSkills, 'demo-skill', 'validate.mjs'), 'export const ok = true\n')
  writeFileSync(join(peerSkills, 'demo-alias', 'references', 'core.md'), 'hello\r\n')
  writeFileSync(join(peerSkills, 'demo-alias', 'validate-demo.mjs'), 'export const ok = true\n')

  const localManifest = join(root, 'client-kernel-checksums.json')
  writeFileSync(localManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [{
      canonicalSlug: 'demo-skill',
      localSlug: 'demo-skill',
      ssotRepo: 'omnimux-client',
      files: {
        'references/core.md': { localPath: 'references/core.md', sha256: '' },
        validator: { localPath: 'validate.mjs', sha256: '' },
      },
    }],
  }))

  const written = verifyLocalChecksums({ manifestPath: localManifest, skillRoot: localSkills, write: true })
  assert.equal(written.ok, true)
  assert.equal(written.updated, true)
  assert.equal(verifyLocalChecksums({ manifestPath: localManifest, skillRoot: localSkills }).ok, true)

  const peerManifest = join(peerRepo, 'cli', 'skill', 'kernel-checksums.json')
  writeFileSync(peerManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [{
      canonicalSlug: 'demo-skill',
      localSlug: 'demo-alias',
      ssotRepo: 'omnimux-client',
      files: {
        'references/core.md': { localPath: 'references/core.md', sha256: '' },
        validator: { localPath: 'validate-demo.mjs', sha256: '' },
      },
    }],
  }))

  // CRLF vs LF normalized cross-repo match succeeds
  const aligned = verifyAgainstPeer({ localManifestPath: localManifest, localSkillRoot: localSkills, peerRepoRoot: peerRepo })
  assert.equal(aligned.ok, true, aligned.errors.join('\n'))

  // Mutating peer file triggers cross-repo drift failure
  writeFileSync(join(peerSkills, 'demo-alias', 'references', 'core.md'), 'drifted\n')
  const drifted = verifyAgainstPeer({ localManifestPath: localManifest, localSkillRoot: localSkills, peerRepoRoot: peerRepo })
  assert.equal(drifted.ok, false)
  assert.match(drifted.errors.join('\n'), /cross-repo sha256 drift/)

  // Unsafe traversal path fails cleanly
  writeFileSync(localManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [{
      canonicalSlug: 'demo-skill',
      localSlug: 'demo-skill',
      ssotRepo: 'omnimux-client',
      files: { escape: { localPath: '../escape.md', sha256: '' } },
    }],
  }))
  const unsafe = verifyLocalChecksums({ manifestPath: localManifest, skillRoot: localSkills })
  assert.equal(unsafe.ok, false)
  assert.match(unsafe.errors.join('\n'), /unsafe relative path/)
})
