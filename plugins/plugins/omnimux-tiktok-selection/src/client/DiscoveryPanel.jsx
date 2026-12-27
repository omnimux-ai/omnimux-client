import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  CopyButton,
  Drawer,
  DropdownSelect,
  EmptyState,
  IconButton,
  IconRefreshOutline16,
  IconRightUpOutline14,
  InputField,
  ModalDialog,
  SearchField,
  Tabs,
} from 'dsh-ui-kit'
import { api } from './api.js'
import { safeExternalHref } from './safe-href.js'

const LIVE_DEFAULT_COLS = {
  rank: true,
  price: true,
  totalSales: true,
  rating: true,
  sales7d: false,
  periodGmv: false,
  accel: false,
  commission: false,
  creators: false,
  shopName: false,
  category: false,
}

const SNAPSHOT_DEFAULT_COLS = {
  rank: true,
  price: true,
  sales7d: true,
  periodGmv: false,
  accel: true,
  commission: true,
  creators: true,
  totalSales: false,
  rating: false,
  shopName: false,
  category: false,
}

function getColLabels(t) {
  return {
    rank: t('colRank'),
    price: t('colPrice'),
    totalSales: t('colTotalSales'),
    rating: t('colRating'),
    sales7d: t('colSales7d'),
    periodGmv: t('colPeriodGmv'),
    accel: t('colAccel'),
    commission: t('colCommission'),
    creators: t('colCreators'),
    shopName: t('colShopName'),
    category: t('colCategory'),
  }
}

function getLiveSortOptions(t) {
  return [
    { value: 'totalSales:desc', label: t('sortSalesDesc') },
    { value: 'totalSales:asc', label: t('sortSalesAsc') },
    { value: 'priceMin:asc', label: t('sortPriceAsc') },
    { value: 'priceMin:desc', label: t('sortPriceDesc') },
    { value: 'rating:desc', label: t('sortRatingDesc') },
  ]
}

function getSnapshotSortOptions(t) {
  return [
    { value: 'sales7d:desc', label: t('sortSales7dDesc') },
    { value: 'accelRatio:desc', label: t('sortAccelDesc') },
    { value: 'commissionRate:desc', label: t('sortCommissionDesc') },
    { value: 'periodGmv:desc', label: t('sortPeriodGmvDesc') },
    { value: 'totalSales:desc', label: t('sortTotalSalesDesc') },
    { value: 'priceMin:asc', label: t('sortPriceAsc') },
    { value: 'priceMin:desc', label: t('sortPriceDesc') },
  ]
}

function productCacheKey(product, fallbackRegion = 'US') {
  const reg = String(product?.region || fallbackRegion || 'US').trim().toUpperCase()
  return `${reg}::${String(product?.productId || '').trim()}`
}

function parseSortValue(sortValue) {
  const [sortField = 'totalSales', sortDir = 'desc'] = String(sortValue || 'totalSales:desc').split(':')
  return { sortField, sortDir: sortDir === 'asc' ? 'asc' : 'desc' }
}

function fmtNum(v, isEn = false) {
  if (v === null || v === undefined || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n)) return '—'
  if (isEn) {
    if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  } else if (n >= 10000) {
    return `${(n / 10000).toFixed(1)}万`
  }
  return n.toLocaleString('en-US')
}

function fmtMoney(v, currency = '$') {
  if (v === null || v === undefined || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n)) return '—'
  return `${currency}${n.toLocaleString('en-US', { maximumFractionDigits: 1 })}`
}

function fmtPct(v) {
  if (v === null || v === undefined || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n)) return '—'
  return `${n.toFixed(1)}%`
}

export function DiscoveryPanel({ active = true, overview, t, onNotify, onLibraryChanged, onSnapshotsChanged }) {
  const [mode, setMode] = useState('rank')
  const [region, setRegion] = useState('US')
  const [category, setCategory] = useState('')
  const [keyword, setKeyword] = useState('')
  const [sortValue, setSortValue] = useState('totalSales:desc')
  const [snapshotId, setSnapshotId] = useState('')
  const [salesMin, setSalesMin] = useState('')
  const [salesMax, setSalesMax] = useState('')
  const [commissionMin, setCommissionMin] = useState('')
  const [commissionMax, setCommissionMax] = useState('')
  const [creatorsMin, setCreatorsMin] = useState('')
  const [creatorsMax, setCreatorsMax] = useState('')
  const [shopType, setShopType] = useState('all')
  const [showMore, setShowMore] = useState(false)

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [liveCols, setLiveCols] = useState(LIVE_DEFAULT_COLS)
  const [snapshotCols, setSnapshotCols] = useState(SNAPSHOT_DEFAULT_COLS)
  const [colMenuOpen, setColMenuOpen] = useState(false)
  const colMenuRef = useRef(null)
  const hasQueriedRef = useRef(false)
  const listReqSeqRef = useRef(0)

  // Product Detail Drawer states (3 independent dimensions)
  const [detailOpen, setDetailOpen] = useState(false)
  const [activeProduct, setActiveProduct] = useState(null)
  const [drawerTab, setDrawerTab] = useState('overview')
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailStatus, setDetailStatus] = useState('idle')
  const [detailError, setDetailError] = useState('')
  const [videosLoading, setVideosLoading] = useState(false)
  const [videosStatus, setVideosStatus] = useState('idle')
  const [videosError, setVideosError] = useState('')
  const [referenceVideos, setReferenceVideos] = useState([])
  const [reviewsLoading, setReviewsLoading] = useState(false)
  const [reviewsStatus, setReviewsStatus] = useState('idle')
  const [reviewsError, setReviewsError] = useState('')
  const [reviews, setReviews] = useState([])

  const drawerCacheRef = useRef(new Map())
  const activeDrawerKeyRef = useRef('')
  const detailSeqRef = useRef(0)
  const videosSeqRef = useRef(0)
  const reviewsSeqRef = useRef(0)

  const [importOpen, setImportOpen] = useState(false)
  const [importName, setImportName] = useState('')
  const [importContent, setImportContent] = useState('')
  const [importing, setImporting] = useState(false)
  const [bulkIngesting, setBulkIngesting] = useState(false)
  const [ingestingIds, setIngestingIds] = useState(() => new Set())
  const [ingestAlert, setIngestAlert] = useState(null)

  const isEn = t('allOption') === 'All'
  const colLabels = useMemo(() => getColLabels(t), [t])
  const liveSortOptions = useMemo(() => getLiveSortOptions(t), [t])
  const snapshotSortOptions = useMemo(() => getSnapshotSortOptions(t), [t])
  const snapshots = overview?.snapshots || []
  const regionOptions = useMemo(
    () => (overview?.regions || [{ code: 'US', labelZh: t('regionUs'), labelEn: 'United States' }]).map((r) => ({
      value: r.code,
      label: `${isEn ? r.labelEn || r.labelZh || r.code : r.labelZh || r.code} (${r.code})`,
    })),
    [overview, isEn]
  )
  const categoryOptions = useMemo(
    () => [{ value: '', label: t('allOption') }, ...(overview?.categories || []).map((c) => ({ value: c, label: c }))],
    [overview, t]
  )
  const snapshotOptions = useMemo(
    () =>
      snapshots.length > 0
        ? snapshots.map((s) => ({ value: s.id, label: `${s.name} (${s.itemCount})` }))
        : [{ value: '', label: t('noSnapshotsOption') }],
    [snapshots, t]
  )

  const isSnapshotMode = mode === 'snapshot'
  const isSnapshotResult = result?.source === 'snapshot'
  const cols = isSnapshotResult || isSnapshotMode ? snapshotCols : liveCols
  const setCols = isSnapshotResult || isSnapshotMode ? setSnapshotCols : setLiveCols
  const sortOptions = isSnapshotMode || isSnapshotResult ? snapshotSortOptions : liveSortOptions

  const items = result?.items || []
  const selectableItems = items.filter((i) => !i.inLibrary)

  // Close column menu when panel becomes inactive (tab switch / stage hide)
  useEffect(() => {
    if (!active) setColMenuOpen(false)
  }, [active])

  // Close column settings menu on outside click or Escape
  useEffect(() => {
    if (!colMenuOpen) return undefined
    const handlePointerDown = (e) => {
      if (colMenuRef.current && !colMenuRef.current.contains(e.target)) {
        setColMenuOpen(false)
      }
    }
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setColMenuOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [colMenuOpen])

  async function runQuery(targetPage = 1, overrides = {}) {
    const nextMode = overrides.mode ?? mode
    const nextRegion = overrides.region ?? region
    const nextCategory = overrides.category ?? category
    const nextKeyword = overrides.keyword ?? keyword
    const nextSortValue = overrides.sortValue ?? sortValue
    const nextSnapshotId = overrides.snapshotId ?? (nextMode === 'snapshot' ? snapshotId || snapshots[0]?.id || '' : '')
    const forceRefresh = Boolean(overrides.forceRefresh)
    const { sortField, sortDir } = parseSortValue(nextSortValue)

    if (nextMode === 'snapshot' && !nextSnapshotId) {
      listReqSeqRef.current += 1
      setLoading(false)
      setResult(null)
      setError('')
      return
    }
    if (nextMode === 'search' && !String(nextKeyword).trim() && !String(nextCategory).trim()) {
      listReqSeqRef.current += 1
      setLoading(false)
      setError(t('searchNeedInput'))
      return
    }

    const reqSeq = listReqSeqRef.current + 1
    listReqSeqRef.current = reqSeq
    hasQueriedRef.current = true
    setLoading(true)
    setError('')
    try {
      const payload =
        nextMode === 'search'
          ? await api.searchProducts({
              keyword: nextKeyword,
              region: nextRegion,
              category: nextCategory,
              sortField,
              sortDir,
              salesMin: salesMin || undefined,
              salesMax: salesMax || undefined,
              commissionMin: commissionMin || undefined,
              commissionMax: commissionMax || undefined,
              creatorsMin: creatorsMin || undefined,
              creatorsMax: creatorsMax || undefined,
              shopType,
              page: targetPage,
              forceRefresh,
            })
          : await api.queryRank({
              region: nextRegion,
              category: nextCategory,
              sortField,
              sortDir,
              snapshotId: nextMode === 'snapshot' ? nextSnapshotId : undefined,
              page: targetPage,
              forceRefresh,
            })
      if (listReqSeqRef.current !== reqSeq) return
      setResult(payload)
      setSelectedIds(new Set())
    } catch (err) {
      if (listReqSeqRef.current !== reqSeq) return
      setError(err?.message || t('queryErrorDefault'))
    } finally {
      if (listReqSeqRef.current === reqSeq) {
        setLoading(false)
      }
    }
  }

  function handleModeChange(nextMode) {
    listReqSeqRef.current += 1
    setLoading(false)
    setMode(nextMode)
    setError('')
    setColMenuOpen(false)
    setSelectedIds(new Set())
    if (nextMode === 'snapshot') {
      const nextSort = snapshotSortOptions[0].value
      setSortValue(nextSort)
      const firstSnapId = snapshotId || snapshots[0]?.id || ''
      if (firstSnapId) {
        setSnapshotId(firstSnapId)
        runQuery(1, { mode: 'snapshot', snapshotId: firstSnapId, sortValue: nextSort })
      } else {
        setResult(null)
      }
    } else {
      const validSort = liveSortOptions.some((o) => o.value === sortValue) ? sortValue : liveSortOptions[0].value
      setSortValue(validSort)
      setResult((prev) => (prev?.source === 'snapshot' ? null : prev))
      if (nextMode === 'rank' && hasQueriedRef.current) {
        runQuery(1, { mode: 'rank', sortValue: validSort })
      }
    }
  }

  function handleRegionChange(nextRegion) {
    setRegion(nextRegion)
    if (mode === 'rank' && hasQueriedRef.current) {
      runQuery(1, { region: nextRegion })
    }
  }

  function handleCategoryChange(nextCategory) {
    setCategory(nextCategory)
    if (mode === 'rank' && hasQueriedRef.current) {
      runQuery(1, { category: nextCategory })
    } else if (mode === 'snapshot' && (snapshotId || snapshots[0]?.id)) {
      runQuery(1, { category: nextCategory })
    } else if (mode === 'search' && hasQueriedRef.current && (keyword.trim() || nextCategory)) {
      runQuery(1, { category: nextCategory })
    }
  }

  function handleSnapshotChange(nextId) {
    setSnapshotId(nextId)
    if (nextId) {
      runQuery(1, { mode: 'snapshot', snapshotId: nextId })
    }
  }

  function handleSortChange(nextSort) {
    setSortValue(nextSort)
    if (result && (mode !== 'search' || keyword.trim() || category)) {
      runQuery(1, { sortValue: nextSort })
    }
  }

  function handleResetFilters() {
    setCategory('')
    setKeyword('')
    setSalesMin('')
    setSalesMax('')
    setCommissionMin('')
    setCommissionMax('')
    setCreatorsMin('')
    setCreatorsMax('')
    setShopType('all')
    setError('')
  }

  function toggleRow(productId) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(productId)) next.delete(productId)
      else next.add(productId)
      return next
    })
  }

  function toggleAll() {
    if (selectedIds.size === selectableItems.length && selectableItems.length > 0) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(selectableItems.map((i) => i.productId)))
    }
  }

  function markProductsInLibrary(productIds) {
    const idSet = new Set(productIds)
    setResult((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) => (idSet.has(item.productId) ? { ...item, inLibrary: true } : item)),
          }
        : prev
    )
    setActiveProduct((prev) => (prev && idSet.has(prev.productId) ? { ...prev, inLibrary: true } : prev))
    for (const [k, cached] of drawerCacheRef.current.entries()) {
      if (cached?.product && idSet.has(cached.product.productId)) {
        drawerCacheRef.current.set(k, {
          ...cached,
          product: { ...cached.product, inLibrary: true },
        })
      }
    }
  }

  async function ingestProductsList(chosen, { isBulk = false } = {}) {
    if (!chosen || chosen.length === 0) return
    const targetIds = chosen.map((c) => c.productId)
    if (isBulk) {
      if (bulkIngesting) return
      setBulkIngesting(true)
    } else if (targetIds.some((id) => ingestingIds.has(id)) || bulkIngesting) {
      return
    }
    setIngestingIds((prev) => {
      const next = new Set(prev)
      for (const id of targetIds) next.add(id)
      return next
    })
    setIngestAlert(null)
    try {
      const res = await api.ingestProducts({
        products: chosen,
        region: chosen[0]?.region || region,
        source: mode,
        sourceDetail: `${region} ${mode === 'search' ? keyword || category : mode === 'snapshot' ? t('sourceSnapshotOption') : t('sourceRankOption')}`,
      })
      const addedIds = (res.added || []).map((a) => a.productId)
      const dupIds = (res.duplicated || []).map((d) => d.productId)
      markProductsInLibrary([...addedIds, ...dupIds])
      setSelectedIds((prev) => {
        const next = new Set(prev)
        for (const id of [...addedIds, ...dupIds]) next.delete(id)
        return next
      })
      onLibraryChanged?.()

      if (res.blockedCount > 0) {
        setIngestAlert({
          blocked: Array.isArray(res.blocked) ? res.blocked : [],
          addedCount: Number(res.addedCount || 0),
          message: `${t('blockedPrefix')}${res.blockedCount}${t('addedMid')}${res.addedCount}${t('itemsUnitSuffix')}`,
          retryProducts: null,
        })
      }
    } catch (err) {
      setIngestAlert({
        blocked: [],
        addedCount: 0,
        message: err?.message || t('ingestErrorDefault'),
        retryProducts: chosen,
      })
    } finally {
      if (isBulk) setBulkIngesting(false)
      setIngestingIds((prev) => {
        const next = new Set(prev)
        for (const id of targetIds) next.delete(id)
        return next
      })
    }
  }

  function updateProductCache(key, patch) {
    const prev = drawerCacheRef.current.get(key) || {}
    drawerCacheRef.current.set(key, { ...prev, ...patch })
  }

  async function loadDrawerDetail(product, forceRefresh = false) {
    const targetRegion = product.region || region
    const key = productCacheKey(product, targetRegion)
    const seq = detailSeqRef.current + 1
    detailSeqRef.current = seq

    if (product.source === 'snapshot' && !forceRefresh) {
      if (activeDrawerKeyRef.current === key && detailSeqRef.current === seq) {
        setDetailStatus('snapshot')
        setDetailError('')
      }
      updateProductCache(key, { product, detailStatus: 'snapshot', detailError: '' })
      return
    }

    setDetailLoading(true)
    setDetailError('')
    try {
      const res = await api.getProductDetail({
        productId: product.productId,
        region: targetRegion,
        includeDetail: true,
        loadVideos: false,
        loadReviews: false,
        forceRefresh,
        productHint: product,
      })
      if (detailSeqRef.current !== seq || activeDrawerKeyRef.current !== key) return
      const cachedNow = drawerCacheRef.current.get(key)?.product
      const mergedProduct = {
        ...product,
        ...res.product,
        inLibrary: Boolean(product.inLibrary || cachedNow?.inLibrary || res.product?.inLibrary),
      }
      const nextStatus = res.detailStatus || (res.detailError ? 'unavailable' : 'live')
      const nextError = res.detailError || ''
      setActiveProduct((prev) => ({
        ...mergedProduct,
        inLibrary: Boolean(
          mergedProduct.inLibrary || (prev?.productId === mergedProduct.productId && prev?.inLibrary)
        ),
      }))
      setDetailStatus(nextStatus)
      setDetailError(nextError)
      const patch = { product: mergedProduct, detailStatus: nextStatus, detailError: nextError }
      if (res.videosStatus && res.videosStatus !== 'idle') {
        setReferenceVideos(res.referenceVideos || [])
        setVideosStatus(res.videosStatus)
        patch.videos = res.referenceVideos || []
        patch.videosStatus = res.videosStatus
      }
      if (res.reviewsStatus && res.reviewsStatus !== 'idle') {
        setReviews(res.reviews || [])
        setReviewsStatus(res.reviewsStatus)
        patch.reviews = res.reviews || []
        patch.reviewsStatus = res.reviewsStatus
      }
      updateProductCache(key, patch)
    } catch (err) {
      if (detailSeqRef.current !== seq || activeDrawerKeyRef.current !== key) return
      const msg = err?.message || t('loadDetailError')
      setDetailStatus('error')
      setDetailError(msg)
      updateProductCache(key, { detailStatus: 'error', detailError: msg })
    } finally {
      if (detailSeqRef.current === seq && activeDrawerKeyRef.current === key) {
        setDetailLoading(false)
      }
    }
  }

  async function loadDrawerVideos(product, forceRefresh = false) {
    const targetRegion = product.region || region
    const key = productCacheKey(product, targetRegion)
    const seq = videosSeqRef.current + 1
    videosSeqRef.current = seq
    setVideosLoading(true)
    setVideosError('')
    try {
      const res = await api.getProductDetail({
        productId: product.productId,
        region: targetRegion,
        includeDetail: false,
        loadVideos: true,
        loadReviews: false,
        forceRefresh,
        productHint: product,
      })
      if (videosSeqRef.current !== seq || activeDrawerKeyRef.current !== key) return
      const list = Array.isArray(res.referenceVideos) ? res.referenceVideos : []
      const status = res.videosStatus || (res.videosError ? 'error' : list.length > 0 ? 'loaded' : 'empty')
      const errMsg = res.videosError || ''
      setReferenceVideos(list)
      setVideosStatus(status)
      setVideosError(errMsg)
      updateProductCache(key, { videos: list, videosStatus: status, videosError: errMsg })
    } catch (err) {
      if (videosSeqRef.current !== seq || activeDrawerKeyRef.current !== key) return
      const msg = err?.message || t('loadVideosError')
      setVideosStatus('error')
      setVideosError(msg)
      updateProductCache(key, { videosStatus: 'error', videosError: msg })
    } finally {
      if (videosSeqRef.current === seq && activeDrawerKeyRef.current === key) {
        setVideosLoading(false)
      }
    }
  }

  async function loadDrawerReviews(product, forceRefresh = false) {
    const targetRegion = product.region || region
    const key = productCacheKey(product, targetRegion)
    const seq = reviewsSeqRef.current + 1
    reviewsSeqRef.current = seq
    setReviewsLoading(true)
    setReviewsError('')
    try {
      const res = await api.getProductDetail({
        productId: product.productId,
        region: targetRegion,
        includeDetail: false,
        loadVideos: false,
        loadReviews: true,
        forceRefresh,
        productHint: product,
      })
      if (reviewsSeqRef.current !== seq || activeDrawerKeyRef.current !== key) return
      const list = Array.isArray(res.reviews) ? res.reviews : []
      const status = res.reviewsStatus || (res.reviewsError ? 'error' : list.length > 0 ? 'loaded' : 'empty')
      const errMsg = res.reviewsError || ''
      setReviews(list)
      setReviewsStatus(status)
      setReviewsError(errMsg)
      updateProductCache(key, { reviews: list, reviewsStatus: status, reviewsError: errMsg })
    } catch (err) {
      if (reviewsSeqRef.current !== seq || activeDrawerKeyRef.current !== key) return
      const msg = err?.message || t('loadReviewsError')
      setReviewsStatus('error')
      setReviewsError(msg)
      updateProductCache(key, { reviewsStatus: 'error', reviewsError: msg })
    } finally {
      if (reviewsSeqRef.current === seq && activeDrawerKeyRef.current === key) {
        setReviewsLoading(false)
      }
    }
  }

  function closeDrawer() {
    activeDrawerKeyRef.current = ''
    detailSeqRef.current += 1
    videosSeqRef.current += 1
    reviewsSeqRef.current += 1
    setDetailOpen(false)
    setDetailLoading(false)
    setVideosLoading(false)
    setReviewsLoading(false)
  }

  function openDrawer(product) {
    const targetRegion = product.region || region
    const key = productCacheKey(product, targetRegion)
    activeDrawerKeyRef.current = key
    detailSeqRef.current += 1
    videosSeqRef.current += 1
    reviewsSeqRef.current += 1

    const cached = drawerCacheRef.current.get(key)
    const seededProduct = cached?.product ? { ...cached.product, inLibrary: Boolean(product.inLibrary || cached.product.inLibrary) } : product

    setActiveProduct(seededProduct)
    setDrawerTab('overview')
    setDetailOpen(true)
    setDetailLoading(false)
    setVideosLoading(false)
    setReviewsLoading(false)

    setDetailStatus(cached?.detailStatus || 'idle')
    setDetailError(cached?.detailError || '')
    setReferenceVideos(cached?.videos || product.referenceVideos || [])
    setVideosStatus(cached?.videosStatus || (product.referenceVideos?.length ? 'loaded' : 'idle'))
    setVideosError(cached?.videosError || '')
    setReviews(cached?.reviews || [])
    setReviewsStatus(cached?.reviewsStatus || 'idle')
    setReviewsError(cached?.reviewsError || '')

    const alreadyResolved = cached?.detailStatus && ['live', 'cached', 'unavailable', 'snapshot'].includes(cached.detailStatus)
    if (!alreadyResolved) {
      loadDrawerDetail(seededProduct, false)
    }
  }

  function handleDrawerTabChange(nextTab) {
    setDrawerTab(nextTab)
    if (!activeProduct) return
    if (nextTab === 'videos' && videosStatus === 'idle' && !videosLoading) {
      loadDrawerVideos(activeProduct, false)
    } else if (nextTab === 'reviews' && reviewsStatus === 'idle' && !reviewsLoading) {
      loadDrawerReviews(activeProduct, false)
    }
  }

  async function handleImportSubmit() {
    if (!importContent.trim()) return
    setImporting(true)
    try {
      const res = await api.importSnapshot({
        name: importName.trim() || `${t('importSnapshotDefaultPrefix')}${new Date().toLocaleDateString(isEn ? 'en-US' : 'zh-CN')}`,
        region,
        content: importContent,
      })
      setImportOpen(false)
      setImportName('')
      setImportContent('')
      setSnapshotId(res.snapshot.id)
      setMode('snapshot')
      setSortValue(snapshotSortOptions[0].value)
      await onSnapshotsChanged?.()
      await runQuery(1, { mode: 'snapshot', snapshotId: res.snapshot.id, sortValue: snapshotSortOptions[0].value })
    } catch (err) {
      onNotify(err?.message || t('importErrorDefault'), true)
    } finally {
      setImporting(false)
    }
  }

  const modeTabItems = [
    { id: 'rank', label: t('modeRank') },
    { id: 'search', label: t('modeSearch') },
    { id: 'snapshot', label: t('modeSnapshot'), badge: snapshots.length || undefined },
  ]

  const drawerTabItems = [
    { id: 'overview', label: t('drawerTabOverview') },
    {
      id: 'videos',
      label: t('drawerTabVideos'),
      badge: videosStatus === 'loaded' ? referenceVideos.length : undefined,
    },
    {
      id: 'reviews',
      label: t('drawerTabReviews'),
      badge: reviewsStatus === 'loaded' ? reviews.length : undefined,
    },
  ]

  const originalHref = activeProduct ? safeExternalHref(activeProduct.tiktokUrl) : ''

  return (
    <div className="omnimux-ttsel-panel-stack">
      <div className="omnimux-ttsel-toolbar">
        <div className="omnimux-ttsel-toolbar-group">
          <Tabs variant="pill" size="sm" items={modeTabItems} activeId={mode} onChange={handleModeChange} />

          {mode === 'search' && (
            <SearchField
              placeholder={t('keywordTitlePlaceholder')}
              value={keyword}
              debounceMs={0}
              onValueChange={setKeyword}
              onClear={() => setKeyword('')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent?.isComposing) {
                  runQuery(1)
                }
              }}
            />
          )}

          {isSnapshotMode ? (
            <DropdownSelect
              aria-label={t('unsetSnapshot')}
              value={snapshotId || snapshots[0]?.id || ''}
              options={snapshotOptions}
              onChange={handleSnapshotChange}
            />
          ) : (
            <DropdownSelect aria-label={t('regionLabel')} value={region} options={regionOptions} onChange={handleRegionChange} />
          )}

          <DropdownSelect aria-label={t('categoryLabel')} value={category} options={categoryOptions} onChange={handleCategoryChange} />

          <DropdownSelect aria-label={t('sortLabel')} value={sortValue} options={sortOptions} onChange={handleSortChange} />

          {isSnapshotMode ? (
            <Button variant="primary" onClick={() => setImportOpen(true)}>
              {t('importSnapshot')}
            </Button>
          ) : (
            <Button variant="primary" loading={loading} onClick={() => runQuery(1)}>
              {mode === 'search' ? t('searchProducts') : t('queryRank')}
            </Button>
          )}

          {mode === 'search' && (
            <Button variant="ghost" onClick={() => setShowMore((v) => !v)}>
              {showMore ? t('hideFilters') : t('moreFilters')}
            </Button>
          )}
        </div>

        <div className="omnimux-ttsel-toolbar-group">
          {!isSnapshotMode && (
            <Button variant="ghost" onClick={() => setImportOpen(true)}>
              {t('importSnapshot')}
            </Button>
          )}
          <div className="omnimux-ttsel-popover-anchor" ref={colMenuRef}>
            <Button
              variant="secondary"
              aria-haspopup="menu"
              aria-expanded={colMenuOpen}
              onClick={() => setColMenuOpen((v) => !v)}
            >
              {t('columnSettings')}
            </Button>
            {colMenuOpen && (
              <div className="omnimux-ttsel-menu" role="menu" aria-label={t('columnSettings')}>
                {Object.entries(colLabels).map(([k, label]) => (
                  <label key={k} className="omnimux-ttsel-menu-item">
                    <input
                      type="checkbox"
                      checked={Boolean(cols[k])}
                      onChange={() => setCols((prev) => ({ ...prev, [k]: !prev[k] }))}
                    />
                    <span>{label}</span>
                  </label>
                ))}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setCols(isSnapshotResult || isSnapshotMode ? SNAPSHOT_DEFAULT_COLS : LIVE_DEFAULT_COLS)}
                >
                  {t('resetDefaults')}
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>

      {mode === 'search' && showMore && (
        <div className="omnimux-ttsel-card">
          <div className="omnimux-ttsel-grid">
            <div className="omnimux-ttsel-field">
              <span className="omnimux-ttsel-label">{t('sales7dRangeLabel')}</span>
              <div className="omnimux-ttsel-range">
                <InputField aria-label={t('salesMinAria')} placeholder={t('rangeMinPlaceholder')} value={salesMin} onChange={(e) => setSalesMin(e.target.value)} />
                <span className="omnimux-ttsel-range-sep">{t('rangeSep')}</span>
                <InputField aria-label={t('salesMaxAria')} placeholder={t('rangeMaxPlaceholder')} value={salesMax} onChange={(e) => setSalesMax(e.target.value)} />
              </div>
            </div>
            <div className="omnimux-ttsel-field">
              <span className="omnimux-ttsel-label">{t('commissionRangeLabel')}</span>
              <div className="omnimux-ttsel-range">
                <InputField aria-label={t('commissionMinAria')} placeholder={t('rangeMinPlaceholder')} value={commissionMin} onChange={(e) => setCommissionMin(e.target.value)} />
                <span className="omnimux-ttsel-range-sep">{t('rangeSep')}</span>
                <InputField aria-label={t('commissionMaxAria')} placeholder={t('rangeMaxPlaceholder')} value={commissionMax} onChange={(e) => setCommissionMax(e.target.value)} />
              </div>
            </div>
            <div className="omnimux-ttsel-field">
              <span className="omnimux-ttsel-label">{t('creatorsRangeLabel')}</span>
              <div className="omnimux-ttsel-range">
                <InputField aria-label={t('creatorsMinAria')} placeholder={t('rangeMinPlaceholder')} value={creatorsMin} onChange={(e) => setCreatorsMin(e.target.value)} />
                <span className="omnimux-ttsel-range-sep">{t('rangeSep')}</span>
                <InputField aria-label={t('creatorsMaxAria')} placeholder={t('rangeMaxPlaceholder')} value={creatorsMax} onChange={(e) => setCreatorsMax(e.target.value)} />
              </div>
            </div>
            <div className="omnimux-ttsel-field">
              <span className="omnimux-ttsel-label">{t('shopTypeLabel')}</span>
              <DropdownSelect
                aria-label={t('shopTypeLabel')}
                value={shopType}
                options={[
                  { value: 'all', label: t('allOption') },
                  { value: 'cross_border', label: t('shopTypeCrossBorder') },
                  { value: 'local', label: t('shopTypeLocal') },
                ]}
                onChange={setShopType}
              />
            </div>
          </div>
          <div className="omnimux-ttsel-row">
            <Button size="sm" variant="secondary" onClick={handleResetFilters}>
              {t('reset')}
            </Button>
          </div>
        </div>
      )}

      {error && (
        <div className="omnimux-ttsel-error-banner">
          <span>{error}</span>
          <Button size="sm" variant="ghost" onClick={() => runQuery(1, { forceRefresh: true })}>
            {t('retryAction')}
          </Button>
        </div>
      )}

      {ingestAlert && (
        <div className="omnimux-ttsel-error-banner omnimux-ttsel-alert-stack" role="alert">
          <div className="omnimux-ttsel-alert-head">
            <span>{ingestAlert.message}</span>
            <div className="omnimux-ttsel-row">
              {ingestAlert.retryProducts?.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  loading={bulkIngesting}
                  disabled={bulkIngesting}
                  onClick={() => ingestProductsList(ingestAlert.retryProducts, { isBulk: ingestAlert.retryProducts.length > 1 })}
                >
                  {t('retryAction')}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setIngestAlert(null)}>
                {t('dismiss')}
              </Button>
            </div>
          </div>
          {ingestAlert.blocked.length > 0 && (
            <ul className="omnimux-ttsel-alert-list">
              {ingestAlert.blocked.map((entry) => {
                const terms = Array.isArray(entry.hits)
                  ? entry.hits.map((h) => h.term).filter(Boolean).join(', ')
                  : ''
                return (
                  <li key={entry.productId || entry.title}>
                    {entry.title}
                    {terms ? ` (${t('blockedTermsLabel')}${terms})` : ''}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      {selectedIds.size > 0 && (
        <div className="omnimux-ttsel-bulk-bar">
          <span>{t('selectedPrefix')}{selectedIds.size}{t('selectedSuffix')}</span>
          <div className="omnimux-ttsel-row">
            <Button size="sm" variant="ghost" disabled={bulkIngesting} onClick={() => setSelectedIds(new Set())}>
              {t('clearSelection')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={bulkIngesting}
              disabled={bulkIngesting}
              onClick={() => ingestProductsList(items.filter((i) => selectedIds.has(i.productId) && !i.inLibrary), { isBulk: true })}
            >
              {t('addToLibrary')} ({selectedIds.size})
            </Button>
          </div>
        </div>
      )}

      {!result ? (
        <div className="omnimux-ttsel-card">
          <EmptyState
            title={isSnapshotMode ? t('noSnapshotsOption') : t('emptyQueryPrompt')}
            action={
              <div className="omnimux-ttsel-row">
                {!isSnapshotMode && (
                  <Button variant="primary" loading={loading} onClick={() => runQuery(1)}>
                    {mode === 'search' ? t('searchProducts') : t('queryRank')}
                  </Button>
                )}
                <Button variant={isSnapshotMode ? 'primary' : 'secondary'} onClick={() => setImportOpen(true)}>
                  {t('importSnapshot')}
                </Button>
              </div>
            }
          />
        </div>
      ) : items.length === 0 ? (
        <div className="omnimux-ttsel-card">
          <EmptyState title={t('emptyMatchedProducts')} />
        </div>
      ) : (
        <div className="omnimux-ttsel-table-wrap">
          <table className="omnimux-ttsel-table">
            <thead>
              <tr>
                <th className="omnimux-ttsel-col-check">
                  <input
                    type="checkbox"
                    aria-label={t('selectPageAllAria')}
                    disabled={bulkIngesting}
                    checked={selectableItems.length > 0 && selectedIds.size === selectableItems.length}
                    onChange={toggleAll}
                  />
                </th>
                {cols.rank && <th>{t('colRank')}</th>}
                <th>{t('colProductItem')}</th>
                {cols.price && <th>{t('colPrice')}</th>}
                {cols.totalSales && <th>{t('colTotalSales')}</th>}
                {cols.sales7d && <th>{t('colSales7d')}</th>}
                {cols.periodGmv && <th>{t('colPeriodGmv')}</th>}
                {cols.accel && <th>{t('colAccel')}</th>}
                {cols.commission && <th>{t('colCommission')}</th>}
                {cols.creators && <th>{t('colCreators')}</th>}
                {cols.rating && <th>{t('colRating')}</th>}
                {cols.shopName && <th>{t('colShopName')}</th>}
                {cols.category && <th>{t('colCategory')}</th>}
                <th className="omnimux-ttsel-col-actions">{t('colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr
                  key={`${item.region}-${item.productId}`}
                  className="omnimux-ttsel-row-clickable"
                  onClick={() => openDrawer(item)}
                >
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`${t('selectItemAriaPrefix')}${item.productId}`}
                      disabled={Boolean(item.inLibrary) || bulkIngesting || ingestingIds.has(item.productId)}
                      checked={selectedIds.has(item.productId)}
                      onChange={() => toggleRow(item.productId)}
                    />
                  </td>
                  {cols.rank && <td className="omnimux-ttsel-num">{item.rank ?? '—'}</td>}
                  <td>
                    <div className="omnimux-ttsel-prod-cell">
                      {item.coverUrl ? (
                        <img className="omnimux-ttsel-thumb" src={item.coverUrl} alt="" />
                      ) : (
                        <div className="omnimux-ttsel-thumb" aria-hidden="true">
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="4" width="18" height="16" rx="2" />
                            <circle cx="8.5" cy="9.5" r="1.5" />
                            <path d="m21 15-4.5-4.5L7 20" />
                          </svg>
                        </div>
                      )}
                      <div className="omnimux-ttsel-minw0">
                        <Button
                          variant="ghost"
                          className="omnimux-ttsel-title-btn"
                          onClick={(e) => {
                            e.stopPropagation()
                            openDrawer(item)
                          }}
                        >
                          <span className="omnimux-ttsel-title-clamp">{item.title}</span>
                        </Button>
                        <div className="omnimux-ttsel-prod-sub">
                          {item.shopName && <span>{item.shopName}</span>}
                          {item.category && !cols.category && <span>{item.category}</span>}
                        </div>
                      </div>
                    </div>
                  </td>
                  {cols.price && <td className="omnimux-ttsel-num">{item.priceDisplay}</td>}
                  {cols.totalSales && <td className="omnimux-ttsel-num">{fmtNum(item.totalSales, isEn)}</td>}
                  {cols.sales7d && <td className="omnimux-ttsel-num">{fmtNum(item.sales7d, isEn)}</td>}
                  {cols.periodGmv && <td className="omnimux-ttsel-num">{fmtMoney(item.gmv7d ?? item.periodGmv, item.currency)}</td>}
                  {cols.accel && (
                    <td className="omnimux-ttsel-num">
                      {item.accelRatio !== null && item.accelRatio !== undefined ? (
                        <span className={item.accelRatio >= 1.1 ? 'omnimux-ttsel-num omnimux-ttsel-num-surge' : 'omnimux-ttsel-num'}>
                          {item.accelRatio.toFixed(2)}x
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                  )}
                  {cols.commission && <td className="omnimux-ttsel-num">{fmtPct(item.commissionRate)}</td>}
                  {cols.creators && <td className="omnimux-ttsel-num">{fmtNum(item.creatorsCount, isEn)}</td>}
                  {cols.rating && (
                    <td className="omnimux-ttsel-num">
                      {item.rating !== null && item.rating !== undefined
                        ? item.reviewCount !== null && item.reviewCount !== undefined
                          ? `${item.rating} (${fmtNum(item.reviewCount, isEn)})`
                          : String(item.rating)
                        : '—'}
                    </td>
                  )}
                  {cols.shopName && <td>{item.shopName || '—'}</td>}
                  {cols.category && <td>{item.category || '—'}</td>}
                  <td onClick={(e) => e.stopPropagation()}>
                    {item.inLibrary ? (
                      <span className="omnimux-ttsel-label">{t('inLibrary')}</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={ingestingIds.has(item.productId)}
                        disabled={bulkIngesting || ingestingIds.has(item.productId)}
                        onClick={() => ingestProductsList([item], { isBulk: false })}
                      >
                        {t('quickAddBtn')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="omnimux-ttsel-table-footer">
            <div className="omnimux-ttsel-row">
              <span className="omnimux-ttsel-label">{t('totalCountPrefix')}{result.total}{t('totalCountSuffix')}</span>
              <span className="omnimux-ttsel-label">
                {t('pagePrefix')}{result.page}{t('pageMid')}{result.totalPages}{t('pageSuffix')}
              </span>
            </div>
            <div className="omnimux-ttsel-row">
              {!isSnapshotResult && (
                <IconButton
                  aria-label={t('refreshDiscoveryAria')}
                  variant="ghost"
                  size="sm"
                  disabled={loading}
                  onClick={() => runQuery(result.page, { forceRefresh: true })}
                >
                  <IconRefreshOutline16 />
                </IconButton>
              )}
              <Button size="sm" variant="secondary" disabled={result.page <= 1 || loading} onClick={() => runQuery(result.page - 1)}>
                {t('prevPage')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={result.page >= result.totalPages || loading}
                onClick={() => runQuery(result.page + 1)}
              >
                {t('nextPage')}
              </Button>
            </div>
          </div>
        </div>
      )}

      <Drawer
        open={Boolean(active && detailOpen)}
        onClose={closeDrawer}
        title={t('productDetailTitle')}
        width={600}
        footer={
          activeProduct ? (
            <div className="omnimux-ttsel-drawer-footer">
              {originalHref ? (
                <a className="omnimux-ttsel-ext-link" href={originalHref} target="_blank" rel="noopener noreferrer">
                  <span>{t('openOriginal')}</span>
                  <IconRightUpOutline14 />
                </a>
              ) : (
                <span />
              )}
              <Button
                variant={activeProduct.inLibrary ? 'secondary' : 'primary'}
                disabled={Boolean(activeProduct.inLibrary) || bulkIngesting || ingestingIds.has(activeProduct.productId)}
                loading={ingestingIds.has(activeProduct.productId)}
                onClick={() => ingestProductsList([activeProduct], { isBulk: false })}
              >
                {activeProduct.inLibrary ? t('inLibrary') : t('addToLibrary')}
              </Button>
            </div>
          ) : null
        }
      >
        {activeProduct ? (
          <div className="omnimux-ttsel-drawer-stack">
            <div className="omnimux-ttsel-drawer-hero">
              {activeProduct.coverUrl ? (
                <img className="omnimux-ttsel-drawer-thumb" src={activeProduct.coverUrl} alt="" />
              ) : (
                <div className="omnimux-ttsel-drawer-thumb" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="4" width="18" height="16" rx="2" />
                    <circle cx="8.5" cy="9.5" r="1.5" />
                    <path d="m21 15-4.5-4.5L7 20" />
                  </svg>
                </div>
              )}
              <div className="omnimux-ttsel-minw0">
                <h4 className="omnimux-ttsel-drawer-title">{activeProduct.title}</h4>
                <div className="omnimux-ttsel-drawer-meta">
                  {activeProduct.shopName && <span>{activeProduct.shopName}</span>}
                  <span className="omnimux-ttsel-label">{activeProduct.region || region}</span>
                  {activeProduct.category && <span className="omnimux-ttsel-label">{activeProduct.category}</span>}
                </div>
              </div>
            </div>

            <div className="omnimux-ttsel-kpi-grid">
              <div className="omnimux-ttsel-kpi-tile">
                <div className="omnimux-ttsel-label">{t('colPrice')}</div>
                <div className="omnimux-ttsel-kpi-v">{activeProduct.priceDisplay || '—'}</div>
              </div>
              {activeProduct.totalSales !== null && activeProduct.totalSales !== undefined && (
                <div className="omnimux-ttsel-kpi-tile">
                  <div className="omnimux-ttsel-label">{t('colTotalSales')}</div>
                  <div className="omnimux-ttsel-kpi-v">{fmtNum(activeProduct.totalSales, isEn)}</div>
                </div>
              )}
              {activeProduct.sales7d !== null && activeProduct.sales7d !== undefined && (
                <div className="omnimux-ttsel-kpi-tile">
                  <div className="omnimux-ttsel-label">{t('colSales7d')}</div>
                  <div className="omnimux-ttsel-kpi-v">{fmtNum(activeProduct.sales7d, isEn)}</div>
                </div>
              )}
              {activeProduct.rating !== null && activeProduct.rating !== undefined && (
                <div className="omnimux-ttsel-kpi-tile">
                  <div className="omnimux-ttsel-label">{t('colRating')}</div>
                  <div className="omnimux-ttsel-kpi-v">
                    {activeProduct.reviewCount !== null && activeProduct.reviewCount !== undefined
                      ? `${activeProduct.rating} (${fmtNum(activeProduct.reviewCount, isEn)})`
                      : activeProduct.rating}
                  </div>
                </div>
              )}
              {activeProduct.commissionRate !== null && activeProduct.commissionRate !== undefined && (
                <div className="omnimux-ttsel-kpi-tile">
                  <div className="omnimux-ttsel-label">{t('colCommission')}</div>
                  <div className="omnimux-ttsel-kpi-v">{fmtPct(activeProduct.commissionRate)}</div>
                </div>
              )}
              {activeProduct.accelRatio !== null && activeProduct.accelRatio !== undefined && (
                <div className="omnimux-ttsel-kpi-tile">
                  <div className="omnimux-ttsel-label">{t('colAccel')}</div>
                  <div className="omnimux-ttsel-kpi-v">{activeProduct.accelRatio.toFixed(2)}x</div>
                </div>
              )}
            </div>

            <Tabs items={drawerTabItems} activeId={drawerTab} onChange={handleDrawerTabChange} size="sm" />

            {drawerTab === 'overview' && (
              <div className="omnimux-ttsel-stack-12">
                <div className="omnimux-ttsel-kv-list">
                  {activeProduct.shopName && (
                    <div className="omnimux-ttsel-kv">
                      <span className="omnimux-ttsel-kv-k">{t('colShopName')}</span>
                      <span className="omnimux-ttsel-kv-v">{activeProduct.shopName}</span>
                    </div>
                  )}
                  {activeProduct.category && (
                    <div className="omnimux-ttsel-kv">
                      <span className="omnimux-ttsel-kv-k">{t('colCategory')}</span>
                      <span className="omnimux-ttsel-kv-v">{activeProduct.category}</span>
                    </div>
                  )}
                  {activeProduct.skuCount !== null && activeProduct.skuCount !== undefined && (
                    <div className="omnimux-ttsel-kv">
                      <span className="omnimux-ttsel-kv-k">{t('skuCountLabel')}</span>
                      <span className="omnimux-ttsel-kv-v">{activeProduct.skuCount}</span>
                    </div>
                  )}
                  {activeProduct.creatorsCount !== null && activeProduct.creatorsCount !== undefined && (
                    <div className="omnimux-ttsel-kv">
                      <span className="omnimux-ttsel-kv-k">{t('colCreators')}</span>
                      <span className="omnimux-ttsel-kv-v">{fmtNum(activeProduct.creatorsCount, isEn)}</span>
                    </div>
                  )}
                  {activeProduct.accelRatio !== null && activeProduct.accelRatio !== undefined && activeProduct.accel?.label && (
                    <div className="omnimux-ttsel-kv">
                      <span className="omnimux-ttsel-kv-k">{t('accelEvalLabel')}</span>
                      <span className="omnimux-ttsel-kv-v">{activeProduct.accel.label}</span>
                    </div>
                  )}
                  <div className="omnimux-ttsel-kv">
                    <span className="omnimux-ttsel-kv-k">{t('productIdLabel')}</span>
                    <span className="omnimux-ttsel-kv-v">
                      <span>{activeProduct.productId}</span>
                      <CopyButton aria-label={t('copyProductIdAria')} text={activeProduct.productId} size="xs" label="" copiedLabel={t('copiedLabel')} />
                    </span>
                  </div>
                </div>

                {detailLoading ? (
                  <div className="omnimux-ttsel-subtle-status">
                    <span>{t('syncingDetailMsg')}</span>
                  </div>
                ) : detailStatus === 'error' && detailError ? (
                  <div className="omnimux-ttsel-error-banner">
                    <span>{detailError}</span>
                    <Button size="sm" variant="ghost" onClick={() => loadDrawerDetail(activeProduct, true)}>
                      {t('retryAction')}
                    </Button>
                  </div>
                ) : detailStatus === 'unavailable' ? (
                  <div className="omnimux-ttsel-subtle-status">
                    <span>{t('detailUnavailableMsg')}</span>
                    <Button size="sm" variant="ghost" onClick={() => loadDrawerDetail(activeProduct, true)}>
                      {t('retryAction')}
                    </Button>
                  </div>
                ) : detailStatus === 'snapshot' ? (
                  <div className="omnimux-ttsel-subtle-status">
                    <span>{t('sourceSnapshotOption')}</span>
                    <Button size="sm" variant="ghost" onClick={() => loadDrawerDetail(activeProduct, true)}>
                      {t('syncLiveDetail')}
                    </Button>
                  </div>
                ) : (detailStatus === 'live' || detailStatus === 'cached') ? (
                  <div className="omnimux-ttsel-row-end">
                    <IconButton
                      aria-label={t('refreshDetailAria')}
                      size="xs"
                      variant="ghost"
                      onClick={() => loadDrawerDetail(activeProduct, true)}
                    >
                      <IconRefreshOutline16 />
                    </IconButton>
                  </div>
                ) : null}
              </div>
            )}

            {drawerTab === 'videos' && (
              videosLoading ? (
                <div className="omnimux-ttsel-video-list">
                  <div className="omnimux-ttsel-skeleton" />
                  <div className="omnimux-ttsel-skeleton" />
                </div>
              ) : videosStatus === 'error' ? (
                <div className="omnimux-ttsel-error-banner">
                  <span>{videosError || t('loadVideosError')}</span>
                  <Button size="sm" variant="ghost" onClick={() => loadDrawerVideos(activeProduct, true)}>
                    {t('retryAction')}
                  </Button>
                </div>
              ) : referenceVideos.length === 0 ? (
                <EmptyState
                  title={t('noVideosTitle')}
                  action={
                    <Button size="sm" variant="secondary" onClick={() => loadDrawerVideos(activeProduct, true)}>
                      {t('refetchAction')}
                    </Button>
                  }
                />
              ) : (
                <div className="omnimux-ttsel-video-list">
                  <div className="omnimux-ttsel-row-end">
                    <IconButton
                      aria-label={t('refreshVideosAria')}
                      size="xs"
                      variant="ghost"
                      onClick={() => loadDrawerVideos(activeProduct, true)}
                    >
                      <IconRefreshOutline16 />
                    </IconButton>
                  </div>
                  {referenceVideos.map((v) => (
                    <div key={v.videoId} className="omnimux-ttsel-video-item">
                      <div>{v.caption}</div>
                      <div className="omnimux-ttsel-row">
                        <div className="omnimux-ttsel-stat-inline">
                          {v.author && <span>@{v.author}</span>}
                          {v.salesCount !== null && <span>{t('salesShort')}{fmtNum(v.salesCount, isEn)}</span>}
                          {v.gmv !== null && <span className="omnimux-ttsel-status-ok">GMV {fmtMoney(v.gmv, activeProduct.currency)}</span>}
                          <span>{t('playsShort')}{fmtNum(v.playCount, isEn)}</span>
                          <span>{t('savesShort')}{fmtNum(v.collectCount, isEn)}</span>
                        </div>
                        {safeExternalHref(v.url) && (
                          <a
                            className="omnimux-ttsel-ext-link omnimux-ttsel-push-end"
                            href={safeExternalHref(v.url)}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {t('openVideoAction')}
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )
            )}

            {drawerTab === 'reviews' && (
              reviewsLoading ? (
                <div className="omnimux-ttsel-video-list">
                  <div className="omnimux-ttsel-skeleton" />
                  <div className="omnimux-ttsel-skeleton" />
                </div>
              ) : reviewsStatus === 'error' ? (
                <div className="omnimux-ttsel-error-banner">
                  <span>{reviewsError || t('loadReviewsError')}</span>
                  <Button size="sm" variant="ghost" onClick={() => loadDrawerReviews(activeProduct, true)}>
                    {t('retryAction')}
                  </Button>
                </div>
              ) : reviews.length === 0 ? (
                <EmptyState
                  title={t('noReviewsTitle')}
                  action={
                    <Button size="sm" variant="secondary" onClick={() => loadDrawerReviews(activeProduct, true)}>
                      {t('refetchAction')}
                    </Button>
                  }
                />
              ) : (
                <div className="omnimux-ttsel-video-list">
                  <div className="omnimux-ttsel-row-end">
                    <IconButton
                      aria-label={t('refreshReviewsAria')}
                      size="xs"
                      variant="ghost"
                      onClick={() => loadDrawerReviews(activeProduct, true)}
                    >
                      <IconRefreshOutline16 />
                    </IconButton>
                  </div>
                  {reviews.map((r, idx) => (
                    <div key={`${idx}-${r.createdAt || ''}`} className="omnimux-ttsel-video-item">
                      <div className="omnimux-ttsel-row">
                        {r.rating !== null && Number.isFinite(r.rating) && (
                          <span className={r.rating >= 4 ? 'omnimux-ttsel-status-ok' : 'omnimux-ttsel-status-text'}>
                            {r.rating}{t('ratingOutOfFive')}
                          </span>
                        )}
                        {r.reviewer && <span className="omnimux-ttsel-label">{r.reviewer}</span>}
                        {r.createdAt && <span className="omnimux-ttsel-label">{r.createdAt}</span>}
                      </div>
                      <div>{r.text || (r.rating !== null ? t('ratingOnlyText') : '')}</div>
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
        ) : null}
      </Drawer>

      <ModalDialog
        open={Boolean(active && importOpen)}
        onClose={() => setImportOpen(false)}
        title={t('importSnapshotModalTitle')}
        size="lg"
        footer={
          <div className="omnimux-ttsel-row">
            <Button variant="secondary" onClick={() => setImportOpen(false)}>
              {t('cancel')}
            </Button>
            <Button variant="primary" loading={importing} onClick={handleImportSubmit}>
              {t('importAndPreview')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-ttsel-stack-12">
          <InputField
            label={t('snapshotNameLabel')}
            placeholder={t('snapshotNamePlaceholder')}
            value={importName}
            onChange={(e) => setImportName(e.target.value)}
          />
          <div className="omnimux-ttsel-field">
            <label className="omnimux-ttsel-label" htmlFor="ttsel-import-textarea">
              {t('snapshotPayloadLabel')}
            </label>
            <textarea
              id="ttsel-import-textarea"
              className="omnimux-ttsel-textarea"
              rows={8}
              value={importContent}
              onChange={(e) => setImportContent(e.target.value)}
              placeholder='[{"productId":"1732604036473983816","title":"Herbal Blend 30 Packs","priceMin":20.5,"sales7d":17000,"sales28d":32000,"totalSales":38000,"commissionRate":15,"creatorsCount":114,"rating":4.8,"listedDays":45,"productCardRatio":52.6,"videoRatio":31.2}]'
            />
          </div>
        </div>
      </ModalDialog>
    </div>
  )
}
