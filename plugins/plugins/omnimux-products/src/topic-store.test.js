import assert from 'node:assert/strict'
import { existsSync, renameSync } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { createAssetTrashService } from '../../omnimux/src/trash/store.js'
import { createProductsDispatcher } from './http-routes.js'
import { createLibraryStore } from './library.js'
import { resolveProductsPaths } from './paths.js'
import { moveProductToTrash, registerProductsTrashRestorer } from './trash.js'

const idea = (title, keywords) => ({
  title,
  idea: '对照片和实际动作做对照',
  audience: '短视频创作者',
  hook: '让角色演一遍',
  demo: '剪到相同的动作帧',
  keywords,
})
const keyword = (term) => ({ term, source: 'product' })

async function fixture(t, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'products-topics-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const paths = resolveProductsPaths({ homeDir: home })
  const restart = () => createLibraryStore({ paths, ...options })
  const library = restart()
  const product = library.add({ name: '示例产品', kind: 'digital' })
  const filePath = join(paths.dir, 'topics', `${product.id}.json`)
  return { home, library, paths, product, filePath, restart }
}

test('only used terms persist, canonical matches retain identity, and order and counts survive restart', async (t) => {
  const { library, product, restart } = await fixture(t)
  const store = library.topics
  assert.deepEqual(await store.snapshot(product.id), { keywords: [], topics: [] })
  const manual = await store.saveKeyword(product.id, { term: '动作复刻' })
  assert.equal(manual.source, 'manual')
  const first = await store.saveBatch(product.id, {
    batchId: 'first',
    topics: [
      idea('同步分屏', [keyword('动作复刻'), keyword('动作复刻'), keyword('ＡＩ分镜')]),
      idea('循环表情片段', [keyword('ai分镜')]),
    ],
  })
  const second = await store.saveBatch(product.id, {
    batchId: 'second',
    topics: [idea('分解示范', [{
      term: '跟练', source: 'search', url: 'https://example.com/dance#detail',
    }])],
  })
  await store.setAdoption(product.id, {
    topicId: first[0].id, adopted: true, expectedRevision: first[0].revision, requestId: 'adopt-first',
  })
  library.update(product.id, { name: '示例产品改名' })
  const restarted = restart()
  const data = await restarted.topics.snapshot(product.id)
  assert.deepEqual(data.topics.map((row) => row.id), [second[0].id, first[0].id, first[1].id])
  assert.deepEqual(data.topics.map((row) => row.position), [1, 1, 2])
  assert.deepEqual(data.keywords.map(({ term, uses, adoptions }) => [term, uses, adoptions]), [
    ['跟练', 1, 0], ['ＡＩ分镜', 2, 1], ['动作复刻', 1, 1],
  ])
  assert.equal(data.keywords[0].url, 'https://example.com/dance')
  assert.equal(data.keywords[2].id, manual.id)
  assert.equal(data.keywords[2].source, 'manual')
  assert.ok(Number.isSafeInteger(data.topics[1].decisionAt))
})

test('replayed batch and adoption requests skip the write, reject conflicting inputs, and cannot undo newer decisions', async (t) => {
  const { library, product, filePath } = await fixture(t)
  const store = library.topics
  const batch = { batchId: 'one', topics: [idea('拍五步', [keyword('微动作')])] }
  assert.equal(await store.getBatch(product.id, batch.batchId), null)
  const [first, duplicate] = await Promise.all([store.saveBatch(product.id, batch), store.saveBatch(product.id, batch)])
  assert.deepEqual(duplicate, first)
  assert.deepEqual(await store.getBatch(product.id, batch.batchId), first)
  await assert.rejects(store.saveBatch(product.id, {
    ...batch, topics: [idea('另一个选题', [])],
  }), { code: 'topic-conflict' })
  const initial = { topicId: first[0].id, adopted: true, expectedRevision: first[0].revision, requestId: 'initial-accept' }
  const adopted = await store.setAdoption(product.id, initial)
  assert.equal(adopted.adopted, true)
  assert.equal(adopted.revision, 2)
  await assert.rejects(store.setAdoption(product.id, {
    ...initial, adopted: false, requestId: 'old-revision',
  }), { code: 'topic-conflict' })
  const withdrawn = await store.setAdoption(product.id, {
    ...initial, adopted: false, expectedRevision: 2, requestId: 'later-withdrawal',
  })
  const bytes = await readFile(filePath, 'utf8')
  assert.ok(withdrawn.decisionAt > adopted.decisionAt)
  assert.equal(withdrawn.adopted, false)
  assert.deepEqual(await store.setAdoption(product.id, initial), withdrawn)
  assert.deepEqual(await store.saveBatch(product.id, batch), [withdrawn])
  assert.equal(await readFile(filePath, 'utf8'), bytes)
  await assert.rejects(store.setAdoption(product.id, {
    ...initial, expectedRevision: 3,
  }), { code: 'topic-conflict' })
})

test('keyword edits preserve links and reject stale or conflicting edits', async (t) => {
  const { library, product } = await fixture(t)
  const store = library.topics
  const one = await store.saveKeyword(product.id, { term: '拍摄功能' })
  const two = await store.saveKeyword(product.id, { term: '表情' })
  const [topic] = await store.saveBatch(product.id, {
    batchId: 'test', topics: [idea('镜头语言', [keyword(one.term)])],
  })
  await assert.rejects(store.saveKeyword(product.id, {
    keywordId: one.id, term: two.term, expectedRevision: one.revision,
  }), { code: 'topic-conflict' })
  const updated = await store.saveKeyword(product.id, {
    keywordId: one.id, term: '动作编辑', archived: true, expectedRevision: one.revision,
  })
  assert.equal(updated.uses, 1)
  assert.equal(updated.archived, true)
  assert.equal(updated.term, '动作编辑')
  assert.equal(updated.revision, 2)
  await assert.rejects(store.saveKeyword(product.id, {
    keywordId: one.id, term: one.term, expectedRevision: one.revision,
  }), { code: 'topic-conflict' })
  assert.deepEqual((await store.snapshot(product.id)).topics[0].keywordIds, topic.keywordIds)
})

test('invalid or aborted batches leave no keyword or topic data, and one product cannot adopt another’s topic', async (t) => {
  const { library, product, filePath } = await fixture(t)
  const store = library.topics
  await assert.rejects(store.saveBatch(product.id, {
    batchId: 'no-save',
    topics: [
      idea('本来有效', [keyword('有效词')]),
      idea('来源不合格', [{ term: '无效词', source: 'search', url: 'http://localhost/private' }]),
    ],
  }), { code: 'topic-invalid' })
  await assert.rejects(store.saveBatch(product.id, {
    batchId: 'cancelled', topics: [idea('等待取消', [keyword('候选词')])], signal: AbortSignal.abort(),
  }), { name: 'AbortError' })
  await assert.rejects(access(filePath), { code: 'ENOENT' })
  const [topic] = await store.saveBatch(product.id, { batchId: 'separate', topics: [idea('用途', [])] })
  const other = library.add({ name: '其他产品', kind: 'digital' })
  await assert.rejects(store.setAdoption(other.id, {
    topicId: topic.id, adopted: true, expectedRevision: 1, requestId: 'other',
  }), { code: 'topic-not-found' })
  assert.deepEqual(await store.snapshot(other.id), { keywords: [], topics: [] })
})

test('confirmed Trash preserves topics and decisions across restart, and same-name creation gets empty history', async (t) => {
  const { home, paths, library, product, filePath, restart } = await fixture(t)
  const service = createAssetTrashService({ home })
  const [topic] = await library.topics.saveBatch(product.id, {
    batchId: 'stay', topics: [idea('原来的选题', [keyword('原词')])],
  })
  const adopted = await library.topics.setAdoption(product.id, {
    topicId: topic.id, adopted: true, expectedRevision: 1, requestId: 'before-trash',
  })
  const url = `/omnimux/products/${product.id}`
  const dispatcher = createProductsDispatcher({
    library, paths, getService: (name) => name === 'assetTrash' ? service : undefined,
  })
  const before = await dispatcher.dispatch({ method: 'GET', url: url + '/topics' })
  assert.deepEqual(before.body.topics, [adopted])
  const removed = await dispatcher.dispatch({ method: 'DELETE', url })
  assert.equal(removed.status, 200)
  assert.ok(removed.body.trashedId)
  await assert.rejects(access(filePath), { code: 'ENOENT' })
  await assert.rejects(library.topics.snapshot(product.id), { code: 'product-not-found' })
  const afterRestart = restart()
  const replacement = afterRestart.add({ name: '示例产品', kind: 'digital' })
  assert.notEqual(replacement.id, product.id)
  assert.deepEqual(await afterRestart.topics.snapshot(replacement.id), { keywords: [], topics: [] })
  const afterRestartTrash = createAssetTrashService({ home })
  registerProductsTrashRestorer({ assetTrash: afterRestartTrash, library: afterRestart, paths })
  const recovered = await afterRestartTrash.restore(removed.body.trashedId)
  assert.equal(recovered.result.id, product.id)
  assert.deepEqual(await afterRestart.topics.getBatch(product.id, 'stay'), [adopted])
  assert.deepEqual(await afterRestart.topics.snapshot(replacement.id), { keywords: [], topics: [] })
  assert.equal((await afterRestart.topics.snapshot(product.id)).keywords[0].adoptions, 1)
})

test('failed Trash or product index writes preserve live history and release the deletion guard', async (t) => {
  let rejectRename = false
  const opts = {
    fs: {
      renameSync(from, to) {
        if (rejectRename) throw new Error('test index rename failure')
        renameSync(from, to)
      },
    },
  }
  const { home, paths, library, product } = await fixture(t, opts)
  const [topic] = await library.topics.saveBatch(product.id, {
    batchId: 'before-delete', topics: [idea('要保留的选题', [keyword('要保留的词')])],
  })
  await assert.rejects(moveProductToTrash({ library, paths, id: product.id }), { code: 'trash-unavailable' })
  await assert.rejects(moveProductToTrash({
    assetTrash: { moveToTrash: async () => ({}) }, library, paths, id: product.id,
  }), { code: 'trash-unavailable' })
  assert.deepEqual(await library.topics.getBatch(product.id, 'before-delete'), [topic])

  rejectRename = true
  const service = createAssetTrashService({ home })
  await assert.rejects(moveProductToTrash({ assetTrash: service, library, paths, id: product.id }), /test index rename failure/)
  assert.equal(library.get(product.id).id, product.id)
  assert.deepEqual(await library.topics.getBatch(product.id, 'before-delete'), [topic])
  assert.deepEqual((await service.list()).items, [])
  const updated = await library.topics.setAdoption(product.id, {
    topicId: topic.id, adopted: true, expectedRevision: topic.revision, requestId: 'after-failed-trash',
  })
  assert.equal(updated.adopted, true)
})

test('concurrent writes cannot replace the snapshot while a product is being archived', async (t) => {
  const { library, product, paths } = await fixture(t)
  await library.topics.saveKeyword(product.id, { term: '不应丢失' })
  const entering = Promise.withResolvers()
  const exit = Promise.withResolvers()
  const pending = moveProductToTrash({
    assetTrash: {
      async moveToTrash() {
        entering.resolve()
        await exit.promise
        throw new Error('test archive unavailable')
      },
    },
    library, paths, id: product.id,
  })
  await entering.promise
  try {
    await assert.rejects(library.topics.saveKeyword(product.id, { term: '等归档完成' }), { code: 'topic-product-busy' })
    assert.throws(() => library.update(product.id, { name: '归档中的改名' }), { code: 'topic-product-busy' })
  } finally {
    exit.resolve()
  }
  await assert.rejects(pending, /test archive unavailable/)
  assert.deepEqual((await library.topics.snapshot(product.id)).keywords.map((row) => row.term), ['不应丢失'])
})

test('corrupt or symlinked topic files cannot be read or overwritten', async (t) => {
  const { library, product, filePath, home } = await fixture(t)
  await mkdir(dirname(filePath), { recursive: true })
  const badData = JSON.stringify({ schema: 1, productId: 'prd_other', keywords: [], batches: [], decisions: [] })
  await writeFile(filePath, badData)
  await assert.rejects(library.topics.saveKeyword(product.id, { term: '无法覆盖' }), { code: 'topic-store-corrupt' })
  assert.equal(await readFile(filePath, 'utf8'), badData)
  if (process.platform === 'win32') return
  await rm(filePath)
  const target = join(home, 'untouched.txt')
  await writeFile(target, 'untouched')
  await symlink(target, filePath)
  await assert.rejects(library.topics.snapshot(product.id), { code: 'topic-storage-failed' })
  await assert.rejects(library.topics.saveKeyword(product.id, { term: '不跟软链' }), { code: 'topic-storage-failed' })
  assert.equal(await readFile(target, 'utf8'), 'untouched')
})

test('results from before product edits or deletion and restoration cannot create topics', async (t) => {
  const { home, paths, library, product } = await fixture(t)
  const batch = { batchId: 'late', topics: [idea('旧产品资料生成的选题', [keyword('过期的词')])] }
  const store = library.topics
  const beforeEdit = store.generationFence(product.id)
  library.update(product.id, { features: '修改了产品能力' })
  await assert.rejects(store.saveBatch(product.id, { ...batch, fence: beforeEdit }), { code: 'topic-conflict' })
  assert.equal(await store.getBatch(product.id, batch.batchId), null)

  const beforeTrash = store.generationFence(product.id)
  const service = createAssetTrashService({ home })
  registerProductsTrashRestorer({ assetTrash: service, library, paths })
  const { trashedId } = await moveProductToTrash({ assetTrash: service, library, paths, id: product.id })
  await service.restore(trashedId)
  await assert.rejects(store.saveBatch(product.id, { ...batch, fence: beforeTrash }), { code: 'topic-conflict' })
  assert.deepEqual(await store.snapshot(product.id), { keywords: [], topics: [] })

  const fresh = store.generationFence(product.id)
  assert.equal((await store.saveBatch(product.id, { ...batch, fence: fresh })).length, 1)
})

test('credentials recognized by the product response guard cannot be saved as topic data', async (t) => {
  const { library, product, filePath } = await fixture(t)
  const store = library.topics
  const marker = 'access_token'
  const ordinaryWord = 'mask-hyaluronic-acid-serum'
  await assert.rejects(store.saveKeyword(product.id, { term: marker }), {
    code: 'topic-invalid',
    message: 'keyword term appears to contain credentials',
  })
  await assert.rejects(store.saveBatch(product.id, {
    batchId: 'from-model', topics: [idea(marker, [keyword(ordinaryWord)])],
  }), { code: 'topic-invalid', message: 'topic title appears to contain credentials' })
  await assert.rejects(access(filePath), { code: 'ENOENT' })
  assert.equal((await store.saveKeyword(product.id, { term: ordinaryWord })).term, ordinaryWord)
})

test('Trash restore is retriable after in-flight deletion cleanup has finished', { timeout: 5000 }, async (t) => {
  const { home, paths, library, product } = await fixture(t)
  const store = library.topics
  const service = createAssetTrashService({ home })
  registerProductsTrashRestorer({ assetTrash: service, library, paths })
  const raw = library.getRaw(product.id)
  await store.saveKeyword(product.id, { term: '恢复后应存在' })
  const cleaning = Promise.withResolvers()
  const cleaned = Promise.withResolvers()
  const pending = store.archive(product.id, {
    stage: async (topicSnapshot) => service.moveToTrash({
      kind: 'product', originalId: product.id, payload: { record: raw, topicSnapshot },
    }),
    removeProduct: () => library.remove(product.id),
    discardStaged: ({ item }) => service.purge(item.id),
    afterRemove: ({ item }) => {
      cleaning.resolve(item.id)
      return cleaned.promise
    },
  })
  const trashedId = await cleaning.promise
  try {
    await assert.rejects(service.restore(trashedId), { code: 'topic-product-busy' })
  } finally {
    cleaned.resolve()
  }
  await pending
  assert.equal((await service.restore(trashedId)).ok, true)
  assert.deepEqual((await store.snapshot(product.id)).keywords.map(({ term }) => term), ['恢复后应存在'])
})

test('a verified user message replay with a newly inferred revision returns the original write without changing its version', async t => {
  const { library, product } = await fixture(t)
  const store = library.topics
  const [topic] = await store.saveBatch(product.id, { batchId: 'chat', topics: [idea('预览', [keyword('跟练')])] })
  const pick = { topicId: topic.id, requestId: 'owner-selection', adopted: true, expectedRevision: topic.revision }
  const accepted = await store.setAdoption(product.id, pick, { inferredRevision: true })
  const repeated = { ...pick, expectedRevision: accepted.revision }
  assert.deepEqual(await store.setAdoption(product.id, repeated, { inferredRevision: true }), accepted)
  await assert.rejects(store.setAdoption(product.id, repeated), { code: 'topic-conflict' })
  await assert.rejects(store.setAdoption(product.id, { ...repeated, adopted: false }, { inferredRevision: true }), { code: 'topic-conflict' })
})

test('the product index disappears before topic cleanup, and divergent restore data is never silently discarded', async t => {
  const { library, product, filePath, restart } = await fixture(t)
  const store = library.topics
  await store.saveKeyword(product.id, { term: '原记录' })
  const original = JSON.parse(await readFile(filePath, 'utf8'))
  await store.saveKeyword(product.id, { term: '更新记录' })
  await assert.rejects(store.restore(product.id, original, () => library.restoreRecord(product)), { code: 'topic-conflict' })
  let atRemoval
  await store.archive(product.id, {
    stage: async snapshot => snapshot,
    removeProduct: () => {
      atRemoval = library.getRaw(product.id)
      assert.ok(existsSync(filePath))
      library.remove(product.id)
    },
    afterRemove: async () => {},
    discardStaged: async () => {},
  })
  assert.equal(atRemoval.id, product.id)
  assert.equal(restart().get(product.id), null)
  await assert.rejects(access(filePath), { code: 'ENOENT' })
})
