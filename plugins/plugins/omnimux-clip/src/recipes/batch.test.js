import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ClipDomainError } from '../errors.js'
import { createClipDispatcher } from '../http/routes.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createProjectStore } from '../store/projectStore.js'
import { diagnoseNativeProject } from '../timeline/nativeProjectView.js'
import { createClipTools } from '../tools.js'
import { sampleRecipe, createFakeAssetLibrary } from '../../test/recipe-fixture.js'
import {
  RECIPE_BATCHES_FILE,
  buildProjectFromRecipeAndProduct,
  createRecipeBatchService,
  runRecipeBatch,
  truncateVisualWidth,
} from './batch.js'
import { createDefaultRecipeStore, runRecipeSave } from './store.js'

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
)

function createTempHarness(t) {
  const root = mkdtempSync(join(tmpdir(), 'clip-recipe-batch-unit-'))
  const sourceDir = join(root, 'product-media')
  mkdirSync(sourceDir, { recursive: true })
  const pngPath = join(sourceDir, 'hero.png')
  writeFileSync(pngPath, TINY_PNG)

  const paths = ensureClipDirs(resolveClipPaths({ homeDir: join(root, 'host') }))
  const store = createProjectStore({ paths })
  const assetLib = createFakeAssetLibrary()
  const recipeStore = createDefaultRecipeStore({ getAssetLibrary: () => assetLib })

  const products = new Map()
  products.set('prd_alpha', {
    id: 'prd_alpha',
    handle: 'alpha-serum',
    name: '烟酰胺精华液',
    brand: 'AuraLab',
    selling_points: '14 天提亮肤色不黏腻',
    price: '¥169',
    cover_media_id: 'med_p1',
    media: [{ id: 'med_p1', real_path: pngPath, kind: 'image', original_name: 'hero.png' }],
  })
  products.set('prd_textonly', {
    id: 'prd_textonly',
    handle: 'text-only-balm',
    name: '纯文案润唇膏',
    brand: 'PureSoft',
    selling_points: '植萃舒缓修护',
    price: '¥49',
    cover_media_id: null,
    media: [],
  })

  const getProductsLibrary = () => ({
    list: () => [...products.values()],
    getView: (idOrHandle) => products.get(idOrHandle) || [...products.values()].find((p) => p.handle === idOrHandle) || null,
  })

  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  return { root, pngPath, paths, store, recipeStore, products, getProductsLibrary }
}

describe('recipe batch assembly & sequential service (#514)', () => {
  it('buildProjectFromRecipeAndProduct copies usable product PNG read-only into clip-vault and warns cleanly on text-only products', async (t) => {
    const { pngPath, paths, products } = createTempHarness(t)
    const recipe = sampleRecipe({
      scope: { categories: ['beauty'], platforms: ['x'], aspect: '9:16', durationSec: { min: 6, max: 6 }, language: 'zh' },
      checks: [
        { atSec: 0.5, expect: 'Hook is established.' },
        { atSec: 3.0, expect: 'CTA is readable.' },
      ],
      segments: [
        {
          id: 'hook',
          role: 'hook',
          durationSec: 2.5,
          beatAnchor: 'none',
          shot: { kind: 'live-action', camera: 'close-up', notes: 'hero' },
          copy: { template: '{{product.name}} 来咯：{{product.selling_points}}', maxChars: 60 },
          graphics: [],
          transitionOut: { type: 'dissolve', durationSec: 0.4 },
          slots: ['product_media'],
        },
        {
          id: 'release',
          role: 'cta',
          durationSec: 3.5,
          beatAnchor: 'beat',
          shot: { kind: 'product-in-hand', camera: 'macro', notes: 'cta' },
          copy: { template: '到手价 {{product.price}}', maxChars: 40 },
          graphics: [],
          transitionOut: { type: 'none', durationSec: 0 },
          slots: ['product_media', 'release_line'],
        },
      ],
    })

    const beforeBytes = readFileSync(pngPath)
    const beforeMtime = statSync(pngPath).mtimeMs

    const assembled = await buildProjectFromRecipeAndProduct({
      recipe,
      productView: products.get('prd_alpha'),
      paths,
      projectNamePrefix: '秋冬主推',
    })
    assert.equal(assembled.summary.projectName, '秋冬主推 - 烟酰胺精华液')
    assert.equal(assembled.summary.mediaCount, 1)
    assert.equal(assembled.summary.clipCount, 2)
    assert.equal(assembled.summary.subtitleCount, 2)
    assert.equal(assembled.project.settings.width, 1080)
    assert.equal(assembled.project.settings.height, 1920)
    assert.equal(assembled.project.timeline.subtitles[0].text, '烟酰胺精华液 来咯：14 天提亮肤色不黏腻')
    assert.equal(assembled.project.timeline.subtitles[1].text, '到手价 ¥169')
    assert.equal(assembled.project.timeline.markers.length, 2)
    for (const marker of assembled.project.timeline.markers) {
      assert.equal(marker.color, '#3b82f6')
    }
    const tr = assembled.project.timeline.tracks[0].transitions[0]
    assert.equal(tr.clipAId, 'clip_seg_1')
    assert.equal(tr.clipBId, 'clip_seg_2')
    assert.equal(tr.edge, undefined)
    assert.equal(tr.type, 'crossfade')
    assert.deepEqual(tr.params, { curve: 'ease' })

    const expectedSha = createHash('sha256').update(TINY_PNG).digest('hex')
    const mediaItem = assembled.project.mediaLibrary.items[0]
    assert.equal(mediaItem.omnimuxSource.handle.scope, 'clip-vault')
    assert.equal(mediaItem.omnimuxSource.digest, expectedSha)
    assert.equal(mediaItem.missing, false)
    assert.equal(mediaItem.isPlaceholder, false)

    // Source PNG remains untouched.
    assert.deepEqual(readFileSync(pngPath), beforeBytes)
    assert.equal(statSync(pngPath).mtimeMs, beforeMtime)

    // Diagnostic check reports zero timeline gaps/overlaps/missing media.
    const diag = diagnoseNativeProject({ projectId: assembled.project.id, revision: 1, project: assembled.project })
    assert.equal(diag.ok, true)
    assert.equal(diag.issueCount, 0)

    // Text-only product builds scaffold with explicit warning.
    const scaffold = await buildProjectFromRecipeAndProduct({
      recipe,
      productView: products.get('prd_textonly'),
      paths,
    })
    assert.equal(scaffold.summary.mediaCount, 0)
    assert.equal(scaffold.summary.clipCount, 0)
    assert.equal(scaffold.summary.subtitleCount, 2)
    assert.ok(scaffold.warnings.some((w) => w.includes('缺少可用的实拍图片或视频素材')))
  })

  it('handles partial failure and retries failed items to done, enforcing 409 conflicts and 503 unavailable', async (t) => {
    const { paths, store, recipeStore, products, getProductsLibrary } = createTempHarness(t)
    const savedRecipe = await runRecipeSave(recipeStore, { recipeJson: JSON.stringify(sampleRecipe()) })

    const noProductsService = createRecipeBatchService({
      paths,
      store,
      recipeStore,
      getProductsLibrary: () => undefined,
    })
    t.after(() => noProductsService.dispose())
    await assert.rejects(
      noProductsService.create({ recipeAssetId: savedRecipe.assetId, productIds: ['prd_alpha'] }),
      (err) => err instanceof ClipDomainError && err.code === 'products-library-unavailable',
    )

    const service = createRecipeBatchService({ paths, store, recipeStore, getProductsLibrary })
    t.after(() => service.dispose())

    const created = await runRecipeBatch(service, {
      action: 'create',
      recipeAssetId: savedRecipe.assetId,
      productIds: ['prd_alpha', 'prd_later'],
      wait: true,
    })
    assert.equal(created.status, 'partial')
    assert.deepEqual(created.counts, { total: 2, queued: 0, running: 0, done: 1, failed: 1, canceled: 0 })
    assert.equal(created.items[0].status, 'done')
    assert.ok(store.exists(created.items[0].projectId))
    assert.equal(created.items[1].status, 'failed')
    assert.equal(created.items[1].errorCode, 'product-not-found')

    // Canceling a finished batch raises 409 batch-conflict.
    assert.throws(
      () => service.cancel(created.batchId),
      (err) => err instanceof ClipDomainError && err.code === 'batch-conflict',
    )

    // Add missing product and retry only the failed entry.
    products.set('prd_later', {
      id: 'prd_later',
      handle: 'later-cream',
      name: '后补保湿面霜',
      selling_points: '深层锁水',
      media: [],
    })
    const retried = await runRecipeBatch(service, { action: 'retry', batchId: created.batchId, wait: true })
    assert.equal(retried.status, 'done')
    assert.deepEqual(retried.counts, { total: 2, queued: 0, running: 0, done: 2, failed: 0, canceled: 0 })
    assert.ok(store.exists(retried.items[1].projectId))
  })

  it('cancels remaining queued items mid-flight and recovers running items after simulated host restart', async (t) => {
    const { paths, store, recipeStore, getProductsLibrary } = createTempHarness(t)
    const savedRecipe = await runRecipeSave(recipeStore, { recipeJson: JSON.stringify(sampleRecipe()) })

    let triggeredCancel = false
    const svcA = createRecipeBatchService({
      paths,
      store,
      recipeStore,
      getProductsLibrary,
      onItemStep: async (phase, batch) => {
        if (phase === 'running' && !triggeredCancel) {
          triggeredCancel = true
          svcA.cancel(batch.batchId)
        }
      },
    })
    t.after(() => svcA.dispose())

    const res = await runRecipeBatch(svcA, {
      action: 'create',
      recipeAssetId: savedRecipe.assetId,
      productIds: ['prd_alpha', 'prd_textonly'],
      wait: true,
    })
    assert.equal(res.status, 'canceled')
    assert.equal(res.items[0].status, 'canceled')
    assert.equal(res.items[1].status, 'canceled')

    // Simulate a sudden host restart with a running batch item written on disk.
    writeFileSync(
      join(paths.dir, RECIPE_BATCHES_FILE),
      JSON.stringify({
        version: 1,
        batches: [{
          batchId: 'batch_crashed_1',
          recipeAssetId: savedRecipe.assetId,
          recipeName: 'Crash Test',
          status: 'running',
          items: [
            { productId: 'prd_alpha', productName: '烟酰胺精华液', status: 'running', startedAt: 1000 },
            { productId: 'prd_textonly', productName: '纯文案润唇膏', status: 'queued' },
          ],
          createdAt: 1000,
          updatedAt: 1000,
        }],
      }),
      'utf8',
    )

    const svcRestarted = createRecipeBatchService({ paths, store, recipeStore, getProductsLibrary })
    t.after(() => svcRestarted.dispose())
    const recovered = svcRestarted.get('batch_crashed_1')
    assert.equal(recovered.items[0].status, 'failed')
    assert.equal(recovered.items[0].errorCode, 'batch-interrupted')
    assert.equal(recovered.items[1].status, 'failed')
    assert.equal(recovered.items[1].errorCode, 'batch-interrupted')
    assert.equal(recovered.status, 'failed')

    await assert.rejects(
      svcRestarted.retry('batch_crashed_1', { productIds: [] }),
      (err) => err instanceof ClipDomainError && err.code === 'batch-invalid',
    )

    const resumed = await runRecipeBatch(svcRestarted, { action: 'retry', batchId: 'batch_crashed_1', wait: true })
    assert.equal(resumed.status, 'done')
    assert.deepEqual(resumed.counts, { total: 2, queued: 0, running: 0, done: 2, failed: 0, canceled: 0 })

    // Disposing mid-flight aborts cleanly and prevents post-dispose project saves.
    const countBeforeDispose = store.list().projects.length
    const svcDispose = createRecipeBatchService({
      paths,
      store,
      recipeStore,
      getProductsLibrary,
      onItemStep: async (phase) => {
        if (phase === 'running') svcDispose.dispose()
      },
    })
    const disposedRes = await runRecipeBatch(svcDispose, {
      action: 'create',
      recipeAssetId: savedRecipe.assetId,
      productIds: ['prd_alpha', 'prd_textonly'],
      wait: true,
    })
    assert.equal(disposedRes.status, 'failed')
    assert.equal(disposedRes.items[0].errorCode, 'batch-interrupted')
    assert.equal(disposedRes.items[1].errorCode, 'batch-interrupted')
    assert.equal(store.list().projects.length, countBeforeDispose)
  })

  it('HTTP /recipe-batches* routes and clip_recipe_batch tool share the same service cleanly', async (t) => {
    const { paths, store, getProductsLibrary } = createTempHarness(t)
    const assetLib = createFakeAssetLibrary()
    const realRecipeStore = createDefaultRecipeStore({ getAssetLibrary: () => assetLib })
    const saved = await runRecipeSave(realRecipeStore, { recipeJson: JSON.stringify(sampleRecipe()) })

    const recipeBatch = createRecipeBatchService({ paths, store, recipeStore: realRecipeStore, getProductsLibrary })
    t.after(() => recipeBatch.dispose())

    const dispatcher = createClipDispatcher({
      paths,
      store,
      getAssetLibrary: () => assetLib,
      getProductsLibrary,
      recipeBatch,
    })
    const tools = createClipTools({
      store,
      getAssetLibrary: () => assetLib,
      getProductsLibrary,
      recipeBatch,
    })
    const batchTool = tools.find((tool) => tool.name === 'clip_recipe_batch')
    assert.ok(batchTool, 'clip_recipe_batch tool must be registered')

    const httpCreated = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux-clip/api/recipe-batches',
      body: { recipeAssetId: saved.assetId, productIds: ['prd_alpha', 'prd_textonly'], wait: true },
    })
    assert.equal(httpCreated.status, 201)
    assert.equal(httpCreated.body.status, 'done')

    const listedViaTool = await batchTool.execute({ action: 'list', recipeAssetId: saved.assetId })
    assert.equal(listedViaTool.count, 1)
    assert.equal(listedViaTool.batches[0].batchId, httpCreated.body.batchId)

    const fetchedViaHttp = await dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux-clip/api/recipe-batches/${encodeURIComponent(httpCreated.body.batchId)}`,
    })
    assert.equal(fetchedViaHttp.status, 200)
    assert.equal(fetchedViaHttp.body.counts.done, 2)
  })

  it('probes video duration & dimensions, clamps overlong segment outPoint, warns on cover-crop >20%, and distinguishes CJK/Latin width', async (t) => {
    const { root, paths } = createTempHarness(t)
    const vidPath = join(root, 'product-media', 'demo.mp4')
    writeFileSync(vidPath, Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]))

    // 英文半角占 0.55，中文全角占 1.0，避免纯英文标题提前腰斩
    const latinText = 'Brighten Skin Tone In Just Fourteen Days'
    assert.equal(truncateVisualWidth(latinText, 24), latinText)
    assert.equal(truncateVisualWidth('十四个中文字符长度预算测试片段', 5), '十四个中文')

    const recipe = sampleRecipe({
      scope: { categories: ['beauty'], platforms: ['x'], aspect: '9:16', durationSec: { min: 5, max: 5 }, language: 'zh' },
      checks: [
        { atSec: 0.5, expect: 'Hook is established.' },
        { atSec: 3.0, expect: 'CTA is readable.' },
      ],
      segments: [
        {
          id: 's1',
          role: 'hook',
          durationSec: 5,
          beatAnchor: 'none',
          shot: { kind: 'product-in-hand', camera: 'macro', notes: 'hook' },
          copy: { template: 'Hook {{product.name}}', maxChars: 20 },
          graphics: [],
          transitionOut: { type: 'none', durationSec: 0 },
          slots: ['product_media'],
        },
      ],
    })
    const built = await buildProjectFromRecipeAndProduct({
      recipe,
      productView: {
        id: 'prd_vid',
        name: '精华小样',
        cover_media_id: 'med_v',
        media: [{ id: 'med_v', real_path: vidPath, kind: 'video', original_name: 'demo.mp4' }],
      },
      paths,
      probeMedia: async () => ({
        kind: 'video',
        width: 1920,
        height: 1080,
        codec: 'h264',
        fps: 30,
        durationSec: 2.2,
      }),
    })

    const item = built.project.mediaLibrary.items[0]
    assert.equal(item.metadata.duration, 2.2)
    assert.equal(item.metadata.width, 1920)
    assert.equal(item.metadata.height, 1080)
    const clip = built.project.timeline.tracks[0].clips[0]
    assert.equal(clip.outPoint, 2.2)
    assert.ok(built.warnings.some((w) => w.includes('outPoint 限制为 2.2s')))
    assert.ok(built.warnings.some((w) => w.includes('cover 模式下约裁切')))
  })

  it('emits funnel-clip-export once per terminal batch and survives throwing hubEvents', async (t) => {
    const { paths, store, recipeStore, getProductsLibrary } = createTempHarness(t)
    const saved = await runRecipeSave(recipeStore, { name: '漏斗测试配方', recipe: sampleRecipe() })
    const emitted = []
    let throwOnEmit = false
    const svc = createRecipeBatchService({
      paths,
      store,
      recipeStore,
      getProductsLibrary,
      getHubEvents: () => ({
        emit(event) {
          if (throwOnEmit) throw new Error('telemetry down')
          emitted.push(event)
        },
      }),
    })
    t.after(() => svc.dispose())

    const created = await svc.create({ recipeAssetId: saved.assetId, productIds: ['prd_alpha', 'prd_textonly'] })
    const finished = await svc.waitForIdle(created.batchId)
    assert.equal(finished.status, 'done')
    assert.equal(emitted.length, 1)
    assert.equal(emitted[0].type, 'omnimux:funnel')
    assert.equal(emitted[0].payload.event, 'funnel-clip-export')
    assert.equal(emitted[0].payload.mode, 'recipe_batch')
    assert.equal(emitted[0].payload.status, 'done')
    assert.equal(emitted[0].payload.itemCount, 2)
    assert.equal(emitted[0].payload.succeededCount, 2)
    assert.equal(emitted[0].payload.failedCount, 0)
    assert.ok(!JSON.stringify(emitted[0]).includes('prd_alpha'))
    assert.ok(!JSON.stringify(emitted[0]).includes('漏斗测试配方'))

    throwOnEmit = true
    const partialBatch = await svc.create({ recipeAssetId: saved.assetId, productIds: ['prd_alpha', 'prd_missing'] })
    const partialDone = await svc.waitForIdle(partialBatch.batchId)
    assert.equal(partialDone.status, 'partial')
  })
})
