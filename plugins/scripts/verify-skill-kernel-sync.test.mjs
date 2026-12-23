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
  assert.ok(res.checkedFiles >= 43, `expected >= 43 tracked kernel files, got ${res.checkedFiles}`)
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

test('verify-skill-kernel-sync: rejects unsafe slugs, peer traversal, Windows drive paths, duplicate slugs, and invalid peer schema', () => {
  const root = mkdtempSync(join(tmpdir(), 'omx-kernel-sec-'))
  tempDirs.push(root)
  const localSkills = join(root, 'client-skills')
  const peerRepo = join(root, 'gateway')
  const peerSkills = join(peerRepo, 'cli', 'skill')
  mkdirSync(join(localSkills, 'demo-skill', 'references'), { recursive: true })
  mkdirSync(join(peerSkills, 'demo-alias', 'references'), { recursive: true })
  writeFileSync(join(localSkills, 'demo-skill', 'references', 'core.md'), 'hello\n')
  writeFileSync(join(peerSkills, 'demo-alias', 'references', 'core.md'), 'hello\n')

  const localManifest = join(root, 'client-kernel-checksums.json')
  const peerManifest = join(peerRepo, 'cli', 'skill', 'kernel-checksums.json')

  const validLocalEntry = {
    canonicalSlug: 'demo-skill',
    localSlug: 'demo-skill',
    ssotRepo: 'omnimux-client',
    files: { 'references/core.md': { localPath: 'references/core.md', sha256: '' } },
  }

  // 1. Unsafe localSlug (traversal / nested separator)
  for (const badSlug of ['../../etc', 'nested/slug']) {
    writeFileSync(localManifest, JSON.stringify({
      schemaVersion: 1,
      kernels: [{ ...validLocalEntry, localSlug: badSlug }],
    }))
    const res = verifyLocalChecksums({ manifestPath: localManifest, skillRoot: localSkills })
    assert.equal(res.ok, false)
    assert.match(res.errors.join('\n'), /unsafe skill slug/)
  }

  // 2. Windows drive-letter localPath
  writeFileSync(localManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [{
      ...validLocalEntry,
      files: { 'references/core.md': { localPath: 'C:/Windows/win.ini', sha256: '' } },
    }],
  }))
  const winDrive = verifyLocalChecksums({ manifestPath: localManifest, skillRoot: localSkills })
  assert.equal(winDrive.ok, false)
  assert.match(winDrive.errors.join('\n'), /unsafe relative path/)

  // 3. Duplicate canonicalSlug in local manifest
  writeFileSync(localManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [validLocalEntry, { ...validLocalEntry, localSlug: 'other-skill' }],
  }))
  const dupLocal = verifyLocalChecksums({ manifestPath: localManifest, skillRoot: localSkills })
  assert.equal(dupLocal.ok, false)
  assert.match(dupLocal.errors.join('\n'), /duplicate canonicalSlug/)

  // Restore valid written local manifest for peer validation checks
  writeFileSync(localManifest, JSON.stringify({ schemaVersion: 1, kernels: [validLocalEntry] }))
  const wrote = verifyLocalChecksums({ manifestPath: localManifest, skillRoot: localSkills, write: true })
  assert.equal(wrote.ok, true)

  // 4. Invalid peer manifest schema
  writeFileSync(peerManifest, JSON.stringify({ schemaVersion: 2, kernels: 'bad' }))
  const badSchema = verifyAgainstPeer({ localManifestPath: localManifest, localSkillRoot: localSkills, peerRepoRoot: peerRepo })
  assert.equal(badSchema.ok, false)
  assert.match(badSchema.errors.join('\n'), /invalid peer kernel-checksums\.json schema/)

  // 5. Duplicate canonicalSlug in peer manifest
  const validPeerEntry = {
    canonicalSlug: 'demo-skill',
    localSlug: 'demo-alias',
    ssotRepo: 'omnimux-client',
    files: { 'references/core.md': { localPath: 'references/core.md', sha256: '' } },
  }
  writeFileSync(peerManifest, JSON.stringify({ schemaVersion: 1, kernels: [validPeerEntry, validPeerEntry] }))
  const dupPeer = verifyAgainstPeer({ localManifestPath: localManifest, localSkillRoot: localSkills, peerRepoRoot: peerRepo })
  assert.equal(dupPeer.ok, false)
  assert.match(dupPeer.errors.join('\n'), /peer: duplicate canonicalSlug/)

  // 6. Unsafe peer localSlug & localPath
  writeFileSync(peerManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [{ ...validPeerEntry, localSlug: '../../etc' }],
  }))
  const badPeerSlug = verifyAgainstPeer({ localManifestPath: localManifest, localSkillRoot: localSkills, peerRepoRoot: peerRepo })
  assert.equal(badPeerSlug.ok, false)
  assert.match(badPeerSlug.errors.join('\n'), /unsafe skill slug/)

  writeFileSync(peerManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [{
      ...validPeerEntry,
      files: { 'references/core.md': { localPath: '../../../etc/passwd', sha256: '' } },
    }],
  }))
  const badPeerPath = verifyAgainstPeer({ localManifestPath: localManifest, localSkillRoot: localSkills, peerRepoRoot: peerRepo })
  assert.equal(badPeerPath.ok, false)
  assert.match(badPeerPath.errors.join('\n'), /unsafe relative path/)
})

test('verify-skill-kernel-sync: supports allowlisted localRoot=skills, rejects disallowed localRoot, and allows ..foo.md filename', () => {
  const root = mkdtempSync(join(tmpdir(), 'omx-kernel-root-'))
  tempDirs.push(root)
  const marketRoot = join(root, 'omnimux-market')
  const catalogSkills = join(marketRoot, 'catalog', 'skills')
  const internalSkills = join(marketRoot, 'skills')
  const peerRepo = join(root, 'gateway')
  const peerSkills = join(peerRepo, 'cli', 'skill')
  mkdirSync(join(catalogSkills, 'dot-demo', 'references'), { recursive: true })
  mkdirSync(join(internalSkills, 'pkg-skill', 'references'), { recursive: true })
  mkdirSync(join(peerSkills, 'dot-demo', 'references'), { recursive: true })
  mkdirSync(join(peerSkills, 'pkg-peer', 'references'), { recursive: true })
  writeFileSync(join(catalogSkills, 'dot-demo', 'references', '..notes.md'), 'dotfile-ok\n')
  writeFileSync(join(internalSkills, 'pkg-skill', 'references', 'kernel.md'), 'pkg-kernel\n')
  writeFileSync(join(peerSkills, 'dot-demo', 'references', '..notes.md'), 'dotfile-ok\n')
  writeFileSync(join(peerSkills, 'pkg-peer', 'references', 'kernel.md'), 'pkg-kernel\n')

  const localManifest = join(root, 'client-kernel-checksums.json')
  writeFileSync(localManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [
      {
        canonicalSlug: 'dot-demo',
        localSlug: 'dot-demo',
        ssotRepo: 'omnimux-client',
        files: { 'references/..notes.md': { localPath: 'references/..notes.md', sha256: '' } },
      },
      {
        canonicalSlug: 'pkg-skill',
        localRoot: 'skills',
        localSlug: 'pkg-skill',
        ssotRepo: 'omnimux-client',
        files: { 'references/kernel.md': { localPath: 'references/kernel.md', sha256: '' } },
      },
    ],
  }))

  const written = verifyLocalChecksums({
    manifestPath: localManifest,
    skillRoot: catalogSkills,
    marketRoot,
    write: true,
  })
  assert.equal(written.ok, true, written.errors.join('\n'))
  assert.equal(written.updated, true)

  const peerManifest = join(peerRepo, 'cli', 'skill', 'kernel-checksums.json')
  writeFileSync(peerManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [
      {
        canonicalSlug: 'dot-demo',
        localSlug: 'dot-demo',
        ssotRepo: 'omnimux-client',
        files: { 'references/..notes.md': { localPath: 'references/..notes.md', sha256: '' } },
      },
      {
        canonicalSlug: 'pkg-skill',
        localSlug: 'pkg-peer',
        ssotRepo: 'omnimux-client',
        files: { 'references/kernel.md': { localPath: 'references/kernel.md', sha256: '' } },
      },
    ],
  }))

  const synced = verifyAgainstPeer({
    localManifestPath: localManifest,
    localSkillRoot: catalogSkills,
    localMarketRoot: marketRoot,
    peerRepoRoot: peerRepo,
  })
  assert.equal(synced.ok, true, synced.errors.join('\n'))

  writeFileSync(localManifest, JSON.stringify({
    schemaVersion: 1,
    kernels: [{
      canonicalSlug: 'bad-root',
      localRoot: '../outside',
      localSlug: 'pkg-skill',
      ssotRepo: 'omnimux-client',
      files: { 'references/kernel.md': { localPath: 'references/kernel.md', sha256: '' } },
    }],
  }))
  const badRoot = verifyLocalChecksums({
    manifestPath: localManifest,
    skillRoot: catalogSkills,
    marketRoot,
  })
  assert.equal(badRoot.ok, false)
  assert.match(badRoot.errors.join('\n'), /disallowed localRoot/)
})
