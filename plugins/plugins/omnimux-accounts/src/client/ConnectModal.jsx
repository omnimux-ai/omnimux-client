import { useEffect, useRef, useState } from 'react'
import { Button, ModalDialog } from 'dsh-ui-kit'
import { SOCIAL_SEAT_CODES, extractSocialSeatError } from 'dsh-ui-kit/social-seat'
import { DEFAULT_PROVIDER, connectAccount, listAccounts } from './api.js'
import { ArrowRightIcon, PlatformBrandIcon, ShieldCheckIcon } from './icons.jsx'
import { SUPPORTED_PLATFORMS, normalizePlatformId } from './platforms.js'
import { findConnectedChange, snapshotConnectBaseline } from './use-accounts.js'
import { localeText } from './view.js'

function resolveConnectProvider(platform, explicitProvider = '') {
  const raw = typeof explicitProvider === 'string' ? explicitProvider.trim() : ''
  if (raw) return raw
  const normalized = normalizePlatformId(platform)
  if (normalized === 'tiktok' || normalized === '') return DEFAULT_PROVIDER
  return 'zernio'
}

/**
 * Translate raw HTTP/network connect errors into user-actionable copy without
 * exposing raw status numbers or English stack fragments.
 * @param {(key: string) => string} t
 * @param {number | undefined} status
 * @param {string} rawMessage
 */
function mapConnectError(t, status, rawMessage = '', body = null) {
  const seatErr = extractSocialSeatError(body || rawMessage)
  if (seatErr?.code === SOCIAL_SEAT_CODES.QUOTA) return t('seat.err.quota')
  if (seatErr?.code === SOCIAL_SEAT_CODES.CAP) return t('seat.err.cap')
  if (seatErr?.code === SOCIAL_SEAT_CODES.SWAP_LIMIT) return t('seat.err.swapLimit')
  if (seatErr?.code === SOCIAL_SEAT_CODES.EXPIRED) return t('seat.err.expired')
  if (status === 401 || status === 403) return t('connect.errorNeedLogin')
  if (/(network|fetch|timeout|econn|offline)/i.test(rawMessage)) return t('connect.errorNetwork')
  return t('connect.errorGeneric')
}

/**
 * Connect dialog, two phases:
 *  1. platform picker — currently supported platforms as clickable cards;
 *  2. waiting — the site OAuth page has been opened (auth_url), with a
 *     reopen fallback (https only), an authorization check button that keeps
 *     the modal open with an inline alert until detected, and the
 *     watchConnect poll running until a new/renewed account appears.
 * Esc closes; the first supported platform gets focus on open; the poll
 * timer is stopped on every exit path (user close, done, detection,
 * unmount) — see use-accounts.watchConnect.
 * @param {{
 *   t: (key: string) => string,
 *   accounts?: Array<Record<string, unknown>>,
 *   initialPlatform?: string,
 *   targetAccountId?: string,
 *   watchConnect: (platform: string, onChange: (row: Record<string, unknown> | null) => void, targetAccountId?: string) => () => void,
 *   verifyConnect?: (platform: string, baselineById: ReturnType<typeof snapshotConnectBaseline>, baselineCount: number, targetAccountId?: string) => Promise<{ ok: boolean, detected: boolean, row: Record<string, unknown> | null, status?: number }>,
 *   onClose: () => void,
 *   onConnected: (row: Record<string, unknown> | null) => void,
 * }} props
 */
export function ConnectModal({
  t,
  accounts = [],
  initialPlatform = '',
  targetAccountId = '',
  targetProvider = '',
  watchConnect,
  verifyConnect,
  onClose,
  onConnected,
}) {
  const [phase, setPhase] = useState('select') // select | opening | waiting | error
  const [platform, setPlatform] = useState(initialPlatform)
  const [authUrl, setAuthUrl] = useState('')
  const [error, setError] = useState('')
  const [checkState, setCheckState] = useState('idle') // idle | checking | not-detected
  const [checkError, setCheckError] = useState('')
  const firstPlatformRef = useRef(null)
  const autoStartedRef = useRef(false)
  const flowTokenRef = useRef(0)
  const closedRef = useRef(false)
  const targetAccountIdRef = useRef('')
  const targetProviderRef = useRef(resolveConnectProvider(initialPlatform, targetProvider))
  const baselineRef = useRef({ byId: snapshotConnectBaseline(accounts), count: 0 })
  /** @type {import('react').MutableRefObject<(() => void) | null>} */
  const stopRef = useRef(null)

  useEffect(() => {
    closedRef.current = false
    if (initialPlatform !== '' && !autoStartedRef.current) {
      autoStartedRef.current = true
      void startConnect(initialPlatform, targetAccountId, targetProvider)
    } else {
      firstPlatformRef.current?.focus()
    }
    return () => {
      closedRef.current = true
      autoStartedRef.current = false
      flowTokenRef.current += 1
      const stop = stopRef.current
      stopRef.current = null
      if (stop) stop()
    }
  }, [initialPlatform, targetAccountId, targetProvider])

  /** Every user-driven exit: stop the poll, hand refresh back to the owner. */
  function handleClose() {
    closedRef.current = true
    flowTokenRef.current += 1
    const stop = stopRef.current
    stopRef.current = null
    if (stop) stop()
    onClose()
  }

  /**
   * @param {string} id
   * @param {string} [explicitTargetId]
   * @param {string} [explicitProvider]
   */
  async function startConnect(id, explicitTargetId = '', explicitProvider = '') {
    if (closedRef.current) return
    const token = ++flowTokenRef.current
    const prevStop = stopRef.current
    stopRef.current = null
    if (prevStop) prevStop()

    const key = String(id || '').toLowerCase()
    const resolvedTargetId = typeof explicitTargetId === 'string' && explicitTargetId !== ''
      ? explicitTargetId
      : (initialPlatform !== '' && key === String(initialPlatform).toLowerCase() ? targetAccountId : '')
    const resolvedProvider = resolveConnectProvider(
      id,
      explicitProvider || (key === String(initialPlatform).toLowerCase() ? targetProvider : ''),
    )
    targetAccountIdRef.current = resolvedTargetId
    targetProviderRef.current = resolvedProvider
    const providerAccounts = accounts.filter(
      (row) => String(row.provider || DEFAULT_PROVIDER) === resolvedProvider,
    )
    baselineRef.current = {
      byId: snapshotConnectBaseline(providerAccounts),
      count: providerAccounts.filter(
        (row) => (normalizePlatformId(row.platform) || String(row.platform || '').toLowerCase()) === (normalizePlatformId(id) || key),
      ).length,
    }
    setPlatform(id)
    setPhase('opening')
    setError('')
    setCheckState('idle')
    setCheckError('')
    setAuthUrl('')
    try {
      const result = await connectAccount(id, { provider: resolvedProvider })
      if (closedRef.current || token !== flowTokenRef.current) return
      if (result.status === 401) {
        handleClose()
        return
      }
      if (!result.ok) {
        const rawErr = result.body && typeof result.body === 'object' ? String(result.body.error || '') : ''
        setError(mapConnectError(t, result.status, rawErr, result.body))
        setPhase('error')
        return
      }
      const body = result.body && typeof result.body === 'object' ? /** @type {Record<string, unknown>} */ (result.body) : {}
      const url = typeof body.auth_url === 'string' && /^https:\/\//i.test(body.auth_url) ? body.auth_url : ''
      setAuthUrl(url)
      if (url) window.open(url, '_blank', 'noopener,noreferrer')
      setPhase('waiting')
      stopRef.current = watchConnect(id, (row) => {
        if (closedRef.current || token !== flowTokenRef.current) return
        stopRef.current = null
        onConnected(row)
      }, resolvedTargetId, resolvedProvider)
    } catch (caught) {
      if (closedRef.current || token !== flowTokenRef.current) return
      setError(mapConnectError(t, undefined, caught instanceof Error ? caught.message : String(caught)))
      setPhase('error')
    }
  }

  async function handleCheckDone() {
    if (checkState === 'checking' || closedRef.current) return
    const token = flowTokenRef.current
    setCheckState('checking')
    setCheckError('')
    try {
      const base = baselineRef.current
      const scopedTargetId = targetAccountIdRef.current
      const scopedProvider = targetProviderRef.current
      let res
      if (typeof verifyConnect === 'function') {
        res = await verifyConnect(platform, base.byId, base.count, scopedTargetId, scopedProvider)
      } else {
        const listRes = await listAccounts({ provider: scopedProvider })
        if (listRes.status === 401) {
          res = { ok: false, detected: false, row: null, status: 401 }
        } else if (!listRes.ok || listRes.status !== 200) {
          res = { ok: false, detected: false, row: null, status: listRes.status, body: listRes.body }
        } else {
          const body = listRes.body && typeof listRes.body === 'object' ? /** @type {Record<string, unknown>} */ (listRes.body) : {}
          const rows = Array.isArray(body.accounts) ? body.accounts : []
          const match = findConnectedChange(platform, rows, base.byId, base.count, scopedTargetId)
          res = { ok: true, detected: match.detected, row: match.row, status: 200 }
        }
      }
      if (closedRef.current || token !== flowTokenRef.current) return
      if (res?.stale) {
        setCheckState('idle')
        return
      }
      if (res.status === 401) {
        handleClose()
        return
      }
      if (!res.ok) {
        setCheckState('idle')
        setCheckError(mapConnectError(t, res.status, '', res.body))
        return
      }
      if (res.detected) {
        const stop = stopRef.current
        stopRef.current = null
        if (stop) stop()
        onConnected(res.row)
        return
      }
      setCheckState('not-detected')
    } catch (caught) {
      if (closedRef.current || token !== flowTokenRef.current) return
      setCheckState('idle')
      setCheckError(mapConnectError(t, undefined, caught instanceof Error ? caught.message : String(caught)))
    }
  }

  const footer = phase === 'waiting'
    ? (
      <>
        <Button variant="outline" disabled={checkState === 'checking'} onClick={handleClose}>{t('action.cancel')}</Button>
        <Button variant="primary" disabled={checkState === 'checking'} onClick={() => { void handleCheckDone() }}>
          {checkState === 'checking' ? t('connect.checking') : t('connect.done')}
        </Button>
      </>
    )
    : phase === 'error'
      ? (
        <>
          <Button variant="outline" onClick={handleClose}>{t('action.cancel')}</Button>
          {platform !== '' ? (
            <Button variant="primary" onClick={() => { void startConnect(platform, targetAccountIdRef.current, targetProviderRef.current) }}>
              {t('connect.retry')}
            </Button>
          ) : null}
        </>
      )
      : undefined

  const platformGridClass = SUPPORTED_PLATFORMS.length <= 1
    ? 'omnimux-accounts-platform-grid omnimux-accounts-platform-grid--single'
    : SUPPORTED_PLATFORMS.length === 2
      ? 'omnimux-accounts-platform-grid omnimux-accounts-platform-grid--double'
      : 'omnimux-accounts-platform-grid'

  return (
    <ModalDialog
      open
      onClose={handleClose}
      title={t('connect.title')}
      closeLabel={t('close')}
      size="lg"
      footer={footer}
    >
      {phase === 'select' || phase === 'opening' ? (
        <div className="omnimux-accounts-modal-body">
          <p className="omnimux-accounts-modal-subtitle">
            {localeText(t, 'connect.subtitle', t('connect.choosePlatform'))}
          </p>
          <div className={platformGridClass}>
            {SUPPORTED_PLATFORMS.map((id, index) => (
              <button // exempt-ui01: 账号连接平台选择卡片
                type="button"
                key={id}
                ref={index === 0 ? firstPlatformRef : undefined}
                className="omnimux-accounts-platform-btn"
                disabled={phase === 'opening'}
                onClick={() => { void startConnect(id) }}
              >
                <div className={`omnimux-accounts-brand-icon omnimux-accounts-brand-icon--${id}`}>
                  <PlatformBrandIcon platform={id} size={22} />
                </div>
                <div className="omnimux-accounts-platform-info">
                  <div className="omnimux-accounts-platform-name-row">
                    <span className="omnimux-accounts-platform-name">
                      {localeText(t, `platform.${id}`, id)}
                    </span>
                  </div>
                  <span className="omnimux-accounts-platform-desc">
                    {localeText(t, `platform.desc.${id}`, '')}
                  </span>
                </div>
                <div className="omnimux-accounts-platform-action" aria-hidden="true">
                  <ArrowRightIcon size={14} />
                </div>
              </button>
            ))}
          </div>
          <div className="omnimux-accounts-modal-security">
            <ShieldCheckIcon size={14} className="omnimux-accounts-security-icon" />
            <span>{t('connect.securityTip')}</span>
          </div>
        </div>
      ) : null}

      {phase === 'waiting' ? (
        <div className="omnimux-accounts-modal-body">
          <p className="omnimux-accounts-modal-text">{t('connect.opened')}</p>
          {authUrl !== '' ? (
            <Button
              variant="ghost"
              className="omnimux-accounts-modal-link"
              onClick={() => { window.open(authUrl, '_blank', 'noopener,noreferrer') }}
            >
              {t('connect.reopen')}
            </Button>
          ) : null}
          <p className="omnimux-accounts-muted">{t('connect.waiting')}</p>
          {checkError !== '' ? (
            <p className="omnimux-accounts-error" role="alert">{checkError}</p>
          ) : checkState === 'not-detected' ? (
            <p className="omnimux-accounts-error" role="alert">{t('connect.notYetDetected')}</p>
          ) : null}
        </div>
      ) : null}

      {phase === 'error' ? (
        <p className="omnimux-accounts-error" role="alert">
          {error !== '' ? error : t('connect.errorGeneric')}
        </p>
      ) : null}
    </ModalDialog>
  )
}
