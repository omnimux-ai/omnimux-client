import { ownSession } from './store.js'

export const BOT_ACTIVE_VIEW_TARGET = 'omnimux-bot-conversation'

const botThreadView = {
  target: BOT_ACTIVE_VIEW_TARGET,
  create: () => ({ empty: false, replace: () => true, apply: () => true }),
  isActive: visible => visible === true,
}

const NOOP = () => {}

function collectTeamSessions(snapshot) {
  const bots = Array.isArray(snapshot?.bots) ? snapshot.bots : []
  const rooms = Array.isArray(snapshot?.rooms) ? snapshot.rooms : []
  const allTeamIds = new Set()
  const retainCandidateIds = new Set()
  for (const bot of bots) {
    if (bot?.sessionId) {
      allTeamIds.add(bot.sessionId)
      retainCandidateIds.add(bot.sessionId)
    }
    for (const seg of bot?.segments ?? []) {
      if (seg?.sessionId) allTeamIds.add(seg.sessionId)
    }
    for (const task of bot?.tasks ?? []) {
      if (task?.sessionId) {
        allTeamIds.add(task.sessionId)
        if (task.status !== 'done' && task.status !== 'failed' && task.status !== 'stopped') {
          retainCandidateIds.add(task.sessionId)
        }
      }
      for (const seg of task?.segments ?? []) {
        if (seg?.sessionId) allTeamIds.add(seg.sessionId)
      }
    }
  }
  for (const room of rooms) {
    if (room?.sessionId) {
      allTeamIds.add(room.sessionId)
      retainCandidateIds.add(room.sessionId)
    }
    for (const part of room?.parts ?? []) {
      if (part?.sessionId) allTeamIds.add(part.sessionId)
    }
    for (const sid of Object.values(room?.sessions ?? {})) {
      if (sid) {
        allTeamIds.add(sid)
        retainCandidateIds.add(sid)
      }
    }
    for (const segList of Object.values(room?.segments ?? {})) {
      for (const seg of Array.isArray(segList) ? segList : []) {
        if (seg?.sessionId) allTeamIds.add(seg.sessionId)
      }
    }
  }
  return { bots, allTeamIds, retainCandidateIds }
}

/**
 * Keep the native composer active for provisioned Bot and group sessions,
 * including blank `/new-part` threads backed by custom working folders
 * outside registered DSH workspaces and late-bound retained sessions.
 */
export function bindBotConversationPresentation(client, { uiConversation, sessions, sidebarRight, uiSession }) {
  const { mounted } = sidebarRight
  const unregisterView = uiConversation.views.register(botThreadView)
  const activated = new WeakSet()
  const sessionUnsubs = new Map()
  const retainUnsubs = new Map()
  let disposed = false

  function stopWatchingSession(sessionId) {
    const entry = sessionUnsubs.get(sessionId)
    if (entry !== undefined) {
      sessionUnsubs.delete(sessionId)
      entry.off()
    }
  }

  function stopWatchingRetain(sessionId) {
    const off = retainUnsubs.get(sessionId)
    if (off !== undefined) {
      retainUnsubs.delete(sessionId)
      off()
    }
  }

  function activateBinding(binding) {
    activated.add(binding)
    try {
      uiConversation.binding(binding).activate(botThreadView.target)
    } catch (error) {
      activated.delete(binding)
      throw error
    }
  }

  function activateIfEligible(sessionId, row, { isMounted }) {
    if (disposed || !sessionId) return false
    let binding
    try {
      binding = sessions.binding(sessionId)
    } catch {
      return false
    }
    if (binding?.sessionId !== sessionId) return false
    const existingWatch = sessionUnsubs.get(sessionId)
    if (existingWatch !== undefined && existingWatch.binding !== binding) {
      stopWatchingSession(sessionId)
    }
    if (activated.has(binding)) {
      stopWatchingSession(sessionId)
      return true
    }
    const hasSessionSnap = typeof binding.session?.getSnapshot === 'function'
    if (!hasSessionSnap) {
      if (isMounted) activateBinding(binding)
      return true
    }
    const snap = binding.session.getSnapshot()
    const isBlank = row?.blank === true || (snap?.blank === true && snap?.openState === 'open')
    if (isMounted || isBlank) {
      stopWatchingSession(sessionId)
      activateBinding(binding)
      return true
    }
    const unsettled = snap?.openState === 'cold' || snap?.openState === 'loading' || snap?.openState === 'error'
    if (unsettled && typeof binding.session?.subscribe === 'function' && !sessionUnsubs.has(sessionId)) {
      const off = binding.session.subscribe(() => {
        if (disposed || sessionUnsubs.get(sessionId)?.binding !== binding) return
        const latest = binding.session?.getSnapshot?.()
        if (latest?.openState === 'open' || latest?.blank === true) {
          stopWatchingSession(sessionId)
          if (latest?.blank === true && !activated.has(binding)) {
            activateBinding(binding)
          }
        }
      })
      if (typeof off === 'function') sessionUnsubs.set(sessionId, { binding, off })
    }
    return true
  }

  function sync() {
    if (disposed) return
    const clientSnap = client.getSnapshot()
    const { bots, allTeamIds, retainCandidateIds } = collectTeamSessions(clientSnap)
    const listSnap = sessions.list?.getSnapshot?.() ?? {}
    const byId = listSnap.byId ?? {}
    const mountedId = mounted.getSnapshot()

    const candidateIds = new Set(retainCandidateIds)
    if (mountedId !== undefined && mountedId !== null && mountedId !== '' && (ownSession(bots, mountedId) || allTeamIds.has(mountedId))) {
      candidateIds.add(mountedId)
    }
    for (const [id, row] of Object.entries(byId)) {
      if (row?.blank === true && (ownSession(bots, id) || allTeamIds.has(id))) {
        candidateIds.add(id)
        retainCandidateIds.add(id)
      }
    }

    const activeIds = new Set()
    const wantedRetainIds = new Set()
    for (const id of candidateIds) {
      const isMounted = id === mountedId
      const bound = activateIfEligible(id, byId[id], { isMounted })
      if (!bound) {
        if (retainCandidateIds.has(id) && typeof sessions.retainInfo === 'function') {
          wantedRetainIds.add(id)
          if (!retainUnsubs.has(id)) {
            let off
            try {
              off = sessions.retainInfo(id)?.subscribe?.(sync)
            } catch {
              off = undefined
            }
            if (typeof off === 'function') retainUnsubs.set(id, off)
          }
        }
        continue
      }
      stopWatchingRetain(id)
      activeIds.add(id)
    }
    for (const id of Array.from(retainUnsubs.keys())) {
      if (!wantedRetainIds.has(id)) stopWatchingRetain(id)
    }
    for (const id of Array.from(sessionUnsubs.keys())) {
      if (!activeIds.has(id)) stopWatchingSession(id)
    }
  }

  const subscriptions = []
  function dispose() {
    if (disposed) return
    disposed = true
    for (const unsubscribe of subscriptions) unsubscribe()
    for (const id of Array.from(retainUnsubs.keys())) stopWatchingRetain(id)
    for (const id of Array.from(sessionUnsubs.keys())) stopWatchingSession(id)
    unregisterView()
  }
  try {
    const sources = [client, mounted, sessions.list, uiSession?.adapter?.current].filter(
      src => typeof src?.subscribe === 'function',
    )
    for (const source of sources) subscriptions.push(source.subscribe(sync) ?? NOOP)
    sync()
  } catch (error) {
    dispose()
    throw error
  }
  return dispose
}
