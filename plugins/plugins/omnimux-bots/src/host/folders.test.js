import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkDirectoryOverlap, cleanExtraDirs, cleanWorkDir, isGuardedDataDir, realBeyond, within } from './folders.js'

const makeTempDir = (prefix) => mkdtempSync(join(tmpdir(), prefix))

test('realBeyond resolves symlinks for both existing and uncreated leaf paths', async t => {
  const root = makeTempDir('omx-folders-')
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const realTarget = join(root, 'real-target')
  mkdirSync(realTarget, { recursive: true })
  const linkPath = join(root, 'link-target')
  symlinkSync(realTarget, linkPath)

  const resolvedExisting = await realBeyond(linkPath)
  const resolvedNested = await realBeyond(join(linkPath, 'nested', 'leaf'))
  const canonicalReal = await realBeyond(realTarget)

  assert.equal(resolvedExisting, canonicalReal)
  assert.equal(resolvedNested, join(canonicalReal, 'nested', 'leaf'))
})

test('within handles parent/child boundaries cleanly', () => {
  assert.equal(within('/a/b/c', '/a/b'), true)
  assert.equal(within('/a/b', '/a/b'), true)
  assert.equal(within('/a/bc', '/a/b'), false)
  if (process.platform === 'darwin' || process.platform === 'win32') {
    assert.equal(within('/A/B/c', '/a/b'), true)
  }
})

test('cleanWorkDir and isGuardedDataDir block guarded DSH data dirs and files', async t => {
  const root = makeTempDir('omx-guarded-')
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dshHome = join(root, 'dsh-home')
  const teamDir = join(dshHome, 'bot-team')
  const externalDir = join(root, 'project')
  const filePath = join(root, 'plain.txt')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(externalDir, { recursive: true })
  writeFileSync(filePath, 'hello')

  assert.equal(await isGuardedDataDir(dshHome, { dataRoots: [dshHome], teamDir }), true)
  assert.equal(await isGuardedDataDir(join(dshHome, 'secrets'), { dataRoots: [dshHome], teamDir }), true)
  assert.equal(await isGuardedDataDir(teamDir, { dataRoots: [dshHome], teamDir }), false)
  assert.equal(await isGuardedDataDir(externalDir, { dataRoots: [dshHome], teamDir }), false)

  await assert.rejects(() => cleanWorkDir('relative/path', { teamDir, dataRoots: [dshHome] }), { code: 'invalid' })
  await assert.rejects(() => cleanWorkDir(filePath, { teamDir, dataRoots: [dshHome] }), { code: 'invalid' })
  await assert.rejects(() => cleanWorkDir(dshHome, { teamDir, dataRoots: [dshHome] }), { code: 'forbidden' })
  assert.equal(await cleanWorkDir(teamDir, { teamDir, dataRoots: [dshHome] }), undefined)
  assert.equal(await cleanWorkDir(externalDir, { teamDir, dataRoots: [dshHome] }), await realBeyond(externalDir))
})

test('cleanExtraDirs deduplicates and enforces MAX_EXTRA_DIRS = 8', async t => {
  const root = makeTempDir('omx-extras-')
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dirs = Array.from({ length: 9 }, (_, i) => {
    const dir = join(root, `dir-${i}`)
    mkdirSync(dir, { recursive: true })
    return dir
  })

  const eight = await cleanExtraDirs([...dirs.slice(0, 8), dirs[0]], { dataRoots: [join(root, 'dsh')] })
  assert.equal(eight.length, 8)
  await assert.rejects(() => cleanExtraDirs(dirs, { dataRoots: [join(root, 'dsh')] }), { code: 'limit' })
})

test('checkDirectoryOverlap enforces bidirectional isolation against private Bots and privateArchives', async t => {
  const root = makeTempDir('omx-overlap-')
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const privDir = join(root, 'private-vault')
  const pubDir = join(root, 'public-proj')
  const archivedDir = join(root, 'archived-priv')
  mkdirSync(join(privDir, 'sub'), { recursive: true })
  mkdirSync(join(pubDir, 'sub'), { recursive: true })
  mkdirSync(join(archivedDir, 'sub'), { recursive: true })

  const bots = {
    'bot-priv': { id: 'bot-priv', name: 'Vault', private: true, workDir: privDir, extraDirs: [] },
    'bot-pub': { id: 'bot-pub', name: 'Writer', workDir: pubDir, extraDirs: [] },
  }
  const privateArchives = [{ id: 'old-priv', name: 'OldVault', workDir: archivedDir }]

  // Non-private Bot cannot overlap active private Bot (parent or child)
  await assert.rejects(() => checkDirectoryOverlap({ dir: join(privDir, 'sub'), isPrivate: false, bots, privateArchives }), { code: 'conflict' })
  await assert.rejects(() => checkDirectoryOverlap({ dir: root, isPrivate: false, bots, privateArchives }), { code: 'conflict' })

  // Non-private Bot cannot overlap privateArchives
  await assert.rejects(() => checkDirectoryOverlap({ dir: join(archivedDir, 'sub'), isPrivate: false, bots, privateArchives }), { code: 'conflict' })

  // Private Bot cannot overlap existing non-private Bot
  await assert.rejects(() => checkDirectoryOverlap({ dir: join(pubDir, 'sub'), isPrivate: true, bots, privateArchives }), { code: 'conflict' })
  await assert.rejects(() => checkDirectoryOverlap({ dir: root, isPrivate: true, bots, privateArchives }), { code: 'conflict' })

  // Disjoint folder succeeds for both
  const cleanDir = join(root, 'disjoint')
  mkdirSync(cleanDir, { recursive: true })
  await checkDirectoryOverlap({ dir: cleanDir, isPrivate: false, bots, privateArchives })
  await checkDirectoryOverlap({ dir: cleanDir, isPrivate: true, bots, privateArchives })
})

test('checkDirectoryOverlap resolves workspaceId-only Bots when checking private Bot overlap', async t => {
  const root = makeTempDir('omx-overlap-ws-')
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const wsDir = join(root, 'ws-only-dir')
  const privSub = join(wsDir, 'priv-sub')
  mkdirSync(privSub, { recursive: true })

  const bots = {
    'bot-ws': { id: 'bot-ws', name: 'WsBot', workspaceId: 'ws-only', extraDirs: [] },
  }
  await assert.rejects(
    () => checkDirectoryOverlap({
      dir: privSub,
      isPrivate: true,
      bots,
      resolveWorkspacePath: id => (id === 'ws-only' ? wsDir : undefined),
    }),
    { code: 'conflict' },
  )
})
