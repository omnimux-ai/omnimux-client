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
  const timerRef = useRef(null)
  const inFlightRef = useRef(false)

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
    if (silent && inFlightRef.current) return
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorLoadOverview')
      if (!silent) {
        setLoadError(msg)
      }
    } finally {
      inFlightRef.current = false
      if (!silent) setLoading(false)
    }
  }, [notify, t])

  useEffect(() => {
    if (visible) void reloadAll()
  }, [visible, reloadAll])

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
    toast,
    notify,
    reloadAll,
  }
}
