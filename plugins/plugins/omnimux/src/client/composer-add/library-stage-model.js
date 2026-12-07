/**
 * 加号整页选素材：分类、提示词和六路数据。
 * 只走公开地址，不引用其他插件的内部模块。
 * 严格对齐 specs/asset-hub-shared-tabs.spec.md 与 specs/asset-hub-shared-tabs-architecture.md
 */
import { mapInspirationRow } from '../components/inspiration-picker/picker-model.js'
import { mapSourceItem } from '../session-guide/trending/trending-source.js'
import { SHARED_PRIMARY_TABS, resolveCloudCategory } from '../shared/asset-hub-tabs/shared-tabs-catalog.js'
import { resolveProductPreview } from '../components/product-picker/product-attachment-sync.js'
import { loadCreativeTemplates } from '../session-guide/templates/creative-templates-client.js'
import FEATURED_SKILLS_JSON from '../session-guide/skills/featured-skills.json' with { type: 'json' }
import {
  COMPOSER_DRAFT_CHANGED_EVENT,
  LIBRARY_STAGE_PROMPT_EVENT,
  draftContainsLibraryPrompt,
  mergeLibraryPrompt,
  removeLibraryPrompt,
} from './library-prompt.js'
import {
  publishActiveSkill,
  readActiveSkill,
  requestSkillAttach,
  subscribeSkillChanged,
} from './skill-event.ts'

export const LIBRARY_STAGE_EVENT = 'omnimux:library-stage'
export const LIBRARY_STAGE_DOCK_ID = 'omnimux-library-stage'
export {
  COMPOSER_DRAFT_CHANGED_EVENT,
  LIBRARY_STAGE_PROMPT_EVENT,
  draftContainsLibraryPrompt,
  mergeLibraryPrompt,
  removeLibraryPrompt,
  publishActiveSkill,
  readActiveSkill,
  requestSkillAttach,
  subscribeSkillChanged,
}

export const LIBRARY_TABS = Object.freeze(
  SHARED_PRIMARY_TABS.map((t) => ({ id: t.id, label: t.nameZh }))
)

const FEATURED_LIMIT = 8
const PAGE_LIMIT = 48

/** 加号各素材入口各自打开的分类。 */
export function tabForKind(kind) {
  const k = String(kind || '').toLowerCase()
  if (k === 'product' || k === 'products') return 'products'
  if (k === 'inspiration') return 'inspiration'
  if (k === 'library' || k === 'assets' || k === 'asset') return 'assets'
  if (k === 'trending' || k === 'hot') return 'trending'
  if (k === 'skill' || k === 'skills') return 'skills'
  if (k === 'featured' || k === 'template' || k === 'templates' || k === 'app') return 'featured'
  return 'featured'
}

/** 当前分类要读哪些来源。精选四路都读，其余只读自己那一路。 */
export function sourcesForTab(tab) {
  if (tab === 'assets') return ['assets']
  if (tab === 'inspiration') return ['inspiration']
  if (tab === 'products') return ['products']
  if (tab === 'trending') return ['trending']
  if (tab === 'skills') return ['skills']
  if (tab === 'featured') return ['featured']
  return ['featured']
}

/**
 * 依据卡片生成对应的 Prompt 草稿
 */
export function promptForCard(card) {
  const name = String(card?.title || card?.name || '').trim()
  if (!name) return ''
  if (card.lane === 'featured') return `请基于模板「${name}」，结合我的产品卖点生成对应视频脚本。`
  if (card.lane === 'assets') return `请结合资产「${name}」继续创作：`
  if (card.lane === 'products') return `请围绕产品「${name}」撰写内容：`
  if (card.lane === 'inspiration') return `请参考本地灵感「${name}」继续创作：`
  if (card.lane === 'trending') return `请对标这条爆款「${name}」复刻一条视频：`
  if (card.lane === 'skills') return `为我运行技能「${name}」，指导下一步创作流程。`
  return ''
}

/** 空输入框写入；已有文字接在后面；同一句不重复（实现收敛于 ./library-prompt.js）。 */

async function requestJson(path, fetchImpl, signal) {
  const fetchFn = fetchImpl || globalThis.fetch
  if (typeof fetchFn !== 'function') throw new Error('无法连接素材服务')
  const response = await fetchFn(path, signal ? { signal } : undefined)
  let body = {}
  try {
    body = await response.json()
  } catch {
    body = {}
  }
  return { ok: Boolean(response?.ok), status: Number(response?.status) || 0, body }
}

function failure(res, fallback) {
  return new Error(res.body?.message || res.body?.error || fallback)
}

async function loadAssets(fetchImpl, limit, deps = {}) {
  const res = await requestJson('/omnimux/assets/library', fetchImpl, deps?.signal)
  if (!res.ok) throw failure(res, '资产库暂时打不开')
  const rows = Array.isArray(res.body?.assets) ? res.body.assets : []
  const total = typeof res.body?.total === 'number' ? res.body.total : undefined
  const items = rows.slice(0, limit).filter((row) => row?.id).map((row) => ({
    id: String(row.id),
    title: String(row.name || row.title || row.id),
    raw: row,
  }))
  items.items = items
  items.total = total
  items.hasMore = false
  return items
}

async function loadProducts(fetchImpl, limit, deps = {}) {
  const res = await requestJson('/omnimux/products', fetchImpl, deps?.signal)
  if (!res.ok) throw failure(res, '产品库暂时打不开')
  const rows = Array.isArray(res.body?.products) ? res.body.products : []
  const total = typeof res.body?.total === 'number' ? res.body.total : undefined
  const items = rows.slice(0, limit).filter((row) => row?.id).map((row) => ({
    id: String(row.id),
    title: String(row.name || row.title || row.id),
    thumbnailUrl: resolveProductPreview(row),
    mediaType: 'image',
    raw: row,
  }))
  items.items = items
  items.total = total
  items.hasMore = false
  return items
}

export async function loadInspiration(fetchImpl, limit, deps = {}) {
  const page = Number(deps?.page) > 0 ? Number(deps.page) : 1
  let catQuery = ''
  if (deps?.category && deps.category !== 'all') {
    catQuery = `&category=${encodeURIComponent(deps.category)}`
  }
  const res = await requestJson(
    `/omnimux/inspiration/local?sort=hot&page=${page}&page_size=${limit}&projection=lean${catQuery}`,
    fetchImpl,
    deps?.signal,
  )
  if (!res.ok) throw failure(res, '灵感库暂时打不开')
  const rows = Array.isArray(res.body?.data?.items)
    ? res.body.data.items
    : (Array.isArray(res.body?.items) ? res.body.items : [])
  const total = typeof res.body?.data?.total === 'number'
    ? res.body.data.total
    : (typeof res.body?.total === 'number' ? res.body.total : undefined)
  const items = rows
    .map((row) => mapInspirationRow(row, true))
    .filter(Boolean)
    .slice(0, limit)
    .map((row) => ({
      id: row.id,
      title: row.title,
      raw: row,
    }))
  const rawCount = rows.length
  const accumulatedCount = (page - 1) * limit + rawCount
  const hasMore = rawCount >= limit && rawCount > 0 && (typeof total === 'number' ? accumulatedCount < total : true)
  items.items = items
  items.total = total
  items.hasMore = hasMore
  return items
}

export async function loadTrending(fetchImpl, limit, deps = {}) {
  const page = Number(deps?.page) > 0 ? Number(deps.page) : 1
  let catQuery = ''
  if (deps?.category && deps.category !== 'all') {
    const cloudCat = resolveCloudCategory(deps.category, 'trending')
    if (cloudCat) {
      catQuery = `&category=${encodeURIComponent(cloudCat)}`
    }
  }
  const res = await requestJson(
    `/omnimux/inspiration?sort=views&page=${page}&page_size=${limit}&projection=lean${catQuery}`,
    fetchImpl,
    deps?.signal,
  )
  if (res.status === 401) {
    const error = new Error('登录后可查看云端灵感')
    error.code = 'need-login'
    throw error
  }
  if (!res.ok) throw failure(res, '爆款趋势暂时打不开')
  const rows = Array.isArray(res.body?.data?.items)
    ? res.body.data.items
    : (Array.isArray(res.body?.items) ? res.body.items : [])
  const total = typeof res.body?.data?.total === 'number'
    ? res.body.data.total
    : (typeof res.body?.total === 'number' ? res.body.total : undefined)
  const items = rows
    .map((row) => mapSourceItem(row))
    .filter(Boolean)
    .slice(0, limit)
    .map((item) => ({
      id: item.id,
      title: item.title,
      trending: item,
      raw: {
        id: item.id,
        title: item.title,
        previewUrl: item.cover || '',
        kind: item.videoUrl ? 'video' : 'image',
        is_local: false,
      },
    }))
  const rawCount = rows.length
  const accumulatedCount = (page - 1) * limit + rawCount
  const hasMore = rawCount >= limit && rawCount > 0 && (typeof total === 'number' ? accumulatedCount < total : true)
  items.items = items
  items.total = total
  items.hasMore = hasMore
  return items
}

async function loadSkills(fetchImpl, limit, deps = {}) {
  const list = Array.isArray(FEATURED_SKILLS_JSON?.skills) ? FEATURED_SKILLS_JSON.skills : []
  const items = list
    .filter((skill) => skill?.id)
    .slice(0, limit)
    .map((skill) => ({
      id: String(skill.id),
      title: String(skill.titleZh || skill.title || skill.id),
      raw: skill,
    }))
  items.items = items
  items.total = list.length
  items.hasMore = false
  return items
}

async function loadFeatured(fetchImpl, limit, deps = {}) {
  const list = await loadCreativeTemplates({ fetchImpl, signal: deps?.signal })
  const items = list.slice(0, limit).map((tpl) => ({
    id: String(tpl.id || tpl.appId || ''),
    title: String(tpl.titleZh || tpl.title || tpl.id),
    raw: tpl,
  }))
  items.items = items
  items.total = list.length
  items.hasMore = false
  return items
}

const LOADERS = {
  featured: loadFeatured,
  assets: loadAssets,
  products: loadProducts,
  inspiration: loadInspiration,
  trending: loadTrending,
  skills: loadSkills,
}

/**
 * @param {string} tab
 * @param {{
 *   page?: number,
 *   pageSize?: number,
 *   category?: string,
 *   search?: string,
 *   signal?: AbortSignal,
 *   fetchImpl?: typeof fetch,
 * }} [deps]
 */
export async function loadLibraryCards(tab, deps = {}) {
  const {
    page = 1,
    pageSize = (tab === 'featured' ? FEATURED_LIMIT : PAGE_LIMIT),
    category,
    search,
    signal,
    fetchImpl,
  } = deps

  const lanes = sourcesForTab(tab)
  const limit = Number(pageSize) > 0 ? Number(pageSize) : (tab === 'featured' ? FEATURED_LIMIT : PAGE_LIMIT)
  const parsedPage = Number(page) > 0 ? Number(page) : 1
  const loaderDeps = {
    ...deps,
    page: parsedPage,
    pageSize: limit,
    category,
    search,
    signal,
    fetchImpl,
  }

  const settled = await Promise.all(
    lanes.map(async (lane) => {
      try {
        const loader = LOADERS[lane]
        if (!loader) return { lane, items: [], total: undefined, hasMore: false, error: null }
        const res = await loader(fetchImpl, limit, loaderDeps)
        const items = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : [])
        const total = typeof res?.total === 'number' ? res.total : undefined
        const hasMore = Boolean(res?.hasMore)
        return { lane, items, total, hasMore, error: null }
      } catch (caught) {
        return {
          lane,
          items: [],
          total: undefined,
          hasMore: false,
          error: {
            message: caught instanceof Error ? caught.message : String(caught),
            code: caught?.code || '',
          },
        }
      }
    }),
  )

  const cards = []
  const errors = {}
  let hasMore = false
  let total = undefined

  for (const row of settled) {
    if (row.error) errors[row.lane] = row.error
    for (const item of row.items) cards.push({ ...item, lane: row.lane })
    if (row.hasMore) hasMore = true
    if (typeof row.total === 'number') {
      total = (total === undefined ? 0 : total) + row.total
    }
  }

  return { cards, errors, lanes, hasMore, page: parsedPage, total }
}
