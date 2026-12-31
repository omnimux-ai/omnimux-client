/**
 * @file service.js
 * Unified, lightweight, read-only discovery service across all four OmniMux
 * built-in creative catalogs:
 *   - creative templates (402: 395 templates + 7 featured apps)
 *   - marketing presets (222: 104 formats, 84 hooks, 34 styles)
 *   - local + bundled/cloud public assets (via `assetLibrary.searchAssets`)
 *   - local + cloud inspirations (via `inspirationLibrary.searchInspirations`)
 *
 * Also supports one-step `detail_id` readback for templates and presets so
 * agents avoid an extra domain-activation round trip before adapting a match.
 */

import { getBilingualFallbackQuery, sanitizeLosslessJson } from '../../lib/host-kit.js'
import { sanitizePreviewUrl } from '../tools/creative-brief.js'

export const CATALOG_SCOPES = Object.freeze(['templates', 'presets', 'assets', 'inspirations'])
export const DEFAULT_CATALOG_LIMIT = 5
export const MAX_CATALOG_LIMIT = 15
export const DEFAULT_CLOUD_INSPIRATION_TIMEOUT_MS = 3000

const SCOPE_SET = new Set(CATALOG_SCOPES)

const TEMPLATE_CATEGORY_SLUGS = new Set([
  'hook-intro',
  'apps-software',
  'ugc-review',
  'cinematic-vfx',
  'fashion-try-on',
  'industry-packs',
  'durability-test',
])

const TEMPLATE_CATEGORY_ZH = new Set([
  '黄金开场',
  '软件应用',
  '真实种草',
  '视效大片',
  '模特试穿',
  '行业精选',
  '硬核评测',
])

const PRESET_DIMENSIONS = new Set(['format', 'hook', 'style'])

const ASSET_TYPE_FILTERS = new Set([
  'character',
  'scene',
  'style',
  'prop',
  'knowledge',
  'custom',
  'material',
  'audio',
])

const ASSET_SUB_CATEGORY_FILTERS = new Set([
  'hook',
  'green-screen',
  'female',
  'male',
  'bgm',
  'voiceover',
])

function trimText(value, max = 160) {
  if (typeof value !== 'string' || !value) return ''
  return value.length > max ? `${value.slice(0, max)}...` : value
}

function resolveBucketFilters(scopes, rawCategory, rawQuery) {
  const category = typeof rawCategory === 'string' ? rawCategory.trim() : ''
  const query = typeof rawQuery === 'string' ? rawQuery.trim() : ''
  const lowerCat = category.toLowerCase()
  const singleScope = scopes.length === 1

  let templateCategory
  let templateQuery = query
  let presetDimension = 'all'
  let presetCategory
  let assetType
  let assetSubCategory
  let inspCategory

  if (category) {
    if (singleScope) {
      const only = scopes[0]
      if (only === 'templates') templateCategory = category
      else if (only === 'presets') {
        if (PRESET_DIMENSIONS.has(lowerCat)) presetDimension = lowerCat
        else presetCategory = category
      } else if (only === 'assets') {
        if (ASSET_TYPE_FILTERS.has(lowerCat)) assetType = lowerCat
        else if (ASSET_SUB_CATEGORY_FILTERS.has(lowerCat)) assetSubCategory = lowerCat
        else assetType = category
      } else if (only === 'inspirations') {
        inspCategory = category
      }
    } else {
      if (TEMPLATE_CATEGORY_SLUGS.has(lowerCat) || TEMPLATE_CATEGORY_ZH.has(category)) {
        templateCategory = category
      } else if (lowerCat === 'hook') {
        templateCategory = 'hook-intro'
      } else if (!templateQuery) {
        templateQuery = category
      }

      if (PRESET_DIMENSIONS.has(lowerCat)) {
        presetDimension = lowerCat
      } else if (category) {
        // Preset categories use localized labels like "UGC 广告", "产品演示", etc.
        if (lowerCat.includes('ugc') || lowerCat.includes('演示') || lowerCat.includes('asmr') || lowerCat.includes('生活') || lowerCat.includes('热门')) {
          presetCategory = category
        }
      }

      if (ASSET_TYPE_FILTERS.has(lowerCat)) {
        assetType = lowerCat
      } else if (ASSET_SUB_CATEGORY_FILTERS.has(lowerCat)) {
        assetSubCategory = lowerCat
      }
    }
  }

  return {
    query,
    templateCategory,
    templateQuery,
    presetDimension,
    presetCategory,
    assetType,
    assetSubCategory,
    inspCategory,
  }
}

function summarizeAssetLocal(item) {
  const id = item?.id || ''
  return {
    source: 'local',
    id,
    name: item?.name || '',
    type: item?.type || 'custom',
    cite: item?.cite || '',
    tags: Array.isArray(item?.tags) ? item.tags.slice(0, 8) : [],
    description: trimText(item?.description || '', 140),
    ...(id ? { previewAssetId: `@asset/${id}` } : {}),
  }
}

function summarizeAssetCloud(item) {
  const previewUrl = sanitizePreviewUrl(item?.thumb_url || item?.cover_url)
  return {
    source: 'cloud',
    id: item?.id || '',
    name: item?.name || '',
    category: item?.category || '',
    sub_category: item?.sub_category || '',
    media_type: item?.media_type || '',
    tags: Array.isArray(item?.tags) ? item.tags.slice(0, 8) : [],
    description: trimText(item?.description || '', 140),
    ...(previewUrl ? { previewUrl } : {}),
  }
}

function summarizeInspirationLocal(item) {
  const id = item?.id || ''
  return {
    source: 'local',
    id,
    title: item?.title || '',
    platform: item?.platform || '',
    type: item?.type || '',
    tags: Array.isArray(item?.tags) ? item.tags.slice(0, 8) : [],
    hook_summary: trimText(typeof item?.hook_summary === 'string' ? item.hook_summary : '', 140),
    ...(id ? { previewAssetId: `@inspiration/${id}/cover` } : {}),
  }
}

function summarizeInspirationCloud(item) {
  const previewUrl = sanitizePreviewUrl(item?.cover_url)
  return {
    source: 'cloud',
    id: item?.id || '',
    cloud_id: item?.cloud_id || item?.id || '',
    local_id: item?.local_id || null,
    title: item?.title || '',
    platform: item?.platform || '',
    type: item?.type || '',
    category: item?.category || '',
    views: typeof item?.views === 'number' ? item.views : 0,
    tags: Array.isArray(item?.tags) ? item.tags.slice(0, 8) : [],
    ...(previewUrl ? { previewUrl } : {}),
  }
}

async function queryInspirationCatalogFallback(catalog, query, category, limit, signal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  let timer = null
  const onOuterAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener?.('abort', onOuterAbort, { once: true })
  }
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(`cloud inspiration search timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    timer.unref?.()
  }
  let onRaceAbort = null
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0
  const raceWithAbort = async (task) => {
    if (timeoutMs <= 0 && !signal) return task
    if (controller.signal.aborted) {
      throw controller.signal.reason || new Error('cloud inspiration search aborted')
    }
    const observed = Promise.resolve(task)
    observed.then(undefined, (err) => {
      if (controller.signal.aborted) {
        console.debug?.('[omnimux] cloud inspiration promise settled after abort/timeout:', err instanceof Error ? err.message : String(err))
      }
    })
    try {
      return await Promise.race([
        observed,
        new Promise((_, reject) => {
          onRaceAbort = () => {
            reject(controller.signal.reason || new Error('cloud inspiration search aborted'))
          }
          if (controller.signal.aborted) {
            onRaceAbort()
            return
          }
          controller.signal.addEventListener('abort', onRaceAbort, { once: true })
        }),
      ])
    } finally {
      if (onRaceAbort) {
        controller.signal.removeEventListener('abort', onRaceAbort)
        onRaceAbort = null
      }
    }
  }
  try {
    if (controller.signal.aborted) {
      return {
        status: timedOut ? 'timeout' : 'aborted',
        cloud_status: timedOut ? 'timeout' : 'aborted',
        cloud_error: timedOut
          ? `cloud inspiration search timed out after ${timeoutMs}ms`
          : 'cloud inspiration search aborted',
        total: 0,
        local_total: 0,
        cloud_total: 0,
        items: [],
      }
    }
    const baseQuery = {
      q: query || undefined,
      category: category || undefined,
      page: 1,
      page_size: limit,
    }
    let res = await raceWithAbort(catalog.listItems(baseQuery, { signal: controller.signal }))
    let rows = Array.isArray(res?.items) ? res.items : []
    const trimmedQuery = typeof query === 'string' ? query.trim() : ''
    const hasRemainingBudget = deadline === 0 || deadline - Date.now() > 300
    if (rows.length === 0 && trimmedQuery && !controller.signal.aborted && hasRemainingBudget) {
      const fallbackQ = getBilingualFallbackQuery(trimmedQuery)
      if (fallbackQ && fallbackQ !== trimmedQuery.toLowerCase()) {
        res = await raceWithAbort(catalog.listItems({ ...baseQuery, q: fallbackQ }, { signal: controller.signal }))
        rows = Array.isArray(res?.items) ? res.items : []
      }
    }
    const items = rows.slice(0, limit).map((row) => {
      const rawId = row?.id != null ? String(row.id).trim() : ''
      return summarizeInspirationCloud({
        id: rawId,
        cloud_id: rawId,
        local_id: null,
        title: row?.title || '',
        platform: row?.source_platform || row?.platform || '',
        type: row?.type || '',
        category: row?.category || '',
        views: typeof row?.views === 'number' ? row.views : (Number(row?.stats?.views) || 0),
        tags: Array.isArray(row?.tags) ? row.tags : [],
        cover_url: row?.cover_url || '',
      })
    })
    return {
      status: 'ok',
      cloud_status: 'ok',
      total: Number(res?.total) || items.length,
      local_total: 0,
      cloud_total: Number(res?.total) || items.length,
      items,
    }
  } catch (err) {
    const isAuth = err?.code === 'needs-omnimux' || err?.status === 401
    const isAborted = !timedOut && Boolean(signal?.aborted)
    const status = timedOut ? 'timeout' : (isAborted ? 'aborted' : (isAuth ? 'auth-required' : 'error'))
    return {
      status,
      cloud_status: status,
      cloud_error: timedOut
        ? `cloud inspiration search timed out after ${timeoutMs}ms`
        : (isAborted ? 'cloud inspiration search aborted' : (err instanceof Error ? err.message : String(err))),
      total: 0,
      local_total: 0,
      cloud_total: 0,
      items: [],
    }
  } finally {
    if (onRaceAbort) controller.signal.removeEventListener('abort', onRaceAbort)
    if (timer) clearTimeout(timer)
    if (signal) signal.removeEventListener?.('abort', onOuterAbort)
  }
}

function buildNextSteps(results, totalHits) {
  const steps = []
  if (results.templates?.items?.length > 0) {
    steps.push('Call omnimux_catalog_search({ detail_id: "<template_id>" }) to read the full bilingual prompt, workflow, or manifest.')
  }
  if (results.presets?.items?.length > 0) {
    steps.push('Call omnimux_catalog_search({ detail_id: "<preset_id>" }) to read the full marketing preset prompt.')
  }
  if (results.assets?.items?.some((it) => it.source === 'cloud')) {
    steps.push('To download a public asset locally, activate domain "assets" via omnimux_activate_tools and call assets_cloud_save({ id }).')
  }
  if (results.inspirations?.items?.some((it) => it.source === 'cloud')) {
    steps.push('To localize a cloud inspiration item, activate domain "inspiration" via omnimux_activate_tools and call inspiration_create({ cloud_id }).')
  }
  const visualCandidates = ['templates', 'assets', 'inspirations']
    .flatMap((scope) => Array.isArray(results[scope]?.items) ? results[scope].items : [])
    .filter((it) => Boolean(it?.previewUrl || it?.previewAssetId))
  if (visualCandidates.length >= 2) {
    steps.push('If creative direction is genuinely ambiguous, pass 2-4 visual candidates (with previewUrl or previewAssetId) to omnimux_ask_creative_brief instead of plain text questions; skip if the user already specified or pre-bound a template.')
  }
  if (totalHits === 0) {
    steps.push('Retry with a broader Chinese or English keyword, or filter using one of the returned facets.')
  }
  return steps
}

/**
 * Execute unified read-only discovery across OmniMux built-in creative catalogs.
 * @param {object} ctx Cordis Host context
 * @param {object} [args]
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [exec]
 */
export async function searchUnifiedCatalog(ctx, args = {}, exec = {}) {
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  const hasDetailId = Object.hasOwn(safeArgs, 'detail_id') && safeArgs.detail_id !== undefined
  const detailId = typeof safeArgs.detail_id === 'string' ? safeArgs.detail_id.trim() : ''
  if (hasDetailId && !detailId) {
    return {
      ok: false,
      error: 'invalid-detail-id',
      retryable: true,
      remediation: 'Pass a non-empty template or preset ID string for detail_id.',
    }
  }

  // One-step detail readback mode for creative templates and marketing presets.
  if (detailId) {
    const [{ getCreativeTemplateDetail }, { getMarketingPresetDetail }] = await Promise.all([
      import('../templates/tools.js'),
      import('../presets/tools.js'),
    ])
    const templateDetail = getCreativeTemplateDetail(detailId)
    if (templateDetail) {
      return sanitizeLosslessJson({
        ok: true,
        mode: 'detail',
        source: 'template',
        item: templateDetail,
        next_steps: [
          'Adapt the verified product facts into this template prompt or workflow without inventing unverified claims.',
        ],
      }, { undefinedProperty: 'null', nullishFallback: {} })
    }
    const presetDetail = getMarketingPresetDetail(detailId)
    if (presetDetail) {
      return sanitizeLosslessJson({
        ok: true,
        mode: 'detail',
        source: 'preset',
        item: presetDetail,
        next_steps: [
          'Apply this preset hook, format, or visual style specification directly to your script or media prompt.',
        ],
      }, { undefinedProperty: 'null', nullishFallback: {} })
    }
    return {
      ok: false,
      error: 'detail-not-found',
      detail_id: detailId,
      retryable: true,
      remediation: 'Call omnimux_catalog_search with a query to list valid template or preset IDs; for asset or inspiration IDs activate assets or inspiration domain.',
    }
  }

  // Strict runtime validation (DSH forbids schema min/max/minItems keywords).
  if (safeArgs.limit !== undefined && (!Number.isInteger(safeArgs.limit) || safeArgs.limit < 1 || safeArgs.limit > MAX_CATALOG_LIMIT)) {
    return {
      ok: false,
      error: 'invalid-limit',
      retryable: true,
      remediation: `Pass an integer limit between 1 and ${MAX_CATALOG_LIMIT}.`,
    }
  }
  const limit = safeArgs.limit ?? DEFAULT_CATALOG_LIMIT

  let scopes = [...CATALOG_SCOPES]
  if (safeArgs.scopes !== undefined) {
    if (!Array.isArray(safeArgs.scopes) || safeArgs.scopes.length === 0 || safeArgs.scopes.some((s) => typeof s !== 'string' || !SCOPE_SET.has(s))) {
      return {
        ok: false,
        error: 'invalid-scopes',
        validScopes: [...CATALOG_SCOPES],
        retryable: true,
        remediation: `Pass one or more scopes from: ${CATALOG_SCOPES.join(', ')}.`,
      }
    }
    scopes = [...new Set(safeArgs.scopes)]
  }

  const includeCloud = safeArgs.include_cloud !== false
  const timeoutMs = Number.isFinite(exec?.timeoutMs) && exec.timeoutMs > 0
    ? Math.floor(exec.timeoutMs)
    : DEFAULT_CLOUD_INSPIRATION_TIMEOUT_MS
  const filters = resolveBucketFilters(scopes, safeArgs.category, safeArgs.query)

  const tasks = []
  for (const scope of scopes) {
    if (scope === 'templates') {
      tasks.push(
        import('../templates/tools.js').then(({ queryCreativeTemplates }) => {
          const res = queryCreativeTemplates({
            category: filters.templateCategory,
            query: filters.templateQuery || undefined,
            limit,
            includeZhSummary: true,
          })
          return {
            scope,
            data: {
              status: 'ok',
              total: res.total,
              items: res.items.map((item) => {
                const { thumbnailUrl, ...rest } = item
                const previewUrl = sanitizePreviewUrl(thumbnailUrl)
                return {
                  ...rest,
                  ...(previewUrl ? { previewUrl } : {}),
                }
              }),
              ...(res.facets ? { facets: res.facets } : {}),
            },
          }
        }),
      )
    } else if (scope === 'presets') {
      tasks.push(
        import('../presets/tools.js').then(({ queryMarketingPresets }) => {
          const res = queryMarketingPresets({
            dimension: filters.presetDimension,
            category: filters.presetCategory,
            query: filters.query || undefined,
            limit,
          })
          return {
            scope,
            data: {
              status: 'ok',
              total: res.total,
              items: res.items.map((item) => ({
                id: item.id,
                dimension: item.dimension,
                dimensionName: item.dimensionName,
                title: item.title,
                titleZh: item.titleZh,
                categoryNameZh: item.categoryNameZh,
                description: trimText(item.description, 140),
                promptPreview: trimText(item.prompt, 160),
              })),
              ...(res.facets ? { facets: res.facets } : {}),
            },
          }
        }),
      )
    } else if (scope === 'assets') {
      tasks.push(
        (async () => {
          const assetLib = ctx?.get?.('assetLibrary')
          if (typeof assetLib?.searchAssets !== 'function') {
            return {
              scope,
              data: {
                status: 'unavailable',
                reason: 'assetLibrary seam not mounted',
                total: 0,
                local_total: 0,
                cloud_total: 0,
                items: [],
              },
            }
          }
          const res = await assetLib.searchAssets({
            query: filters.query,
            type: filters.assetType,
            sub_category: filters.assetSubCategory,
            include_cloud: includeCloud,
            limit,
          })
          const localRows = Array.isArray(res?.assets) ? res.assets : []
          const cloudRows = Array.isArray(res?.cloud_assets) ? res.cloud_assets : []
          const localItems = localRows.slice(0, limit).map(summarizeAssetLocal)
          const remaining = Math.max(0, limit - localItems.length)
          const cloudItems = cloudRows.slice(0, remaining).map(summarizeAssetCloud)
          const merged = [...localItems, ...cloudItems]
          const cloudTotal = Number(res?.cloud_total) || 0
          return {
            scope,
            data: {
              status: res?.cloud_error && merged.length === 0 ? 'error' : 'ok',
              total: localRows.length + cloudTotal,
              local_total: localRows.length,
              cloud_total: cloudTotal,
              items: merged,
              ...(res?.cloud_error ? { cloud_error: String(res.cloud_error) } : {}),
              ...(res?.cloud_facets ? { facets: res.cloud_facets } : {}),
            },
          }
        })(),
      )
    } else if (scope === 'inspirations') {
      tasks.push(
        (async () => {
          const inspLib = ctx?.get?.('inspirationLibrary')
          if (typeof inspLib?.searchInspirations === 'function') {
            const res = await inspLib.searchInspirations(
              {
                query: filters.query,
                category: filters.inspCategory,
                include_cloud: includeCloud,
                limit,
              },
              { signal: exec?.signal, timeoutMs },
            )
            const localRows = Array.isArray(res?.items) ? res.items : []
            const cloudRows = Array.isArray(res?.cloud_items) ? res.cloud_items : []
            const localItems = localRows.slice(0, limit).map(summarizeInspirationLocal)
            const remaining = Math.max(0, limit - localItems.length)
            const cloudItems = cloudRows.slice(0, remaining).map(summarizeInspirationCloud)
            const merged = [...localItems, ...cloudItems]
            const cloudTotal = Number(res?.cloud_total) || 0
            const cloudStatus = res?.cloud_status || 'unknown'
            const bucketStatus = cloudStatus !== 'ok' && cloudStatus !== 'skipped' && merged.length === 0
              ? cloudStatus
              : 'ok'
            return {
              scope,
              data: {
                status: bucketStatus,
                cloud_status: cloudStatus,
                total: localRows.length + cloudTotal,
                local_total: localRows.length,
                cloud_total: cloudTotal,
                items: merged,
                ...(res?.cloud_error ? { cloud_error: String(res.cloud_error) } : {}),
              },
            }
          }
          const catalog = ctx?.get?.('inspirationCatalog')
          if (includeCloud && typeof catalog?.listItems === 'function') {
            const fallback = await queryInspirationCatalogFallback(
              catalog,
              filters.query,
              filters.inspCategory,
              limit,
              exec?.signal,
              timeoutMs,
            )
            return { scope, data: fallback }
          }
          return {
            scope,
            data: {
              status: 'unavailable',
              reason: 'inspirationLibrary seam not mounted',
              total: 0,
              local_total: 0,
              cloud_total: 0,
              items: [],
            },
          }
        })(),
      )
    }
  }

  const settled = await Promise.allSettled(tasks)
  /** @type {Record<string, any>} */
  const buckets = {}
  let totalHits = 0
  /** @type {Record<string, unknown>} */
  const aggregatedFacets = {}

  for (let i = 0; i < settled.length; i += 1) {
    const outcome = settled[i]
    const fallbackScope = scopes[i]
    if (outcome.status === 'fulfilled') {
      const { scope, data } = outcome.value
      buckets[scope] = data
      totalHits += Array.isArray(data.items) ? data.items.length : 0
      if (data.facets) aggregatedFacets[scope] = data.facets
    } else {
      buckets[fallbackScope] = {
        status: 'error',
        error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
        total: 0,
        items: [],
      }
    }
  }

  // Always provide helpful facets when totalHits === 0.
  if (totalHits === 0) {
    if (!aggregatedFacets.templates && scopes.includes('templates')) {
      const { getCreativeTemplateFacets } = await import('../templates/tools.js')
      aggregatedFacets.templates = getCreativeTemplateFacets()
    }
    if (!aggregatedFacets.presets && scopes.includes('presets')) {
      const { getMarketingPresetFacets } = await import('../presets/tools.js')
      aggregatedFacets.presets = getMarketingPresetFacets(filters.presetDimension)
    }
  }

  return sanitizeLosslessJson({
    ok: true,
    mode: 'search',
    query: filters.query,
    scopes,
    total_hits: totalHits,
    buckets,
    ...(Object.keys(aggregatedFacets).length > 0 ? { facets: aggregatedFacets } : {}),
    next_steps: buildNextSteps(buckets, totalHits),
  }, { undefinedProperty: 'null', nullishFallback: {} })
}
