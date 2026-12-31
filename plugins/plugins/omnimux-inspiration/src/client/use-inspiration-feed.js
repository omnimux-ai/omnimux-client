import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toContentPlatformId } from 'dsh-ui-kit/social-platforms'
import { resolveInitialTabId } from 'dsh-ui-kit/tab-order'
import { getLocalInspiration, invalidateInspirationCache, whenAuthReady } from './api.js'
import { CONTENT_LANDING_TABS, LANDED_PIN_MS, tabAfterContentImport, withLandedItem } from './import-landing.js'
import { createImportPoller } from './import-poller.js'
import { importErrorDetail, isImportingRow } from './import-status.js'
import {
  applyCachedPage,
  cacheKeyOf,
  createReplicateStatusHandler,
  executeBatchDelete,
  executeFeedLoad,
  extractLocalItemIds,
  filterOutItemsByIds,
  mergeFetchResult,
  removeIdsFromSet,
  resetReplicateBusy,
  toggleIdInSet,
  updateItemInList,
} from './feed-helpers.js'
import { samePostIdentity } from './post-detail.js'
import { oneClickReplicate } from './replicate-to-chat.js'
import { saveRecipeToChat, withoutReplicatingStatus } from './save-recipe.js'

export {
  applyCachedPage,
  cacheKeyOf,
  createReplicateStatusHandler,
  executeBatchDelete,
  executeFeedLoad,
  extractLocalItemIds,
  filterOutItemsByIds,
  mergeFetchResult,
  removeIdsFromSet,
  resetReplicateBusy,
  toggleIdInSet,
  updateItemInList,
}

function useReplicateToChat() {
  const [replicateBusy, setReplicateBusy] = useState(null)
  const [ctaStatus, setCtaStatus] = useState(null)
  const [pendingOverwrite, setPendingOverwrite] = useState(null)
  const [overwriting, setOverwriting] = useState(false)
  const ctaStatusTimer = useRef(null)
  const replicateBusyRef = useRef(null)
  const pendingOverwriteRef = useRef(null)
  const overwritingRef = useRef(false)
  const mountedRef = useRef(true)
  pendingOverwriteRef.current = pendingOverwrite

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (ctaStatusTimer.current) clearTimeout(ctaStatusTimer.current)
    }
  }, [])

  const flashCtaStatus = useCallback((key) => {
    if (ctaStatusTimer.current) clearTimeout(ctaStatusTimer.current)
    setCtaStatus(key)
    if (key) {
      ctaStatusTimer.current = setTimeout(() => setCtaStatus(null), 2000)
    }
  }, [])

  const handleReplicate = useCallback((row, options = {}) => {
    if (replicateBusyRef.current) return Promise.resolve({ ok: false, error: 'busy' })
    const ticket = row.id
    const overwrite = options?.overwrite === true
    const callerHandlesConflict = options?.handleDraftProtected === true
    replicateBusyRef.current = ticket
    setReplicateBusy(ticket)

    const onStatus = createReplicateStatusHandler(flashCtaStatus, setCtaStatus)
    const execOpts = {
      onStatus,
      ...(overwrite ? { overwrite: true } : { handleDraftProtected: true }),
    }
    return oneClickReplicate(row, execOpts).then((result) => {
      if (result?.draftProtected === true && !callerHandlesConflict && !overwrite && mountedRef.current) {
        setPendingOverwrite({ kind: 'replicate', row })
      }
      return result
    }).finally(() => {
      resetReplicateBusy(replicateBusyRef, setReplicateBusy, ticket)
    })
  }, [flashCtaStatus])

  const handleSaveRecipe = useCallback((row, options = {}) => {
    if (replicateBusyRef.current) return Promise.resolve({ ok: false, error: 'busy' })
    const ticket = row.id
    const overwrite = options?.overwrite === true
    replicateBusyRef.current = ticket
    setReplicateBusy(ticket)

    const onStatus = withoutReplicatingStatus(createReplicateStatusHandler(flashCtaStatus, setCtaStatus))
    return saveRecipeToChat(row, {
      onStatus,
      ...(overwrite ? { overwrite: true } : { handleDraftProtected: true }),
    }).then((result) => {
      if (result?.draftProtected === true && !overwrite && mountedRef.current) {
        setPendingOverwrite({ kind: 'recipe', row })
      }
      return result
    }).finally(() => {
      resetReplicateBusy(replicateBusyRef, setReplicateBusy, ticket)
    })
  }, [flashCtaStatus])

  const cancelOverwrite = useCallback(() => {
    if (overwritingRef.current) return
    setPendingOverwrite(null)
  }, [])

  const confirmOverwrite = useCallback(async () => {
    const pending = pendingOverwriteRef.current
    if (!pending || overwritingRef.current) return
    overwritingRef.current = true
    setOverwriting(true)
    try {
      const action = pending.kind === 'recipe' ? handleSaveRecipe : handleReplicate
      await action(pending.row, { overwrite: true })
    } finally {
      overwritingRef.current = false
      if (mountedRef.current) {
        setOverwriting(false)
        setPendingOverwrite(null)
      }
    }
  }, [handleReplicate, handleSaveRecipe])

  return {
    replicateBusy,
    ctaStatus,
    handleReplicate,
    handleSaveRecipe,
    pendingOverwrite,
    overwriting,
    confirmOverwrite,
    cancelOverwrite,
  }
}

function useFeedSelection(options) {
  const { items, selectedItem, setSelectedItem, setItems, onRemoved } = options || {}
  const onRemovedRef = useRef(onRemoved)
  onRemovedRef.current = onRemoved
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [pendingRemove, setPendingRemove] = useState(null)
  const [removing, setRemoving] = useState(false)

  const toggleSelect = useCallback((row) => {
    if (!row.is_local) return
    setSelectedIds((prev) => toggleIdInSet(prev, row.id))
  }, [])

  const selectAllLocal = useCallback(() => {
    setSelectedIds(new Set(extractLocalItemIds(items)))
  }, [items])

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set())
  }, [])

  const handleConfirmBatchRemove = useCallback(async () => {
    const ids = pendingRemove?.ids
    if (!ids || ids.length === 0) return
    setRemoving(true)
    setPendingRemove(prev => prev && { ...prev, error: null })
    try {
      const { deleted } = await executeBatchDelete(ids, { selectedItem, setSelectedItem, setItems, setSelectedIds, setPendingRemove })
      // A deleted row must not survive on screen through the landing pin: the
      // pin holds a row the feed no longer lists, which is exactly the state a
      // removal leaves behind.
      if (deleted.length > 0) await onRemovedRef.current?.(deleted)
    } catch (err) {
      setPendingRemove(prev => prev && { ...prev, error: String(err?.message || '删除失败，请重试') })
    } finally {
      setRemoving(false)
    }
  }, [pendingRemove, selectedItem, setItems, setSelectedItem])

  return {
    selectedIds,
    setSelectedIds,
    pendingRemove,
    setPendingRemove,
    removing,
    selectedCount: selectedIds.size,
    selecting: selectedIds.size > 0,
    toggleSelect,
    selectAllLocal,
    clearSelection,
    handleConfirmBatchRemove,
  }
}

function createSentinelObserver(sentinelEl, options) {
  const { hasMore, loading, loadingMore, loadData } = options
  const observer = new IntersectionObserver((entries) => {
    const isVisible = Boolean(entries[0]?.isIntersecting)
    const isIdle = !loading && !loadingMore
    if (isVisible && hasMore && isIdle) {
      loadData(true)
    }
  }, { rootMargin: '200px' })
  observer.observe(sentinelEl)
  return observer
}

function useSentinelObserver(options) {
  const { sentinelRef, hasMore, loading, loadingMore, loadData } = options || {}
  useEffect(() => {
    const sentinelEl = sentinelRef?.current
    const isIdle = !loading && !loadingMore
    if (!sentinelEl || !hasMore || !isIdle) return
    const observer = createSentinelObserver(sentinelEl, { hasMore, loading, loadingMore, loadData })
    return () => observer.disconnect()
  }, [hasMore, loading, loadingMore, loadData, sentinelRef])
}

export function resolveDurationRange(durationKey) {
  if (durationKey === '0-15') return { duration_min: undefined, duration_max: 15 }
  if (durationKey === '15-30') return { duration_min: 15, duration_max: 30 }
  if (durationKey === '30-60') return { duration_min: 30, duration_max: 60 }
  if (durationKey === '60+') return { duration_min: 60, duration_max: undefined }
  return { duration_min: undefined, duration_max: undefined }
}

export function resolveViewsRange(viewsKey) {
  if (viewsKey === '10k+') return { views_min: 10000, views_max: undefined }
  if (viewsKey === '100k+') return { views_min: 100000, views_max: undefined }
  if (viewsKey === '500k+') return { views_min: 500000, views_max: undefined }
  if (viewsKey === '1m+') return { views_min: 1000000, views_max: undefined }
  if (viewsKey === '5m+') return { views_min: 5000000, views_max: undefined }
  if (viewsKey === '10m+') return { views_min: 10000000, views_max: undefined }
  return { views_min: undefined, views_max: undefined }
}

export function resolveDateRange(dateKey, nowMs = Date.now()) {
  if (dateKey === 'last7') {
    return { posted_after: new Date(nowMs - 7 * 86400000).toISOString().slice(0, 10), posted_before: undefined }
  }
  if (dateKey === 'last30') {
    return { posted_after: new Date(nowMs - 30 * 86400000).toISOString().slice(0, 10), posted_before: undefined }
  }
  if (dateKey === 'last90') {
    return { posted_after: new Date(nowMs - 90 * 86400000).toISOString().slice(0, 10), posted_before: undefined }
  }
  if (typeof dateKey === 'string' && dateKey.includes(':')) {
    const [after, before] = dateKey.split(':')
    return { posted_after: after || undefined, posted_before: before || undefined }
  }
  return { posted_after: undefined, posted_before: undefined }
}

/**
 * Tab identifiers the feed knows about. `rivals` is the 对标账号 workbench: it
 * renders its own panel instead of the inspiration grid, so the feed simply
 * stops issuing requests for it and leaves every other branch untouched.
 */
export const INSPIRATION_TABS = ['public', 'local', 'rivals']
export const INSPIRATION_TAB_ORDER_STORAGE_KEY = 'omnimux-inspiration:tab-order'

function useInspirationFilters() {
  const [tab, setTabState] = useState(() =>
    resolveInitialTabId(INSPIRATION_TAB_ORDER_STORAGE_KEY, INSPIRATION_TABS, 'public'),
  )
  const [q, setQ] = useState('')
  const [platform, setPlatform] = useState('')
  const [type, setType] = useState('')
  const [sharedSort, setSharedSort] = useState('hot')
  const [localSort, setLocalSort] = useState('new')
  const sort = tab === 'local' ? localSort : sharedSort
  const setSort = tab === 'local' ? setLocalSort : setSharedSort
  const [favorite, setFavorite] = useState('0')
  const [country, setCountry] = useState('')
  const [category, setCategory] = useState('')
  const [duration, setDuration] = useState('')
  const [views, setViews] = useState('')
  const [trafficType, setTrafficType] = useState('')
  const [dateRange, setDateRange] = useState('')
  // Official industry ids are a cloud-catalogue filter. Leaving 爆款趋势
  // must drop the selection so the local list is not filtered empty; both
  // updates run in this handler so React batches them and the local query
  // never sees a leftover category. `setTab` also accepts an updater
  // (import landing).
  const tabRef = useRef(tab)
  tabRef.current = tab
  const setTab = useCallback((next) => {
    const nextId = typeof next === 'function' ? next(tabRef.current) : next
    if (nextId !== 'public') setCategory('')
    setTabState(nextId)
  }, [])

  return {
    tab, setTab, tabRef,
    q, setQ,
    platform, setPlatform,
    type, setType,
    sort, setSort,
    favorite, setFavorite,
    country, setCountry,
    category, setCategory,
    duration, setDuration,
    views, setViews,
    trafficType, setTrafficType,
    dateRange, setDateRange,
  }
}

const EMPTY_FEED_ITEMS = []
const EMPTY_COLLECTION_DATA = { collections: [], collection_names: [], collection: null }

function useFeedData(options) {
  const { active, filters, collectionId = '' } = options || {}
  const {
    tab, q, platform, type, sort, favorite,
    country, category, duration, views, trafficType, dateRange,
  } = filters || {}
  // The rival workbench owns its own data path; the inspiration feed stays idle
  // while it is on screen, so switching back does not re-query twice.
  const rivalTab = tab === 'rivals'
  // Rows and pagination belong to one tab/collection scope. Hide a previous
  // scope immediately, before the new effect starts or its request can fail.
  const scope = JSON.stringify([tab, tab === 'local' ? collectionId : ''])
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const [dataScope, setDataScope] = useState(scope)
  const dataScopeRef = useRef(scope)
  const currentScope = dataScope === scope
  const [items, setItems] = useState([])
  const [collectionData, setCollectionDataState] = useState(EMPTY_COLLECTION_DATA)
  const setCollectionData = useCallback(result => setCollectionDataState({
    collections: result.collections || [], collection_names: result.collection_names || [], collection: result.collection || null,
  }), [])
  const [backendPlatforms, setBackendPlatforms] = useState([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [phase, setPhase] = useState('loading')
  const [error, setError] = useState(null)
  const pageRef = useRef(page)
  const itemsRef = useRef(items)
  // Generation counter for the feed pipeline: every load stamps its own id, and
  // executeFeedLoad drops writes whose id is no longer the newest. This is what
  // stops a slow 爆款趋势 response (quota gate + fetch ≈ 3.5s) from landing on
  // top of the 灵感库 rows the user already sees (Issue #2988).
  const loadSeqRef = useRef(0)
  // Same-request dedupe: the active effect and the auth-ready effect both call
  // loadData for the same filter state, so an identical in-flight request is
  // shared instead of issued twice.
  const inFlightRef = useRef(null)

  useEffect(() => {
    pageRef.current = page
  }, [page])

  useEffect(() => {
    itemsRef.current = items
  }, [items])

  // Writes after unmount can only paint a dead tree: invalidate every in-flight
  // load so its late result is dropped instead.
  useEffect(() => {
    return () => {
      loadSeqRef.current += 1
      inFlightRef.current = null
    }
  }, [])

  const loadData = useCallback((isNextPage = false, refreshLoaded = false) => {
    if (scopeRef.current !== scope) return Promise.resolve()
    if (dataScopeRef.current !== scope) {
      dataScopeRef.current = scope
      setDataScope(scope)
      setItems(EMPTY_FEED_ITEMS)
      setCollectionData(EMPTY_COLLECTION_DATA)
      setBackendPlatforms(EMPTY_FEED_ITEMS)
      pageRef.current = 1
      itemsRef.current = EMPTY_FEED_ITEMS
      setPage(1)
      setHasMore(false)
      setError(null)
      setPhase('loading')
      setLoading(true)
      setLoadingMore(false)
    }
    const { duration_min, duration_max } = resolveDurationRange(duration)
    const { views_min, views_max } = resolveViewsRange(views)
    const { posted_after, posted_before } = resolveDateRange(dateRange)

    const refreshThroughPage = refreshLoaded ? pageRef.current : undefined
    const targetPage = refreshLoaded ? refreshThroughPage : isNextPage ? pageRef.current + 1 : 1
    const requestKey = [
      refreshLoaded ? 'refresh' : isNextPage ? 'next' : 'first', tab, q, platform, type, sort, favorite,
      country, category, duration_min, duration_max, views_min, views_max,
      trafficType, posted_after, posted_before, targetPage, collectionId,
    ].join('\x00')
    const inFlight = inFlightRef.current
    if (inFlight && inFlight.key === requestKey) {
      return inFlight.promise
    }
    inFlightRef.current = null

    if (!isNextPage && !refreshLoaded) {
      pageRef.current = 1
      setPage(1)
    }

    const seq = ++loadSeqRef.current
    const promise = executeFeedLoad(
      {
        isNextPage,
        refreshThroughPage,
        tab,
        q,
        platform,
        type,
        sort,
        favorite,
        country,
        category,
        duration_min,
        duration_max,
        views_min,
        views_max,
        traffic_type: trafficType,
        posted_after,
        posted_before,
        collection_id: tab === 'local' ? collectionId : '',
        page: pageRef.current,
        hasExistingItems: itemsRef.current.length > 0,
      },
      { setItems, setPage, setHasMore, setPhase, setError, setLoading, setLoadingMore, setPlatforms: setBackendPlatforms, setCollectionData },
      { isCurrent: () => loadSeqRef.current === seq && scopeRef.current === scope },
    )
    const clearInFlight = () => {
      if (inFlightRef.current?.promise === promise) inFlightRef.current = null
    }
    inFlightRef.current = { key: requestKey, promise }
    void promise.then(clearInFlight, clearInFlight)
    return promise
  }, [tab, q, platform, type, sort, favorite, country, category, duration, views, trafficType, dateRange, collectionId, setCollectionData, scope])

  const refreshData = useCallback(() => {
    invalidateInspirationCache()
    inFlightRef.current = null
    return loadData(false, true)
  }, [loadData])

  useEffect(() => {
    if (!active) return
    loadData(false)
  }, [active, loadData])

  useEffect(() => {
    return whenAuthReady(() => {
      loadData(false)
    })
  }, [loadData])

  return {
    items: currentScope ? items : EMPTY_FEED_ITEMS,
    collectionData: currentScope ? collectionData : EMPTY_COLLECTION_DATA,
    setItems,
    backendPlatforms: currentScope ? backendPlatforms : EMPTY_FEED_ITEMS,
    setBackendPlatforms,
    page: currentScope ? page : 1,
    hasMore: currentScope && hasMore,
    loading: !currentScope || loading,
    loadingMore: currentScope && loadingMore,
    phase: currentScope ? phase : 'loading',
    error: currentScope ? error : null,
    loadData,
    refreshData,
  }
}

/**
 * Watch background imports until they settle.
 *
 * Two ways a row enters the watch set: the 202 that started the job, and any row
 * a feed load reports as still importing. The second is what makes the feature
 * survive a reload — the page rebuilds its watch set from persisted rows alone,
 * so a job started before the tab was closed is still picked up.
 *
 * Pending changes patch existing rows in place. A terminal result also refreshes
 * the current filtered list, so a new row survives the temporary landing pin
 * only when the backend includes it. A `404` means the user deleted the row, so it is
 * dropped from the grid instead of being left to poll a gone id forever.
 *
 * The notice is stored as a locale key plus its parameters, never as formatted
 * text: the wording — and the language — is decided at render time by the page.
 * @param {{ setItems: Function, setLandedItem: Function, setSelectedItem: Function, refreshData: Function }} options
 */
function useImportWatch(options) {
  const { setItems, setLandedItem, setSelectedItem, refreshData, backgroundImportingRef } = options
  const pollerRef = useRef(null)
  const settersRef = useRef({ setItems, setLandedItem, setSelectedItem, refreshData })
  settersRef.current = { setItems, setLandedItem, setSelectedItem, refreshData }
  const [importFailed, setImportFailed] = useState(null)

  useEffect(() => {
    settersRef.current = { setItems, setLandedItem, setSelectedItem, refreshData }
  }, [setItems, setLandedItem, setSelectedItem, refreshData])

  if (pollerRef.current === null) {
    const applyItem = (item) => {
      if (!item) return
      const setters = settersRef.current
      setters.setItems((prev) => updateItemInList(prev, item))
      const replaceMatching = (prev) => prev && String(prev.id) === String(item.id) ? item : prev
      setters.setLandedItem(replaceMatching)
      setters.setSelectedItem(replaceMatching)
    }
    pollerRef.current = createImportPoller({
      deps: {
        fetchItem: (id) => getLocalInspiration(id),
        onItem: (item) => {
          if (!isImportingRow(item) && item?.id != null) {
            backgroundImportingRef?.current?.delete(String(item.id))
          }
          applyItem(item)
          if (!isImportingRow(item)) void settersRef.current.refreshData()
        },
        onRemove: (id) => {
          backgroundImportingRef?.current?.delete(String(id))
          const setters = settersRef.current
          setters.setItems((prev) => filterOutItemsByIds(prev, [id]))
          const removeMatching = (prev) => prev && String(prev.id) === String(id) ? null : prev
          setters.setLandedItem(removeMatching)
          setters.setSelectedItem(removeMatching)
        },
        onDegraded: () => setImportFailed({ key: 'add.degradedNotice' }),
        // The item itself was stored and only the AI breakdown failed, so this is
        // not an import failure: it says what is missing and that re-running the
        // breakdown is enough.
        onSettled: (item) => {
          const detail = importErrorDetail(item)
          if (detail) setImportFailed({ key: 'add.analysisFailed', detail })
        },
        onFailed: (item, id) => {
          const failedId = item?.id ?? id
          if (failedId != null) backgroundImportingRef?.current?.delete(String(failedId))
          applyItem(item)
          void settersRef.current.refreshData()
          // Retryable by design: importing the same URL again reuses this row's id
          // and restarts the job in place, so the notice may say so.
          setImportFailed({ key: 'add.status.failed', detail: importErrorDetail(item), retryable: true })
        },
      },
    })
  }

  useEffect(() => {
    const poller = pollerRef.current
    poller.start()
    return () => poller.dispose()
  }, [])

  return { pollerRef, importFailed, setImportFailed }
}

/**
 * Pagination, tab/filter loading, selection and replicate busy state
 * for the inspiration grid. Extracted from InspirationSection.
 */
export function useInspirationFeed({ active, collectionId = '' }) {
  const filters = useInspirationFilters()
  const { tab, setTab, tabRef } = filters
  const data = useFeedData({ active, filters, collectionId })
  const { items, setItems, backendPlatforms, hasMore, loading, loadingMore, loadData, refreshData } = data
  const refreshDataRef = useRef(refreshData)
  refreshDataRef.current = refreshData
  const collectionIdRef = useRef(collectionId)
  collectionIdRef.current = collectionId
  const backgroundImportingRef = useRef(new Map())

  const [selectedItem, setSelectedItem] = useState(null)
  const [importOpen, setImportOpen] = useState(false)
  const [importedPlatforms, setImportedPlatforms] = useState([])
  // Row the last content import produced. It stays pinned above the list for
  // `LANDED_PIN_MS` so neither the post-import reload nor an active filter can
  // hide the card the user is looking for; the section renders it.
  const [landedItem, setLandedItem] = useState(null)
  const sentinelRef = useRef(null)

  const dropLanded = useCallback((ids) => {
    if (!ids) {
      setLandedItem(null)
      return
    }
    const removed = new Set((ids || []).map((id) => String(id)))
    setLandedItem((prev) => (prev && removed.has(String(prev.id)) ? null : prev))
  }, [])

  const handleItemsRemoved = useCallback((ids) => {
    for (const id of ids || []) backgroundImportingRef.current.delete(String(id))
    dropLanded(ids)
    // Deletion also changes collection previews and membership metadata. Reload
    // the current scope rather than reconstructing that authority in the client.
    return refreshData()
  }, [dropLanded, refreshData])

  const replicate = useReplicateToChat()
  const selection = useFeedSelection({ items, selectedItem, setSelectedItem, setItems, onRemoved: handleItemsRemoved })
  useEffect(() => { selection.clearSelection() }, [tab, collectionId, selection.clearSelection])
  const watch = useImportWatch({ setItems, setLandedItem, setSelectedItem, refreshData, backgroundImportingRef })

  useSentinelObserver({ sentinelRef, hasMore, loading, loadingMore, loadData })

  // Rebuild the watch set from whatever the feed actually holds, so a page that
  // was closed while an import ran resumes watching it on its very first load.
  // Keep any background-imported rows started while on non-local tabs or other
  // collections so `sync(withLandedItem(...))` never drops active `importing` jobs.
  useEffect(() => {
    const visibleRows = withLandedItem(items, landedItem, tab)
    const extraPending = [...backgroundImportingRef.current.values()]
    watch.pollerRef.current?.sync(extraPending.length > 0 ? [...visibleRows, ...extraPending] : visibleRows)
  }, [items, landedItem, tab, collectionId, watch.pollerRef])

  // The pin is a reveal window, not a second list: it expires on its own, and it
  // is dropped as soon as the grid moves to a tab or collection that cannot hold it.
  const landedId = landedItem?.id
  const landedCollectionId = String(landedItem?.collection_id || '')
  useEffect(() => {
    if (landedId == null) return undefined
    if (!CONTENT_LANDING_TABS.includes(tab) || String(collectionId || '') !== landedCollectionId) {
      setLandedItem(null)
      return undefined
    }
    const timer = setTimeout(() => setLandedItem(null), LANDED_PIN_MS)
    return () => clearTimeout(timer)
  }, [landedId, landedCollectionId, tab, collectionId])

  /**
   * A content import landed in the local library: prepend the row, keep the grid
   * on a tab that can show it, and pin it so the user sees what they imported.
   *
   * The preview modal used to be opened here, which answered an import with a
   * modal for a row the user had not asked to look at — the row's own card is
   * the thing the import produced, and clicking it still opens that preview.
   * @param {object} newItem the stored row, or the 202 placeholder of a
   *   background job the grid will keep polling
   */
  const handleImportSuccess = useCallback((newItem, options = {}) => {
    if (!newItem) return
    const background = Boolean(options?.background)
    const currentTab = tabRef.current
    const activeCollectionId = String(collectionIdRef.current || '')
    const itemCollectionId = String(newItem.collection_id || '')
    // A local row must never sit in the list currently on screen: on 爆款趋势
    // (a cloud-only feed) a prepended row would render until the tab switch's
    // refetch finishes. `landedItem` + `withLandedItem` is the one mechanism
    // that shows the imported card, and only on tabs & collections that match it.
    if (!background || (CONTENT_LANDING_TABS.includes(currentTab) && activeCollectionId === itemCollectionId)) {
      setLandedItem(newItem)
    }
    // Late background reconciliation must not yank the user off the current tab
    // (which would also unmount RivalAccountsPanel / a reopened import dialog).
    if (!background) {
      // 爆款趋势 cannot show a local row, so the grid follows the import to 灵感库.
      setTab((prev) => tabAfterContentImport(prev))
    }
    if (CONTENT_LANDING_TABS.includes(currentTab)) void refreshDataRef.current()
    if (isImportingRow(newItem) && newItem.id != null) {
      backgroundImportingRef.current.set(String(newItem.id), newItem)
      watch.pollerRef.current?.track([newItem.id])
    } else if (newItem.id != null) {
      backgroundImportingRef.current.delete(String(newItem.id))
    }
    const plat = toContentPlatformId(newItem?.source_platform || newItem?.platform)
    if (plat && plat !== 'unknown') {
      setImportedPlatforms((prev) => (prev.includes(plat) ? prev : [...prev, plat]))
    }
  }, [setTab, tabRef, watch.pollerRef])

  /**
   * An account import landed in the 对标账号 workbench. The panel mounts fresh on
   * that tab and loads the account list itself, so the new account card is what
   * the user sees; an account is not a library row, so nothing enters the grid.
   */
  const handleAccountImported = useCallback((_account, options = {}) => {
    if (!options?.background) setTab('rivals')
  }, [setTab])

  const handleItemUpdated = useCallback((updatedItem) => {
    setItems((prev) => updateItemInList(prev, updatedItem))
    setLandedItem((prev) => prev && String(prev.id) === String(updatedItem?.id) ? updatedItem : prev)
    setSelectedItem((prev) => {
      if (!prev || !updatedItem) return prev
      if (samePostIdentity(prev, updatedItem)) return updatedItem
      return prev
    })
  }, [setItems])

  // Track all unique platforms seen in items across fetches
  const [discoveredPlatforms, setDiscoveredPlatforms] = useState([])
  useEffect(() => {
    if (!items || items.length === 0) return
    setDiscoveredPlatforms((prev) => {
      const set = new Set(prev)
      let changed = false
      for (const item of items) {
        const plat = toContentPlatformId(item?.source_platform || item?.platform)
        if (plat && plat !== 'unknown' && !set.has(plat)) {
          set.add(plat)
          changed = true
        }
      }
      return changed ? Array.from(set) : prev
    })
  }, [items])

  const availablePlatforms = useMemo(() => {
    const set = new Set()
    const addPlat = (raw) => {
      const plat = toContentPlatformId(raw)
      if (plat && plat !== 'unknown') set.add(plat)
    }
    for (const item of items) addPlat(item?.source_platform || item?.platform)
    for (const p of discoveredPlatforms) addPlat(p)
    for (const p of backendPlatforms || []) addPlat(typeof p === 'object' && p !== null ? p.name : p)
    for (const p of importedPlatforms) addPlat(p)
    return Array.from(set)
  }, [items, discoveredPlatforms, backendPlatforms, importedPlatforms])

  return {
    ...filters,
    ...data,
    dropLanded,
    platform: filters.platform,
    setPlatform: filters.setPlatform,
    availablePlatforms,
    selectedItem,
    setSelectedItem,
    importOpen,
    setImportOpen,
    sentinelRef,
    ...replicate,
    landedItem,
    handleImportSuccess,
    handleAccountImported,
    handleItemUpdated,
    importFailed: watch.importFailed,
    clearImportFailed: watch.setImportFailed,
    ...selection,
  }
}
