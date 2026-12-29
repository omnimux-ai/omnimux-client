import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { validateMotionRenderInput } from './motion/sceneValidator.js'
import { resolveAuthorizedMediaDigest } from './media/resolveToolMedia.js'
import { createRecipeBatchService } from './recipes/batch.js'
import { resolveClipPaths } from './paths.js'
import { createProjectStore } from './store/projectStore.js'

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

test('clip_motion_clip validator accepts productId and virtual ref while rejecting raw paths', () => {
  const okProduct = validateMotionRenderInput({
    html: '<div>ok</div>',
    assets: [{ alias: 'prod', productId: 'prd_1' }],
  })
  assert.equal(okProduct.assets[0].kind, 'product-media')

  const okRef = validateMotionRenderInput({
    html: '<div>ok</div>',
    assets: [{ alias: 'hero', ref: '@角色/林晓' }],
  })
  assert.equal(okRef.assets[0].kind, 'ref')

  assert.throws(() => validateMotionRenderInput({
    html: '<div>bad</div>',
    assets: [{ alias: 'bad', path: '/etc/passwd' }],
  }))
  assert.throws(() => validateMotionRenderInput({
    html: '<div>bad</div>',
    assets: [{ alias: 'bad', ref: '@/etc/passwd' }],
  }))
})

test('resolveAuthorizedMediaDigest allows legacy user-referenced out-of-workspace media', async (t) => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'clip-cwd-')))
  const external = realpathSync(mkdtempSync(join(tmpdir(), 'clip-ext-')))
  t.after(() => {
    rmSync(cwd, { recursive: true, force: true })
    rmSync(external, { recursive: true, force: true })
  })
  const extImg = join(external, 'user-ref.png')
  writeFileSync(extImg, PNG)

  const legacyUrl = `/omnimux-workflow/api/local-file?path=${encodeURIComponent(extImg)}`
  const fakeStore = {
    load: () => ({
      project: {
        mediaLibrary: {
          items: [{ id: 'med_1', name: 'user-ref.png', omnimuxSource: { url: legacyUrl } }],
        },
      },
    }),
  }
  const fakeSession = {
    deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: `Use ${extImg}` }],
  }
  const out = await resolveAuthorizedMediaDigest(
    { projectId: 'clip_1234', mediaId: 'med_1' },
    { store: fakeStore, cwd, sessionId: 's1', session: fakeSession, getMediaResolver: () => undefined },
  )
  assert.equal(out.displayName, 'user-ref.png')
  assert.match(out.sha256, /^[a-f0-9]{64}$/)
})

test('clip_recipe_batch normalizes @product/... and @products/<id>.json productIds', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'clip-batch-vref-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const paths = resolveClipPaths({ rootDir: root })
  const store = createProjectStore({ paths })
  const seen = []
  const batchSvc = createRecipeBatchService({
    paths,
    store,
    recipeStore: { async get() { return { valid: true, assetId: 'ast_r', name: 'R', recipe: { version: 1, scope: { aspect: '9:16' }, slots: [] } } } },
    getProductsLibrary: () => ({ getView: (id) => { seen.push(id); return { id, name: id, media: [] } } }),
  })
  t.after(() => batchSvc.dispose())
  const created = await batchSvc.create({
    recipeAssetId: 'ast_r',
    productIds: ['@product/prd_1', '@products/prd_2.json', '@产品/耳机'],
  })
  assert.deepEqual(created.items.map((item) => item.productId), ['prd_1', 'prd_2', '耳机'])
  assert.ok(seen.includes('prd_1') && seen.includes('prd_2') && seen.includes('耳机'))
})
