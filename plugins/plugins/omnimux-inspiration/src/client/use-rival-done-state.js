/**
 * Shared optimistic「已处理 / 取消已处理」state for Rival Accounts timeline.
 *
 * Lifted into `useRivalFeed` at the section shell level so unmounting/remounting
 * `RivalAccountsPanel` across tab switches keeps in-flight mutations, button locks,
 * settled barriers, and rollback/failure notices intact instead of losing state mid-flight.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { markRivalPostDone, unmarkRivalPostDone } from './rival-api.js'

function parseLoadTicket(token) {
  if (typeof token !== 'string' || !token.startsWith('ticket:')) return null
  const num = Number(token.slice(7))
  return Number.isInteger(num) ? num : null
}

function hasSettledReadAdvanced(current, barrier) {
  if (current == null || barrier == null) return false
  const currentNum = parseLoadTicket(current)
  const barrierNum = parseLoadTicket(barrier)
  if (currentNum !== null && barrierNum !== null) {
    return currentNum > barrierNum
  }
  return current !== barrier
}

function toTaggedTicket(raw) {
  return Number.isInteger(raw) ? `ticket:${raw}` : ''
}

/**
 * Manage optimistic mark-done / undo-done overrides and per-card write locks.
 * @param {{
 *   cards: Array<Record<string, any>>,
 *   feedRevision?: number,
 *   feedLoadTicket?: number,
 *   getLatestReadTicket?: () => number,
 * }} input
 */
export function useRivalDoneState({ cards = [], feedRevision, feedLoadTicket, getLatestReadTicket } = {}) {
  const [doneAtMap, setDoneAtMap] = useState(() => new Map())
  const [undoneIds, setUndoneIds] = useState(() => new Set())
  const [pendingDoneIds, setPendingDoneIds] = useState(() => new Set())
  const [doneNotice, setDoneNotice] = useState(null)

  const doneAtMapRef = useRef(doneAtMap)
  doneAtMapRef.current = doneAtMap
  const undoneIdsRef = useRef(undoneIds)
  undoneIdsRef.current = undoneIds
  const pendingDoneRef = useRef(new Set())
  const settledBarrierRef = useRef(new Map())
  const fallbackEpochRef = useRef(0)
  const prevCardsRef = useRef(cards)

  if (cards !== prevCardsRef.current) {
    if (typeof feedRevision !== 'number') {
      // Fail-closed: without an explicit feedRevision from useRivalFeed, any
      // cards change advances the fallback epoch instead of guessing pagination.
      fallbackEpochRef.current += 1
    }
    prevCardsRef.current = cards
  }

  const hasReadTicket = Number.isInteger(feedLoadTicket) && typeof getLatestReadTicket === 'function'
  const readTicket = hasReadTicket
    ? `ticket:${feedLoadTicket}`
    : (typeof feedRevision === 'number' ? `rev:${feedRevision}` : `fallback:${fallbackEpochRef.current}`)

  const readTicketRef = useRef(readTicket)
  readTicketRef.current = readTicket
  const hasReadTicketRef = useRef(hasReadTicket)
  hasReadTicketRef.current = hasReadTicket
  const getLatestReadTicketRef = useRef(getLatestReadTicket)
  getLatestReadTicketRef.current = getLatestReadTicket

  const currentInFlightTicket = useCallback(() => {
    if (hasReadTicketRef.current && typeof getLatestReadTicketRef.current === 'function') {
      return toTaggedTicket(getLatestReadTicketRef.current()) || readTicketRef.current
    }
    return readTicketRef.current
  }, [])

  const clearDoneNotice = useCallback(() => setDoneNotice(null), [])

  const restoreDoneSnapshot = useCallback((ticket, snapshot) => {
    if (!ticket) return
    const refreshedWhileInFlight = hasSettledReadAdvanced(readTicketRef.current, snapshot?.startBarrier)
    const nextDoneAt = refreshedWhileInFlight ? undefined : snapshot?.doneAt
    const nextUndone = refreshedWhileInFlight ? false : Boolean(snapshot?.undone)
    const nextSettledBarrier = refreshedWhileInFlight ? undefined : snapshot?.settledBarrier
    if (nextSettledBarrier !== undefined) settledBarrierRef.current.set(ticket, nextSettledBarrier)
    else settledBarrierRef.current.delete(ticket)
    setDoneAtMap((previous) => {
      const has = previous.has(ticket)
      if (!nextDoneAt) {
        if (!has) return previous
        const next = new Map(previous)
        next.delete(ticket)
        return next
      }
      if (has && previous.get(ticket) === nextDoneAt) return previous
      const next = new Map(previous)
      next.set(ticket, nextDoneAt)
      return next
    })
    setUndoneIds((previous) => {
      const has = previous.has(ticket)
      if (has === nextUndone) return previous
      const next = new Set(previous)
      if (nextUndone) next.add(ticket)
      else next.delete(ticket)
      return next
    })
  }, [])

  const applyDoneOverride = useCallback((ticket, nextDone, doneAtIso) => {
    if (!ticket) return
    setDoneAtMap((previous) => {
      const next = new Map(previous)
      if (nextDone) next.set(ticket, typeof doneAtIso === 'string' && doneAtIso ? doneAtIso : (previous.get(ticket) || new Date().toISOString()))
      else next.delete(ticket)
      return next.size === previous.size && [...next.entries()].every(([k, v]) => previous.get(k) === v) ? previous : next
    })
    setUndoneIds((previous) => {
      const next = new Set(previous)
      if (nextDone) next.delete(ticket)
      else next.add(ticket)
      return next.size === previous.size && [...next].every((id) => previous.has(id)) ? previous : next
    })
  }, [])

  const setCardDonePending = useCallback((ticket, isPending) => {
    if (!ticket) return
    if (isPending) pendingDoneRef.current.add(ticket)
    else pendingDoneRef.current.delete(ticket)
    setPendingDoneIds(new Set(pendingDoneRef.current))
  }, [])

  const handleMarkDone = useCallback(async (card) => {
    const accountId = String(card?.account_id || card?.account?.id || '')
    const postId = String(card?.post_id || card?.id || '')
    const ticket = String(card?.id || '')
    if (ticket && pendingDoneRef.current.has(ticket)) return
    const prevSnapshot = ticket ? {
      doneAt: doneAtMapRef.current.get(ticket),
      undone: undoneIdsRef.current.has(ticket),
      settledBarrier: settledBarrierRef.current.get(ticket),
      startBarrier: currentInFlightTicket(),
    } : null
    const optimisticDoneAt = typeof card?.done_at === 'string' && card.done_at ? card.done_at : new Date().toISOString()
    if (ticket) settledBarrierRef.current.delete(ticket)
    setCardDonePending(ticket, true)
    applyDoneOverride(ticket, true, optimisticDoneAt)
    if (!accountId || !postId) {
      setCardDonePending(ticket, false)
      return
    }
    try {
      const result = await markRivalPostDone(accountId, postId)
      if (result && result.ok === false) {
        restoreDoneSnapshot(ticket, prevSnapshot)
        setDoneNotice({ key: 'rivalFeed.toast.markDoneFailed' })
        return
      }
      if (typeof result?.body?.data?.done_at === 'string' && result.body.data.done_at) {
        applyDoneOverride(ticket, true, result.body.data.done_at)
      }
      if (ticket) settledBarrierRef.current.set(ticket, currentInFlightTicket())
      setDoneNotice(null)
    } catch {
      restoreDoneSnapshot(ticket, prevSnapshot)
      setDoneNotice({ key: 'rivalFeed.toast.markDoneFailed' })
    } finally {
      setCardDonePending(ticket, false)
    }
  }, [applyDoneOverride, currentInFlightTicket, restoreDoneSnapshot, setCardDonePending])

  const handleUnmarkDone = useCallback(async (card) => {
    const accountId = String(card?.account_id || card?.account?.id || '')
    const postId = String(card?.post_id || card?.id || '')
    const ticket = String(card?.id || '')
    if (ticket && pendingDoneRef.current.has(ticket)) return
    const prevSnapshot = ticket ? {
      doneAt: doneAtMapRef.current.get(ticket),
      undone: undoneIdsRef.current.has(ticket),
      settledBarrier: settledBarrierRef.current.get(ticket),
      startBarrier: currentInFlightTicket(),
    } : null
    if (ticket) settledBarrierRef.current.delete(ticket)
    setCardDonePending(ticket, true)
    applyDoneOverride(ticket, false)
    if (!accountId || !postId) {
      setCardDonePending(ticket, false)
      return
    }
    try {
      const result = await unmarkRivalPostDone(accountId, postId)
      if (result && result.ok === false) {
        restoreDoneSnapshot(ticket, prevSnapshot)
        setDoneNotice({ key: 'rivalFeed.toast.unmarkDoneFailed' })
        return
      }
      if (ticket) settledBarrierRef.current.set(ticket, currentInFlightTicket())
      setDoneNotice(null)
    } catch {
      restoreDoneSnapshot(ticket, prevSnapshot)
      setDoneNotice({ key: 'rivalFeed.toast.unmarkDoneFailed' })
    } finally {
      setCardDonePending(ticket, false)
    }
  }, [applyDoneOverride, currentInFlightTicket, restoreDoneSnapshot, setCardDonePending])

  // Retire settled overrides only after a post-settlement read finishes.
  useEffect(() => {
    const retired = new Set()
    for (const [id, barrier] of settledBarrierRef.current.entries()) {
      if (!pendingDoneRef.current.has(id) && hasSettledReadAdvanced(readTicket, barrier)) {
        retired.add(id)
      }
    }
    for (const id of retired) settledBarrierRef.current.delete(id)
    if (retired.size === 0) return
    setDoneAtMap((previous) => {
      if (previous.size === 0) return previous
      let changed = false
      const next = new Map()
      for (const [id, ts] of previous.entries()) {
        if (retired.has(id)) changed = true
        else next.set(id, ts)
      }
      return changed ? next : previous
    })
    setUndoneIds((previous) => {
      if (previous.size === 0) return previous
      let changed = false
      const next = new Set()
      for (const id of previous) {
        if (retired.has(id)) changed = true
        else next.add(id)
      }
      return changed ? next : previous
    })
  }, [cards, readTicket])

  const timelineCards = useMemo(() => {
    if (doneAtMap.size === 0 && undoneIds.size === 0) return cards
    return cards.map((card) => {
      const ticket = String(card?.id ?? '')
      if (!pendingDoneRef.current.has(ticket) && settledBarrierRef.current.has(ticket) && hasSettledReadAdvanced(readTicket, settledBarrierRef.current.get(ticket))) {
        return card
      }
      if (undoneIds.has(ticket)) {
        return {
          ...card,
          done: false,
          done_at: null,
          state: card?.in_library ? 'replicated' : undefined,
        }
      }
      if (doneAtMap.has(ticket)) {
        return { ...card, done: true, done_at: card?.done_at || doneAtMap.get(ticket), state: 'done' }
      }
      return card
    })
  }, [cards, readTicket, doneAtMap, undoneIds])

  return {
    timelineCards,
    pendingDoneIds,
    doneNotice,
    clearDoneNotice,
    handleMarkDone,
    handleUnmarkDone,
  }
}
