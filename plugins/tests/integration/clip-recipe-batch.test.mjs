import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply as applyAssets } from '../../plugins/omnimux-assets/src/index.js'
import { apply as applyClip } from '../../plugins/omnimux-clip/src/index.js'
import { apply as applyProducts } from '../../plugins/omnimux-products/src/index.js'
import { sampleRecipe } from '../../plugins/omnimux-clip/test/recipe-fixture.js'

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
)

function mountFullHost(t) {
  const root = mkdtempSync(join(tmpdir(), 'clip-recipe-batch-e2e-'))
  const mediaDir = join(root, 'user-media')
  mkdirSync(mediaDir, { recursive: true })
  const pngPath = join(mediaDir, 'product-shot.png')
  writeFileSync(pngPath, TINY_PNG)

  const priorHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'dsh-home')

  const services = new Map()
  const tools = new Map()
  const cleanups = []

  const makeCtx = () => ({
    tools: { register: (spec) => { tools.set(spec.name, spec); return () => tools.delete(spec.name) } },
    systemPrompt: { section: () => () => {} },
    provide: (name, value) => services.set(name, value),
    get: (name) => services.get(name),
    effect: (factory) => {
      const dispose = factory()
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
    inject: () => {},
  })

  applyAssets(makeCtx())
  applyProducts(makeCtx())
  applyClip(makeCtx())

  t.after(() => {
    for (const dispose of cleanups.reverse()) dispose()
    if (priorHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = priorHome
    rmSync(root, { recursive: true, force: true })
  })

  return { pngPath, tools, services }
}

test('real omnimux-assets + omnimux-products + omnimux-clip Cordis integration replicates recipe across products (#514)', async (t) => {
  const { pngPath, tools, services } = mountFullHost(t)
  assert.ok(services.get('assetLibrary'), 'assetLibrary seam missing')
  assert.ok(services.get('productsLibrary'), 'productsLibrary seam missing')
  assert.ok(services.get('clipEditor'), 'clipEditor seam missing')

  const savedRecipe = await tools.get('clip_recipe_save').execute({
    recipeJson: JSON.stringify(sampleRecipe({
      name: '跨插件批量套拍配方',
      scope: { categories: ['beauty'], platforms: ['x'], aspect: '9:16', durationSec: { min: 4.5, max: 4.5 }, language: 'zh' },
      checks: [
        { atSec: 0.5, expect: 'Hook visible.' },
        { atSec: 2.5, expect: 'CTA visible.' },
      ],
      segments: [
        {
          id: 'hook',
          role: 'hook',
          durationSec: 2,
          beatAnchor: 'none',
          shot: { kind: 'live-action', camera: 'static', notes: 'hook' },
          copy: { template: '{{product.name}} 必看', maxChars: 40 },
          graphics: [],
          transitionOut: { type: 'cut', durationSec: 0 },
          slots: ['product_media'],
        },
        {
          id: 'cta',
          role: 'cta',
          durationSec: 2.5,
          beatAnchor: 'beat',
          shot: { kind: 'product-in-hand', camera: 'close', notes: 'cta' },
          copy: { template: '{{product.selling_points}}', maxChars: 60 },
          graphics: [],
          transitionOut: { type: 'none', durationSec: 0 },
          slots: ['product_media', 'release_line'],
        },
      ],
    })),
  })
  assert.equal(savedRecipe.created, true)

  const { product: prodWithImg } = await tools.get('products_create').execute({
    name: '晶透防晒乳',
    selling_points: 'SPF50+ 清爽成膜不假白',
    media: [{ real_path: pngPath, bucket: 'image', is_primary: true }],
  })
  const { product: prodTextOnly } = await tools.get('products_create').execute({
    name: '舒缓喷雾小样',
    selling_points: '随时补水镇静泛红',
  })

  const batchResult = await tools.get('clip_recipe_batch').execute({
    action: 'create',
    recipeAssetId: savedRecipe.assetId,
    productIds: [prodWithImg.id, prodTextOnly.id],
    projectNamePrefix: '联调专场',
    wait: true,
  })
  assert.equal(batchResult.status, 'done')
  assert.deepEqual(batchResult.counts, { total: 2, queued: 0, running: 0, done: 2, failed: 0, canceled: 0 })

  const proj1 = await tools.get('clip_get').execute({ projectId: batchResult.items[0].projectId, view: 'full' })
  assert.equal(proj1.title, '联调专场 - 晶透防晒乳')
  assert.equal(proj1.clipCount, 2)
  assert.equal(proj1.media[0].missing, false)
  assert.equal(proj1.media[0].omnimuxSource.scope, 'clip-vault')
  assert.equal(proj1.subtitles[0].text, '晶透防晒乳 必看')
  assert.equal(proj1.subtitles[1].text, 'SPF50+ 清爽成膜不假白')

  const diag1 = await tools.get('clip_diagnostics').execute({ projectId: proj1.projectId })
  assert.equal(diag1.ok, true)

  const proj2 = await tools.get('clip_get').execute({ projectId: batchResult.items[1].projectId, view: 'full' })
  assert.equal(proj2.title, '联调专场 - 舒缓喷雾小样')
  assert.equal(proj2.clipCount, 0)
  assert.equal(proj2.subtitles.length, 2)
  assert.ok(batchResult.items[1].warnings.some((w) => w.includes('缺少可用的实拍图片或视频素材')))

  // Original source PNG untouched.
  assert.deepEqual(readFileSync(pngPath), TINY_PNG)
})
