import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply } from './index.js'
import { createLibraryStore } from './library.js'
import { resolveAssetsPaths } from './paths.js'
import { resolveAssetLocalVideo, resolveAssetManagedMedia } from './resolve-local-video.js'

async function setupAssetFixture() {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-assets-resolve-'))
  const paths = resolveAssetsPaths({ homeDir: root })
  const library = createLibraryStore({ paths })
  const srcDir = join(root, 'src')
  mkdirSync(srcDir, { recursive: true })
  const videoSrc = join(srcDir, 'hero.mp4')
  const imageSrc = join(srcDir, 'poster.png')
  writeFileSync(videoSrc, Buffer.from('ftypisom-asset-video'))
  writeFileSync(imageSrc, Buffer.from('\x89PNG\r\n\x1a\n'))

  const videoAsset = await library.add({
    name: 'Hero Clip',
    type: 'character',
    files: [videoSrc],
  })
  const imageAsset = await library.add({
    name: 'Poster Only',
    type: 'scene',
    files: [imageSrc],
  })
  return { root, paths, library, videoAsset, imageAsset, srcDir }
}

describe('resolveAssetLocalVideo', () => {
  it('resolves @asset/<id>, @asset/<handle>, @asset/<id>.mp4, @asset/<id>/<file>, and @assets/imported/<id>/<file>', async () => {
    const { root, paths, library, videoAsset } = await setupAssetFixture()
    try {
      const view = library.getView(videoAsset.id)
      const expectedPath = realpathSync(view.files[0].real_path)

      for (const ref of [
        `@asset/${videoAsset.id}`,
        `@asset/${videoAsset.id}.mp4`,
        `@asset/${videoAsset.handle}`,
        `@asset/${videoAsset.id}/hero.mp4`,
        `@assets/imported/${videoAsset.id}/hero.mp4`,
      ]) {
        const res = resolveAssetLocalVideo({ library, paths }, ref)
        assert.deepEqual(res, { ok: true, path: expectedPath, assetId: videoAsset.id }, ref)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns no-local-video for image-only assets and not-found for unknown IDs', async () => {
    const { root, paths, library, imageAsset } = await setupAssetFixture()
    try {
      const noVid = resolveAssetLocalVideo({ library, paths }, `@asset/${imageAsset.id}`)
      assert.equal(noVid.ok, false)
      assert.equal(noVid.reason, 'no-local-video')

      const missing = resolveAssetLocalVideo({ library, paths }, '@asset/ast_missing')
      assert.equal(missing.ok, false)
      assert.equal(missing.reason, 'not-found')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects traversal, control chars, drive prefixes, symlinked vault files, and vault escapes fail-closed', async () => {
    const { root, paths, library, videoAsset, srcDir } = await setupAssetFixture()
    try {
      for (const bad of [
        '@asset/../escape.mp4',
        '@asset/ast_1/../../escape.mp4',
        '@asset/bad\\file.mp4',
        '@asset/bad\x00.mp4',
        '@asset/C:clip.mp4',
        '@asset/a/b/c.mp4',
        '@inspiration/insp_1.mp4',
      ]) {
        const res = resolveAssetLocalVideo({ library, paths }, bad)
        assert.equal(res.ok, false, bad)
        assert.equal(res.reason, 'invalid-ref', bad)
      }

      const view = library.getView(videoAsset.id)
      const managedAbs = view.files[0].real_path
      const outside = join(srcDir, 'outside.mp4')
      writeFileSync(outside, Buffer.from('ftypisom-outside'))
      unlinkSync(managedAbs)
      symlinkSync(outside, managedAbs)

      const symRes = resolveAssetLocalVideo({ library, paths }, `@asset/${videoAsset.id}`)
      assert.equal(symRes.ok, false)
      assert.equal(symRes.reason, 'path-denied')

      const escapeRes = resolveAssetLocalVideo(
        {
          library: {
            getView: () => ({
              id: 'ast_escape',
              files: [{ id: 'f1', kind: 'video', relative_path: '../src/outside.mp4', real_path: outside }],
            }),
          },
          paths,
        },
        '@asset/ast_escape',
      )
      assert.equal(escapeRes.ok, false)
      assert.equal(escapeRes.reason, 'path-denied')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('exposes resolveLocalVideo on the assetLibrary Cordis seat in apply(ctx)', async () => {
    const { root, library, videoAsset } = await setupAssetFixture()
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = root
    try {
      const provided = {}
      apply({
        tools: { register() {} },
        provide(name, api) { provided[name] = api },
        get() { return undefined },
      })
      assert.equal(typeof provided.assetLibrary?.resolveLocalVideo, 'function')
      const resolved = provided.assetLibrary.resolveLocalVideo(`@asset/${videoAsset.id}/hero.mp4`)
      const expected = realpathSync(library.getView(videoAsset.id).files[0].real_path)
      assert.deepEqual(resolved, { ok: true, path: expected, assetId: videoAsset.id })
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('resolves new category citations, custom category citations, and legacy aliases', async () => {
    const { root, paths, library, srcDir } = await setupAssetFixture()
    try {
      const img = join(srcDir, 'look.png')
      writeFileSync(img, Buffer.from('\x89PNG\r\n\x1a\nlook'))
      const customCat = library.addCustomCategory('品牌组')
      const promptAsset = await library.add({ name: '口播脚本', type: 'knowledge', files: [img] })
      const styleAsset = await library.add({ name: '复古胶片', type: 'style', files: [img] })
      const costumeAsset = await library.add({ name: '风衣造型', type: 'costume', files: [img] })
      const customAsset = await library.add({ name: '主视觉', type: customCat.id, files: [img] })
      const materialAsset = await library.add({ name: '粒子光斑', type: 'material', files: [img] })
      const uncatAsset = await library.add({ name: '临时贴图', type: 'custom', files: [img] })

      for (const [ref, expectedId] of [
        ['@提示词/口播脚本', promptAsset.id],
        ['@知识包/口播脚本', promptAsset.id],
        ['@风格/复古胶片', styleAsset.id],
        ['@风格包/复古胶片', styleAsset.id],
        ['@服饰/风衣造型', costumeAsset.id],
        ['@品牌组/主视觉', customAsset.id],
        ['@素材/粒子光斑', materialAsset.id],
        ['@未分类/临时贴图', uncatAsset.id],
        ['@自定义/临时贴图', uncatAsset.id],
      ]) {
        const res = resolveAssetManagedMedia({ library, paths }, ref)
        assert.equal(res.ok, true, ref)
        assert.equal(res.libraryAssetId, expectedId, ref)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
