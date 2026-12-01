import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getState, listRecords } from './api.js'
import {
  TAB_FILTER,
  SUBMIT_POLL_MS,
  SUBMIT_POLL_MAX_MS,
  matchesTab,
  matchesSearchQuery,
  filterRecord,
  compareRecords,
  buildCsvContent,
  exportCsv,
  executeSingleRetry,
  executeBatchRetry,
  executeBatchDeleteDrafts,
  executeDeleteDraft,
} from './feed-helpers.js'

export {
  TAB_FILTER,
  SUBMIT_POLL_MS,
  SUBMIT_POLL_MAX_MS,
  matchesTab,
  matchesSearchQuery,
  filterRecord,
  compareRecords,
  buildCsvContent,
  exportCsv,
  executeSingleRetry,
  executeBatchRetry,
  executeBatchDeleteDrafts,
  executeDeleteDraft,
}

export function useFeedFilters() {
  const [tab, setTab] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [sortOption, setSortOption] = useState('recent')
  const [typeFilter, setTypeFilter] = useState('')
  const [modeFilter, setModeFilter] = useState('')

  return {
    tab,
    setTab,
    searchQuery,
    setSearchQuery,
    sortOption,
    setSortOption,
    typeFilter,
    setTypeFilter,
    modeFilter,
    setModeFilter,
  }
}

function extractRecordsFromResponse(recRes) {
  if (!recRes?.ok) return []
  if (!Array.isArray(recRes?.body?.records)) return []
  return recRes.body.records
}

function extractCountsFromResponse(stateRes) {
  if (!stateRes?.ok) return null
  return stateRes?.body?.counts || null
}

async function fetchFeedData(tab) {
  const hostStatus = TAB_FILTER[tab] || 'submitted'
  try {
    const [recRes, stateRes] = await Promise.all([listRecords({ status: hostStatus }), getState(undefined)])
    if (!recRes?.ok) {
      return {
        ok: false,
        needLogin: recRes?.status === 401 || recRes?.status === 403,
        records: [],
        counts: null,
      }
    }
    const records = extractRecordsFromResponse(recRes)
    const counts = extractCountsFromResponse(stateRes)
    return { ok: true, needLogin: false, records, counts }
  } catch {
    return { ok: false, needLogin: false, records: [], counts: null }
  }
}

export function useFeedData(tab, open, viewName) {
  const [records, setRecords] = useState([])
  const [counts, setCounts] = useState({ total: 0, draft: 0, submitted: 0, reviewing: 0, published: 0, failed: 0 })
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState('')
  const [revision, setRevision] = useState(undefined)
  const reqSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const activeTabRef = useRef(tab)
  const openRef = useRef(open)
  const viewNameRef = useRef(viewName)
  activeTabRef.current = tab
  openRef.current = open
  viewNameRef.current = viewName

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      reqSeqRef.current += 1
    }
  }, [])

  const loadList = useCallback(async () => {
    const targetTab = tab
    if (!mountedRef.current || targetTab !== activeTabRef.current || !openRef.current || viewNameRef.current !== 'list') {
      return false
    }
    const seq = ++reqSeqRef.current
    setListLoading(true)
    const res = await fetchFeedData(targetTab)
    if (
      !mountedRef.current
      || seq !== reqSeqRef.current
      || targetTab !== activeTabRef.current
      || !openRef.current
      || viewNameRef.current !== 'list'
    ) {
      return false
    }
    if (res.ok) {
      setRecords(res.records)
      if (res.counts) setCounts(res.counts)
      setListError('')
    } else {
      setListError(res.needLogin ? 'need_login' : 'load_failed')
    }
    setListLoading(false)
    return res.ok
  }, [tab])

  useEffect(() => {
    if (!open || viewName !== 'list') {
      reqSeqRef.current += 1
      setListLoading(false)
      return undefined
    }
    void loadList()
    return () => {
      reqSeqRef.current += 1
    }
  }, [open, viewName, loadList])

  return { records, counts, listLoading, listError, revision, setRevision, setCounts, loadList }
}

function applyStateRevision(body, opts) {
  if (!body || body.unchanged === true) return
  opts.setRevision(body.rev)
  if (body.counts) opts.setCounts(body.counts)
  if (opts.view?.name === 'list') void opts.loadList()
  if (opts.view?.name === 'detail') opts.setDetailTick((n) => n + 1)
}

async function executeStatePoll(revision, opts) {
  try {
    const result = await getState(revision)
    if (result?.ok) applyStateRevision(result.body, opts)
  } catch {}
}

async function stepPoll(revision, startedAtRef, setTracking, opts) {
  await executeStatePoll(revision, opts)
  const elapsed = Date.now() - startedAtRef.current
  if (elapsed > SUBMIT_POLL_MAX_MS) {
    setTracking(false)
    return false
  }
  return true
}

export function useSubmitPolling(opts) {
  const { open, tracking, revision, startedAtRef, setTracking } = opts

  useEffect(() => {
    if (!open || !tracking) return undefined
    let stopped = false
    let timer = 0

    const schedule = () => {
      timer = setTimeout(poll, SUBMIT_POLL_MS)
    }

    const poll = async () => {
      if (stopped) return
      const ok = await stepPoll(revision, startedAtRef, setTracking, opts)
      if (stopped || !ok) return
      schedule()
    }

    schedule()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [open, tracking, revision, startedAtRef, setTracking, opts])
}

export function useDraftDeleteDialog(t, showToast, loadList) {
  const [pendingDelete, setPendingDelete] = useState(null)
  const [busyDelete, setBusyDelete] = useState(false)

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) return
    setBusyDelete(true)
    await executeDeleteDraft(pendingDelete, t, showToast, () => {
      setPendingDelete(null)
      void loadList()
    })
    setBusyDelete(false)
  }, [pendingDelete, t, showToast, loadList])

  return { pendingDelete, setPendingDelete, busyDelete, confirmDelete }
}

export function useBatchOperations(opts) {
  const { records, filteredRecords, loadList, showToast, t } = opts
  const [isBatchMode, setIsBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState(new Set())
  const [pendingBatchDelete, setPendingBatchDelete] = useState(false)
  const [busyBatchDelete, setBusyBatchDelete] = useState(false)
  const deleteDialog = useDraftDeleteDialog(t, showToast, loadList)

  // Lists reload on tab switch / polling. Drop selections whose records left the
  // list so batch actions never run against stale ids (Issue #4056).
  const recordIds = useMemo(() => new Set(filteredRecords.map((r) => String(r.id))), [filteredRecords])
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      const next = new Set()
      for (const id of prev) {
        if (recordIds.has(id)) next.add(id)
      }
      return next.size === prev.size ? prev : next
    })
  }, [recordIds])

  const handleToggleSelect = useCallback((id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const handleToggleAll = useCallback((allSelected) => {
    const nextIds = allSelected ? new Set(filteredRecords.map((r) => String(r.id))) : new Set()
    setSelectedIds(nextIds)
  }, [filteredRecords])

  const onBatchDone = useCallback(() => {
    setSelectedIds(new Set())
    setIsBatchMode(false)
    void loadList()
  }, [loadList])

  const handleBatchRetry = useCallback(async () => {
    await executeBatchRetry(records, selectedIds, showToast, onBatchDone, t)
  }, [records, selectedIds, showToast, onBatchDone, t])

  const handleBatchDeleteDrafts = useCallback(() => {
    const hasDraft = records.some((r) => selectedIds.has(String(r.id)) && r.status === 'draft')
    if (!hasDraft) {
      void executeBatchDeleteDrafts(records, selectedIds, showToast, onBatchDone, t)
      return
    }
    setPendingBatchDelete(true)
  }, [records, selectedIds, showToast, onBatchDone, t])

  const confirmBatchDeleteDrafts = useCallback(async () => {
    setBusyBatchDelete(true)
    try {
      await executeBatchDeleteDrafts(records, selectedIds, showToast, onBatchDone, t)
    } finally {
      setBusyBatchDelete(false)
      setPendingBatchDelete(false)
    }
  }, [records, selectedIds, showToast, onBatchDone, t])

  return {
    isBatchMode,
    setIsBatchMode,
    selectedIds,
    pendingBatchDelete,
    setPendingBatchDelete,
    busyBatchDelete,
    handleToggleSelect,
    handleToggleAll,
    handleBatchRetry,
    handleBatchDeleteDrafts,
    confirmBatchDeleteDrafts,
    ...deleteDialog,
  }
}

export function useFeedActions(data, filteredRecords, showToast, t) {
  const handleSingleRetry = useCallback(async (record) => {
    await executeSingleRetry(record, showToast, () => { void data.loadList() }, t)
  }, [showToast, data, t])

  const handleExport = useCallback(() => {
    exportCsv(filteredRecords, showToast, t)
  }, [filteredRecords, showToast, t])

  return { handleSingleRetry, handleExport }
}

export function useFeedTracking() {
  const [toastMsg, setToastMsg] = useState('')
  const [tracking, setTracking] = useState(false)
  const startedAtRef = useRef(0)
  const toastTimerRef = useRef(0)
  const [detailTick, setDetailTick] = useState(0)

  const showToast = useCallback((msg) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToastMsg(msg)
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = 0
      setToastMsg('')
    }, 3000)
  }, [])

  useEffect(() => () => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current)
      toastTimerRef.current = 0
    }
  }, [])

  const startTracking = useCallback(() => {
    startedAtRef.current = Date.now()
    setTracking(true)
  }, [])

  return {
    toastMsg,
    showToast,
    tracking,
    setTracking,
    startedAtRef,
    detailTick,
    setDetailTick,
    startTracking,
  }
}

export function usePublishFeed(opts) {
  const { open, view, t } = opts
  const filters = useFeedFilters()
  const data = useFeedData(filters.tab, open, view?.name)
  const track = useFeedTracking()

  useSubmitPolling({
    open,
    tracking: track.tracking,
    view,
    revision: data.revision,
    setTracking: track.setTracking,
    setRevision: data.setRevision,
    setCounts: data.setCounts,
    loadList: data.loadList,
    setDetailTick: track.setDetailTick,
    startedAtRef: track.startedAtRef,
  })

  const filteredRecords = useMemo(() => {
    const q = filters.searchQuery.trim().toLowerCase()
    const list = data.records.filter((rec) => filterRecord(rec, { ...filters, q }))
    list.sort((a, b) => compareRecords(a, b, filters.sortOption))
    return list
  }, [data.records, filters])

  const batch = useBatchOperations({ records: data.records, filteredRecords, loadList: data.loadList, showToast: track.showToast, t })
  const actions = useFeedActions(data, filteredRecords, track.showToast, t)

  return {
    ...filters,
    records: data.records,
    counts: data.counts,
    listLoading: data.listLoading,
    listError: data.listError,
    loadList: data.loadList,
    filteredRecords,
    ...batch,
    ...actions,
    toastMsg: track.toastMsg,
    showToast: track.showToast,
    tracking: track.tracking,
    startTracking: track.startTracking,
    detailTick: track.detailTick,
  }
}
