import {
  OPERATIONAL_LIMITS,
  TIKTOK_CATEGORIES,
  computeAcceleration,
} from './constants.js'
import { SelectionError } from './errors.js'
import { normalizeProductInput, normalizeProductKey } from './store.js'
import { parseCsvRows, parseSnapshotPayload } from './snapshot-parser.js'
import {
  extractHubProductDetail,
  extractItemsFromHubResponse,
  inspectShopDetailStatus,
  normalizeHubReviews,
  normalizeHubShopItem,
  normalizeHubVideos,
} from './hub-response-normalizer.js'
import {
  DEFAULT_CACHE_LIMITS,
  DEFAULT_RANK_QUERIES,
  TERMINAL_SOCIAL_ERROR_CODES,
  applyProductFilters,
  computeUnavailableFields,
  createTtlCache,
  dedupeInFlight,
  formatSocialDataErrorMessage,
  mergeProductWithLive,
  sortProducts,
} from './product-query-cache.js'

export { parseCsvRows, parseSnapshotPayload }

function isSelectionAuthError(code) {
  return code === 'needs-omnimux' || code === 'omnimux-unconfigured' || code === 'official-credential-required'
}

/**
 * Create the dual-mode DataSource adapter (Hub live socialData + imported CSV/JSON snapshots).
 */
export function createDataSourceAdapter({ store, getService, logger, cacheConfig = {} }) {
  const nowFn = typeof cacheConfig.now === 'function' ? cacheConfig.now : () => Date.now()
  const maxEntries = Math.max(10, Number(cacheConfig.maxEntries) || DEFAULT_CACHE_LIMITS.maxEntries)
  const listTtlMs = Number(cacheConfig.listTtlMs ?? DEFAULT_CACHE_LIMITS.listTtlMs)
  const detailTtlMs = Number(cacheConfig.detailTtlMs ?? DEFAULT_CACHE_LIMITS.detailTtlMs)
  const detailInvalidTtlMs = Number(cacheConfig.detailInvalidTtlMs ?? DEFAULT_CACHE_LIMITS.detailInvalidTtlMs)
  const videosTtlMs = Number(cacheConfig.videosTtlMs ?? DEFAULT_CACHE_LIMITS.videosTtlMs)
  const reviewsTtlMs = Number(cacheConfig.reviewsTtlMs ?? DEFAULT_CACHE_LIMITS.reviewsTtlMs)

  const listCache = createTtlCache(maxEntries, nowFn)
  const detailCache = createTtlCache(maxEntries, nowFn)
  const videosCache = createTtlCache(maxEntries, nowFn)
  const reviewsCache = createTtlCache(maxEntries, nowFn)
  const inFlight = new Map()

  function attachLibraryFlags(items) {
    const inLib = store.getLibraryKeySet()
    return items.map((item) => ({
      ...item,
      inLibrary: inLib.has(normalizeProductKey(item.productId, item.region)),
    }))
  }

  function resolveSnapshot(snapshotId) {
    if (snapshotId) {
      const found = store.getSnapshot(snapshotId)
      if (!found) throw new SelectionError('not-found', `Snapshot ${snapshotId} not found`)
      return found
    }
    return null
  }

  async function queryRank(params = {}) {
    const region = String(params.region || 'US').trim().toUpperCase()
    const granularity = String(params.granularity || 'daily')
    const period = String(params.period || new Date(nowFn() - 86400000).toISOString().slice(0, 10))
    const category = String(params.category || '').trim()
    const sortField = String(params.sortField || 'periodSales')
    const sortDir = params.sortDir === 'asc' ? 'asc' : 'desc'
    const page = Math.max(1, Number.parseInt(String(params.page || '1'), 10) || 1)
    const pageSize = Math.min(50, Math.max(1, Number.parseInt(String(params.pageSize || OPERATIONAL_LIMITS.pageSize), 10) || OPERATIONAL_LIMITS.pageSize))
    const forceRefresh = Boolean(params.forceRefresh)

    const snap = resolveSnapshot(params.snapshotId)
    if (snap) {
      const filtered = applyProductFilters(snap.items, { category })
      const sorted = sortProducts(filtered, sortField, sortDir)
      const slice = sorted.slice((page - 1) * pageSize, page * pageSize).map((item, i) => ({
        ...item,
        rank: (page - 1) * pageSize + i + 1,
        rankPeriod: `${granularity} ${period}`,
      }))
      return {
        source: 'snapshot',
        snapshotId: snap.id,
        snapshotName: snap.name,
        region,
        granularity,
        period,
        page,
        pageSize,
        total: sorted.length,
        totalPages: Math.max(1, Math.ceil(sorted.length / pageSize)),
        unavailableFields: computeUnavailableFields(sorted),
        cached: false,
        fetchedAt: null,
        items: attachLibraryFlags(slice),
      }
    }

    const socialData = getService?.('socialData')
    if (!socialData || typeof socialData.fetch !== 'function') {
      throw new SelectionError(
        'needs-provider',
        'Hub socialData seam is not mounted (needs-hub). Sign in to OmniMux or import a CSV/JSON product snapshot.'
      )
    }

    const cacheKey = `rank::${region}::${category.toLowerCase()}`
    let entry = !forceRefresh ? listCache.get(cacheKey) : null
    let cached = Boolean(entry)

    if (!entry) {
      entry = await dedupeInFlight(inFlight, cacheKey, async () => {
        const candidateQueries = category ? [category] : DEFAULT_RANK_QUERIES
        let rawRes = null
        let normalized = []
        let lastError = null

        for (let qIdx = 0; qIdx < candidateQueries.length; qIdx += 1) {
          const queryKeyword = candidateQueries[qIdx]
          try {
            const res = await socialData.fetch({
              platform: 'tiktok',
              capability: 'shop_search_v2',
              query: queryKeyword,
              region,
            })
            const rawList = extractItemsFromHubResponse(res)
            const sourceDetail = `${region} ${granularity} ${period} ${category || '全部'}`
            const items = rawList
              .map((item, idx) => normalizeHubShopItem(item, idx, region, 'rank', sourceDetail))
              .filter(Boolean)
            rawRes = res
            normalized = items
            if (items.length > 0) break
          } catch (err) {
            logger?.warn?.('omnimux-tiktok-selection: rank query failed', {
              query: queryKeyword,
              code: err?.code,
              error: err?.message,
            })
            if (TERMINAL_SOCIAL_ERROR_CODES.has(err?.code) || category || qIdx === candidateQueries.length - 1) {
              const code = isSelectionAuthError(err?.code) ? 'needs-omnimux' : 'upstream-failed'
              const message = formatSocialDataErrorMessage(err, 'TikTok Shop rank query failed', { suggestSnapshot: true })
              throw new SelectionError(code, message)
            }
            lastError = err
          }
        }
        if (!rawRes && lastError) {
          const code = isSelectionAuthError(lastError?.code) ? 'needs-omnimux' : 'upstream-failed'
          const message = formatSocialDataErrorMessage(lastError, 'TikTok Shop rank query failed', { suggestSnapshot: true })
          throw new SelectionError(code, message)
        }

        const freshEntry = { items: normalized, fetchedAt: new Date(nowFn()).toISOString() }
        listCache.set(cacheKey, freshEntry, listTtlMs)
        return freshEntry
      })
      cached = false
    }

    const sorted = sortProducts(entry.items, sortField, sortDir)
    const slice = sorted.slice((page - 1) * pageSize, page * pageSize).map((item, i) => ({
      ...item,
      rank: (page - 1) * pageSize + i + 1,
    }))

    return {
      source: 'omnimux_social_data',
      region,
      granularity,
      period,
      page,
      pageSize,
      total: sorted.length,
      totalPages: Math.max(1, Math.ceil(sorted.length / pageSize)),
      unavailableFields: computeUnavailableFields(entry.items),
      cached,
      fetchedAt: entry.fetchedAt,
      items: attachLibraryFlags(slice),
    }
  }

  async function searchProducts(params = {}) {
    const region = String(params.region || 'US').trim().toUpperCase()
    const keyword = String(params.keyword || '').trim()
    const category = String(params.category || '').trim()
    const sortField = String(params.sortField || 'sales7d')
    const sortDir = params.sortDir === 'asc' ? 'asc' : 'desc'
    const page = Math.max(1, Number.parseInt(String(params.page || '1'), 10) || 1)
    const pageSize = Math.min(50, Math.max(1, Number.parseInt(String(params.pageSize || OPERATIONAL_LIMITS.pageSize), 10) || OPERATIONAL_LIMITS.pageSize))
    const forceRefresh = Boolean(params.forceRefresh)

    const snap = resolveSnapshot(params.snapshotId)
    if (snap) {
      const filtered = applyProductFilters(snap.items, { ...params, keyword, category })
      const sorted = sortProducts(filtered, sortField, sortDir)
      const slice = sorted.slice((page - 1) * pageSize, page * pageSize)
      return {
        source: 'snapshot',
        snapshotId: snap.id,
        snapshotName: snap.name,
        region,
        keyword,
        page,
        pageSize,
        total: sorted.length,
        totalPages: Math.max(1, Math.ceil(sorted.length / pageSize)),
        unavailableFields: computeUnavailableFields(sorted),
        cached: false,
        fetchedAt: null,
        items: attachLibraryFlags(slice),
      }
    }

    if (!keyword && !category) {
      throw new SelectionError('invalid-request', 'keyword, category, or snapshotId is required to search products')
    }
    const socialData = getService?.('socialData')
    if (!socialData || typeof socialData.fetch !== 'function') {
      throw new SelectionError(
        'needs-provider',
        'Hub socialData seam is not mounted (needs-hub). Sign in to OmniMux or import a CSV/JSON product snapshot.'
      )
    }

    const queryText = keyword || category
    const cacheKey = `search::${region}::${queryText.toLowerCase()}`
    let entry = !forceRefresh ? listCache.get(cacheKey) : null
    let cached = Boolean(entry)

    if (!entry) {
      entry = await dedupeInFlight(inFlight, cacheKey, async () => {
        let rawRes
        try {
          rawRes = await socialData.fetch({
            platform: 'tiktok',
            capability: 'shop_search_v2',
            query: queryText,
            region,
          })
        } catch (err) {
          logger?.warn?.('omnimux-tiktok-selection: search query failed', { code: err?.code, error: err?.message })
          const code = isSelectionAuthError(err?.code) ? 'needs-omnimux' : 'upstream-failed'
          const message = formatSocialDataErrorMessage(err, 'TikTok Shop search failed', { suggestSnapshot: true })
          throw new SelectionError(code, message)
        }

        const rawList = extractItemsFromHubResponse(rawRes)
        const sourceDetail = `${region} 关键词 ${queryText}`
        const normalized = rawList
          .map((item, idx) => normalizeHubShopItem(item, idx, region, 'search', sourceDetail))
          .filter(Boolean)
        const freshEntry = { items: normalized, fetchedAt: new Date(nowFn()).toISOString() }
        listCache.set(cacheKey, freshEntry, listTtlMs)
        return freshEntry
      })
      cached = false
    }

    const filtered = applyProductFilters(entry.items, { ...params, keyword: '', category })
    const sorted = sortProducts(filtered, sortField, sortDir)
    const slice = sorted.slice((page - 1) * pageSize, page * pageSize)

    return {
      source: 'omnimux_social_data',
      region,
      keyword,
      page,
      pageSize,
      total: sorted.length,
      totalPages: Math.max(1, Math.ceil(sorted.length / pageSize)),
      unavailableFields: computeUnavailableFields(entry.items),
      cached,
      fetchedAt: entry.fetchedAt,
      items: attachLibraryFlags(slice),
    }
  }

  async function getProductDetail({
    productId,
    region = 'US',
    includeDetail = true,
    loadVideos = false,
    loadReviews = false,
    forceRefresh = false,
    productHint = null,
  }) {
    const pid = String(productId || '').trim()
    if (!pid) throw new SelectionError('invalid-request', 'productId is required')
    const reg = String(region || 'US').trim().toUpperCase()
    const cacheKey = normalizeProductKey(pid, reg)

    const localItem = store.getLibraryItem(pid)
    let product = localItem || (productHint ? normalizeProductInput({ ...productHint, productId: pid, region: reg }) : null)

    const socialData = getService?.('socialData')
    const hasSocialData = Boolean(socialData && typeof socialData.fetch === 'function')
    const isSnapshotSource = product?.source === 'snapshot'

    const cacheFlags = { detail: false, videos: false, reviews: false }
    let detailWarning = ''
    let detailStatus = 'skipped'

    const cachedDetail = !forceRefresh ? detailCache.get(cacheKey) : null
    if (isSnapshotSource && !forceRefresh) {
      detailStatus = 'snapshot'
    } else if (includeDetail !== false) {
      if (cachedDetail) {
        cacheFlags.detail = true
        if (cachedDetail.ok) {
          product = mergeProductWithLive(product, cachedDetail.liveNormalized)
          detailStatus = 'cached'
        } else {
          detailWarning = cachedDetail.warning
          detailStatus = 'unavailable'
        }
      } else if (hasSocialData) {
        const fetchedDetail = await dedupeInFlight(inFlight, `detail::${cacheKey}`, async () => {
          let liveNormalized = null
          let invalidReason = ''
          let needV1Fallback = false
          let v3Error = null
          let warning = ''
          let status = 'live'
          let shouldNegativeCache = false

          const tryNormalize = (rawObj) => {
            if (!rawObj || typeof rawObj !== 'object' || !(rawObj.title || rawObj.product_name || rawObj.name)) {
              return null
            }
            return normalizeHubShopItem(rawObj, 0, reg, product?.source || 'detail', product?.sourceDetail || '')
          }

          try {
            const res = await socialData.fetch({
              platform: 'tiktok',
              capability: 'shop_product',
              id: pid,
              region: reg,
            })
            const st = inspectShopDetailStatus(res)
            if (st.invalid) {
              invalidReason = st.reason
              needV1Fallback = true
            } else {
              liveNormalized = tryNormalize(extractHubProductDetail(res))
              if (!liveNormalized) needV1Fallback = true
            }
          } catch (err) {
            if (TERMINAL_SOCIAL_ERROR_CODES.has(err?.code)) {
              warning = formatSocialDataErrorMessage(err, 'Live product detail unavailable')
              status = 'error'
              logger?.warn?.('omnimux-tiktok-selection: detail lookup fallback to local', {
                productId: pid,
                code: err?.code,
                error: warning,
              })
            } else {
              v3Error = err
              logger?.warn?.('omnimux-tiktok-selection: v3 detail failed, retrying shop_product_v1', {
                productId: pid,
                code: err?.code,
                error: err?.message,
              })
              needV1Fallback = true
            }
          }

          if (needV1Fallback) {
            try {
              const v1Res = await socialData.fetch({
                platform: 'tiktok',
                capability: 'shop_product_v1',
                id: pid,
                region: reg,
              })
              const v1Status = inspectShopDetailStatus(v1Res)
              liveNormalized = v1Status.invalid ? null : tryNormalize(extractHubProductDetail(v1Res))
              if (v1Status.invalid) {
                warning = '实时商品详情暂不可用或站点不匹配'
                status = 'unavailable'
                shouldNegativeCache = true
                logger?.warn?.('omnimux-tiktok-selection: v1 detail returned deterministic invalid payload', {
                  productId: pid,
                  reason: v1Status.reason || invalidReason || 'invalid',
                })
              } else if (!liveNormalized) {
                if (v3Error) {
                  warning = formatSocialDataErrorMessage(v3Error, 'Live product detail unavailable')
                  status = 'error'
                  shouldNegativeCache = false
                  logger?.warn?.('omnimux-tiktok-selection: v3 errored and v1 returned empty payload, skipping negative cache', {
                    productId: pid,
                    code: v3Error?.code,
                    error: warning,
                  })
                } else {
                  warning = '实时商品详情暂不可用或站点不匹配'
                  status = 'unavailable'
                  shouldNegativeCache = true
                  logger?.warn?.('omnimux-tiktok-selection: v1 detail returned empty payload', {
                    productId: pid,
                    reason: invalidReason || 'empty',
                  })
                }
              }
            } catch (v1Err) {
              warning = formatSocialDataErrorMessage(v1Err, 'Live product detail unavailable')
              status = 'error'
              logger?.warn?.('omnimux-tiktok-selection: v1 detail lookup fallback to local', {
                productId: pid,
                code: v1Err?.code,
                error: warning,
              })
            }
          }

          if (liveNormalized) {
            detailCache.set(cacheKey, { ok: true, liveNormalized, fetchedAt: new Date(nowFn()).toISOString() }, detailTtlMs)
          } else if (shouldNegativeCache) {
            detailCache.set(cacheKey, { ok: false, warning, fetchedAt: new Date(nowFn()).toISOString() }, detailInvalidTtlMs)
          }

          return { liveNormalized, warning, status }
        })

        if (fetchedDetail.liveNormalized) {
          product = mergeProductWithLive(product, fetchedDetail.liveNormalized)
        }
        detailWarning = fetchedDetail.warning
        detailStatus = fetchedDetail.status
      } else {
        detailWarning = 'Hub socialData 未挂载，无法在线拉取商品详情'
        detailStatus = 'error'
      }
    } else if (cachedDetail) {
      cacheFlags.detail = true
      if (cachedDetail.ok) {
        product = mergeProductWithLive(product, cachedDetail.liveNormalized)
        detailStatus = 'cached'
      } else {
        detailWarning = cachedDetail.warning
        detailStatus = 'unavailable'
      }
    }

    if (!product) {
      throw new SelectionError('not-found', `Product ${pid} not found locally or via Hub socialData`)
    }

    let referenceVideos = Array.isArray(product.referenceVideos) ? product.referenceVideos : []
    let videosWarning = ''
    let videosStatus = referenceVideos.length > 0 ? 'loaded' : 'idle'

    const cachedVideos = !forceRefresh ? videosCache.get(cacheKey) : null
    if (cachedVideos) {
      referenceVideos = cachedVideos.videos
      cacheFlags.videos = true
      videosStatus = referenceVideos.length > 0 ? 'loaded' : 'empty'
    } else if (loadVideos) {
      if (!forceRefresh && referenceVideos.length > 0) {
        videosCache.set(cacheKey, { videos: referenceVideos, fetchedAt: new Date(nowFn()).toISOString() }, videosTtlMs)
        cacheFlags.videos = true
        videosStatus = 'loaded'
      } else if (hasSocialData) {
        const videoOutcome = await dedupeInFlight(inFlight, `videos::${cacheKey}`, async () => {
          try {
            const searchTerms = product.title.split(/\s+/).slice(0, 5).join(' ')
            const vRes = await socialData.fetch({
              platform: 'tiktok',
              capability: 'creator_search_videos',
              query: searchTerms,
              region: reg,
            })
            const parsed = normalizeHubVideos(vRes)
            videosCache.set(cacheKey, { videos: parsed, fetchedAt: new Date(nowFn()).toISOString() }, videosTtlMs)
            if (parsed.length > 0 && localItem) {
              store.updateLibraryItem(localItem.id, { referenceVideos: parsed })
            }
            return { videos: parsed, warning: '', status: parsed.length > 0 ? 'loaded' : 'empty' }
          } catch (err) {
            const warnMsg = formatSocialDataErrorMessage(err, 'Failed to load TikTok reference videos')
            logger?.warn?.('omnimux-tiktok-selection: reference video lookup failed', { productId: pid, code: err?.code, error: warnMsg })
            return { videos: referenceVideos, warning: warnMsg, status: 'error' }
          }
        })
        referenceVideos = videoOutcome.videos
        videosWarning = videoOutcome.warning
        videosStatus = videoOutcome.status
      } else {
        videosWarning = 'Hub socialData 未挂载，无法在线拉取带货视频'
        videosStatus = 'error'
      }
    }

    let reviews = []
    let reviewsWarning = ''
    let reviewsStatus = 'idle'

    const cachedReviews = !forceRefresh ? reviewsCache.get(cacheKey) : null
    if (cachedReviews) {
      reviews = cachedReviews.reviews
      cacheFlags.reviews = true
      reviewsStatus = reviews.length > 0 ? 'loaded' : 'empty'
    } else if (loadReviews) {
      if (hasSocialData) {
        const reviewOutcome = await dedupeInFlight(inFlight, `reviews::${cacheKey}`, async () => {
          try {
            const rRes = await socialData.fetch({
              platform: 'tiktok',
              capability: 'shop_reviews_v2',
              id: pid,
              region: reg,
            })
            const parsed = normalizeHubReviews(rRes)
            reviewsCache.set(cacheKey, { reviews: parsed, fetchedAt: new Date(nowFn()).toISOString() }, reviewsTtlMs)
            return { reviews: parsed, warning: '', status: parsed.length > 0 ? 'loaded' : 'empty' }
          } catch (err) {
            const warnMsg = formatSocialDataErrorMessage(err, 'Failed to load product reviews')
            logger?.warn?.('omnimux-tiktok-selection: reviews lookup failed', { productId: pid, code: err?.code, error: warnMsg })
            return { reviews: [], warning: warnMsg, status: 'error' }
          }
        })
        reviews = reviewOutcome.reviews
        reviewsWarning = reviewOutcome.warning
        reviewsStatus = reviewOutcome.status
      } else {
        reviewsWarning = 'Hub socialData 未挂载，无法在线拉取商品评价'
        reviewsStatus = 'error'
      }
    }

    return {
      product: {
        ...product,
        accel: computeAcceleration(product.sales7d, product.sales28d),
        referenceVideos,
      },
      referenceVideos,
      reviews,
      warnings: [detailWarning, videosWarning, reviewsWarning].filter(Boolean),
      detailStatus,
      detailError: detailWarning,
      videosStatus,
      videosError: videosWarning,
      reviewsStatus,
      reviewsError: reviewsWarning,
      cache: cacheFlags,
    }
  }

  async function enrichChannelMetrics(product) {
    if (product?.channelMetrics && product.channelMetrics.productCardRatio !== null) {
      return { ok: true, metrics: product.channelMetrics, source: product.channelMetrics.source || 'snapshot' }
    }
    const channelAdapter = getService?.('tiktokChannelMetrics')
    if (channelAdapter && typeof channelAdapter.fetch === 'function') {
      try {
        const res = await channelAdapter.fetch({ productId: product.productId, region: product.region })
        if (res && typeof res === 'object') {
          return { ok: true, metrics: res, source: 'provider_seam' }
        }
      } catch (err) {
        logger?.warn?.('omnimux-tiktok-selection: channel metrics seam failed', { productId: product.productId, error: err?.message })
        return { ok: false, code: 'upstream-failed', message: err?.message || 'Channel metrics fetch failed' }
      }
    }
    return {
      ok: false,
      code: 'channel-source-unavailable',
      message: '当前实时数据源未返回 30 天渠道 GMV 拆分；请导入含「商品卡占比 / 视频占比」列的 CSV/JSON 快照或配置渠道数据接缝。',
    }
  }

  function importSnapshot(payload) {
    const parsed = parseSnapshotPayload(payload)
    const saved = store.saveSnapshot({
      name: payload.name,
      format: parsed.format,
      region: payload.region || parsed.items[0]?.region || 'US',
      sourceLabel: payload.sourceLabel || 'external_import',
      items: parsed.items,
    })
    return {
      snapshot: {
        id: saved.id,
        name: saved.name,
        format: saved.format,
        region: saved.region,
        itemCount: saved.itemCount,
        createdAt: saved.createdAt,
      },
      preview: attachLibraryFlags(saved.items.slice(0, 10)),
    }
  }

  function getCapabilities() {
    return {
      categories: TIKTOK_CATEGORIES,
      hasSocialDataSeam: typeof getService?.('socialData')?.fetch === 'function',
      hasChannelMetricsSeam: typeof getService?.('tiktokChannelMetrics')?.fetch === 'function',
      hasHeadlessSkillSeam: typeof getService?.('headlessSkill')?.run === 'function',
      hasImageGenerateSeam: typeof getService?.('imageGenerate')?.execute === 'function',
      hasVideoGenerateSeam: typeof getService?.('videoGenerate')?.execute === 'function',
      snapshotsCount: store.listSnapshots().length,
    }
  }

  return {
    queryRank,
    searchProducts,
    getProductDetail,
    enrichChannelMetrics,
    importSnapshot,
    getCapabilities,
  }
}
