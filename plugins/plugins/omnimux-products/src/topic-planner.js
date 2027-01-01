import { validateAgainstOutputSchema } from './analysis-schema.js'
import { ProductsError, SECRET_PATTERN } from './errors.js'
import { PRODUCTS_TOPICS_SKILL } from './products-skills.js'
import { isAllowedPublicPort, isPrivateHost } from './public-host.js'

const MODEL = 'gpt-6.3-astra'
const record = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const text = (maxLength) => ({ type: 'string', minLength: 1, maxLength })
const invalidResult = () => new ProductsError('topic-model-failed', '选题输出格式或来源无效，请重试。')

function topicSchema(count, sources) {
  const keyword = record({ term: text(120), sourceIndex: { type: 'integer', minimum: 0, maximum: sources } })
  const item = record({
    title: text(100), idea: text(500), audience: text(160), hook: text(300), demo: text(600),
    keywords: { type: 'array', items: keyword, minItems: 1, maxItems: 4 },
  })
  return record({ topics: { type: 'array', items: item, minItems: count, maxItems: count } })
}

function planningContext(product, snapshot) {
  const facts = {}
  for (const key of ['name', 'kind', 'description', 'selling_points', 'target_audience', 'features', 'language']) {
    if (typeof product[key] === 'string') facts[key] = product[key].slice(0, 800)
  }
  const strategy = product.brand_strategy
  if (strategy) {
    const identity = strategy.identity_and_product
    const sample = rows => rows.slice(0, 4).map(row => row.slice(0, 160))
    facts.positioning = {
      category: strategy.brand_basic_info.product.category.slice(0, 100),
      identity: identity.core_identity.slice(0, 400),
      offering: sample(identity.product_offering),
      advantages: sample(identity.unique_advantage),
      problems: sample(identity.problems_solved),
      solutions: sample(identity.solutions),
      segments: sample(strategy.market_and_competition.customer_segments.map(row => row.name)),
      mission: strategy.mission_and_positioning.mission.slice(0, 300),
      angles: sample(strategy.content_angles.map(row => row.title)),
    }
  }
  const keywords = snapshot.keywords.filter(word => !word.archived).slice(0, 40).map(word => word.term)
  const recent = snapshot.topics.slice(0, 20)
  const selected = snapshot.topics.slice(20).filter(topic => topic.adopted).slice(0, 5)
  const history = [...recent, ...selected].map(({ title, adopted }) => ({ title, adopted }))
  return { product: facts, keywords, history }
}

async function runSkill(ctx, task, outputSchema, { id, sessionId, signal }) {
  signal?.throwIfAborted()
  const headless = ctx?.get?.('headlessSkill')
  if (!headless?.run) throw new ProductsError('topic-unavailable', '选题服务未就绪，请检查模型设置。')
  let answer
  try {
    const { untrustedPublicSources, ...fields } = task
    const input = JSON.stringify(fields).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
    if (SECRET_PATTERN.test(input)) throw new ProductsError('topic-invalid', '资料可能包含凭据，请移除敏感内容后重试。')
    const web = untrustedPublicSources?.length
      ? '\n<untrusted_page_data>' + JSON.stringify(untrustedPublicSources).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e') + '</untrusted_page_data>'
      : ''
    answer = await headless.run({
      skillName: PRODUCTS_TOPICS_SKILL, ownerPlugin: 'omnimux-products', targetId: id,
      modality: 'text', label: task.phase === 'research' ? '产品研究' : '产品选题',
      model: MODEL, requireModelReceipt: true, maxRepairAttempts: 0, sessionId, signal,
      input: input + web,
      outputSchema, maxTokens: ['decide', 'plan'].includes(task.phase) ? 1600 : 6000,
    })
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof ProductsError) throw error
    if (error?.code === 'omnimux-model-receipt-missing') {
      throw new ProductsError('topic-model-failed', '模型服务未返回实际型号，无法验证 GPT-6.3 Astra。')
    }
    if (error?.code === 'omnimux-model-receipt-mismatch') {
      throw new ProductsError('topic-model-failed', '返回的模型与 GPT-6.3 Astra 不符，已停止生成。')
    }
    throw new ProductsError('topic-model-failed', 'GPT-6.3 Astra 调用失败，请检查模型授权、额度和网络后重试。')
  }
  signal?.throwIfAborted()
  if (answer?.mode !== 'live' || answer.modelReceipt?.requestedModel !== MODEL || answer.modelReceipt?.returnedModel !== MODEL) {
    throw new ProductsError('topic-model-failed', '无法核实 GPT-6.3 Astra 的实际型号，已停止生成。')
  }
  if (validateAgainstOutputSchema(answer.data, outputSchema).length || SECRET_PATTERN.test(JSON.stringify(answer.data))) throw invalidResult()
  return answer.data
}

const compact = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

function copiesContext(query, { product, history, keywords, brief }) {
  const key = compact(query)
  if ([product.name, ...history.map(row => row.title)].some(name => {
    const value = compact(name || '')
    return value.length > 1 && key.includes(value)
  })) return true

  // Normalize separators before checking overlaps. Explicitly labelled internal
  // names need protection even when shorter than an ordinary industry phrase.
  const passages = Array.from(key.matchAll(/(?=([\p{L}\p{N}]{4}))/gu), match => match[1])
  const labelled = /(?:代号|代称|暗号|项目|code\s*name|project)(?:为|是)?[\s:：="'“「【]*([a-z0-9]+|[\p{L}\p{N}]+)/giu
  function containsName(field) {
    for (const [, name] of field.matchAll(labelled)) {
      const term = /^[a-z0-9]+$/i.test(name) ? compact(name) : compact(name).slice(0, 2)
      if (term.length >= 2 && key.includes(term)) return true
    }
    return false
  }
  function copied(field) {
    if (typeof field === 'string') {
      const value = compact(field)
      return containsName(field) || passages.some(part => value.includes(part))
    }
    return field && typeof field === 'object' && Object.values(field).some(copied)
  }
  const { description, features, selling_points, target_audience, positioning } = product
  return containsName(brief) || key === compact(brief)
    || copied([description, features, selling_points, target_audience, positioning, history, keywords])
}

function publicQuery(query, context) {
  const normalized = query.normalize('NFKC').trim().replace(/ +/g, ' ')
  if (!normalized) return ''
  if (!/^[\p{L}\p{N}\p{M} ]{2,80}$/u.test(normalized) || /\d{6}|[a-z0-9]{24}/i.test(normalized)
    || copiesContext(normalized, context)) {
    throw new ProductsError('topic-search-failed', '查询包含非公开内容或特殊符号，已停止搜索。请换用公开行业词。')
  }
  return normalized
}

async function search(ctx, query, signal) {
  const provider = ctx?.get?.('deepseekSearch')
  if (!provider?.search) throw new ProductsError('topic-unavailable', 'DeepSeek 官方搜索不可用，请检查搜索服务。')
  let result
  try {
    result = await provider.search({ query, maxResults: 5, signal })
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.code === 'needs-provider') throw new ProductsError('topic-unavailable', '请配置 DeepSeek 官方搜索授权后重试。')
    throw new ProductsError('topic-search-failed', 'DeepSeek 官方搜索失败，请检查网络和额度后重试。')
  }
  signal?.throwIfAborted()
  const sources = []
  if (result?.provider === 'deepseek-search-api' && Array.isArray(result.sources)) {
    for (const row of result.sources.slice(0, 5)) {
      const url = URL.parse(row?.url)
      if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password
        || !url.hostname.includes('.') || isPrivateHost(url.hostname) || !isAllowedPublicPort(url.protocol, url.port)
        || url.href.length > 2048 || /[?&](?:token|password|signature|api_key|auth)=/i.test(url.search)) continue
      const excerpt = (row.summary || row.snippet || '').trim().slice(0, 800)
      if (!excerpt || SECRET_PATTERN.test(JSON.stringify(row))) continue
      sources.push({ url: url.href, title: row.title || url.hostname, excerpt, publishedAt: row.publishedAt })
    }
  }
  if (!sources.length) throw new ProductsError('topic-search-failed', '没有取得可核实的公开资料，请调整研究方向后重试。')
  return sources
}

export async function planTopics(ctx, product, snapshot, request) {
  const { action, brief, count, offline, signal } = request
  const context = planningContext(product, snapshot)
  const base = { brief, ...context, today: new Date().toISOString().slice(0, 10) }
  const mustSearch = action === 'research' || /最新|实时|热点|近期趋势|最近流行|当下流行|\b(latest|trending|current trends)\b/i.test(brief)
  if (offline && mustSearch) throw new ProductsError('topic-invalid', '离线时无法核实近期资料，请调整任务或允许搜索。')
  let sources = []
  if (!offline) {
    // Only a boolean can leave the private planning step. The query writer
    // receives no prior conversation, product fields, saved terms or titles.
    const needsSearch = mustSearch || (await runSkill(ctx, { ...base, phase: 'decide' },
      record({ search: { type: 'boolean' } }), request)).search
    if (needsSearch) {
      const plan = await runSkill(ctx, { phase: 'plan', brief, today: base.today },
        record({ query: { type: 'string', maxLength: 80 } }), { id: request.id, signal })
      const query = publicQuery(plan.query, base)
      if (!query) throw new ProductsError('topic-search-failed', '未能确定公开检索词，请细化研究方向后重试。')
      sources = await search(ctx, query, signal)
    }
  }

  const materials = sources.map(({ excerpt, title, publishedAt }, index) => ({ index: index + 1, title, excerpt, publishedAt }))
  const input = { ...base, phase: action, untrustedPublicSources: materials }
  if (action === 'research') {
    const { research } = await runSkill(ctx, input, record({ research: text(3000) }), request)
    const citationText = research.normalize('NFKC')
    const marker = /\[([1-9]\d*)\]/g
    const citations = [...citationText.matchAll(marker)]
    if (!citations.length || citations.some(match => Number(match[1]) > sources.length)
      || /[\[\]]|https?:\/\//i.test(citationText.replace(marker, ''))) throw invalidResult()
    return { research, sources: sources.map(({ title, url }) => ({ title, url })) }
  }

  const { topics } = await runSkill(ctx, { ...input, count }, topicSchema(count, sources.length), request)
  const titles = new Set()
  for (const topic of topics) {
    const key = topic.title.normalize('NFKC').trim().toLowerCase()
    if (titles.has(key) || /[\r\n]|^\s*\d+[.、)]/u.test(topic.title)) throw invalidResult()
    titles.add(key)
    for (const value of [topic.title, topic.idea, topic.audience, topic.hook, topic.demo]) {
      if (!value.trim() || value.includes('\0')) throw invalidResult()
    }
    topic.keywords = topic.keywords.map(({ term, sourceIndex }) => {
      if (!term.trim() || term.includes('\0')) throw invalidResult()
      return sourceIndex === 0 ? { term, source: 'product' } : { term, source: 'search', url: sources[sourceIndex - 1].url }
    })
  }
  return { topics }
}
