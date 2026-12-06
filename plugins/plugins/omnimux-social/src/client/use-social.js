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
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(null)
  const [toast, setToast] = useState(null)
  const [bootstrapping, setBootstrapping] = useState(false)
  const timerRef = useRef(null)
  const inFlightRef = useRef(false)
  const autoEnsureTriedRef = useRef(false)

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current)
  }, [])

  // Toast strictly reserved for errors, actionable remediation, or invisible clipboard receipt.
  const notify = useCallback((message, isError = false) => {
    if (!message) return
    if (timerRef.current) clearTimeout(timerRef.current)
    setToast({ message, isError })
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setToast((cur) => (cur?.message === message ? null : cur))
    }, 4000)
  }, [])

  const reloadAll = useCallback(async ({ silent = false } = {}) => {
    if (silent && inFlightRef.current) return null
    inFlightRef.current = true
    if (!silent) {
      setLoading(true)
      setLoadError(null)
    }
    try {
      const [ovRes, accRes, pubRes, riskRes] = await Promise.all([
        api.getOverview(),
        api.listAccounts(),
        api.listPublishRecords().catch((err) => { notify(err?.message || t('errorOperation'), true); return { records: [] } }),
        api.getRiskOverview().catch((err) => { notify(err?.message || t('errorOperation'), true); return null }),
      ])
      setOverview(ovRes)
      setAccounts(Array.isArray(accRes?.accounts) ? accRes.accounts : [])
      setGroups(Array.isArray(accRes?.groups) ? accRes.groups : [])
      setPublishRecords(Array.isArray(pubRes?.records) ? pubRes.records : [])
      setRiskOverview(riskRes)

      if (ovRes?.sidecar?.running) {
        const [profRes, proxyRes, blRes, extRes] = await Promise.all([
          api.listProfiles().catch((err) => { notify(err?.message || t('errorOperation'), true); return { profiles: [] } }),
          api.listProxies().catch((err) => { notify(err?.message || t('errorOperation'), true); return { proxies: [] } }),
          api.listBlocklists().catch((err) => { notify(err?.message || t('errorOperation'), true); return { blocklists: [] } }),
          api.listExtensions().catch((err) => { notify(err?.message || t('errorOperation'), true); return { extensions: [] } }),
        ])
        setProfiles(Array.isArray(profRes?.profiles) ? profRes.profiles : [])
        setProxies(Array.isArray(proxyRes?.proxies) ? proxyRes.proxies : [])
        setBlocklists(Array.isArray(blRes?.blocklists) ? blRes.blocklists : [])
        setExtensions(Array.isArray(extRes?.extensions) ? extRes.extensions : [])
      } else {
        setProfiles([])
        setProxies([])
        setBlocklists([])
        setExtensions([])
      }
      setLoadError(null)
      return ovRes
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorLoadOverview')
      if (!silent) {
        setLoadError(msg)
      }
      return null
    } finally {
      inFlightRef.current = false
      if (!silent) setLoading(false)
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
        setOverview((prev) => (prev
          ? { ...prev, sidecar: { ...(prev.sidecar || {}), state: 'starting' } }
          : prev))
        void api.runtime({ action: 'ensure_ready', autoInstall: false })
          .then(() => {
            if (active) void reloadAll({ silent: true })
          })
          .catch((err) => {
            if (!active) return
            notify(err instanceof Error ? err.message : t('errorOperation'), true)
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
      void reloadAll({ silent: true })
    }, pollIntervalMs)
    return () => clearInterval(timer)
  }, [visible, pollIntervalMs, reloadAll])

  const triggerAutoSetup = useCallback(async () => {
    setBootstrapping(true)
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

  const cancelSetup = useCallback(async () => {
    try {
      await api.runtime({ action: 'cancel_install', target: 'all' })
      await reloadAll({ silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    }
  }, [notify, reloadAll, t])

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
    loading,
    loadError,
    bootstrapping,
    toast,
    notify,
    reloadAll,
    triggerAutoSetup,
    cancelSetup,
  }
}
