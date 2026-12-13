import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api.js'

export function useSocialData({ visible, t }) {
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
  const [deviceToolchain, setDeviceToolchain] = useState(null)
  const [deviceLeases, setDeviceLeases] = useState({})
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
  const inFlightRef = useRef(false)
  const pendingReloadRef = useRef(false)
  const pendingReloadSilentRef = useRef(true)
  const pendingResolversRef = useRef([])
  const outageToastShownRef = useRef(false)
  const autoEnsureTriedRef = useRef(false)
  const unmountedRef = useRef(false)

  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
      if (timerRef.current) clearTimeout(timerRef.current)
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
      const [ovRes, accRes, pubRes, riskRes, devRes] = await Promise.all([
        api.getOverview(),
        api.listAccounts().catch(catchSub({ accounts: [], groups: [] })),
        api.listPublishRecords().catch(catchSub({ records: [] })),
        api.getRiskOverview().catch(catchSub({ riskOverview: null })),
        api.listDevices().catch(catchSub({ devices: [], toolchain: null, leases: {} })),
      ])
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

  const pollIntervalMs = isRuntimeActive ? 800 : isPublishActive ? 1500 : 0

  useEffect(() => {
    if (!visible || !pollIntervalMs) return undefined
    const timer = setInterval(() => {
      void reloadAll({ silent: true, fromPoll: true })
    }, pollIntervalMs)
    return () => clearInterval(timer)
  }, [visible, pollIntervalMs, reloadAll])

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

  const overviewLoading = Boolean((loading && !overview) || (visible && !hasSettled && !loadError && !overview))

  return {
    overview,
    accounts,
    groups,
    publishRecords,
    riskOverview,
    profiles,
    proxies,
    blocklists,
    extensions,
    devices,
    deviceToolchain,
    deviceLeases,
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
