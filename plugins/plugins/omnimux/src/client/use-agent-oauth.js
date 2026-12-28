import { useCallback, useEffect, useRef, useState } from 'react'
import { openAuthUrl } from './use-omnimux-auth.js'
import { ACTIVE_OAUTH_STATUSES, api } from './agent-runtime-api.js'

/**
 * Manage CLI/subscription OAuth authorization attempts, status polling,
 * manual prompt submission, and clipboard feedback for `AgentPanel`.
 */
export function useAgentOAuth({
  agents,
  selectedAgent,
  isOnboarding,
  agentModel,
  busy,
  aliveRef,
  t,
  setError,
  setNotice,
  settleAuthorized,
  showConnectionError,
}) {
  const [oauthAttempt, setOAuthAttempt] = useState(null)
  const [manualInput, setManualInput] = useState('')
  const [startingOAuth, setStartingOAuth] = useState(false)
  const [submittingManual, setSubmittingManual] = useState(false)
  const [copiedKind, setCopiedKind] = useState('')
  const oauthPollRef = useRef(null)
  const openedUrlsRef = useRef(new Set())
  const copyTimerRef = useRef(null)
  const startingOAuthRef = useRef(false)
  const submittingManualRef = useRef(false)

  const stopOAuthPoll = useCallback(() => {
    if (oauthPollRef.current !== null) {
      clearInterval(oauthPollRef.current)
      oauthPollRef.current = null
    }
  }, [])

  useEffect(() => () => {
    stopOAuthPoll()
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }, [stopOAuthPoll])

  const openAttemptUrlOnce = useCallback((attempt) => {
    const url = attempt?.notice?.url
    if (!url || !attempt?.attemptId) return
    const key = `${attempt.attemptId}:${url}`
    if (openedUrlsRef.current.has(key)) return
    openedUrlsRef.current.add(key)
    openAuthUrl(url)
  }, [])

  // Resume authorization in the surface that requested it.
  useEffect(() => {
    if (!selectedAgent) return
    const row = agents.find((item) => item && item.id === selectedAgent)
    const activeAttempt = row?.subscription?.activeOAuth
    const sameSurface = activeAttempt?.onboarding === isOnboarding && activeAttempt?.composerOnly === !isOnboarding
    if (sameSurface && ACTIVE_OAUTH_STATUSES.has(activeAttempt.status)) {
      setOAuthAttempt((prev) => (prev && prev.attemptId === activeAttempt.attemptId ? prev : activeAttempt))
    }
  }, [agents, selectedAgent, isOnboarding])

  // Poll OAuth status while an authorization attempt is active.
  useEffect(() => {
    stopOAuthPoll()
    if (!oauthAttempt || !oauthAttempt.attemptId || !ACTIVE_OAUTH_STATUSES.has(oauthAttempt.status)) {
      return undefined
    }
    let inFlight = false
    let consecutiveFailures = 0
    const attemptId = oauthAttempt.attemptId
    oauthPollRef.current = setInterval(() => {
      if (inFlight || !aliveRef.current) return
      inFlight = true
      api(`/omnimux/agents/oauth/status?attemptId=${encodeURIComponent(attemptId)}`).then((data) => {
        inFlight = false
        if (!aliveRef.current) return
        consecutiveFailures = 0
        const next = data && data.attempt ? data.attempt : null
        if (!next) {
          stopOAuthPoll()
          setOAuthAttempt(null)
          return
        }
        openAttemptUrlOnce(next)
        if (next.status === 'authorized') {
          stopOAuthPoll()
          setOAuthAttempt(null)
          setManualInput('')
          if (next.connected !== true) {
            showConnectionError('composer-models-unavailable')
            return
          }
          setError('')
          setNotice('')
          void settleAuthorized(next.agentId)
          return
        }
        if (next.status === 'failed') {
          stopOAuthPoll()
          setOAuthAttempt(null)
          showConnectionError(next.error || t('runtime.oauthFailed'))
          return
        }
        if (next.status === 'cancelled') {
          stopOAuthPoll()
          setOAuthAttempt(null)
          return
        }
        setOAuthAttempt(next)
      }).catch((err) => {
        inFlight = false
        if (!aliveRef.current) return
        consecutiveFailures += 1
        console.warn('[omnimux] oauth status poll failed:', err instanceof Error ? err.message : String(err))
        if (consecutiveFailures >= 5) {
          stopOAuthPoll()
          setOAuthAttempt(null)
          showConnectionError(err || t('runtime.oauthFailed'))
        }
      })
    }, 1200)
    return () => stopOAuthPoll()
  }, [
    aliveRef,
    oauthAttempt?.attemptId,
    oauthAttempt?.status,
    openAttemptUrlOnce,
    setError,
    setNotice,
    settleAuthorized,
    showConnectionError,
    stopOAuthPoll,
    t,
  ])

  const startOAuth = useCallback(async (target, mode) => {
    if (busy || startingOAuthRef.current || !target) return
    startingOAuthRef.current = true
    setStartingOAuth(true)
    setError('')
    setNotice('')
    setManualInput('')
    try {
      const res = await api('/omnimux/agents/oauth/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: target.id,
          ...(mode ? { mode } : {}),
          ...(isOnboarding ? { onboarding: true } : { composerOnly: true }),
          ...(isOnboarding && agentModel ? { model: agentModel } : {}),
        }),
      })
      if (!aliveRef.current) return
      if (!res || res.ok !== true) {
        throw new Error((res && res.error) || t('runtime.oauthFailed'))
      }
      openAttemptUrlOnce(res)
      if (res.status === 'authorized') {
        setOAuthAttempt(null)
        if (res.connected !== true) throw new Error('composer-models-unavailable')
        await settleAuthorized(target.id)
        return
      }
      if (res.status === 'failed') {
        setOAuthAttempt(null)
        showConnectionError(res.error || t('runtime.oauthFailed'))
        return
      }
      setOAuthAttempt(res)
    } catch (err) {
      if (aliveRef.current) showConnectionError(err)
    } finally {
      startingOAuthRef.current = false
      if (aliveRef.current) setStartingOAuth(false)
    }
  }, [agentModel, aliveRef, busy, isOnboarding, openAttemptUrlOnce, setError, setNotice, settleAuthorized, showConnectionError, t])

  const submitOAuthPrompt = useCallback(async () => {
    if (!oauthAttempt?.attemptId || !oauthAttempt?.pendingPrompt?.promptId || submittingManualRef.current || submittingManual) return
    const trimmed = manualInput.trim()
    if (!trimmed) return
    submittingManualRef.current = true
    setSubmittingManual(true)
    setError('')
    try {
      const res = await api('/omnimux/agents/oauth/submit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          attemptId: oauthAttempt.attemptId,
          promptId: oauthAttempt.pendingPrompt.promptId,
          value: trimmed,
        }),
      })
      if (!aliveRef.current) return
      if (!res || res.ok !== true) {
        throw new Error((res && res.error) || t('runtime.oauthFailed'))
      }
      setManualInput('')
      if (res.status === 'authorized') {
        stopOAuthPoll()
        setOAuthAttempt(null)
        if (res.connected !== true) throw new Error('composer-models-unavailable')
        await settleAuthorized(res.agentId || oauthAttempt.agentId)
      } else {
        setOAuthAttempt(res)
      }
    } catch (err) {
      if (aliveRef.current) showConnectionError(err)
    } finally {
      submittingManualRef.current = false
      if (aliveRef.current) setSubmittingManual(false)
    }
  }, [aliveRef, manualInput, oauthAttempt, setError, settleAuthorized, showConnectionError, stopOAuthPoll, submittingManual, t])

  const cancelOAuth = useCallback(async () => {
    if (!oauthAttempt || oauthAttempt.cancellable === false) return
    const attemptId = oauthAttempt.attemptId
    const agentId = oauthAttempt.agentId
    try {
      const result = await api('/omnimux/agents/oauth/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ attemptId, id: agentId }),
      })
      if (!aliveRef.current) return
      if (result?.cancelled === true || !result?.attemptId) {
        setOAuthAttempt((current) => current?.attemptId === attemptId ? null : current)
        setManualInput('')
        setError('')
      } else if (result.cancellable === false) {
        setOAuthAttempt((current) => current?.attemptId === attemptId ? { ...current, cancellable: false } : current)
      }
    } catch (err) {
      console.warn('[omnimux] oauth cancel failed:', err instanceof Error ? err.message : String(err))
    }
  }, [aliveRef, oauthAttempt, setError])

  const copyText = useCallback(async (text, kind) => {
    if (!text) return
    try {
      await navigator?.clipboard?.writeText?.(text)
      if (!aliveRef.current) return
      setCopiedKind(kind)
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null
        if (aliveRef.current) setCopiedKind((prev) => (prev === kind ? '' : prev))
      }, 1800)
    } catch (err) {
      console.warn('[omnimux] clipboard copy failed:', err instanceof Error ? err.message : String(err))
    }
  }, [aliveRef])

  const clearOAuthForAgent = useCallback((agentId) => {
    if (oauthAttempt && oauthAttempt.agentId === agentId) {
      stopOAuthPoll()
      setOAuthAttempt(null)
    }
  }, [oauthAttempt, stopOAuthPoll])

  const selectedExists = Boolean(selectedAgent && agents.some((item) => item && item.id === selectedAgent))
  const selectedOAuth = oauthAttempt && selectedExists && oauthAttempt.agentId === selectedAgent && ACTIVE_OAUTH_STATUSES.has(oauthAttempt.status)
    ? oauthAttempt
    : null

  return {
    selectedOAuth,
    manualInput,
    setManualInput,
    startingOAuth,
    submittingManual,
    copiedKind,
    startOAuth,
    submitOAuthPrompt,
    cancelOAuth,
    copyText,
    clearOAuthForAgent,
  }
}
