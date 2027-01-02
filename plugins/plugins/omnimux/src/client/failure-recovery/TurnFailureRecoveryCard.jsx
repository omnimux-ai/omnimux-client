import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from 'dsh-ui-kit'
import { walletUrl } from '../quota-failure.js'
import { classifyTurnFailure, isLatestTurnNode, selectAlternateModels, unwrapTurnErrorNode } from './classify.js'
import { createCooldownController, resolveRateLimitCooldown, runQuotaRecheck } from './auto-recovery.js'
import { InlineByokKeyForm } from './InlineByokKeyForm.jsx'
import { MoreModelsPopover } from './MoreModelsPopover.jsx'

const EMPTY_CATALOG_SNAPSHOT = Object.freeze({ groups: [] })
const noopSubscribe = () => () => {}

function formatChannelLabel(channelType, t) {
  if (channelType === 'official') return t('failureRecovery.channelOfficial')
  if (channelType === 'byok') return t('failureRecovery.channelByok')
  if (channelType === 'local-cli') return t('failureRecovery.channelLocalCli')
  return t('failureRecovery.channelUnknown')
}

function shortChannelTag(channelType, t) {
  if (channelType === 'byok') return t('failureRecovery.channelByok')
  if (channelType === 'local-cli') return t('failureRecovery.channelLocalCli')
  if (channelType === 'official') return t('failureRecovery.channelOfficialShort')
  return ''
}

function formatDuration(durationMs) {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs)) return ''
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`
  return `${(durationMs / 1000).toFixed(1)}s`
}

function copyForCategory(info, node, t, hasAlternates = false) {
  const { category, channelType, model } = info
  switch (category) {
    case 'quota':
      return {
        title: t('failureRecovery.quotaTitle'),
        desc: t('failureRecovery.quotaDesc'),
        primaryLabel: t('failureRecovery.quotaAction'),
        altHeading: t('failureRecovery.altHeadingChannel'),
      }
    case 'signed_out':
      return {
        title: t('failureRecovery.signedOutTitle'),
        desc: t('failureRecovery.signedOutDesc'),
        primaryLabel: t('failureRecovery.signedOutAction'),
        altHeading: t('failureRecovery.altHeadingOtherChannel'),
      }
    case 'byok_auth':
      return {
        title: t('failureRecovery.byokAuthTitle'),
        desc: t('failureRecovery.byokAuthDesc'),
        primaryLabel: t('failureRecovery.byokAuthAction'),
        altHeading: t('failureRecovery.altHeadingSwitchOfficial'),
      }
    case 'context_overflow':
      return {
        title: t('failureRecovery.contextTitle'),
        desc: t('failureRecovery.contextDesc'),
        primaryLabel: t('failureRecovery.contextAction'),
        altHeading: t('failureRecovery.altHeadingLargerContext'),
      }
    case 'model_not_found':
      return {
        title: t('failureRecovery.modelNotFoundTitle'),
        desc: channelType === 'byok'
          ? (model
              ? t('failureRecovery.modelNotFoundDescByokNamed', { model })
              : t('failureRecovery.modelNotFoundDescByok'))
          : channelType === 'official'
            ? t('failureRecovery.modelNotFoundDescOfficial')
            : t('failureRecovery.modelNotFoundDescGeneric'),
        primaryLabel: hasAlternates ? t('failureRecovery.switchModelAction') : t('failureRecovery.retryCurrent'),
        altHeading: t('failureRecovery.altHeadingOtherModel'),
      }
    case 'channel_unavailable':
      return {
        title: t('failureRecovery.channelUnavailableTitle'),
        desc: channelType === 'byok'
          ? t('failureRecovery.channelUnavailableDescByok')
          : channelType === 'official'
            ? t('failureRecovery.channelUnavailableDescOfficial')
            : t('failureRecovery.channelUnavailableDescGeneric'),
        primaryLabel: t('failureRecovery.retryCurrent'),
        altHeading: t('failureRecovery.altHeadingSameTier'),
      }
    case 'rate_limit':
      return {
        title: t('failureRecovery.rateLimitTitle'),
        desc: channelType === 'byok'
          ? t('failureRecovery.rateLimitDescByok')
          : channelType === 'local-cli'
            ? t('failureRecovery.rateLimitDescLocalCli')
            : channelType === 'official'
              ? t('failureRecovery.rateLimitDesc')
              : t('failureRecovery.rateLimitDescGeneric'),
        primaryLabel: t('failureRecovery.retryCurrent'),
        altHeading: t('failureRecovery.altHeadingSameTier'),
      }
    case 'server_error':
      return {
        title: t('failureRecovery.serverErrorTitle'),
        desc: channelType === 'byok'
          ? t('failureRecovery.serverErrorDescByok')
          : channelType === 'official'
            ? t('failureRecovery.serverErrorDescOfficial')
            : t('failureRecovery.serverErrorDescGeneric'),
        primaryLabel: t('failureRecovery.retryCurrent'),
        altHeading: t('failureRecovery.altHeadingOtherModel'),
      }
    case 'transient':
      return {
        title: t('failureRecovery.transientTitle'),
        desc: t('failureRecovery.transientDesc'),
        primaryLabel: t('failureRecovery.continueAction'),
        altHeading: t('failureRecovery.altHeadingOtherModel'),
      }
    case 'auth':
      return {
        title: t('failureRecovery.authTitle'),
        desc: t('failureRecovery.authDesc'),
        primaryLabel: t('failureRecovery.retryCurrent'),
        altHeading: t('failureRecovery.altHeadingOtherModel'),
      }
    default:
      return {
        title: t('failureRecovery.genericTitle'),
        desc: (typeof node?.message === 'string' && node.message.trim()) || t('failureRecovery.genericDesc'),
        primaryLabel: t('failureRecovery.retryCurrent'),
        altHeading: t('failureRecovery.altHeadingOtherModel'),
      }
  }
}

function renderDiagnosticPanel({ info, turnNode, inspectRequest, t }) {
  const rows = []
  if (info.code) rows.push([t('failureRecovery.diagCode'), info.code])
  if (info.channelType && info.channelType !== 'unknown') {
    rows.push([t('failureRecovery.diagChannel'), formatChannelLabel(info.channelType, t)])
  }
  if (info.provider || info.model) {
    rows.push([t('failureRecovery.diagModel'), info.provider && info.model ? `${info.provider}/${info.model}` : (info.model || info.provider)])
  }
  const statusDur = [
    info.status ? `HTTP ${info.status}` : '',
    formatDuration(info.durationMs),
  ].filter(Boolean).join(' ')
  if (statusDur) rows.push([t('failureRecovery.diagStatusDuration'), statusDur])

  const canInspect = typeof inspectRequest === 'function' && typeof turnNode?.turn === 'number'
  if (rows.length === 0 && !canInspect) return null

  return (
    <div className="omx-fr-diag" data-omx-fr-diag="">
      {rows.length > 0 ? (
        <div className="omx-fr-diag-grid">
          {rows.map(([label, value]) => (
            <div key={label} className="omx-fr-diag-item">
              <span className="omx-fr-diag-k">{label}</span>
              <span className="omx-fr-diag-v">{value}</span>
            </div>
          ))}
        </div>
      ) : null}
      {canInspect ? (
        <div className="omx-fr-diag-foot">
          <Button
            variant="ghost"
            size="sm"
            className="omx-fr-link-btn"
            onClick={() => inspectRequest(turnNode.turn, typeof turnNode.step === 'number' ? turnNode.step : 0)}
          >
            {t('failureRecovery.inspectRequest')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/**
 * In-place recovery replacement for DSH `conversation.chat.node` (`key: 'turn-error'`).
 * Older historical turns stay collapsed to a compact single-line error row; the
 * latest turn expands actionable controls driven by Host failure context and
 * live coexisting model channels.
 */
export function TurnFailureRecoveryCard({
  node,
  sessionId,
  useChat,
  useProjection,
  inspectRequest,
  t,
  getModelDirectories,
  retryTurn,
  runCompact,
  fetcher = globalThis.fetch,
}) {
  const turnNode = useMemo(() => unwrapTurnErrorNode(node), [node])
  const chatOrder = typeof useChat === 'function' ? useChat((s) => s.order) : []
  const chatNodes = typeof useChat === 'function' ? useChat((s) => s.nodes) : null
  const continuationSeq = typeof useProjection === 'function' ? useProjection('conversationContinuation') : null

  const isLatest = isLatestTurnNode({ node, chatOrder, chatNodes, continuationSeq })

  const [hostFailure, setHostFailure] = useState(null)
  const [diagOpen, setDiagOpen] = useState(false)
  const [byokOpen, setByokOpen] = useState(false)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [workingText, setWorkingText] = useState('')
  const [actionError, setActionError] = useState('')
  const [waitingTopUp, setWaitingTopUp] = useState(false)
  const [quotaRecheckStatus, setQuotaRecheckStatus] = useState('idle')
  const [cooldownState, setCooldownState] = useState(null)
  const moreBtnRef = useRef(null)
  const mountedRef = useRef(true)
  const actionGenRef = useRef(0)
  const quotaRecheckingRef = useRef(false)
  const cooldownCtrlRef = useRef(null)
  const cooldownConsumedKeyRef = useRef('')

  const failureKey = `${sessionId || ''}:${turnNode?.seq ?? turnNode?.turn ?? 'x'}`

  const cancelCooldown = useCallback((consume = true) => {
    if (cooldownCtrlRef.current) {
      cooldownCtrlRef.current.cancel()
      cooldownCtrlRef.current = null
    }
    if (consume) {
      cooldownConsumedKeyRef.current = failureKey
    }
    setCooldownState(null)
  }, [failureKey])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      actionGenRef.current += 1
      if (cooldownCtrlRef.current) {
        cooldownCtrlRef.current.cancel()
        cooldownCtrlRef.current = null
      }
    }
  }, [])

  // Reset transient card state and invalidate in-flight actions when switching session or turn.
  useEffect(() => {
    actionGenRef.current += 1
    quotaRecheckingRef.current = false
    if (cooldownCtrlRef.current) {
      cooldownCtrlRef.current.cancel()
      cooldownCtrlRef.current = null
    }
    cooldownConsumedKeyRef.current = ''
    setCooldownState(null)
    setWorkingText('')
    setActionError('')
    setByokOpen(false)
    setPopoverOpen(false)
    setWaitingTopUp(false)
    setQuotaRecheckStatus('idle')
    setDiagOpen(false)
  }, [turnNode?.seq, sessionId])

  // Fetch sanitized Host failure metadata once per (sessionId, seq, turn).
  useEffect(() => {
    setHostFailure(null)
    if (!sessionId || typeof fetcher !== 'function') return undefined
    let active = true
    const params = new URLSearchParams({ sessionId: String(sessionId) })
    if (typeof turnNode?.seq === 'number') params.set('seq', String(turnNode.seq))
    if (typeof turnNode?.turn === 'number') params.set('turn', String(turnNode.turn))
    void Promise.resolve()
      .then(() => fetcher(`/omnimux/session-failure?${params.toString()}`, { credentials: 'same-origin' }))
      .then((res) => (res?.ok ? res.json() : null))
      .then((payload) => {
        if (active && mountedRef.current && payload?.failure && typeof payload.failure === 'object') {
          setHostFailure(payload.failure)
        }
      })
      .catch((err) => {
        // Host context enriches actions; falling back to node fields keeps the card usable.
        console.debug?.('[omnimux:failure-recovery] session failure lookup unavailable:', err?.message ?? String(err))
      })
    return () => { active = false }
  }, [fetcher, turnNode?.seq, turnNode?.turn, sessionId])

  // Bind live per-session ModelDirectory when available and this is the latest failure.
  const directory = useMemo(() => {
    if (!isLatest || !sessionId || typeof getModelDirectories !== 'function') return null
    try {
      return getModelDirectories()?.directoryFor?.(sessionId) ?? null
    } catch (err) {
      console.debug?.('[omnimux:failure-recovery] model directory lookup failed:', err?.message ?? String(err))
      return null
    }
  }, [getModelDirectories, isLatest, sessionId])

  useEffect(() => {
    if (!directory || typeof directory.load !== 'function') return
    void Promise.resolve(directory.load()).catch((err) => {
      // Catalog failure omits alternate recommendations instead of inventing entries.
      console.debug?.('[omnimux:failure-recovery] model catalog load failed:', err?.message ?? String(err))
    })
  }, [directory])

  const subscribeDir = useCallback((listener) => {
    if (!directory?.store?.subscribe) return noopSubscribe()
    return directory.store.subscribe(listener)
  }, [directory])

  const getDirSnapshot = useCallback(() => {
    if (!directory?.store?.getSnapshot) return EMPTY_CATALOG_SNAPSHOT
    return directory.store.getSnapshot() || EMPTY_CATALOG_SNAPSHOT
  }, [directory])

  const dirState = useSyncExternalStore(subscribeDir, getDirSnapshot, getDirSnapshot)

  const info = useMemo(() => classifyTurnFailure({ node, hostFailure }), [hostFailure, node])

  const alternates = useMemo(() => {
    if (!isLatest) return { recommended: [], moreGroups: [], totalAvailable: 0 }
    return selectAlternateModels({
      groups: dirState?.groups || [],
      failedProvider: info.provider,
      failedModel: info.model,
      category: info.category,
    })
  }, [dirState?.groups, info.category, info.model, info.provider, isLatest])

  const copy = useMemo(
    () => copyForCategory(info, turnNode, t, alternates.totalAvailable > 0),
    [alternates.totalAvailable, info, t, turnNode],
  )

  const triggerRetry = useCallback(async (labelText, existingGen) => {
    const gen = typeof existingGen === 'number' ? existingGen : (actionGenRef.current += 1)
    setActionError('')
    setWorkingText(labelText || t('failureRecovery.retrying'))
    try {
      const result = typeof retryTurn === 'function'
        ? await retryTurn(sessionId, turnNode?.seq)
        : { ok: false, error: { message: t('failureRecovery.retryUnavailable') } }
      if (!mountedRef.current || gen !== actionGenRef.current) return
      if (result && result.ok === false) {
        setWorkingText('')
        setActionError(result.error?.message || t('failureRecovery.retryFailed'))
      }
    } catch (caught) {
      if (mountedRef.current && gen === actionGenRef.current) {
        setWorkingText('')
        setActionError(caught instanceof Error ? caught.message : t('failureRecovery.retryFailed'))
      }
    }
  }, [turnNode?.seq, retryTurn, sessionId, t])

  const cooldownSpec = isLatest && !workingText ? resolveRateLimitCooldown(info) : null
  const cooldownTotalMs = cooldownSpec?.totalMs ?? 0
  const cooldownSource = cooldownSpec?.source ?? null

  useEffect(() => {
    if (!cooldownTotalMs || !cooldownSource || cooldownConsumedKeyRef.current === failureKey) {
      if (cooldownCtrlRef.current) {
        cooldownCtrlRef.current.cancel()
        cooldownCtrlRef.current = null
      }
      setCooldownState(null)
      return undefined
    }
    const gen = actionGenRef.current
    const controller = createCooldownController({
      totalMs: cooldownTotalMs,
      source: cooldownSource,
      onTick: (snap) => {
        if (mountedRef.current && gen === actionGenRef.current) {
          setCooldownState(snap)
        }
      },
      onExpire: () => {
        if (!mountedRef.current || gen !== actionGenRef.current) return
        cooldownConsumedKeyRef.current = failureKey
        cooldownCtrlRef.current = null
        setCooldownState(null)
        void triggerRetry(t('failureRecovery.cooldownResuming'), gen)
      },
    })
    cooldownCtrlRef.current = controller
    controller.start()
    return () => {
      controller.cancel()
      if (cooldownCtrlRef.current === controller) {
        cooldownCtrlRef.current = null
      }
    }
  }, [cooldownSource, cooldownTotalMs, failureKey, t, triggerRetry])

  const performQuotaRecheck = useCallback(async ({ manual = false } = {}) => {
    if (quotaRecheckingRef.current) return
    const quotaApi = typeof window !== 'undefined' ? window.__omnimuxQuota : undefined
    if (typeof quotaApi?.ensureQuota !== 'function') {
      if (manual) {
        setWaitingTopUp(false)
        setQuotaRecheckStatus('idle')
        void triggerRetry(t('failureRecovery.quotaResuming'))
      }
      return
    }
    const gen = actionGenRef.current
    quotaRecheckingRef.current = true
    setQuotaRecheckStatus('checking')
    try {
      const { outcome } = await runQuotaRecheck({
        ensureQuota: quotaApi.ensureQuota,
        isStillCurrent: () => mountedRef.current && gen === actionGenRef.current,
      })
      if (outcome === 'stale') return
      if (outcome === 'recovered') {
        setWaitingTopUp(false)
        setQuotaRecheckStatus('idle')
        void triggerRetry(t('failureRecovery.quotaResuming'), gen)
        return
      }
      if (outcome === 'still-insufficient') {
        setQuotaRecheckStatus('still-insufficient')
        return
      }
      if (outcome === 'error') {
        setQuotaRecheckStatus('error')
        return
      }
      setQuotaRecheckStatus('idle')
    } finally {
      quotaRecheckingRef.current = false
    }
  }, [t, triggerRetry])

  // Auto-recheck quota on window focus after opening the wallet (deduplicated against simultaneous visibilitychange + focus).
  useEffect(() => {
    if (!waitingTopUp || typeof window === 'undefined') return undefined
    const recheck = () => {
      void performQuotaRecheck({ manual: false })
    }
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') recheck()
    }
    window.addEventListener('focus', recheck)
    document?.addEventListener?.('visibilitychange', onVisibility)
    return () => {
      quotaRecheckingRef.current = false
      window.removeEventListener('focus', recheck)
      document?.removeEventListener?.('visibilitychange', onVisibility)
    }
  }, [performQuotaRecheck, waitingTopUp])

  const handleSelectModel = useCallback(async (entry) => {
    cancelCooldown(true)
    setPopoverOpen(false)
    setActionError('')
    if (!directory || typeof directory.select !== 'function') {
      setActionError(t('failureRecovery.switchUnavailable'))
      return
    }
    const gen = (actionGenRef.current += 1)
    setWorkingText(t('failureRecovery.switchingModel', { model: entry.name }))
    try {
      const selected = await directory.select({ provider: entry.provider, model: entry.model })
      if (!mountedRef.current || gen !== actionGenRef.current) return
      if (selected && selected.ok === false) {
        setWorkingText('')
        setActionError(selected.error?.message || t('failureRecovery.switchFailed'))
        return
      }
      await triggerRetry(t('failureRecovery.switchingModel', { model: entry.name }), gen)
    } catch (caught) {
      if (mountedRef.current && gen === actionGenRef.current) {
        setWorkingText('')
        setActionError(caught instanceof Error ? caught.message : t('failureRecovery.switchFailed'))
      }
    }
  }, [cancelCooldown, directory, t, triggerRetry])

  const handlePrimaryAction = useCallback(() => {
    cancelCooldown(true)
    setActionError('')
    if (info.category === 'byok_auth') {
      setByokOpen((prev) => !prev)
      return
    }
    if (info.category === 'quota') {
      const quotaApi = typeof window !== 'undefined' ? window.__omnimuxQuota : undefined
      if (typeof quotaApi?.openWallet === 'function') {
        quotaApi.openWallet()
      } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(walletUrl(), '_blank', 'noopener,noreferrer')
      }
      setQuotaRecheckStatus('idle')
      setWaitingTopUp(true)
      return
    }
    if (info.category === 'signed_out') {
      const authApi = typeof window !== 'undefined' ? window.__omnimuxAuth : undefined
      if (typeof authApi?.ensureLogin === 'function') {
        const gen = actionGenRef.current
        void authApi.ensureLogin({
          kind: 'explicit',
          reason: 'turn-recovery',
          onSuccess: () => {
            if (mountedRef.current && gen === actionGenRef.current) {
              void triggerRetry(t('failureRecovery.loginResuming'))
            }
          },
        })
        return
      }
      setActionError(t('failureRecovery.loginUnavailable'))
      return
    }
    if (info.category === 'context_overflow') {
      const gen = (actionGenRef.current += 1)
      setWorkingText(t('failureRecovery.compacting'))
      void Promise.resolve()
        .then(() => (typeof runCompact === 'function' ? runCompact(sessionId) : { ok: false }))
        .then((res) => {
          if (!mountedRef.current || gen !== actionGenRef.current) return undefined
          if (
            !res ||
            res.ok === false ||
            res.value === undefined ||
            res.value?.matched === false ||
            res.value?.result?.kind === 'error'
          ) {
            setWorkingText('')
            setActionError(res?.value?.result?.text || res?.error?.message || t('failureRecovery.compactFailed'))
            return undefined
          }
          return triggerRetry(t('failureRecovery.retrying'), gen)
        })
        .catch((caught) => {
          if (mountedRef.current && gen === actionGenRef.current) {
            setWorkingText('')
            setActionError(caught instanceof Error ? caught.message : t('failureRecovery.compactFailed'))
          }
        })
      return
    }
    if (info.category === 'model_not_found' && alternates.totalAvailable > 0) {
      setPopoverOpen(true)
      return
    }
    void triggerRetry(t('failureRecovery.retrying'))
  }, [alternates.totalAvailable, cancelCooldown, info.category, runCompact, sessionId, t, triggerRetry])

  // Historical older turn: compact single-line collapsed error row.
  if (!isLatest) {
    const turnLabel = typeof turnNode?.turn === 'number'
      ? t('failureRecovery.histTurnLabel', { turn: turnNode.turn })
      : t('failureRecovery.histGenericLabel')
    const summaryText = (typeof turnNode?.message === 'string' && turnNode.message.trim()) || copy.title
    return (
      <article className="omx-fr-hist" data-omx-fr-hist="">
        <div className="omx-fr-hist-row">
          <span className="omx-fr-dot omx-fr-dot--error" aria-hidden="true" />
          <span className="omx-fr-hist-text">{`${turnLabel} ${summaryText}`}</span>
          <Button
            variant="ghost"
            size="sm"
            className="omx-fr-link-btn"
            aria-expanded={diagOpen}
            onClick={() => setDiagOpen((prev) => !prev)}
          >
            {diagOpen ? t('failureRecovery.collapseDetails') : t('failureRecovery.expandDetails')}
          </Button>
        </div>
        {diagOpen ? (
          <div className="omx-fr-hist-detail">
            {renderDiagnosticPanel({ info, turnNode, inspectRequest, t })}
          </div>
        ) : null}
      </article>
    )
  }

  if (workingText) {
    return (
      <section className="omx-fr-card" data-tone="working" aria-live="polite" data-omx-fr-card="">
        <div className="omx-fr-working-row">
          <div className="omx-fr-working-left">
            <span className="omx-fr-spinner" aria-hidden="true" />
            <span className="omx-fr-title">{workingText}</span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="omx-fr-link-btn"
            onClick={() => {
              actionGenRef.current += 1
              cancelCooldown(true)
              setWorkingText('')
            }}
          >
            {t('failureRecovery.cancel')}
          </Button>
        </div>
      </section>
    )
  }

  return (
    <section
      className="omx-fr-card"
      data-tone={info.tone}
      aria-live="polite"
      data-omx-fr-card=""
      data-omx-fr-category={info.category}
    >
      <div className="omx-fr-head">
        <div className="omx-fr-head-main">
          <span
            className={`omx-fr-dot ${info.tone === 'warn' ? 'omx-fr-dot--warn' : 'omx-fr-dot--error'}`}
            aria-hidden="true"
          />
          <div className="omx-fr-copy">
            <h3 className="omx-fr-title">{copy.title}</h3>
            <p className="omx-fr-desc">{copy.desc}</p>
          </div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="omx-fr-link-btn"
          aria-expanded={diagOpen}
          onClick={() => setDiagOpen((prev) => !prev)}
        >
          {diagOpen ? t('failureRecovery.collapseDetails') : t('failureRecovery.requestDetails')}
        </Button>
      </div>

      {info.category === 'byok_auth' && byokOpen ? (
        <InlineByokKeyForm
          provider={info.byokProvider || 'anthropic'}
          model={info.model || ''}
          t={t}
          fetcher={fetcher}
          onSaved={() => {
            setByokOpen(false)
            void triggerRetry(t('failureRecovery.byokSavedResuming'))
          }}
          onCancel={() => setByokOpen(false)}
        />
      ) : null}

      {cooldownState && (cooldownState.status === 'running' || cooldownState.status === 'paused') ? (
        <div
          className="omx-fr-cooldown"
          data-omx-fr-cooldown=""
          data-cooldown-status={cooldownState.status}
          data-cooldown-source={cooldownState.source}
        >
          <div className="omx-fr-cooldown-head">
            <span className="omx-fr-cooldown-text">
              {cooldownState.status === 'paused'
                ? t('failureRecovery.cooldownPaused', { sec: cooldownState.remainingSec })
                : cooldownState.source === 'upstream'
                  ? t('failureRecovery.cooldownUpstream', { sec: cooldownState.remainingSec })
                  : t('failureRecovery.cooldownConservative', { sec: cooldownState.remainingSec })}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="omx-fr-link-btn"
              data-omx-fr-cooldown-toggle=""
              onClick={() => {
                if (cooldownState.status === 'paused') cooldownCtrlRef.current?.resume()
                else cooldownCtrlRef.current?.pause()
              }}
            >
              {cooldownState.status === 'paused'
                ? t('failureRecovery.cooldownResume')
                : t('failureRecovery.cooldownPause')}
            </Button>
          </div>
          <div
            className="omx-fr-cooldown-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={cooldownState.progressPct}
          >
            <div className="omx-fr-cooldown-fill" style={{ width: `${cooldownState.progressPct}%` }} />
          </div>
        </div>
      ) : null}

      {info.category === 'quota' && waitingTopUp && (quotaRecheckStatus === 'still-insufficient' || quotaRecheckStatus === 'error') ? (
        <p className="omx-fr-quota-hint" role="status" data-omx-fr-quota-hint={quotaRecheckStatus}>
          {quotaRecheckStatus === 'still-insufficient'
            ? t('failureRecovery.quotaStillInsufficient')
            : t('failureRecovery.quotaRecheckFailed')}
        </p>
      ) : null}

      {actionError ? (
        <p className="omx-fr-error" role="alert">{actionError}</p>
      ) : null}

      {!(info.category === 'byok_auth' && byokOpen) ? (
        <div className="omx-fr-actions">
          <Button variant="primary" size="sm" onClick={handlePrimaryAction}>
            {copy.primaryLabel}
          </Button>
          {info.category === 'quota' && waitingTopUp ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={quotaRecheckStatus === 'checking'}
              onClick={() => {
                void performQuotaRecheck({ manual: true })
              }}
            >
              {quotaRecheckStatus === 'checking'
                ? t('failureRecovery.rechecking')
                : t('failureRecovery.recheckRetry')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {alternates.totalAvailable > 0 ? (
        <div className="omx-fr-alt-section">
          <div className="omx-fr-alt-label">{copy.altHeading}</div>
          <div className="omx-fr-alt-row">
            {alternates.recommended.map((entry) => {
              const chTag = info.category === 'rate_limit' && info.channelType === 'official' && entry.channelType === 'official'
                ? ''
                : shortChannelTag(entry.channelType, t)
              return (
                <Button
                  key={entry.key}
                  variant="secondary"
                  size="sm"
                  className="omx-fr-alt-chip"
                  data-omx-alt-model={entry.key}
                  onClick={() => { void handleSelectModel(entry) }}
                >
                  <span>{entry.name}</span>
                  {chTag ? <span className="omx-fr-alt-channel">{chTag}</span> : null}
                </Button>
              )
            })}
            <Button
              ref={moreBtnRef}
              variant="ghost"
              size="sm"
              className="omx-fr-alt-more"
              aria-haspopup="dialog"
              aria-expanded={popoverOpen}
              onClick={() => setPopoverOpen((prev) => !prev)}
            >
              <span>{t('failureRecovery.moreModels')}</span>
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m4 6 4 4 4-4" />
              </svg>
            </Button>
          </div>
        </div>
      ) : null}

      {diagOpen ? renderDiagnosticPanel({ info, turnNode, inspectRequest, t }) : null}

      <MoreModelsPopover
        open={popoverOpen}
        anchorRef={moreBtnRef}
        groups={alternates.moreGroups}
        t={t}
        onSelect={(entry) => { void handleSelectModel(entry) }}
        onClose={() => setPopoverOpen(false)}
      />
    </section>
  )
}
