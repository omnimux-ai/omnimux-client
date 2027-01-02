import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api.js'

const TERMINAL_PROGRESS_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
  'uncertain',
  'needs_human_auth',
])

function mergeProgressTask(list, incoming) {
  if (!incoming || !incoming.id) return list
  const idx = list.findIndex((item) => item.id === incoming.id)
  const next = idx >= 0
    ? [...list.slice(0, idx), incoming, ...list.slice(idx + 1)]
    : [incoming, ...list]
  return [...next]
    .sort((a, b) => {
      const aDone = TERMINAL_PROGRESS_STATUSES.has(a.status) ? 1 : 0
      const bDone = TERMINAL_PROGRESS_STATUSES.has(b.status) ? 1 : 0
      if (aDone !== bDone) return aDone - bDone
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    })
    .slice(0, 50)
}

function buildSeenTerminalMap(list) {
  const map = new Map()
  for (const item of list) {
    if (item?.id && TERMINAL_PROGRESS_STATUSES.has(item.status)) {
      map.set(item.id, `${item.status}|${item.updatedAt || ''}`)
    }
  }
  return map
}

export function useSocialData({ visible, t, loadOfficialAccounts = false }) {
  const [overview, setOverview] = useState(null)
  const [accounts, setAccounts] = useState([])
  const [groups, setGroups] = useState([])
  const [publishRecords, setPublishRecords] = useState([])
  const [riskOverview, setRiskOverview] = useState(null)
  const [profiles, setProfiles] = useState([])
  const [proxies, setProxies] = useState([])
  const [blocklists, setBlocklists] = useState([])
  const [extensions, setExtensions] = useState([])
  const [devices, setDevices] = useState([])
  const [deviceGroups, setDeviceGroups] = useState([])
  const [deviceToolchain, setDeviceToolchain] = useState(null)
  const [deviceLeases, setDeviceLeases] = useState({})
  const [progressTasks, setProgressTasks] = useState([])
  const [progressTransport, setProgressTransport] = useState('idle')
  const [hasSettled, setHasSettled] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(null)
  const [loadErrorKind, setLoadErrorKind] = useState(null)
  const [pollError, setPollError] = useState(null)
  const [autoStartError, setAutoStartError] = useState(null)
  const [toast, setToast] = useState(null)
  const [bootstrapping, setBootstrapping] = useState(false)
  const [startingSidecar, setStartingSidecar] = useState(false)
  const timerRef = useRef(null)
  const sseReloadTimerRef = useRef(null)
  const progressTasksRef = useRef([])
  const seenTerminalTasksRef = useRef(new Map())
  const lastProgressSeqRef = useRef(0)
  const lastTerminalSeqRef = useRef(0)
  const lastHubEpochRef = useRef(null)
  const retiredHubEpochsRef = useRef(new Set())
  const progressGenerationRef = useRef(0)
  const progressClientIdRef = useRef(`ui_${Math.random().toString(36).slice(2, 10)}`)

  const evaluateProgressOrder = useCallback((meta, { requireStrictlyNewer = false } = {}) => {
    const parseNonNegSeq = (val) => (typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : null)
    const rawProgressSeq = parseNonNegSeq(meta?.progressSeq)
    const rawTerminalSeq = parseNonNegSeq(meta?.terminalSeq)
    const rawEpoch = typeof meta?.hubEpoch === 'string' && meta.hubEpoch.length > 0 ? meta.hubEpoch : null

    if (rawEpoch && retiredHubEpochsRef.current.has(rawEpoch)) {
      return { stale: true, seqChanged: false }
    }

    if (rawEpoch && lastHubEpochRef.current && rawEpoch !== lastHubEpochRef.current) {
      if (requireStrictlyNewer) {
        return { stale: true, seqChanged: false }
      }
      retiredHubEpochsRef.current.add(lastHubEpochRef.current)
      if (retiredHubEpochsRef.current.size > 16) {
        const oldest = retiredHubEpochsRef.current.values().next().value
        if (oldest !== undefined) retiredHubEpochsRef.current.delete(oldest)
      }
      lastHubEpochRef.current = rawEpoch
      lastProgressSeqRef.current = rawProgressSeq ?? 0
      lastTerminalSeqRef.current = rawTerminalSeq ?? 0
      return { stale: false, seqChanged: rawTerminalSeq !== null && rawTerminalSeq > 0 }
    }

    if (rawProgressSeq !== null && rawProgressSeq < lastProgressSeqRef.current) {
      return { stale: true, seqChanged: false }
    }
    if (rawTerminalSeq !== null && rawTerminalSeq < lastTerminalSeqRef.current) {
      return { stale: true, seqChanged: false }
    }

    const strictlyNewer =
      (rawProgressSeq !== null && rawProgressSeq > lastProgressSeqRef.current) ||
      (rawTerminalSeq !== null && rawTerminalSeq > lastTerminalSeqRef.current)
    if (requireStrictlyNewer && !strictlyNewer) {
      return { stale: true, seqChanged: false }
    }

    if (rawEpoch && !lastHubEpochRef.current) {
      lastHubEpochRef.current = rawEpoch
    }
    if (rawProgressSeq !== null && rawProgressSeq > lastProgressSeqRef.current) {
      lastProgressSeqRef.current = rawProgressSeq
    }
    let seqChanged = false
    if (rawTerminalSeq !== null && rawTerminalSeq > lastTerminalSeqRef.current) {
      lastTerminalSeqRef.current = rawTerminalSeq
      seqChanged = true
    }
    return { stale: false, seqChanged }
  }, [])

  const replaceProgressTasks = useCallback((nextOrUpdater) => {
    const nextList = typeof nextOrUpdater === 'function'
      ? nextOrUpdater(progressTasksRef.current)
      : (Array.isArray(nextOrUpdater) ? nextOrUpdater : [])
    progressTasksRef.current = nextList
    setProgressTasks(nextList)
    return nextList
  }, [])

  const syncProgressTasksAndDetectTerminal = useCallback((nextList) => {
    const safeNext = Array.isArray(nextList) ? nextList : []
    const prevList = progressTasksRef.current
    const prevSeen = seenTerminalTasksRef.current
    const nextById = new Map()
    const nextSeen = new Map()
    let becameTerminal = false

    for (const item of safeNext) {
      if (!item?.id) continue
      nextById.set(item.id, item)
      if (TERMINAL_PROGRESS_STATUSES.has(item.status)) {
        const sig = `${item.status}|${item.updatedAt || ''}`
        nextSeen.set(item.id, sig)
        if (prevSeen.get(item.id) !== sig) {
          becameTerminal = true
        }
      }
    }

    if (!becameTerminal) {
      for (const prevItem of prevList) {
        if (!prevItem?.id || TERMINAL_PROGRESS_STATUSES.has(prevItem.status)) continue
        const updated = nextById.get(prevItem.id)
        if (!updated || TERMINAL_PROGRESS_STATUSES.has(updated.status)) {
          becameTerminal = true
          break
        }
      }
    }

    seenTerminalTasksRef.current = nextSeen
    replaceProgressTasks(safeNext)
    return becameTerminal
  }, [replaceProgressTasks])
  const inFlightRef = useRef(false)
  const pendingReloadRef = useRef(false)
  const pendingReloadSilentRef = useRef(true)
  const pendingResolversRef = useRef([])
  const outageToastShownRef = useRef(false)
  const autoEnsureTriedRef = useRef(false)
  const unmountedRef = useRef(false)
  const loadOfficialRef = useRef(Boolean(loadOfficialAccounts))
  const prevLoadOfficialRef = useRef(Boolean(loadOfficialAccounts))
  loadOfficialRef.current = Boolean(loadOfficialAccounts)

  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
      if (timerRef.current) clearTimeout(timerRef.current)
      if (sseReloadTimerRef.current) clearTimeout(sseReloadTimerRef.current)
      const resolvers = pendingResolversRef.current.splice(0)
      for (const resolve of resolvers) resolve(null)
    }
  }, [])

  // Toast strictly reserved for errors, actionable remediation, or invisible clipboard receipt.
  const notify = useCallback((message, isError = false) => {
    if (!message || unmountedRef.current) return
    if (timerRef.current) clearTimeout(timerRef.current)
    setToast({ message, isError })
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      if (!unmountedRef.current) {
        setToast((cur) => (cur?.message === message ? null : cur))
      }
    }, 4000)
  }, [])

  const reloadAll = useCallback(async ({ silent = false, fromPoll = false } = {}) => {
    if (inFlightRef.current) {
      if (fromPoll) return null
      pendingReloadRef.current = true
      if (!silent) {
        pendingReloadSilentRef.current = false
        setLoading(true)
        setLoadError(null)
        setLoadErrorKind(null)
      }
      return new Promise((resolve) => {
        pendingResolversRef.current.push(resolve)
      })
    }

    inFlightRef.current = true
    if (!silent) {
      setLoading(true)
      setLoadError(null)
      setLoadErrorKind(null)
    }

    const syncErrors = []
    const catchSub = (fallback) => (err) => {
      syncErrors.push(err instanceof Error ? err.message : t('errorOperation'))
      return { __failed: true, ...fallback }
    }

    try {
      const [ovRes, pubRes, riskRes, devRes] = await Promise.all([
        api.getOverview(),
        api.listPublishRecords().catch(catchSub({ records: [] })),
        api.getRiskOverview().catch(catchSub({ riskOverview: null })),
        api.listDevices().catch(catchSub({ devices: [], toolchain: null, leases: {} })),
      ])
      if (unmountedRef.current) return ovRes
      const includeOfficial = Boolean(
        loadOfficialRef.current || ovRes?.workspace?.localMatrixEnabled === false,
      )
      const accRes = await api.listAccounts(includeOfficial ? { includeOfficial: true } : undefined)
        .catch(catchSub({ accounts: [], groups: [] }))
      if (unmountedRef.current) return ovRes

      setOverview(ovRes)
      if (!accRes?.__failed) {
        setAccounts(Array.isArray(accRes?.accounts) ? accRes.accounts : [])
        setGroups(Array.isArray(accRes?.groups) ? accRes.groups : [])
      }
      if (!pubRes?.__failed) {
        setPublishRecords(Array.isArray(pubRes?.records) ? pubRes.records : [])
      }
      if (!riskRes?.__failed) {
        setRiskOverview(riskRes)
      }
      if (!devRes?.__failed) {
        setDevices(Array.isArray(devRes?.devices) ? devRes.devices : [])
        setDeviceGroups(Array.isArray(devRes?.groups) ? devRes.groups : [])
        setDeviceToolchain(devRes?.toolchain || null)
        setDeviceLeases(devRes?.leases && typeof devRes.leases === 'object' ? devRes.leases : {})
      }
      if (ovRes?.sidecar?.running) {
        setAutoStartError(null)
        const [profRes, proxyRes, blRes, extRes] = await Promise.all([
          api.listProfiles().catch(catchSub({ profiles: [] })),
          api.listProxies().catch(catchSub({ proxies: [] })),
          api.listBlocklists().catch(catchSub({ blocklists: [] })),
          api.listExtensions().catch(catchSub({ extensions: [] })),
        ])
        if (unmountedRef.current) return ovRes
        if (!profRes?.__failed) setProfiles(Array.isArray(profRes?.profiles) ? profRes.profiles : [])
        if (!proxyRes?.__failed) setProxies(Array.isArray(proxyRes?.proxies) ? proxyRes.proxies : [])
        if (!blRes?.__failed) setBlocklists(Array.isArray(blRes?.blocklists) ? blRes.blocklists : [])
        if (!extRes?.__failed) setExtensions(Array.isArray(extRes?.extensions) ? extRes.extensions : [])
      } else {
        setProfiles([])
        setProxies([])
        setBlocklists([])
        setExtensions([])
      }

      setLoadError(null)
      setLoadErrorKind(null)
      if (syncErrors.length > 0) {
        setPollError(syncErrors[0])
        if (!outageToastShownRef.current) {
          outageToastShownRef.current = true
          notify(syncErrors[0], true)
        }
      } else {
        setPollError(null)
        outageToastShownRef.current = false
      }
      return ovRes
    } catch (err) {
      if (unmountedRef.current) return null
      const msg = err instanceof Error ? err.message : t('errorLoadOverview')
      const status = err && typeof err === 'object' ? Number(err.status) : NaN
      const errKind = !Number.isFinite(status) || status === 502 || status === 503 || status === 504
        ? 'offline'
        : 'server'
      if (!silent) {
        setLoadError(msg)
        setLoadErrorKind(errKind)
        setPollError(null)
      } else {
        setPollError(msg)
        if (!outageToastShownRef.current) {
          outageToastShownRef.current = true
          notify(t('pollErrorBanner').replace('{reason}', msg), true)
        }
      }
      return null
    } finally {
      inFlightRef.current = false
      if (!unmountedRef.current) {
        if (!silent) setLoading(false)
        setHasSettled(true)
        if (pendingReloadRef.current) {
          pendingReloadRef.current = false
          const nextSilent = pendingReloadSilentRef.current
          pendingReloadSilentRef.current = true
          const resolvers = pendingResolversRef.current.splice(0)
          void reloadAll({ silent: nextSilent }).then((res) => {
            for (const resolve of resolvers) resolve(res)
          })
        }
      }
    }
  }, [notify, t])

  useEffect(() => {
    if (!visible) return undefined
    let active = true
    void reloadAll().then((ovRes) => {
      if (!active || !ovRes) return
      if (
        !autoEnsureTriedRef.current &&
        ovRes.workspace?.localMatrixEnabled !== false &&
        ovRes.agent?.installed &&
        !ovRes.sidecar?.running &&
        ovRes.sidecar?.state === 'stopped' &&
        !ovRes.sidecar?.userStopped
      ) {
        autoEnsureTriedRef.current = true
        setAutoStartError(null)
        setOverview((prev) => (prev
          ? { ...prev, sidecar: { ...(prev.sidecar || {}), state: 'starting' } }
          : prev))
        void api.runtime({ action: 'ensure_ready', autoInstall: false })
          .then(() => {
            if (active) void reloadAll({ silent: true })
          })
          .catch((err) => {
            if (!active) return
            const reason = err instanceof Error ? err.message : t('errorOperation')
            const msg = t('sidecarAutoStartFailed').replace('{reason}', reason)
            setAutoStartError(msg)
            setOverview((prev) => (prev
              ? { ...prev, sidecar: { ...(prev.sidecar || {}), state: 'stopped' } }
              : prev))
            notify(msg, true)
            void reloadAll({ silent: true })
          })
      }
    })
    return () => {
      active = false
    }
  }, [visible, reloadAll, notify, t])

  const isRuntimeActive = Boolean(
    bootstrapping ||
    startingSidecar ||
    overview?.sidecar?.state === 'starting' ||
    ['downloading', 'extracting'].includes(overview?.installer?.agent?.status) ||
    ['downloading', 'extracting'].includes(overview?.installer?.core?.status) ||
    ['starting', 'installing_agent', 'installing_core'].includes(overview?.bootstrap?.status),
  )

  const isPublishActive = publishRecords.some(
    (rec) =>
      rec?.status === 'queued' ||
      rec?.status === 'inject' ||
      rec?.status === 'submitting' ||
      (Array.isArray(rec?.tasks) &&
        rec.tasks.some((tk) => tk.status === 'queued' || tk.status === 'inject' || tk.status === 'submitting')),
  )

  const fetchFallbackProgress = useCallback(async () => {
    const startGen = progressGenerationRef.current
    try {
      const res = await api.listProgressTasks()
      if (unmountedRef.current || !Array.isArray(res?.tasks)) return
      const order = evaluateProgressOrder(res, { requireStrictlyNewer: progressGenerationRef.current !== startGen })
      if (order.stale) return
      progressGenerationRef.current += 1
      const tasksChanged = syncProgressTasksAndDetectTerminal(res.tasks)
      if (order.seqChanged || tasksChanged) {
        void reloadAll({ silent: true })
      }
    } catch (err) {
      console.warn('omnimux-social: progress fallback fetch failed', err instanceof Error ? err.message : String(err))
    }
  }, [evaluateProgressOrder, reloadAll, syncProgressTasksAndDetectTerminal])

  useEffect(() => {
    if (!visible) {
      setProgressTransport('idle')
      return undefined
    }
    let closed = false
    let es = null
    let onOpen = null
    let onSnapshot = null
    let onTaskUpdate = null
    let onError = null

    const scheduleTerminalRefresh = () => {
      if (sseReloadTimerRef.current) clearTimeout(sseReloadTimerRef.current)
      sseReloadTimerRef.current = setTimeout(() => {
        sseReloadTimerRef.current = null
        if (!closed && !unmountedRef.current) {
          void reloadAll({ silent: true })
        }
      }, 120)
    }

    const EventSourceCtor = typeof globalThis.EventSource === 'function' ? globalThis.EventSource : null
    if (EventSourceCtor) {
      try {
        es = new EventSourceCtor(api.progressStreamUrl(progressClientIdRef.current), { withCredentials: true })
        onOpen = () => {
          if (closed) return
          setProgressTransport('sse')
        }
        onSnapshot = (event) => {
          if (closed || !event?.data) return
          try {
            const payload = JSON.parse(event.data)
            if (Array.isArray(payload?.tasks)) {
              const order = evaluateProgressOrder(payload)
              if (!order.stale) {
                progressGenerationRef.current += 1
                const tasksChanged = syncProgressTasksAndDetectTerminal(payload.tasks)
                if (order.seqChanged || tasksChanged) {
                  scheduleTerminalRefresh()
                }
              }
            }
            setProgressTransport('sse')
          } catch (err) {
            console.warn('omnimux-social: invalid SSE snapshot frame', err instanceof Error ? err.message : String(err))
          }
        }
        onTaskUpdate = (event) => {
          if (closed || !event?.data) return
          try {
            const payload = JSON.parse(event.data)
            const nextTask = payload?.task
            if (nextTask && nextTask.id) {
              const order = evaluateProgressOrder(payload)
              if (!order.stale) {
                progressGenerationRef.current += 1
                const nextList = replaceProgressTasks((prev) => mergeProgressTask(prev, nextTask))
                seenTerminalTasksRef.current = buildSeenTerminalMap(nextList)
                if (order.seqChanged || TERMINAL_PROGRESS_STATUSES.has(nextTask.status)) {
                  scheduleTerminalRefresh()
                }
              }
            }
            setProgressTransport('sse')
          } catch (err) {
            console.warn('omnimux-social: invalid SSE task frame', err instanceof Error ? err.message : String(err))
          }
        }
        onError = () => {
          if (closed) return
          setProgressTransport('polling')
        }
        es.addEventListener('open', onOpen)
        es.addEventListener('snapshot', onSnapshot)
        es.addEventListener('task_update', onTaskUpdate)
        es.addEventListener('error', onError)
        setProgressTransport('sse')
      } catch {
        setProgressTransport('polling')
      }
    } else {
      setProgressTransport('polling')
    }

    return () => {
      closed = true
      if (sseReloadTimerRef.current) {
        clearTimeout(sseReloadTimerRef.current)
        sseReloadTimerRef.current = null
      }
      if (es) {
        if (onOpen) es.removeEventListener?.('open', onOpen)
        if (onSnapshot) es.removeEventListener?.('snapshot', onSnapshot)
        if (onTaskUpdate) es.removeEventListener?.('task_update', onTaskUpdate)
        if (onError) es.removeEventListener?.('error', onError)
        es.close?.()
      }
    }
  }, [evaluateProgressOrder, visible, reloadAll, replaceProgressTasks, syncProgressTasksAndDetectTerminal])

  const hasActiveProgressTasks = progressTasks.some((item) => !TERMINAL_PROGRESS_STATUSES.has(item.status))
  const fallbackPollMs = isPublishActive || hasActiveProgressTasks ? 2500 : 8000

  useEffect(() => {
    if (!visible || progressTransport !== 'polling') return undefined
    void fetchFallbackProgress()
    const timer = setInterval(() => {
      void fetchFallbackProgress()
    }, fallbackPollMs)
    return () => clearInterval(timer)
  }, [visible, progressTransport, fallbackPollMs, fetchFallbackProgress])

  const pollIntervalMs = isRuntimeActive
    ? 800
    : (progressTransport !== 'sse' && isPublishActive ? 1500 : 0)

  useEffect(() => {
    if (!visible || !pollIntervalMs) return undefined
    const timer = setInterval(() => {
      void reloadAll({ silent: true, fromPoll: true })
    }, pollIntervalMs)
    return () => clearInterval(timer)
  }, [visible, pollIntervalMs, reloadAll])

  const clearCompletedProgressTasks = useCallback(async () => {
    const startGen = progressGenerationRef.current
    try {
      const res = await api.clearProgressTasks()
      if (!unmountedRef.current && Array.isArray(res?.tasks)) {
        const order = evaluateProgressOrder(res, { requireStrictlyNewer: progressGenerationRef.current !== startGen })
        if (!order.stale) {
          progressGenerationRef.current += 1
          const tasksChanged = syncProgressTasksAndDetectTerminal(res.tasks)
          if (order.seqChanged || tasksChanged) {
            void reloadAll({ silent: true })
          }
        }
      }
      return res
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
      return null
    }
  }, [evaluateProgressOrder, notify, reloadAll, syncProgressTasksAndDetectTerminal, t])

  const triggerAutoSetup = useCallback(async () => {
    setBootstrapping(true)
    setAutoStartError(null)
    try {
      await api.runtime({ action: 'ensure_ready', autoInstall: true, force: true })
      await reloadAll({ silent: true })
      return true
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
      await reloadAll({ silent: true })
      return false
    } finally {
      setBootstrapping(false)
    }
  }, [notify, reloadAll, t])

  const startSidecar = useCallback(async () => {
    setStartingSidecar(true)
    setAutoStartError(null)
    try {
      await api.runtime({ action: 'start' })
      await reloadAll({ silent: true })
      return true
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
      await reloadAll({ silent: true })
      return false
    } finally {
      setStartingSidecar(false)
    }
  }, [notify, reloadAll, t])

  const cancelSetup = useCallback(async () => {
    try {
      await api.runtime({ action: 'cancel_install', target: 'all' })
      await reloadAll({ silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    }
  }, [notify, reloadAll, t])

  useEffect(() => {
    const prev = prevLoadOfficialRef.current
    prevLoadOfficialRef.current = Boolean(loadOfficialAccounts)
    if (!visible || !hasSettled || prev || !loadOfficialAccounts) return
    void reloadAll({ silent: true })
  }, [visible, hasSettled, loadOfficialAccounts, reloadAll])

  const overviewLoading = Boolean((loading && !overview) || (visible && !hasSettled && !loadError && !overview))

  const updateWorkspaceSettings = useCallback(async (patch) => {
    try {
      const res = await api.updateWorkspaceSettings(patch)
      await reloadAll({ silent: true })
      return res
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
      return null
    }
  }, [notify, reloadAll, t])

  return {
    overview,
    updateWorkspaceSettings,
    accounts,
    groups,
    publishRecords,
    riskOverview,
    profiles,
    proxies,
    blocklists,
    extensions,
    devices,
    deviceGroups,
    deviceToolchain,
    deviceLeases,
    progressTasks,
    progressTransport,
    clearCompletedProgressTasks,
    loading,
    overviewLoading,
    loadError,
    overviewError: loadError,
    overviewErrorKind: loadErrorKind,
    pollError,
    autoStartError,
    bootstrapping,
    startingSidecar,
    toast,
    notify,
    reloadAll,
    triggerAutoSetup,
    startSidecar,
    cancelSetup,
  }
}
