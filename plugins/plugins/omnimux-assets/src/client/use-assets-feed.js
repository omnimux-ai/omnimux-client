import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createAsset,
  createAssetCategory,
  deleteAsset,
  deleteAssetCategory,
  getState,
  pickPath,
  renameAssetCategory,
  updateAsset,
} from './api.js'
import { subscribeAssetsChanged } from './assets-events.js'
import { useFormFilePicker } from './use-form-file-picker.js'
import {
  citeOf,
  cleanRemovedSelection,
  defaultSortDirection,
  errText,
  filterAndSortAssets,
  messageOf,
  toggleAssetIdInSet,
} from './feed-helpers.js'

export const POLL_MS = 5000

/**
 * Coalescing window for the change signal. The cloud tab's save announces itself
 * on the window and the Hub's bus relays the same event over its socket, so both
 * usually arrive within a few milliseconds of each other; one read is enough.
 */
export const REFRESH_GUARD_MS = 250

function resolveRevsArgs(current, force) {
  if (force) return { lrev: undefined, arev: undefined }
  if (current.lrev === null || current.arev === null) {
    return { lrev: undefined, arev: undefined }
  }
  return { lrev: current.lrev, arev: current.arev }
}

function extractRevisionsFromBody(body) {
  const rawLrev = body?.lrev ?? body?.mrev
  return {
    lrev: Number(rawLrev) || 0,
    arev: Number(body?.arev) || 0,
  }
}

async function executeStateFetch(options) {
  const { revisionsRef, fetchSeqRef, force, t, setRevisions, applyFreshState, setError } = options
  const revs = resolveRevsArgs(revisionsRef.current, force)
  const seq = fetchSeqRef ? (fetchSeqRef.current += 1) : 0

  try {
    const result = await getState(revs.lrev, revs.arev)
    if (fetchSeqRef && seq !== fetchSeqRef.current) return
    if (!result.ok) {
      setError(messageOf(result, t))
      return
    }
    setError('')
    const next = extractRevisionsFromBody(result.body)
    revisionsRef.current = next
    setRevisions(next)
    applyFreshState(result.body)
  } catch (caught) {
    if (fetchSeqRef && seq !== fetchSeqRef.current) return
    setError(errText(caught))
  }
}

async function executeMutation(options) {
  const { work, after, refreshState, setBusy, setError, setFormError, t } = options
  setBusy(true)
  setError('')
  try {
    const result = await Promise.resolve(work())
    if (!result.ok) {
      const msg = messageOf(result, t)
      setError(msg)
      setFormError(msg)
      return false
    }
    setFormError('')
    if (after) after(result)
    await refreshState(true)
    return true
  } catch (caught) {
    const msg = errText(caught)
    setError(msg)
    setFormError(msg)
    return false
  } finally {
    setBusy(false)
  }
}

async function executeDeleteBatch(ids) {
  let last = { ok: true, status: 200, body: {} }
  for (const id of ids) {
    last = await deleteAsset(id)
    if (!last.ok) return last
  }
  return last
}

function removeIdsFromSet(prev, ids) {
  const next = new Set(prev)
  for (const id of ids) next.delete(id)
  return next
}

function useFeedFilterState() {
  const [filterType, setFilterType] = useState('')
  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState('updated_at')
  const [sortDirection, setSortDirection] = useState('desc')
  const [viewMode, setViewMode] = useState('grid')

  const handleSortChange = useCallback((nextKey, nextDirection) => {
    setSortKey(nextKey)
    setSortDirection(nextDirection || defaultSortDirection(nextKey))
  }, [])

  return {
    filterType,
    setFilterType,
    query,
    setQuery,
    sortKey,
    setSortKey,
    sortDirection,
    setSortDirection,
    handleSortChange,
    viewMode,
    setViewMode,
  }
}

function useFeedSelection(assets) {
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [pendingRemove, setPendingRemove] = useState(null)

  const toggleSelect = useCallback((asset) => {
    setSelectedIds((prev) => toggleAssetIdInSet(prev, asset.id))
  }, [])

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set())
  }, [])

  const handleRemoveSingle = useCallback((asset) => {
    setPendingRemove({ ids: [asset.id], names: [asset.name] })
  }, [])

  const handleOpenBatchDelete = useCallback(() => {
    const names = assets.filter((row) => selectedIds.has(row.id)).map((row) => row.name)
    setPendingRemove({ ids: [...selectedIds], names })
  }, [assets, selectedIds])

  return {
    selectedIds,
    setSelectedIds,
    pendingRemove,
    setPendingRemove,
    selectedCount: selectedIds.size,
    selecting: selectedIds.size > 0,
    toggleSelect,
    clearSelection,
    handleRemoveSingle,
    handleOpenBatchDelete,
  }
}

function useFeedPolling(open, refreshState) {
  useEffect(() => {
    if (!open) return undefined
    void refreshState(true)
  }, [open, refreshState])

  useEffect(() => {
    if (!open) return undefined

    const hubEvents = typeof window !== 'undefined' ? window.__omnimuxHubEvents : undefined
    let timer = null
    let lastRefresh = 0
    const refreshNow = () => {
      const now = Date.now()
      if (now - lastRefresh < REFRESH_GUARD_MS) return
      lastRefresh = now
      void refreshState(true)
    }
    const startPoll = () => {
      if (!timer) timer = setInterval(() => { void refreshState() }, POLL_MS)
    }
    const stopPoll = () => {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    }

    if (!hubEvents?.isHealthy?.()) {
      startPoll()
    }

    const unsub = hubEvents?.subscribe?.('*', (ev) => {
      if (ev.type === 'omnimux:assets:changed') {
        refreshNow()
      } else if (ev.type === 'omnimux:connected' || ev.type === 'omnimux:heartbeat') {
        stopPoll()
      } else if (ev.type === 'omnimux:disconnected' || ev.type === 'omnimux:silence') {
        startPoll()
      }
    })

    // The other half of the cloud -> local bridge: the cloud tab copies a row
    // into this library and says so on the window, so the grid under 本地 is
    // already fresh when the user switches to it.
    const unsubscribe = subscribeAssetsChanged({ handler: refreshNow })

    return () => {
      stopPoll()
      unsubscribe()
      if (typeof unsub === 'function') unsub()
    }
  }, [open, refreshState])
}

function useFreshStateApplier(options) {
  const { setAssets, setCategories, setCustomCategories, setFilterType, setDetail, setSelectedIds } = options
  return useCallback((body) => {
    if (body.unchanged) return
    const nextAssets = Array.isArray(body.assets) ? body.assets : []
    setAssets(nextAssets)
    if (Array.isArray(body.categories) && setCategories) {
      setCategories(body.categories)
    }
    if (Array.isArray(body.custom_categories) && setCustomCategories) {
      setCustomCategories(body.custom_categories)
      if (setFilterType) {
        setFilterType((curr) => (curr && curr.startsWith('cat_') && !body.custom_categories.some((c) => c?.id === curr) ? '' : curr))
      }
    }
    setDetail((curr) => {
      if (!curr) return curr
      const fresh = nextAssets.find((row) => row.id === curr.id)
      return fresh ?? curr
    })
    setSelectedIds((prev) => cleanRemovedSelection(prev, nextAssets))
  }, [setAssets, setCategories, setCustomCategories, setFilterType, setDetail, setSelectedIds])
}

function useFeedData(options) {
  const { t, open, assets, setAssets, setCategories, setCustomCategories, setFilterType, setDetail, setSelectedIds } = options
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revisions, setRevisions] = useState({ lrev: null, arev: null })
  const revisionsRef = useRef(revisions)
  const fetchSeqRef = useRef(0)

  const applyFreshState = useFreshStateApplier({ setAssets, setCategories, setCustomCategories, setFilterType, setDetail, setSelectedIds })

  const refreshState = useCallback((force = false) => {
    return executeStateFetch({ revisionsRef, fetchSeqRef, force, t, setRevisions, applyFreshState, setError })
  }, [applyFreshState, t])

  const upsertAsset = useCallback((asset) => {
    if (!asset || typeof asset.id !== 'string' || asset.id === '') return
    // 推进序号使更早发出的并发轮询结果作废，避免旧状态覆盖刚收藏到本地的条目。
    fetchSeqRef.current += 1
    setAssets((prev) => {
      const index = prev.findIndex((row) => row?.id === asset.id)
      if (index === -1) return [asset, ...prev]
      const next = [...prev]
      next[index] = asset
      return next
    })
  }, [])

  useFeedPolling(open, refreshState)

  return {
    assets,
    setAssets,
    upsertAsset,
    error,
    setError,
    formError,
    setFormError,
    busy,
    setBusy,
    revisions,
    refreshState,
  }
}

function useCiteCopy() {
  const [copiedId, setCopiedId] = useState('')
  const copyCite = useCallback((asset) => {
    const text = citeOf(asset)
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text)
    }
    setCopiedId(asset.id)
    window.setTimeout(() => { setCopiedId('') }, 1500)
  }, [])
  return { copiedId, copyCite }
}

function useCreateHandler(options) {
  const { run, setCreating, setDetail, setFilterType } = options
  return useCallback((payload) => {
    return run(() => createAsset(payload), (result) => {
      const asset = result.body?.asset
      setCreating(null)
      if (asset?.type) setFilterType(asset.type)
      if (asset) setDetail(asset)
    })
  }, [run, setCreating, setDetail, setFilterType])
}

function useSaveDetailHandler(options) {
  const { detail, run, setDetail } = options
  return useCallback((patch) => {
    if (!detail) return Promise.resolve(false)
    return run(() => updateAsset(detail.id, patch), (result) => {
      setDetail(result.body?.asset ?? { ...detail, ...patch })
    })
  }, [detail, run, setDetail])
}

function useDeleteBatchHandler(options) {
  const { pendingRemove, run, detail, setDetail, setPendingRemove, setSelectedIds } = options
  return useCallback(() => {
    if (!pendingRemove) return
    const ids = pendingRemove.ids
    const after = () => {
      setPendingRemove(null)
      if (detail && ids.includes(detail.id)) setDetail(null)
      setSelectedIds((prev) => removeIdsFromSet(prev, ids))
    }
    return run(() => executeDeleteBatch(ids), after)
  }, [detail, pendingRemove, run, setDetail, setPendingRemove, setSelectedIds])
}

function useFeedMutations(options) {
  const { t, detail, setDetail, setCreating, refreshState, setBusy, setError, setFormError, setSelectedIds, setPendingRemove, pendingRemove, setFilterType } = options

  const run = useCallback((work, after) => {
    return executeMutation({ work, after, refreshState, setBusy, setError, setFormError, t })
  }, [refreshState, setBusy, setError, setFormError, t])

  const handlePick = useFormFilePicker({ active: options.open && Boolean(options.creating), owner: options.creating, pickPath, t, setFormError })
  const { copiedId, copyCite } = useCiteCopy()
  const handleCreate = useCreateHandler({ run, setCreating, setDetail, setFilterType })
  const handleSaveDetail = useSaveDetailHandler({ detail, run, setDetail })
  const handleConfirmDelete = useDeleteBatchHandler({
    pendingRemove,
    run,
    detail,
    setDetail,
    setPendingRemove,
    setSelectedIds,
  })

  return {
    copiedId,
    run,
    handlePick,
    copyCite,
    handleCreate,
    handleSaveDetail,
    handleConfirmDelete,
  }
}

/**
 * Core assets data feed hook.
 * Manages state, polling, filtering, sorting, selection, and mutation actions.
 * @param {{
 *   t: (key: string) => string,
 *   open: boolean,
 * }} options
 */
export function useAssetsFeed(options) {
  const { t, open } = options
  const [detail, setDetail] = useState(null)
  const [creating, setCreating] = useState(null)
  const [assets, setAssets] = useState([])
  const [categories, setCategories] = useState([])
  const [customCategories, setCustomCategories] = useState([])

  const filters = useFeedFilterState()
  const selection = useFeedSelection(assets)

  const data = useFeedData({
    t,
    open,
    assets,
    setAssets,
    setCategories,
    setCustomCategories,
    setFilterType: filters.setFilterType,
    setDetail,
    setSelectedIds: selection.setSelectedIds,
  })

  const applyCategoryResponse = useCallback((body) => {
    if (Array.isArray(body?.categories)) setCategories(body.categories)
    if (Array.isArray(body?.custom_categories)) setCustomCategories(body.custom_categories)
  }, [])

  const categoryErrorMessage = useCallback((result) => {
    const code = result?.body?.error
    if (code === 'category-name-conflict') return t('customCategory.errorConflict')
    if (code === 'category-name-invalid') return t('customCategory.errorInvalid')
    if (code === 'category-limit-reached') return t('customCategory.errorLimit')
    return messageOf(result, t)
  }, [t])

  const handleCreateCategory = useCallback(async (name) => {
    const result = await createAssetCategory(name)
    if (!result.ok) {
      return { ok: false, error: categoryErrorMessage(result) }
    }
    applyCategoryResponse(result.body)
    void data.refreshState(true)
    return { ok: true, category: result.body?.category ?? null }
  }, [applyCategoryResponse, categoryErrorMessage, data.refreshState])

  const handleRenameCategory = useCallback(async (id, name) => {
    const result = await renameAssetCategory(id, name)
    if (!result.ok) {
      return { ok: false, error: categoryErrorMessage(result) }
    }
    applyCategoryResponse(result.body)
    void data.refreshState(true)
    return { ok: true, category: result.body?.category ?? null }
  }, [applyCategoryResponse, categoryErrorMessage, data.refreshState])

  const handleDeleteCategory = useCallback(async (id) => {
    const result = await deleteAssetCategory(id)
    if (!result.ok) {
      return { ok: false, error: categoryErrorMessage(result) }
    }
    applyCategoryResponse(result.body)
    if (filters.filterType === id) {
      filters.setFilterType('')
    }
    await data.refreshState(true)
    return { ok: true }
  }, [applyCategoryResponse, categoryErrorMessage, data.refreshState, filters.filterType, filters.setFilterType])

  const mutations = useFeedMutations({
    t,
    open,
    creating,
    detail,
    setDetail,
    setCreating,
    refreshState: data.refreshState,
    setBusy: data.setBusy,
    setError: data.setError,
    setFormError: data.setFormError,
    setSelectedIds: selection.setSelectedIds,
    setPendingRemove: selection.setPendingRemove,
    pendingRemove: selection.pendingRemove,
    setFilterType: filters.setFilterType,
  })

  const visible = useMemo(() => {
    return filterAndSortAssets(assets, filters.filterType, filters.query, filters.sortKey, filters.sortDirection)
  }, [assets, filters.filterType, filters.query, filters.sortKey, filters.sortDirection])

  return {
    ...data,
    ...filters,
    ...selection,
    ...mutations,
    detail,
    setDetail,
    creating,
    setCreating,
    categories,
    customCategories,
    handleCreateCategory,
    handleRenameCategory,
    handleDeleteCategory,
    visible,
  }
}
