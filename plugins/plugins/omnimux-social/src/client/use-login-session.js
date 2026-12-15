import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api.js'

const TERMINAL_STATES = new Set(['completed', 'timeout', 'cancelled', 'error'])
const NON_POLLING_STATES = new Set([...TERMINAL_STATES, 'waiting_device_login'])

export const LOGIN_STATUS_KEYS = Object.freeze({
  waiting: 'loginStateWaiting',
  waiting_device_login: 'loginStateWaitingDevice',
  settling: 'loginStateSettling',
  completed: 'loginStateCompleted',
  blocked: 'loginStateBlocked',
  timeout: 'loginStateTimeout',
  cancelled: 'loginStateCancelled',
  error: 'loginStateError',
})

export function loginBadgeVariant(status) {
  if (status === 'completed') return 'success'
  if (status === 'blocked' || status === 'timeout') return 'warning'
  if (status === 'error') return 'error'
  return 'info'
}

export function useLoginSession({
  onCompleted,
  onError,
  pollIntervalMs = 900,
  maxTransientErrors = 5,
} = {}) {
  const [session, setSession] = useState(null)
  const [starting, setStarting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const timerRef = useRef(null)
  const genRef = useRef(0)
  const consecutiveErrorsRef = useRef(0)
  const completedSessionIdRef = useRef(null)
  const sessionRef = useRef(null)
  const onCompletedRef = useRef(onCompleted)
  const onErrorRef = useRef(onError)

  sessionRef.current = session
  onCompletedRef.current = onCompleted
  onErrorRef.current = onError

  const stopPolling = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const cancelById = useCallback(async (sessionId) => {
    if (!sessionId) return
    try {
      const res = await api.cancelLoginSession(sessionId)
      if (res?.session && sessionRef.current?.id === sessionId) {
        setSession(res.session)
      }
    } catch (err) {
      onErrorRef.current?.(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const reset = useCallback(({ cancelActive = false } = {}) => {
    stopPolling()
    genRef.current += 1
    consecutiveErrorsRef.current = 0
    completedSessionIdRef.current = null
    const cur = sessionRef.current
    if (cancelActive && cur?.id && !TERMINAL_STATES.has(cur.status)) {
      void cancelById(cur.id)
    }
    setSession(null)
    setStarting(false)
    setConfirming(false)
  }, [cancelById, stopPolling])

  const schedulePoll = useCallback((fn) => {
    stopPolling()
    timerRef.current = setTimeout(fn, pollIntervalMs)
  }, [pollIntervalMs, stopPolling])

  const pollOnce = useCallback(async (sessionId, gen) => {
    if (gen !== genRef.current) return
    try {
      const res = await api.getLoginSession(sessionId)
      if (gen !== genRef.current) return
      consecutiveErrorsRef.current = 0
      const next = res?.session || null
      if (!next) {
        schedulePoll(() => void pollOnce(sessionId, gen))
        return
      }
      setSession(next)
      if (NON_POLLING_STATES.has(next.status)) {
        stopPolling()
        if (next.status === 'completed') {
          if (completedSessionIdRef.current !== next.id) {
            completedSessionIdRef.current = next.id
            onCompletedRef.current?.(next)
          }
        } else if (next.status === 'error' && next.reason) {
          onErrorRef.current?.(next.reason)
        }
        return
      }
      schedulePoll(() => void pollOnce(sessionId, gen))
    } catch (err) {
      if (gen !== genRef.current) return
      const message = err instanceof Error ? err.message : String(err)
      const isNotFound = err?.status === 404 || err?.code === 'not-found'
      consecutiveErrorsRef.current += 1
      if (!isNotFound && consecutiveErrorsRef.current < maxTransientErrors) {
        schedulePoll(() => void pollOnce(sessionId, gen))
        return
      }
      stopPolling()
      setSession((cur) => (
        cur && cur.id === sessionId && !TERMINAL_STATES.has(cur.status)
          ? { ...cur, status: 'error', reason: message }
          : cur
      ))
      onErrorRef.current?.(message)
    }
  }, [maxTransientErrors, schedulePoll, stopPolling])

  const start = useCallback(async (payload) => {
    stopPolling()
    const gen = ++genRef.current
    consecutiveErrorsRef.current = 0
    completedSessionIdRef.current = null
    setStarting(true)
    try {
      const res = await api.startAccountLogin(payload)
      const started = res?.session || null
      if (gen !== genRef.current) {
        if (started?.id && !TERMINAL_STATES.has(started.status)) {
          void api.cancelLoginSession(started.id).catch(() => {})
        }
        return null
      }
      setSession(started)
      if (started?.id) {
        if (!NON_POLLING_STATES.has(started.status)) {
          schedulePoll(() => void pollOnce(started.id, gen))
        } else if (started.status === 'completed') {
          if (completedSessionIdRef.current !== started.id) {
            completedSessionIdRef.current = started.id
            onCompletedRef.current?.(started)
          }
        } else if (started.status === 'error' && started.reason) {
          onErrorRef.current?.(started.reason)
        }
      }
      return started
    } catch (err) {
      if (gen === genRef.current) {
        onErrorRef.current?.(err instanceof Error ? err.message : String(err), err)
      }
      return null
    } finally {
      if (gen === genRef.current) {
        setStarting(false)
      }
    }
  }, [pollOnce, schedulePoll, stopPolling])

  const cancel = useCallback(async () => {
    stopPolling()
    const gen = ++genRef.current
    consecutiveErrorsRef.current = 0
    const activeId = sessionRef.current?.id
    if (!activeId) return
    try {
      const res = await api.cancelLoginSession(activeId)
      if (gen === genRef.current) {
        if (res?.session) {
          setSession(
            TERMINAL_STATES.has(res.session.status)
              ? res.session
              : { ...res.session, status: 'cancelled' },
          )
        } else {
          setSession((cur) => (
            cur && cur.id === activeId && !TERMINAL_STATES.has(cur.status)
              ? { ...cur, status: 'cancelled' }
              : cur
          ))
        }
      }
    } catch (err) {
      if (gen === genRef.current) {
        const message = err instanceof Error ? err.message : String(err)
        setSession((cur) => (
          cur && cur.id === activeId && !TERMINAL_STATES.has(cur.status)
            ? { ...cur, status: 'error', reason: message }
            : cur
        ))
        onErrorRef.current?.(message)
      }
    }
  }, [stopPolling])

  const confirmDevice = useCallback(async (payload = {}) => {
    const activeId = sessionRef.current?.id
    if (!activeId) return null
    stopPolling()
    const gen = ++genRef.current
    setConfirming(true)
    try {
      const res = await api.confirmDeviceLogin(activeId, payload)
      if (gen !== genRef.current) return null
      const completed = res?.session
        ? { ...res.session, status: 'completed', account: res.account || res.session.account }
        : { ...(sessionRef.current || {}), status: 'completed', account: res?.account || null }
      setSession(completed)
      if (completedSessionIdRef.current !== activeId) {
        completedSessionIdRef.current = activeId
        onCompletedRef.current?.(completed)
      }
      return res
    } catch (err) {
      if (gen === genRef.current) {
        onErrorRef.current?.(err instanceof Error ? err.message : String(err), err)
      }
      throw err
    } finally {
      if (gen === genRef.current) {
        setConfirming(false)
      }
    }
  }, [stopPolling])

  useEffect(() => () => {
    genRef.current += 1
    stopPolling()
  }, [stopPolling])

  return {
    session,
    starting,
    confirming,
    active: Boolean(session && !TERMINAL_STATES.has(session.status)),
    start,
    confirmDevice,
    cancel,
    reset,
  }
}
