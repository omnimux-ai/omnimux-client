import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ProductsError, SECRET_PATTERN } from './errors.js'
import { ensureSafeMediaDir, verifyExistingDirSafe, writeAtomicExclusive } from './media-fs.js'
import { isAllowedPublicPort, isPrivateHost } from './public-host.js'

const PRODUCT_ID = /^prd_[A-Za-z0-9_-]{1,128}$/
const REQUEST_ID = /^[A-Za-z0-9_:-]{1,160}$/
const KEYWORD_ID = /^kw_[a-f0-9-]{36}$/
const TOPIC_ID = /^top_[a-f0-9-]{36}$/
const SOURCE_TYPES = new Set(['manual', 'product', 'search'])
const MAX_FILE_BYTES = 32 * 1024 * 1024
const MAX_BATCH_TOPICS = 30
const MAX_TOPIC_KEYWORDS = 8
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

const error = (code, message) => new ProductsError(code, message)
const invalid = (message) => error('topic-invalid', message)
const isRow = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value)
const isRevision = (value) => Number.isSafeInteger(value) && value >= 1
const keyOf = (term) => term.normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase()
const hasTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value))
const hasDecisionTime = (value) => Number.isSafeInteger(value) && value >= 0

function requireText(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || value.includes('\0')) {
    throw invalid(`${label} must be nonempty and at most ${max} characters`)
  }
  if (SECRET_PATTERN.test(value)) throw invalid(`${label} appears to contain credentials`)
  return value.trim()
}

function termOf(value) {
  return requireText(value, 'keyword term', 120).replace(/\s+/gu, ' ')
}

function sourceUrl(value) {
  if (value == null) return undefined
  const parsed = URL.parse(requireText(value, 'source URL', 2048))
  if (!parsed || !['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password
    || !parsed.hostname.includes('.') || isPrivateHost(parsed.hostname)
    || !isAllowedPublicPort(parsed.protocol, parsed.port)) {
    throw invalid('keyword source must be a public HTTP(S) URL without credentials')
  }
  parsed.hash = ''
  return parsed.href
}

function candidateKeyword(row) {
  if (!isRow(row) || !SOURCE_TYPES.has(row.source)) throw invalid('unknown keyword source')
  const term = termOf(row.term)
  const url = sourceUrl(row.url)
  if (row.source === 'search' && !url) throw invalid('a search keyword requires its source URL')
  return { term, source: row.source, ...(url ? { url } : {}) }
}

function candidateTopic(row) {
  if (!isRow(row) || !Array.isArray(row.keywords) || row.keywords.length > MAX_TOPIC_KEYWORDS) {
    throw invalid(`each topic must provide an array of up to ${MAX_TOPIC_KEYWORDS} keywords`)
  }
  const { title, idea, audience, hook, demo } = row
  return {
    title: requireText(title, 'topic title', 240),
    idea: requireText(idea, 'topic idea', 1600),
    audience: requireText(audience, 'topic audience', 600),
    hook: requireText(hook, 'topic hook', 1600),
    demo: requireText(demo, 'topic demo', 3200),
    keywords: row.keywords.map(candidateKeyword),
  }
}

function requireRequestId(value) {
  if (!matches(REQUEST_ID, value) || SECRET_PATTERN.test(value)) throw invalid('invalid batch or request ID')
  return value
}

function requireRevision(expected, actual) {
  if (!isRevision(expected)) throw invalid('expectedRevision must be a positive integer')
  if (expected !== actual) throw error('topic-conflict', 'record changed, reload it before writing')
}

function initialState(productId) {
  return { schema: 1, productId, keywords: [], batches: [], decisions: [] }
}

function validState(state, productId) {
  const corrupt = () => error('topic-store-corrupt', 'product topic data is invalid')
  if (!isRow(state) || state.schema !== 1 || state.productId !== productId
    || !Array.isArray(state.keywords) || !Array.isArray(state.batches) || !Array.isArray(state.decisions)) {
    throw corrupt()
  }
  const keywordIds = new Set()
  const terms = new Set()
  try {
    for (const keyword of state.keywords) {
      if (!isRow(keyword) || !matches(KEYWORD_ID, keyword.id) || keywordIds.has(keyword.id)
        || !isRevision(keyword.revision) || typeof keyword.archived !== 'boolean') throw corrupt()
      const { term } = candidateKeyword(keyword)
      const key = keyOf(term)
      if (term !== keyword.term || terms.has(key)) throw corrupt()
      terms.add(key)
      keywordIds.add(keyword.id)
    }
  } catch (err) {
    if (err?.code === 'topic-invalid') throw corrupt()
    throw err
  }

  const topics = new Map()
  const batchIds = new Set()
  try {
    for (const batch of state.batches) {
      if (!isRow(batch) || !matches(REQUEST_ID, batch.id) || batchIds.has(batch.id) || !matches(/^[a-f0-9]{64}$/, batch.digest)
        || !Array.isArray(batch.topics) || !batch.topics.length || batch.topics.length > MAX_BATCH_TOPICS) throw corrupt()
      batchIds.add(batch.id)
      for (const [index, topic] of batch.topics.entries()) {
        if (!isRow(topic) || !matches(TOPIC_ID, topic.id) || topics.has(topic.id)
          || topic.batchId !== batch.id || topic.position !== index + 1 || typeof topic.adopted !== 'boolean'
          || !isRevision(topic.revision) || !hasTime(topic.createdAt)
          || (topic.decisionAt !== null && !hasDecisionTime(topic.decisionAt))
          || !Array.isArray(topic.keywordIds) || topic.keywordIds.length > MAX_TOPIC_KEYWORDS
          || new Set(topic.keywordIds).size !== topic.keywordIds.length
          || !topic.keywordIds.every((id) => keywordIds.has(id))
          || !Array.isArray(topic.sources) || topic.sources.length > MAX_TOPIC_KEYWORDS
          || !topic.sources.every(link => isRow(link) && topic.keywordIds.includes(link.keywordId)
            && typeof link.url === 'string' && sourceUrl(link.url) === link.url)) throw corrupt()
        candidateTopic({ ...topic, keywords: [] })
        topics.set(topic.id, topic)
      }
    }
  } catch (err) {
    if (err?.code === 'topic-invalid') throw corrupt()
    throw err
  }

  const decisionIds = new Set()
  const lastByTopic = new Map()
  for (const row of state.decisions) {
    if (!isRow(row) || !matches(REQUEST_ID, row.id) || decisionIds.has(row.id) || !topics.has(row.topicId)
      || typeof row.adopted !== 'boolean' || !isRevision(row.expectedRevision) || !hasDecisionTime(row.at)) throw corrupt()
    const prior = lastByTopic.get(row.topicId)
    if (row.expectedRevision !== (prior ? prior.expectedRevision + 1 : 1) || (prior && row.at <= prior.at)) throw corrupt()
    decisionIds.add(row.id)
    lastByTopic.set(row.topicId, row)
  }
  for (const topic of topics.values()) {
    const last = lastByTopic.get(topic.id)
    if (topic.revision !== (last ? last.expectedRevision + 1 : 1)
      || topic.adopted !== (last?.adopted ?? false) || topic.decisionAt !== (last?.at ?? null)) throw corrupt()
  }
  return state
}

function topicView(row) {
  const { id, batchId, position, title, idea, audience, hook, demo, keywordIds, adopted, revision, createdAt, decisionAt } = row
  const sources = row.sources.map(({ keywordId, url }) => ({ keywordId, url }))
  return { id, batchId, position, title, idea, audience, hook, demo, keywordIds: [...keywordIds], sources, adopted, revision, createdAt, decisionAt }
}

function topicList(state) {
  return state.batches.toReversed().flatMap((batch) => batch.topics)
}

function topicCounts(topics) {
  const counts = new Map()
  for (const topic of topics) {
    for (const id of topic.keywordIds) {
      const count = counts.get(id) ?? { uses: 0, adoptions: 0 }
      count.uses += 1
      count.adoptions += Number(topic.adopted)
      counts.set(id, count)
    }
  }
  return counts
}

function keywordView(row, counts) {
  const { id, term, source, url, archived, revision } = row
  return { id, term, source, ...(url ? { url } : {}), archived, revision, ...(counts.get(id) ?? { uses: 0, adoptions: 0 }) }
}

function newKeyword(input) {
  return { id: `kw_${randomUUID()}`, ...input, archived: false, revision: 1 }
}

function assertNotAborted(signal) {
  if (signal?.aborted) throw new DOMException('topic save cancelled', 'AbortError')
}

export function createProductTopicStore({ paths, getProduct }) {
  const directory = join(dirname(paths.libraryFile), 'topics')
  const trustedRoot = paths.trustedRoot
  const queue = new Map()
  const deleting = new Set()
  const generations = new WeakMap()
  const fences = new WeakMap()

  function serialize(productId, run) {
    if (typeof productId !== 'string' || !PRODUCT_ID.test(productId)) throw invalid('a valid product ID is required')
    const previous = queue.get(productId) ?? Promise.resolve()
    const task = previous.then(run, run)
    queue.set(productId, task)
    return task.finally(() => {
      if (queue.get(productId) === task) queue.delete(productId)
    })
  }

  function checkIdle(productId) {
    if (deleting.has(productId)) throw error('topic-product-busy', 'product deletion is in progress')
  }

  async function readState(productId) {
    let file
    try {
      const parent = await verifyExistingDirSafe(directory, { trustedRoot })
      const path = join(parent.dirReal, `${productId}.json`)
      const handle = await open(path, READ_FLAGS)
      try {
        await verifyExistingDirSafe(directory, { trustedRoot, expectedIdentity: parent })
        const info = await handle.stat()
        if (!info.isFile() || info.size > MAX_FILE_BYTES) {
          throw error('topic-store-corrupt', 'product topic data is unreadable or exceeds its file limit')
        }
        file = await handle.readFile('utf8')
      } finally {
        await handle.close()
      }
    } catch (err) {
      if (err?.code === 'ENOENT') return null
      if (err instanceof ProductsError) throw err
      throw error('topic-storage-failed', 'cannot read the product topic data')
    }
    let state
    try {
      state = JSON.parse(file)
    } catch {
      throw error('topic-store-corrupt', 'product topic data is not valid JSON')
    }
    return validState(state, productId)
  }

  async function writeState(productId, state, beforeCommit = () => {}) {
    beforeCommit()
    const bytes = Buffer.from(JSON.stringify(state) + '\n')
    if (bytes.length > MAX_FILE_BYTES) throw error('payload-too-large', 'product topic data exceeds its file limit')
    try {
      const parent = await ensureSafeMediaDir(directory, { trustedRoot })
      await writeAtomicExclusive(join(directory, `${productId}.json`), bytes, {
        trustedRoot,
        expectedDirIdentity: parent,
        async rename(from, to) {
          beforeCommit()
          await rename(from, to)
        },
      })
    } catch (err) {
      if (err?.name === 'AbortError' || err instanceof ProductsError) throw err
      throw error('topic-storage-failed', 'cannot save the product topic data')
    }
  }

  async function removeState(productId) {
    try {
      const parent = await verifyExistingDirSafe(directory, { trustedRoot })
      await unlink(join(parent.dirReal, `${productId}.json`))
    } catch (err) {
      if (err?.code !== 'ENOENT') throw error('topic-storage-failed', 'cannot remove the product topic data')
    }
  }

  function activeProduct(productId) {
    checkIdle(productId)
    const product = getProduct(productId)
    if (!product) throw error('product-not-found', 'product not found')
    if (product.status !== 'active') throw invalid('product must finish importing before managing its topics')
    return product
  }

  function withProduct(productId, run) {
    return serialize(productId, async () => {
      activeProduct(productId)
      return run(await readState(productId) ?? initialState(productId))
    })
  }

  function generationFence(productId) {
    const product = activeProduct(productId)
    const fence = Object.freeze({})
    fences.set(fence, { product, version: generations.get(product) ?? 0 })
    return fence
  }

  function productUpdated(productId) {
    const product = getProduct(productId)
    generations.set(product, (generations.get(product) ?? 0) + 1)
  }

  function requireFence(productId, fence) {
    if (fence === undefined) return
    const product = activeProduct(productId)
    const captured = fences.get(fence)
    if (!captured || captured.product !== product || captured.version !== (generations.get(product) ?? 0)) {
      throw error('topic-conflict', 'product changed during generation, request new topics')
    }
  }

  async function snapshot(productId) {
    return withProduct(productId, (state) => {
      const topics = topicList(state)
      const counts = topicCounts(topics)
      return {
        keywords: state.keywords.toReversed().map((row) => keywordView(row, counts)),
        topics: topics.map(topicView),
      }
    })
  }

  async function getBatch(productId, batchId) {
    requireRequestId(batchId)
    return withProduct(productId, (state) => {
      const batch = state.batches.find((row) => row.id === batchId)
      return batch ? batch.topics.map(topicView) : null
    })
  }

  async function saveKeyword(productId, { keywordId, term, archived, expectedRevision } = {}) {
    const label = termOf(term)
    if (archived !== undefined && typeof archived !== 'boolean') throw invalid('archived must be boolean')
    return withProduct(productId, async (state) => {
      const match = state.keywords.find((row) => keyOf(row.term) === keyOf(label))
      const counts = topicCounts(topicList(state))
      if (keywordId === undefined) {
        if (archived !== undefined || expectedRevision !== undefined) throw invalid('keyword editing requires its ID')
        if (match) return keywordView(match, counts)
        const row = newKeyword({ term: label, source: 'manual' })
        state.keywords.push(row)
        await writeState(productId, state)
        return keywordView(row, counts)
      }
      const row = state.keywords.find((keyword) => keyword.id === keywordId)
      if (!row) throw error('topic-not-found', 'keyword not found')
      requireRevision(expectedRevision, row.revision)
      if (match && match !== row) throw error('topic-conflict', 'a keyword with this term already exists')
      if (row.term === label && (archived === undefined || row.archived === archived)) return keywordView(row, counts)
      row.term = label
      if (archived !== undefined) row.archived = archived
      row.revision += 1
      await writeState(productId, state)
      return keywordView(row, counts)
    })
  }

  async function saveBatch(productId, { batchId, topics, signal, fence, topicIds } = {}) {
    assertNotAborted(signal)
    requireRequestId(batchId)
    if (!Array.isArray(topics) || !topics.length || topics.length > MAX_BATCH_TOPICS) {
      throw invalid(`batch must contain between 1 and ${MAX_BATCH_TOPICS} topics`)
    }
    if (topicIds && (topicIds.length !== topics.length || new Set(topicIds).size !== topics.length
      || topicIds.some(id => !matches(TOPIC_ID, id)))) throw invalid('invalid reserved topic identifiers')
    const candidates = topics.map(candidateTopic)
    const digest = createHash('sha256').update(JSON.stringify(candidates)).digest('hex')
    return withProduct(productId, async (state) => {
      assertNotAborted(signal)
      const existing = state.batches.find((batch) => batch.id === batchId)
      if (existing) {
        if (existing.digest !== digest) throw error('topic-conflict', 'batch ID already belongs to a different batch')
        return existing.topics.map(topicView)
      }

      if (topicIds && topicList(state).some(row => topicIds.includes(row.id))) throw invalid('reserved topic identifier already in use')
      const keywordByTerm = new Map(state.keywords.map((keyword) => [keyOf(keyword.term), keyword]))
      const createdAt = new Date().toISOString()
      const rows = candidates.map(({ keywords, ...fields }, index) => {
        const keywordIds = new Set()
        const sources = []
        for (const candidate of keywords) {
          const key = keyOf(candidate.term)
          let keyword = keywordByTerm.get(key)
          if (!keyword) {
            keyword = newKeyword(candidate)
            keywordByTerm.set(key, keyword)
            state.keywords.push(keyword)
          }
          keywordIds.add(keyword.id)
          // The keyword's original provenance can differ from the evidence used by this topic.
          if (candidate.source === 'search' && !sources.some(link => link.keywordId === keyword.id && link.url === candidate.url)) {
            sources.push({ keywordId: keyword.id, url: candidate.url })
          }
        }
        return {
          id: topicIds?.[index] ?? `top_${randomUUID()}`, batchId, position: index + 1, ...fields,
          keywordIds: [...keywordIds], sources, adopted: false, revision: 1, createdAt, decisionAt: null,
        }
      })
      state.batches.push({ id: batchId, digest, topics: rows })
      await writeState(productId, state, () => {
        assertNotAborted(signal)
        requireFence(productId, fence)
      })
      return rows.map(topicView)
    })
  }

  async function setAdoption(productId, { topicId, adopted, expectedRevision, requestId } = {}, { inferredRevision = false } = {}) {
    if (typeof topicId !== 'string' || !TOPIC_ID.test(topicId) || typeof adopted !== 'boolean') {
      throw invalid('adoption requires a topic ID and a boolean choice')
    }
    requireRequestId(requestId)
    if (!isRevision(expectedRevision)) throw invalid('expectedRevision must be a positive integer')
    return withProduct(productId, async (state) => {
      const topic = topicList(state).find((row) => row.id === topicId)
      if (!topic) throw error('topic-not-found', 'topic not found')
      const prior = state.decisions.find((row) => row.id === requestId)
      if (prior) {
        if (prior.topicId !== topicId || prior.adopted !== adopted || (!inferredRevision && prior.expectedRevision !== expectedRevision)) {
          throw error('topic-conflict', 'request ID already belongs to a different adoption decision')
        }
        return topicView(topic)
      }
      requireRevision(expectedRevision, topic.revision)
      const at = Math.max(Date.now(), (topic.decisionAt ?? -1) + 1)
      topic.adopted = adopted
      topic.revision += 1
      topic.decisionAt = at
      state.decisions.push({ id: requestId, topicId, adopted, expectedRevision, at })
      await writeState(productId, state)
      return topicView(topic)
    })
  }

  /**
   * The deletion marker excludes writes without holding the product queue
   * across Hub Trash I/O, since the Hub can invoke a restorer in its own queue.
   */
  async function archive(productId, { stage, removeProduct, discardStaged, afterRemove }) {
    const snapshot = await serialize(productId, async () => {
      checkIdle(productId)
      if (!getProduct(productId)) throw error('product-not-found', 'product not found')
      const state = await readState(productId)
      deleting.add(productId)
      return state
    })
    try {
      const result = await stage(snapshot)
      // Publish the index removal first. A crash must never expose a live product
      // with empty history. Trash owns recovery once the index commit succeeds.
      try {
        removeProduct()
      } catch (err) {
        try {
          await discardStaged(result)
        } catch (recoveryError) {
          throw new AggregateError([err, recoveryError], 'product deletion failed and the recovery snapshot remains in Trash')
        }
        throw err
      }
      if (snapshot) await removeState(productId)
      await afterRemove(result)
      return result
    } finally {
      deleting.delete(productId)
    }
  }

  async function restore(productId, archived, restoreProduct) {
    return serialize(productId, async () => {
      checkIdle(productId)
      const snapshot = archived == null ? null : validState(archived, productId)
      const activeState = snapshot && await readState(productId)
      if (activeState && JSON.stringify(activeState) !== JSON.stringify(snapshot)) {
        throw error('topic-conflict', 'different topic history exists for this product; recovery snapshot retained')
      }
      if (snapshot && !activeState) await writeState(productId, snapshot)
      try {
        return await restoreProduct()
      } catch (err) {
        if (snapshot && !activeState && !getProduct(productId)) await removeState(productId)
        throw err
      }
    })
  }

  return {
    snapshot, getBatch, saveKeyword, saveBatch, setAdoption,
    archive, restore, assertIdle: checkIdle, generationFence, productUpdated,
  }
}
