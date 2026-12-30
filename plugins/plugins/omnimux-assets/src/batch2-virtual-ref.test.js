import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createArtifactStore } from './artifacts.js'
import { createLibraryStore } from './library.js'
import { createLibraryMediaProvider } from './media-provider.js'
import { resolveAssetsPaths } from './paths.js'
import { resolveAssetManagedMedia } from './resolve-local-video.js'
import { apply as applyAssets } from './index.js'

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xa7, 0x35, 0x81,
  0x84, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
])

test('assets resolve @角色/<name> and artifacts/ art_... via managed media provider', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'assets-vref-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const paths = {
    dir: root,
    filesDir: join(root, 'data', 'files'),
    artifactsDir: join(root, 'artifacts'),
    libraryFile: join(root, 'data', 'library.json'),
    artifactsFile: join(root, 'artifacts.json'),
    mappingsFile: join(root, 'data', 'mappings.json'),
    textVersionsDir: join(root, 'data', 'text-versions'),
  }
  mkdirSync(paths.filesDir, { recursive: true })
  mkdirSync(paths.artifactsDir, { recursive: true })

  const srcPng = join(root, 'linxiao.png')
  writeFileSync(srcPng, PNG)

  const library = createLibraryStore({ paths })
  const artifacts = createArtifactStore({ paths })
  const created = await library.add({ name: '林晓', type: 'character', files: [srcPng] })
  const art = artifacts.report(srcPng, { agent: 'tester', run_id: 'r1' }, '生成图')

  const byCite = resolveAssetManagedMedia({ library, artifacts, paths }, '@角色/林晓')
  assert.equal(byCite.ok, true)
  assert.equal(byCite.libraryAssetId, created.id)
  assert.equal(typeof byCite.path, 'string')

  const byArt = resolveAssetManagedMedia({ library, artifacts, paths }, `@asset/${art.id}`)
  assert.equal(byArt.ok, true)
  assert.equal(byArt.libraryAssetId, `artifact:${art.id}`)
  assert.equal(byArt.fileId, 'content')

  const provider = createLibraryMediaProvider({ library, artifacts, paths })
  const statArt = await provider.stat({ v: 1, scope: 'library-file', libraryAssetId: `artifact:${art.id}`, fileId: 'content' })
  assert.equal(statArt.status, 'ok')
  assert.equal(statArt.mimeType, 'image/png')
})

test('assets_create rejects unresolved virtual references instead of silently dropping them', async (t) => {
  const prevHome = process.env.DSH_HOME
  const tmpHome = realpathSync(mkdtempSync(join(tmpdir(), 'assets-create-vref-')))
  process.env.DSH_HOME = tmpHome
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(tmpHome, { recursive: true, force: true })
  })

  const tools = new Map()
  applyAssets({
    tools: { register: (def) => tools.set(def.name, def) },
    systemPrompt: { section: () => {} },
    get: (name) => name === 'mediaResolver'
      ? { async resolveReference() { return { ok: false, reason: 'not-found', message: 'missing ref' } } }
      : undefined,
  })
  const createTool = tools.get('assets_create')
  await assert.rejects(
    () => createTool.execute({ name: 'BadRef', type: 'character', files: ['@unknown/x'] }),
    (err) => err?.code === 'invalid-ref',
  )
  await assert.rejects(
    () => createTool.execute({ name: 'BadAssetUri', type: 'character', files: ['asset:denied'] }),
    (err) => err?.code === 'invalid-ref',
  )
})

test('library-file provider supports subPath inside asset folders and assetLibrary seam exposes directory/preview/text helpers', async (t) => {
  const prevHome = process.env.DSH_HOME
  const tmpHome = realpathSync(mkdtempSync(join(tmpdir(), 'assets-seam-sub-')))
  process.env.DSH_HOME = tmpHome
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(tmpHome, { recursive: true, force: true })
  })

  const packDir = join(tmpHome, 'sample-pack')
  mkdirSync(join(packDir, 'nested'), { recursive: true })
  writeFileSync(join(packDir, 'nested', 'frame.png'), PNG)
  writeFileSync(join(packDir, 'nested', 'note.md'), '# hello seam')

  const provided = new Map()
  const tools = new Map()
  applyAssets({
    provide: (name, value) => provided.set(name, value),
    tools: { register: (def) => tools.set(def.name, def) },
    systemPrompt: { section: () => {} },
    get: () => undefined,
  })
  const seam = provided.get('assetLibrary')
  assert.ok(seam)
  assert.equal(typeof seam.listFileEntries, 'function')
  assert.equal(typeof seam.resolveEntryPath, 'function')
  assert.equal(typeof seam.resolvePreview, 'function')
  assert.equal(typeof seam.readTextFile, 'function')

  const created = await tools.get('assets_create').execute({
    name: '目录测试包',
    type: 'knowledge',
    files: [packDir],
  })
  const asset = created.asset
  const dirFile = asset.files[0]

  const listed = seam.listFileEntries(asset.id, dirFile.id, 'nested')
  assert.equal(listed.entries.some((e) => e.name === 'frame.png'), true)
  const resolved = seam.resolveEntryPath(asset.id, dirFile.id, 'nested/frame.png')
  assert.equal(resolved.isDirectory, false)
  assert.equal(seam.resolvePreview(asset.id, dirFile.id, 'nested/frame.png').mime, 'image/png')
  const doc = await seam.readTextFile(asset.id, dirFile.id, 'nested/note.md')
  assert.equal(doc.content, '# hello seam')

  const paths = resolveAssetsPaths({ homeDir: tmpHome })
  const library = createLibraryStore({ paths })
  const provider = createLibraryMediaProvider({ library, paths })

  const stOk = await provider.stat({ v: 1, scope: 'library-file', libraryAssetId: asset.id, fileId: dirFile.id, subPath: 'nested/frame.png' })
  assert.equal(stOk.status, 'ok')
  assert.equal(stOk.mimeType, 'image/png')
  assert.equal(stOk.canonicalHandle.subPath, 'nested/frame.png')

  const opened = await provider.open({ v: 1, scope: 'library-file', libraryAssetId: asset.id, fileId: dirFile.id, subPath: 'nested/frame.png' })
  const chunks = []
  for await (const chunk of opened.openRange(0, 7)) chunks.push(chunk)
  assert.deepEqual(Buffer.concat(chunks), PNG.subarray(0, 8))

  const stDir = await provider.stat({ v: 1, scope: 'library-file', libraryAssetId: asset.id, fileId: dirFile.id, subPath: 'nested' })
  assert.equal(stDir.status, 'unsupported')
  const stTrav = await provider.stat({ v: 1, scope: 'library-file', libraryAssetId: asset.id, fileId: dirFile.id, subPath: '../escape.png' })
  assert.equal(stTrav.status, 'access_denied')
})
