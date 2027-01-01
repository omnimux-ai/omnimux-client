import { createHash } from 'node:crypto'
import { ProductsError } from './errors.js'
import { confirmTopicAdoption } from './topic-confirmation.js'
import { createTopicPresentation } from './topic-presentation.js'
import { planTopics } from './topic-planner.js'

const invalid = message => new ProductsError('topic-invalid', message)
const PAGE_SIZE = 12
const RETRY_WINDOW_MS = 5 * 60_000

function readTopics(snapshot, args) {
  const { topics, keywords } = snapshot
  if (args.action === 'get') {
    const topic = topics.find(row => row.id === args.topicId)
    if (!topic) throw new ProductsError('topic-not-found', '找不到该选题。')
    return { topic, keywords: keywords.filter(row => topic.keywordIds.includes(row.id)) }
  }
  const { offset = 0, keywordId, adopted, archived = false } = args
  if (!Number.isSafeInteger(offset) || offset < 0 || typeof archived !== 'boolean'
    || (adopted !== undefined && typeof adopted !== 'boolean')) throw invalid('请检查选题筛选条件。')
  const words = keywords.filter(row => keywordId ? row.id === keywordId : row.archived === archived)
  const matches = topics.filter(row => (!keywordId || row.keywordIds.includes(keywordId))
    && (adopted === undefined || row.adopted === adopted))
  return {
    totalKeywords: words.length, totalTopics: matches.length, adoptedCount: matches.filter(row => row.adopted).length,
    keywords: words.slice(offset, offset + PAGE_SIZE),
    topics: matches.slice(offset, offset + PAGE_SIZE).map(({ id, batchId, position, title, adopted, revision, keywordIds }) =>
      ({ id, batchId, position, title, adopted, revision, keywordIds })),
  }
}

function planningRequest(product, args, signal, exec) {
  const brief = typeof args.brief === 'string' ? args.brief.trim() : ''
  const { count = 5, offline = false, action } = args
  if (!brief || brief.length > 600 || !Number.isInteger(count) || count < 1 || count > 5 || typeof offline !== 'boolean') {
    throw invalid('请填写 1 到 600 字的任务说明，选题数量为 1 到 5 条。')
  }
  return {
    id: product.id, sessionId: exec?.agent?.session?.id, brief, count, action, signal,
    offline: offline || /不(?:要|用|允许)?联网|仅用本地|离线|\boffline\b|\bno web\b/i.test(brief),
  }
}

function batchIdFor(request, args, exec, fromAgent, ctx) {
  const { id, sessionId, brief, count, offline } = request
  let key = args.requestId
  if (fromAgent) {
    const session = exec?.agent?.session
    const agents = ctx?.get?.('agents')
    const turn = session && agents?.turnBoundaryOf?.(session)?.openTurnStartSeq
    key = sessionId && Number.isSafeInteger(turn) ? String(turn) : exec?.callId
  }
  if (typeof key !== 'string' || !/^[\w:-]{1,160}$/.test(key)) throw invalid('缺少有效的请求标识，请重新发起任务。')
  return createHash('sha256').update(JSON.stringify([id, fromAgent, sessionId, key, brief, count, offline])).digest('hex')
}

export function createTopicService({ library, ctx }) {
  const store = library.topics
  const presentation = createTopicPresentation(ctx, store)
  const pending = new Map()
  const inFlight = new Set()

  async function generate(product, request, batchId, session) {
    const { id, signal } = request
    if (inFlight.has(batchId)) throw new ProductsError('topic-product-busy', '同一批选题正在生成，请稍后刷新。')
    inFlight.add(batchId)
    try {
      const fence = store.generationFence(id)
      const saved = await store.getBatch(id, batchId)
      if (saved) return { batchId, topics: saved }
      const draft = pending.get(batchId)
      const { topics } = draft ?? await planTopics(ctx, product, await store.snapshot(id), request)
      signal?.throwIfAborted()
      if (session) return presentation.stage(session, id, batchId, topics, fence)
      try {
        const rows = await store.saveBatch(id, { batchId, topics, signal, fence: draft?.fence ?? fence })
        pending.delete(batchId)
        return { batchId, topics: rows }
      } catch (error) {
        signal?.throwIfAborted()
        if (error?.code !== 'topic-storage-failed') throw error
        // Keep only failed writes, scoped to the original request and product generation.
        if (!draft) {
          if (pending.size >= 32) pending.delete(pending.keys().next().value)
          const entry = { topics, fence }
          pending.set(batchId, entry)
          setTimeout(() => {
            if (pending.get(batchId) === entry) pending.delete(batchId)
          }, RETRY_WINDOW_MS).unref()
        }
        return {
          ok: false, error: 'topic-save-failed', message: '选题还未保存。请在 5 分钟内重试保存本批选题。',
          preview: topics.map(({ title, idea, audience, hook, demo }) => ({ title, idea, audience, hook, demo })),
        }
      }
    } finally {
      inFlight.delete(batchId)
    }
  }

  async function run(id, args, { fromAgent, exec, signal }) {
    signal?.throwIfAborted()
    const product = typeof id === 'string' && id && library.get(id, { requireUnique: true })
    if (!product || (!fromAgent && product.id !== id)) throw new ProductsError('product-not-found', '找不到该产品。')
    if (product.status !== 'active') throw new ProductsError('topic-product-busy', '请先完成产品建档。')
    const productId = product.id
    const session = exec?.agent?.session
    const result = { ok: true, productId }
    if (presentation.needsRetry(session, productId)) {
      if (args?.action === 'generate' && args.brief === undefined) return { ...result, ...await presentation.retry(session, productId) }
      result.unsaved = '本对话有已展示但未保存的选题。请使用 generate 且省略 brief 重试保存。'
    }
    switch (args?.action) {
      case 'list':
      case 'get': {
        const snapshot = await store.snapshot(productId)
        const data = fromAgent || args.action === 'get' ? readTopics(snapshot, args) : snapshot
        return { ...result, ...data }
      }
      case 'keyword':
        return { ...result, keyword: await store.saveKeyword(productId, args) }
      case 'adopt': {
        const decision = fromAgent
          ? await confirmTopicAdoption({
            ctx, exec, productId, topics: (await store.snapshot(productId)).topics,
            topicId: args.topicId, adopted: args.adopted, expectedRevision: args.expectedRevision,
          })
          : args
        signal?.throwIfAborted()
        // The same user message may be replayed after its first write advanced the revision.
        const inferredRevision = fromAgent && args.expectedRevision === undefined
        return { ...result, topic: await store.setAdoption(productId, decision, { inferredRevision }) }
      }
      case 'research':
      case 'generate': {
        const request = planningRequest(product, args, signal, exec)
        if (args.action === 'research') {
          return { ...result, ...await planTopics(ctx, product, await store.snapshot(productId), request) }
        }
        return { ...result, ...await generate(product, request, batchIdFor(request, args, exec, fromAgent, ctx), session) }
      }
      default:
        throw invalid('未知的选题操作。')
    }
  }

  // The transport fixes the authorization path. Arguments cannot claim UI provenance.
  return {
    fromPage: (id, args, signal) => run(id, args, { fromAgent: false, signal }),
    fromAgent: (id, args, exec) => run(id, args, { fromAgent: true, exec, signal: exec?.signal }),
  }
}
