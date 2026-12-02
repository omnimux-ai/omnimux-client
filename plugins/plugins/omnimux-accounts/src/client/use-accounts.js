import { useCallback, useEffect, useRef, useState } from 'react'
import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { extractSocialSeatError, pickAccountSeat, pickSeatsSummary } from 'dsh-ui-kit/social-seat'
import {
  DEFAULT_PROVIDER,
  disconnectAccount,
  getSeats,
  listAccounts,
  listAllAccounts,
  normalizeRow,
  patchAccount,
  renewAccountSeat,
} from './api.js'
import { accountKey } from './view.js'

/** Connect-flow poll interval (ms). */
const WATCH_POLL_MS = 5000

/**
 * Resolve default upstream provider for single-platform connect/reauth polling.
 * @param {unknown} platform
 * @param {unknown} [explicitProvider]
 */
function providerForConnect(platform, explicitProvider) {
  const raw = typeof explicitProvider === 'string' ? explicitProvider.trim() : ''
  if (raw) return raw
  const normalized = normalizePlatformId(platform)
  if (normalized === 'tiktok' || normalized === '') return DEFAULT_PROVIDER
  return 'zernio'
}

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
  const key = normalizePlatformId(platform) || String(platform || '').toLowerCase()
  const targetKey = String(targetAccountId || '')
  /** @type {Record<string, unknown> | null} */
  let fresh = null
  /** @type {Record<string, unknown> | null} */
  let reauthed = null
  let count = 0
  for (const row of Array.isArray(rows) ? rows : []) {
    const rowPlatform = normalizePlatformId(row.platform) || String(row.platform || '').toLowerCase()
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
 * Session-lived cache preserving list/seats state across tab keeps-alive or HMR.
 * @type {{
 *   phase: 'loading' | 'ready' | 'need-login',
 *   accounts: Array<Record<string, unknown>>,
 *   seats: import('dsh-ui-kit/social-seat').SeatsSummaryView | null,
 *   providerErrors: Array<{ provider: string, status: number, error: string }>,
 * }}
 */
const sessionCache = { phase: 'loading', accounts: [], seats: null, providerErrors: [] }

/**
 * Data hook for the Unified Accounts Hub. Owns multi-provider account loading,
 * non-fatal seats billing loading, 401 → need-login transitions, optimistic patches
 * with rollback, sync-locked disconnects and UI-Only seat renewals.
 */
export function useAccounts() {
  const [phase, setPhase] = useState(sessionCache.phase)
  const [accounts, setAccounts] = useState(sessionCache.accounts)
  const [seats, setSeats] = useState(sessionCache.seats)
  const [providerErrors, setProviderErrors] = useState(sessionCache.providerErrors)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [renewingId, setRenewingId] = useState('')
  const accountsRef = useRef(sessionCache.accounts)
  /** @type {import('react').MutableRefObject<{ stop: () => void } | null>} */
  const watchRef = useRef(null)
  const mountedRef = useRef(true)
  const verifyEpochRef = useRef(0)
  const disconnectBusyRef = useRef(false)
  const renewBusyRef = useRef(false)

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
   * @param {{ ok: boolean, status: number, body: unknown }} listResult
   * @param {{ ok: boolean, status: number, body: unknown } | null} [seatsResult]
   */
  const applyRefreshResults = useCallback((listResult, seatsResult = null) => {
    const parsedSeats = seatsResult?.ok ? pickSeatsSummary(seatsResult.body) : null
    sessionCache.seats = parsedSeats
    setSeats(parsedSeats)

    if (listResult.status === 401) {
      sessionCache.phase = 'need-login'
      sessionCache.providerErrors = []
      setProviderErrors([])
      setPhase('need-login')
      commitAccounts([])
      return true
    }
    const body = listResult.body && typeof listResult.body === 'object' ? /** @type {Record<string, unknown>} */ (listResult.body) : {}
    const nextProviderErrors = Array.isArray(body.provider_errors) ? body.provider_errors : []
    sessionCache.providerErrors = nextProviderErrors
    setProviderErrors(nextProviderErrors)

    if (!listResult.ok) {
      setError(String(body.error || `HTTP ${String(listResult.status)}`))
      sessionCache.phase = 'ready'
      setPhase('ready')
      return true
    }
    setError('')
    commitAccounts(Array.isArray(body.accounts) ? body.accounts : [])
    sessionCache.phase = 'ready'
    setPhase('ready')
    return true
  }, [commitAccounts])

  const refresh = useCallback(() => {
    verifyEpochRef.current += 1
    return Promise.all([
      listAllAccounts(),
      getSeats().catch(() => null),
    ]).then(([listRes, seatsRes]) => {
      if (!mountedRef.current) return false
      return applyRefreshResults(listRes, seatsRes)
    }).catch((caught) => {
      if (!mountedRef.current) return false
      setError(caught instanceof Error ? caught.message : String(caught))
      sessionCache.phase = 'ready'
      setPhase('ready')
      return true
    })
  }, [applyRefreshResults])

  useEffect(() => {
    void refresh()
  }, [refresh])

  /** Stops the current connect-flow poll, if any. Idempotent. */
  const stopWatch = useCallback(() => {
    verifyEpochRef.current += 1
    const watch = watchRef.current
    watchRef.current = null
    if (watch) watch.stop()
  }, [])

  /**
   * Single-provider connect-flow poller every WATCH_POLL_MS.
   * @param {string} platform
   * @param {(row: Record<string, unknown> | null) => void} onChange
   * @param {string} [targetAccountId]
   * @param {string} [provider]
   * @returns {() => void} stop
   */
  const watchConnect = useCallback((platform, onChange, targetAccountId = '', provider = '') => {
    stopWatch()
    const key = normalizePlatformId(platform) || String(platform || '').toLowerCase()
    const resolvedProvider = providerForConnect(platform, provider)
    const providerRows = accountsRef.current.filter(
      (row) => String(row.provider || DEFAULT_PROVIDER) === resolvedProvider,
    )
    const baselineById = snapshotConnectBaseline(providerRows)
    const baselineCount = providerRows
      .filter((row) => (normalizePlatformId(row.platform) || String(row.platform || '').toLowerCase()) === key)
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
        const result = await listAccounts({ provider: resolvedProvider })
        if (stopped || !mountedRef.current) return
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
      if (!stopped && mountedRef.current) timer = setTimeout(() => { void poll() }, WATCH_POLL_MS)
    }

    timer = setTimeout(() => { void poll() }, WATCH_POLL_MS)
    return stop
  }, [stopWatch])

  const verifyConnect = useCallback(async (platform, baselineById, baselineCount, targetAccountId = '', provider = '') => {
    const watchAtStart = watchRef.current
    const startEpoch = ++verifyEpochRef.current
    const resolvedProvider = providerForConnect(platform, provider)
    const result = await listAccounts({ provider: resolvedProvider })
    const stale = !mountedRef.current || startEpoch !== verifyEpochRef.current || watchRef.current !== watchAtStart
    if (stale) {
      return { ok: false, detected: false, stale: true, row: null, status: undefined }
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
    const providerRows = Array.isArray(body.accounts) ? body.accounts : []
    const match = findConnectedChange(platform, providerRows, baselineById, baselineCount, targetAccountId)
    if (match.detected) {
      stopWatch()
      // Preserve rows from sibling providers when folding a single-provider verification snapshot.
      const siblingRows = accountsRef.current.filter((row) => String(row.provider || DEFAULT_PROVIDER) !== resolvedProvider)
      commitAccounts([...siblingRows, ...providerRows])
      setError('')
    }
    return { ok: true, detected: match.detected, row: match.row, status: 200 }
  }, [commitAccounts, stopWatch])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      verifyEpochRef.current += 1
      stopWatch()
    }
  }, [stopWatch])

  /**
   * Optimistic metadata patch scoped to `(id, provider)`; rolls back and
   * normalizes returned server row while preserving rewritten local avatar URLs.
   * @param {string} id
   * @param {{ group?: string | null, agent_usable?: boolean }} body
   * @param {{ provider?: string }} [opts]
   */
  const patch = useCallback((id, body, opts = {}) => {
    verifyEpochRef.current += 1
    const key = String(id)
    const explicitProvider = typeof opts?.provider === 'string' ? opts.provider.trim() : ''
    const previous = accountsRef.current
    const target = explicitProvider !== ''
      ? previous.find((row) => String(row.id) === key && String(row.provider || DEFAULT_PROVIDER) === explicitProvider)
      : previous.find((row) => String(row.id) === key)
    if (!target) return Promise.resolve(false)
    const targetProvider = explicitProvider || (typeof target.provider === 'string' && target.provider ? target.provider : DEFAULT_PROVIDER)
    const targetKey = accountKey({ id: key, provider: targetProvider })
    const optimistic = { ...target }
    if ('group' in body) {
      if (body.group === null || body.group === '') delete optimistic.group
      else optimistic.group = body.group
    }
    if (typeof body.agent_usable === 'boolean') optimistic.agent_usable = body.agent_usable
    commitAccounts(previous.map((row) => (accountKey(row) === targetKey ? optimistic : row)))
    return patchAccount(key, body, { provider: targetProvider }).then((result) => {
      if (!mountedRef.current) return false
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
        const normalized = normalizeRow(bodyRow, targetProvider)
        const preserveAvatar = typeof target.avatar_url === 'string'
          && target.avatar_url.startsWith('/omnimux/')
          && (typeof normalized.avatar_url !== 'string' || !normalized.avatar_url.startsWith('/omnimux/'))
        const merged = preserveAvatar ? { ...normalized, avatar_url: target.avatar_url } : normalized
        commitAccounts(accountsRef.current.map((row) => (accountKey(row) === targetKey ? merged : row)))
      }
      return true
    }).catch((caught) => {
      if (!mountedRef.current) return false
      commitAccounts(previous)
      setError(caught instanceof Error ? caught.message : String(caught))
      return false
    })
  }, [commitAccounts])

  /**
   * Sync-locked single account disconnect scoped to `(id, provider)`.
   * Refreshes list after explicit DELETE success and retains failed row for retry.
   * @param {string} id
   * @param {{ provider?: string }} [opts]
   */
  const disconnect = useCallback((id, opts = {}) => {
    if (disconnectBusyRef.current) return Promise.resolve(false)
    disconnectBusyRef.current = true
    verifyEpochRef.current += 1
    const key = String(id)
    const explicitProvider = typeof opts?.provider === 'string' ? opts.provider.trim() : ''
    const target = explicitProvider !== ''
      ? accountsRef.current.find((row) => String(row.id) === key && String(row.provider || DEFAULT_PROVIDER) === explicitProvider)
      : accountsRef.current.find((row) => String(row.id) === key)
    const targetProvider = explicitProvider || (target && typeof target.provider === 'string' && target.provider ? target.provider : DEFAULT_PROVIDER)
    const targetKey = accountKey({ id: key, provider: targetProvider })
    setBusy(targetKey)
    setError('')
    return disconnectAccount(key, { provider: targetProvider }).then(async (result) => {
      if (!mountedRef.current) return false
      if (result.status === 401) {
        sessionCache.phase = 'need-login'
        setPhase('need-login')
        return false
      }
      if (!result.ok) {
        setError(String((result.body && typeof result.body === 'object' && result.body.error) || `HTTP ${String(result.status)}`))
        return false
      }
      commitAccounts(accountsRef.current.filter((row) => accountKey(row) !== targetKey))
      // Keep canonical list and vacant seat counts synchronized after unlink.
      await refresh()
      return true
    }).catch((caught) => {
      if (!mountedRef.current) return false
      setError(caught instanceof Error ? caught.message : String(caught))
      return false
    }).finally(() => {
      disconnectBusyRef.current = false
      if (mountedRef.current) setBusy('')
    })
  }, [commitAccounts, refresh])

  /**
   * UI-Only manual seat renewal (+30d) protected by a synchronous lock.
   * Returns structured seatError details so AccountInspectorDrawer can display
   * inline retry / quota guidance without leaving stale busy state.
   * @param {Record<string, unknown>} account
   */
  const renewSeat = useCallback(async (account) => {
    if (!account || renewBusyRef.current) {
      return { ok: false, locked: true }
    }
    renewBusyRef.current = true
    verifyEpochRef.current += 1
    const key = String(account.id || '')
    const targetProvider = typeof account.provider === 'string' && account.provider ? account.provider : DEFAULT_PROVIDER
    setRenewingId(accountKey({ id: key, provider: targetProvider }))
    try {
      const result = await renewAccountSeat(key, { provider: targetProvider })
      if (!mountedRef.current) return { ok: false, stale: true }
      if (result.status === 401) {
        sessionCache.phase = 'need-login'
        setPhase('need-login')
        return { ok: false, status: 401 }
      }
      if (!result.ok) {
        const seatError = extractSocialSeatError(result.body)
        const errorMessage = seatError?.message
          || String((result.body && typeof result.body === 'object' && (result.body.error || result.body.message)) || `HTTP ${String(result.status)}`)
        return { ok: false, status: result.status, seatError, error: errorMessage }
      }
      const nextSeat = pickAccountSeat(result.body?.seat)
      if (nextSeat) {
        commitAccounts(accountsRef.current.map((row) => (
          String(row.id) === key && String(row.provider || DEFAULT_PROVIDER) === targetProvider
            ? { ...row, seat: nextSeat }
            : row
        )))
      }
      const seatsRes = await getSeats().catch(() => null)
      if (mountedRef.current && seatsRes?.ok) {
        const nextSummary = pickSeatsSummary(seatsRes.body)
        sessionCache.seats = nextSummary
        setSeats(nextSummary)
      }
      return { ok: true, status: 200, seat: nextSeat }
    } catch (caught) {
      if (!mountedRef.current) return { ok: false, stale: true }
      const msg = caught instanceof Error ? caught.message : String(caught)
      return { ok: false, status: 500, seatError: extractSocialSeatError(msg), error: msg }
    } finally {
      renewBusyRef.current = false
      if (mountedRef.current) setRenewingId('')
    }
  }, [commitAccounts])

  return {
    phase,
    accounts,
    seats,
    providerErrors,
    error,
    busy,
    renewingId,
    refresh,
    watchConnect,
    verifyConnect,
    patch,
    disconnect,
    renewSeat,
  }
}
