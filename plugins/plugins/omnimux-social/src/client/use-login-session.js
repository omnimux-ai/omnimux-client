import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api.js'

const TERMINAL_STATES = new Set(['completed', 'timeout', 'cancelled', 'error'])

export const LOGIN_STATUS_KEYS = Object.freeze({
  waiting: 'loginStateWaiting',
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

export function useLoginSession({ onCompleted, onError } = {}) {
  const [session, setSession] = useState(null)
  const [starting, setStarting] = useState(false)
  const timerRef = useRef(null)
  const sessionRef = useRef(null)
  const onCompletedRef = useRef(onCompleted)
  const onErrorRef = useRef(onError)

  sessionRef.current = session
  onCompletedRef.current = onCompleted
  onErrorRef.current = onError

  const stopPolling = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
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
    const cur = sessionRef.current
    if (cancelActive && cur?.id && !TERMINAL_STATES.has(cur.status)) {
      void cancelById(cur.id)
    }
    setSession(null)
    setStarting(false)
  }, [cancelById, stopPolling])

  const pollOnce = useCallback(async (sessionId) => {
    try {
      const res = await api.getLoginSession(sessionId)
      const next = res?.session || null
      if (!next) return
      setSession(next)
      if (TERMINAL_STATES.has(next.status)) {
        stopPolling()
        if (next.status === 'completed') {
          onCompletedRef.current?.(next)
        } else if (next.status === 'error' && next.reason) {
          onErrorRef.current?.(next.reason)
        }
      }
    } catch (err) {
      stopPolling()
      onErrorRef.current?.(err instanceof Error ? err.message : String(err))
    }
  }, [stopPolling])

  const start = useCallback(async (payload) => {
    stopPolling()
    setStarting(true)
    try {
      const res = await api.startAccountLogin(payload)
      const started = res?.session || null
      setSession(started)
      if (started?.id && !TERMINAL_STATES.has(started.status)) {
        timerRef.current = setInterval(() => {
          void pollOnce(started.id)
        }, 900)
      }
      return started
    } catch (err) {
      onErrorRef.current?.(err instanceof Error ? err.message : String(err))
      return null
    } finally {
      setStarting(false)
    }
  }, [pollOnce, stopPolling])

  const cancel = useCallback(async () => {
    stopPolling()
    if (!session?.id) return
    try {
      const res = await api.cancelLoginSession(session.id)
      if (res?.session) setSession(res.session)
    } catch (err) {
      onErrorRef.current?.(err instanceof Error ? err.message : String(err))
    }
  }, [session?.id, stopPolling])

  useEffect(() => () => stopPolling(), [stopPolling])

  return {
    session,
    starting,
    active: Boolean(session && !TERMINAL_STATES.has(session.status)),
    start,
    cancel,
    reset,
  }
}
