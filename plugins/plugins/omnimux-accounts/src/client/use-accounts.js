import { useCallback, useEffect, useRef, useState } from 'react'
import { disconnectAccount, listAccounts, patchAccount } from './api.js'

/** Connect-flow poll interval (ms). */
const WATCH_POLL_MS = 5000

/**
 * Snapshot account rows keyed by id so connect/reauth polling can detect new
 * rows, increased platform counts, or refreshed existing authorizations.
 * @param {Array<Record<string, unknown>>} rows
 */
export function snapshotConnectBaseline(rows) {
  /** @type {Map<string, { status: string, updated_at: string, expires_at: string, connected_at: string }>} */
  const byId = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = String(row.id)
    byId.set(id, {
      status: String(row.status || ''),
      updated_at: String(row.updated_at || ''),
      expires_at: String(row.expires_at || ''),
      connected_at: String(row.connected_at || ''),
    })
  }
  return byId
}

/**
 * Compare fetched accounts against a pre-connect baseline.
 * @param {string} platform
 * @param {Array<Record<string, unknown>>} rows
 * @param {Map<string, { status: string, updated_at: string, expires_at: string, connected_at: string }>} baselineById
 * @param {number} baselineCount
 * @param {string} [targetAccountId]
 * @returns {{ detected: boolean, row: Record<string, unknown> | null }}
 */
export function findConnectedChange(platform, rows, baselineById, baselineCount, targetAccountId = '') {
  const key = String(platform || '').toLowerCase()
  const targetKey = String(targetAccountId || '')
  /** @type {Record<string, unknown> | null} */
  let fresh = null
  /** @type {Record<string, unknown> | null} */
  let reauthed = null
  let count = 0
  for (const row of Array.isArray(rows) ? rows : []) {
    const rowPlatform = String(row.platform || '').toLowerCase()
    if (key === '' ? false : rowPlatform === key) count += 1
    const id = String(row.id)
    if (targetKey !== '' && id !== targetKey) continue
    const prev = baselineById.get(id)
    if (!prev) {
      if (fresh === null && (key === '' || rowPlatform === key) && (targetKey === '' || String(row.status || '') === 'active')) {
        fresh = row
      }
      continue
    }
    if (key === '' || rowPlatform === key) {
      const isActive = String(row.status || '') === 'active'
      const recovered = (prev.status === 'expired' || prev.status === 'expiring' || prev.status === 'error') && isActive
      const renewed = isActive && (
        (typeof row.expires_at === 'string' && row.expires_at !== '' && row.expires_at !== prev.expires_at)
        || (typeof row.connected_at === 'string' && row.connected_at !== '' && row.connected_at !== prev.connected_at)
      )
      if ((recovered || renewed) && reauthed === null) reauthed = row
    }
  }
  if (targetKey !== '') {
    if (reauthed !== null) return { detected: true, row: reauthed }
    if (fresh !== null) return { detected: true, row: fresh }
    return { detected: false, row: null }
  }
  if (fresh !== null) return { detected: true, row: fresh }
  if (reauthed !== null) return { detected: true, row: reauthed }
  if (key !== '' && count > baselineCount) return { detected: true, row: null }
  return { detected: false, row: null }
}

/**
 * Session-lived list cache. Closing the first-level page used to unmount the
 * overlay (`return null`) and throw this hook away, so every sidebar click
 * restarted at `loading` and re-fetched. The page now stays mounted after the
 * first open; this module cache is the second net if the overlay itself is
 * remounted (slot rebuild / HMR).
 * @type {{ phase: 'loading' | 'ready' | 'need-login', accounts: Array<Record<string, unknown>> }}
 */
const sessionCache = { phase: 'loading', accounts: [] }

/**
 * Data hook for the Accounts app. Owns loading, the 401 → need-login phase
 * transition, optimistic metadata patches with rollback, disconnects, and
 * the connect-flow poller.
 * @returns {{
 *   phase: 'loading' | 'ready' | 'need-login',
 *   accounts: Array<Record<string, unknown>>,
 *   error: string,
 *   busy: string,
 *   refresh: () => Promise<boolean>,
 *   watchConnect: (platform: string, onChange: (row: Record<string, unknown> | null) => void) => () => void,
 *   verifyConnect: (platform: string, baselineById: ReturnType<typeof snapshotConnectBaseline>, baselineCount: number) => Promise<{ ok: boolean, detected: boolean, row: Record<string, unknown> | null, status?: number }>,
 *   patch: (id: string, body: { group?: string | null, agent_usable?: boolean }) => Promise<boolean>,
 *   disconnect: (id: string) => Promise<boolean>,
 * }}
 */
export function useAccounts() {
  const [phase, setPhase] = useState(sessionCache.phase)
  const [accounts, setAccounts] = useState(sessionCache.accounts)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const accountsRef = useRef(sessionCache.accounts)
  /** @type {import('react').MutableRefObject<{ stop: () => void } | null>} */
  const watchRef = useRef(null)
  const mountedRef = useRef(true)
  const verifyEpochRef = useRef(0)

  /**
   * Single funnel for account-list mutations so the ref mirror (used for
   * optimistic rollback and connect baselines) can never drift from state.
   * @param {Array<Record<string, unknown>>} next
   */
  const commitAccounts = useCallback((next) => {
    const rows = Array.isArray(next) ? next : []
    accountsRef.current = rows
    sessionCache.accounts = rows
    setAccounts(rows)
  }, [])

  /**
   * @param {{ ok: boolean, status: number, body: unknown }} result
   */
  const applyListResult = useCallback((result) => {
    if (result.status === 401) {
      sessionCache.phase = 'need-login'
      setPhase('need-login')
      commitAccounts([])
      return true
    }
    if (!result.ok) {
      setError(String((result.body && typeof result.body === 'object' && result.body.error) || `HTTP ${String(result.status)}`))
      sessionCache.phase = 'ready'
      setPhase('ready')
      return true
    }
    const body = result.body && typeof result.body === 'object' ? /** @type {Record<string, unknown>} */ (result.body) : {}
    setError('')
    commitAccounts(Array.isArray(body.accounts) ? body.accounts : [])
    sessionCache.phase = 'ready'
    setPhase('ready')
    return true
  }, [commitAccounts])

  const refresh = useCallback(() => {
    verifyEpochRef.current += 1
    return listAccounts().then((res) => {
      if (!mountedRef.current) return false
      return applyListResult(res)
    }).catch((caught) => {
      if (!mountedRef.current) return false
      setError(caught instanceof Error ? caught.message : String(caught))
      sessionCache.phase = 'ready'
      setPhase('ready')
      return true
    })
  }, [applyListResult])

  useEffect(() => {
    void refresh()
  }, [refresh])

  /**
   * Stops the current connect-flow poll, if any. Idempotent.
   */
  const stopWatch = useCallback(() => {
    verifyEpochRef.current += 1
    const watch = watchRef.current
    watchRef.current = null
    if (watch) watch.stop()
  }, [])

  /**
   * Connect-flow poller: every WATCH_POLL_MS the account list is re-fetched
   * and compared against the snapshot taken when the watch starts. A new id
   * (any platform) or a higher row count for the target platform means the
   * authorization landed: the poll stops and `onChange` receives the new row
   * (null when only a platform count increase was observed). Re-entering
   * stops the previous watch; the hook's unmount stops it too, so a stray
   * timer can never outlive the modal.
   * @param {string} platform
   * @param {(row: Record<string, unknown> | null) => void} onChange
   * @param {string} [targetAccountId]
   * @returns {() => void} stop
   */
  const watchConnect = useCallback((platform, onChange, targetAccountId = '') => {
    stopWatch()
    const key = String(platform || '').toLowerCase()
    const baselineById = snapshotConnectBaseline(accountsRef.current)
    const baselineCount = accountsRef.current
      .filter((row) => String(row.platform || '').toLowerCase() === key)
      .length
    let stopped = false
    /** @type {number | ReturnType<typeof setTimeout>} */
    let timer = 0

    const stop = () => {
      if (stopped) return
      stopped = true
      if (timer) {
        clearTimeout(timer)
        timer = 0
      }
      if (watchRef.current && watchRef.current.stop === stop) watchRef.current = null
    }
    watchRef.current = { stop }

    const poll = async () => {
      if (stopped) return
      try {
        const result = await listAccounts()
        if (stopped) return
        if (result.ok && result.status === 200) {
          const body = result.body && typeof result.body === 'object' ? /** @type {Record<string, unknown>} */ (result.body) : {}
          const rows = Array.isArray(body.accounts) ? body.accounts : []
          const match = findConnectedChange(platform, rows, baselineById, baselineCount, targetAccountId)
          if (match.detected) {
            stop()
            onChange(match.row)
            return
          }
        }
      } catch {
        // transient fetch failure — keep polling until stopped
      }
      if (!stopped) timer = setTimeout(() => { void poll() }, WATCH_POLL_MS)
    }

    timer = setTimeout(() => { void poll() }, WATCH_POLL_MS)
    return stop
  }, [stopWatch])

  const verifyConnect = useCallback(async (platform, baselineById, baselineCount, targetAccountId = '') => {
    const watchAtStart = watchRef.current
    const startEpoch = ++verifyEpochRef.current
    const result = await listAccounts()
    const stale = !mountedRef.current || startEpoch !== verifyEpochRef.current || watchRef.current !== watchAtStart
    if (stale) {
      return { ok: false, detected: false, stale: true, row: null, status: result.status }
    }
    if (result.status === 401) {
      stopWatch()
      sessionCache.phase = 'need-login'
      setPhase('need-login')
      commitAccounts([])
      return { ok: false, detected: false, row: null, status: 401 }
    }
    if (!result.ok || result.status !== 200) {
      return { ok: false, detected: false, row: null, status: result.status }
    }
    const body = result.body && typeof result.body === 'object' ? /** @type {Record<string, unknown>} */ (result.body) : {}
    const rows = Array.isArray(body.accounts) ? body.accounts : []
    const match = findConnectedChange(platform, rows, baselineById, baselineCount, targetAccountId)
    if (match.detected) {
      stopWatch()
      commitAccounts(rows)
      setError('')
    }
    return { ok: true, detected: match.detected, row: match.row, status: 200 }
  }, [commitAccounts, stopWatch])

  // Unmount: stop any running poll so no timer leaks past the component.
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      verifyEpochRef.current += 1
      stopWatch()
    }
  }, [stopWatch])

  /**
   * Optimistic metadata patch; rolls the row back and surfaces an error if
   * the Host rejects it.
   * @param {string} id
   * @param {{ group?: string | null, agent_usable?: boolean }} body
   */
  const patch = useCallback((id, body) => {
    verifyEpochRef.current += 1
    const key = String(id)
    const previous = accountsRef.current
    const target = previous.find((row) => String(row.id) === key)
    if (!target) return Promise.resolve(false)
    const optimistic = { ...target }
    if ('group' in body) {
      if (body.group === null || body.group === '') delete optimistic.group
      else optimistic.group = body.group
    }
    if (typeof body.agent_usable === 'boolean') optimistic.agent_usable = body.agent_usable
    commitAccounts(previous.map((row) => (String(row.id) === key ? optimistic : row)))
    return patchAccount(key, body).then((result) => {
      if (result.status === 401) {
        sessionCache.phase = 'need-login'
        setPhase('need-login')
        return false
      }
      if (!result.ok) {
        commitAccounts(previous)
        setError(String((result.body && typeof result.body === 'object' && result.body.error) || `HTTP ${String(result.status)}`))
        return false
      }
      const raw = result.body && typeof result.body === 'object' ? /** @type {Record<string, unknown>} */ (result.body) : {}
      const bodyRow = raw.account && typeof raw.account === 'object' ? /** @type {Record<string, unknown>} */ (raw.account) : null
      if (bodyRow) {
        commitAccounts(accountsRef.current.map((row) => (String(row.id) === key ? bodyRow : row)))
      }
      return true
    }).catch((caught) => {
      commitAccounts(previous)
      setError(caught instanceof Error ? caught.message : String(caught))
      return false
    })
  }, [commitAccounts])

  /**
   * @param {string} id
   */
  const disconnect = useCallback((id) => {
    verifyEpochRef.current += 1
    const key = String(id)
    setBusy(key)
    setError('')
    return disconnectAccount(key).then((result) => {
      if (result.status === 401) {
        sessionCache.phase = 'need-login'
        setPhase('need-login')
        return false
      }
      if (!result.ok) {
        setError(String((result.body && typeof result.body === 'object' && result.body.error) || `HTTP ${String(result.status)}`))
        return false
      }
      commitAccounts(accountsRef.current.filter((row) => String(row.id) !== key))
      return true
    }).catch((caught) => {
      setError(caught instanceof Error ? caught.message : String(caught))
      return false
    }).finally(() => {
      setBusy('')
    })
  }, [commitAccounts])

  return { phase, accounts, error, busy, refresh, watchConnect, verifyConnect, patch, disconnect }
}
