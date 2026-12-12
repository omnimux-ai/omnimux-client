import { clipContextFromEnvelope } from '../../workbench/contract.js'
import { resolveClipMentionEntity } from './clipMentionSource.ts'
import { COMPOSER_EDITOR_SELECTOR, focusEditorElement } from '@omnimux/client-shared/focus-editor'

const COMPOSER_SEAT = '[data-composer-seat]'
const COMPOSER_CARD = '[data-composer-card]'
const EDITABLE = '[contenteditable="true"], textarea:enabled:not([readonly]), input:enabled:not([readonly])'
const FOCUS_ATTR = 'data-omnimux-clip-focus'
const MOUNT_WAIT_MS = 2000
const FOCUS_MS = 700
const MENTION_TTL_MS = 15_000
const FREEZE_TTL_MS = 15_000
const MAX_MENTIONS = 12

function mentionKey(entity) {
  return `${entity.kind}:${entity.id || entity.label}`
}

/** Clip supplies the active editor identity. Workbench owns the projection and Composer placement. */
export function createClipComposer(win, workbench) {
  const { document } = win
  const anchors = new Map()
  const listeners = new Set()
  const serializedMentions = new Map()
  const turnFreezes = new Map()
  let request = null
  let snapshot = null
  let pinned = false
  let pinnedClip = null
  let bypassOverride = false
  let freezeSeq = 0
  let stopWaiting, stopFocus

  function readLiveClip(expectedSessionId) {
    bypassOverride = true
    try {
      const envelope = workbench.getUiContext?.()
      if (expectedSessionId && envelope?.sessionId !== expectedSessionId) return null
      return clipContextFromEnvelope(envelope)
    } finally {
      bypassOverride = false
    }
  }

  function publish(value) {
    if (value === snapshot) return
    snapshot = value
    for (const notify of listeners) notify()
  }

  function clear() {
    stopWaiting?.()
    stopFocus?.()
    request?.signal.removeEventListener('abort', clear)
    request = null
    pinned = false
    pinnedClip = null
    publish(null)
  }

  function pruneMentions(sessionId, now = Date.now()) {
    const entries = serializedMentions.get(sessionId)
    if (!entries) return []
    const valid = entries.filter(item => now - item.recordedAt <= MENTION_TTL_MS)
    if (valid.length) serializedMentions.set(sessionId, valid)
    else serializedMentions.delete(sessionId)
    return valid
  }

  function recordSerializedMention(sessionId, entity) {
    if (!sessionId || sessionId === 'default' || !entity || typeof entity !== 'object') return
    const now = Date.now()
    const key = mentionKey(entity)
    const activeTurn = turnFreezes.get(sessionId)
    if (activeTurn && activeTurn.expiresAt > now && (now - activeTurn.createdAt) <= 1000) {
      const existing = Array.isArray(activeTurn.clip.mentions) ? activeTurn.clip.mentions : []
      if (!existing.some(item => mentionKey(item) === key) && existing.length < MAX_MENTIONS) {
        activeTurn.clip = { ...activeTurn.clip, mentions: [...existing, entity] }
      }
      return
    }
    const valid = pruneMentions(sessionId, now)
    const next = [...valid.filter(item => mentionKey(item.entity) !== key), { entity, recordedAt: now }].slice(-MAX_MENTIONS)
    serializedMentions.set(sessionId, next)
  }

  function freezeForSubmit(sessionId, { occurrences = [] } = {}) {
    if (!sessionId || sessionId === 'default' || sessionId !== workbench.getCurrentSessionId()) return null
    const now = Date.now()
    const catalog = workbench.getClipMentionCatalog?.(sessionId)
    const merged = new Map()
    if (Array.isArray(occurrences)) {
      for (const occ of occurrences) {
        if (occ?.source !== 'clip' || typeof occ.ref !== 'string') continue
        const resolved = resolveClipMentionEntity(catalog, occ.ref)
        if (resolved) merged.set(mentionKey(resolved), resolved)
      }
    }
    for (const item of pruneMentions(sessionId, now)) {
      const key = mentionKey(item.entity)
      if (!merged.has(key)) merged.set(key, item.entity)
    }
    const mentions = [...merged.values()].slice(0, MAX_MENTIONS)

    let baseClip = null
    if (pinned && pinnedClip && request?.sessionId === sessionId) {
      baseClip = pinnedClip
    } else {
      baseClip = readLiveClip(sessionId)
      if (!baseClip && request?.sessionId === sessionId) baseClip = request.clip
    }
    if (!baseClip) return null

    const token = ++freezeSeq
    const frozenClip = {
      ...baseClip,
      frozen: true,
      frozenAt: now,
      ...(mentions.length ? { mentions } : {}),
    }
    turnFreezes.set(sessionId, { token, clip: frozenClip, createdAt: now, expiresAt: now + FREEZE_TTL_MS })
    serializedMentions.delete(sessionId)
    return { token, clip: frozenClip }
  }

  function provideOverride(sessionId) {
    if (bypassOverride) return null
    const now = Date.now()
    const turn = turnFreezes.get(sessionId)
    if (turn) {
      if (turn.expiresAt > now) {
        return { clip: turn.clip, turnFreezeToken: turn.token }
      }
      turnFreezes.delete(sessionId)
    }
    if (pinned && pinnedClip && request?.sessionId === sessionId) {
      return { clip: { ...pinnedClip, frozen: true } }
    }
    return null
  }

  function consumeTurnFreeze(token) {
    for (const [sid, entry] of turnFreezes.entries()) {
      if (entry.token === token) {
        turnFreezes.delete(sid)
        return true
      }
    }
    return false
  }

  function focus(card) {
    stopFocus?.()
    focusEditorElement(card)
    if (!card.contains(document.activeElement)) return
    card.setAttribute(FOCUS_ATTR, '')
    const timer = win.setTimeout(() => stopFocus?.(), FOCUS_MS)
    stopFocus = () => {
      win.clearTimeout(timer)
      card.removeAttribute(FOCUS_ATTR)
      stopFocus = undefined
    }
  }

  function place() {
    if (!request) return false
    if (workbench.getCurrentSessionId() !== request.sessionId) {
      clear()
      return false
    }
    const candidates = []
    for (const [anchor, sessionId] of anchors) {
      if (sessionId !== request.sessionId || !anchor.isConnected) continue
      const card = anchor.closest(COMPOSER_CARD)
      if (!card?.closest(COMPOSER_SEAT) || card.closest('[hidden], [inert], [aria-hidden="true"]')) continue
      const editor = card.querySelector(COMPOSER_EDITOR_SELECTOR)
      if (!editor?.matches(EDITABLE) || editor.getAttribute('aria-disabled') === 'true') continue
      if (editor.getClientRects().length && win.getComputedStyle(editor).visibility === 'visible') candidates.push({ anchor, card })
    }
    if (candidates.length !== 1) return false
    const { anchor, card } = candidates[0]
    stopWaiting?.()
    publish({ anchor, clip: pinned && pinnedClip ? pinnedClip : request.clip, pinned })
    focus(card)
    return true
  }

  function refreshLive(sessionId) {
    if (!request || !snapshot || request.sessionId !== sessionId || pinned) return
    if (workbench.getCurrentSessionId() !== sessionId) return
    const liveClip = readLiveClip(sessionId)
    if (!liveClip) return
    request = { ...request, clip: liveClip }
    publish({ anchor: snapshot.anchor, clip: liveClip, pinned: false })
  }

  function attachClipContext({ sessionId, editorInstanceId, signal }) {
    if (!sessionId || sessionId === 'default' || !editorInstanceId || !signal || signal.aborted
      || sessionId !== workbench.getCurrentSessionId()) return
    bypassOverride = true
    let envelope
    let clip
    try {
      envelope = workbench.getUiContext()
      const source = envelope.view?.extra?.clip
      if (envelope.sessionId !== sessionId || source?.editorInstanceId !== editorInstanceId || source.conflict) return
      clip = clipContextFromEnvelope(envelope)
    } finally {
      bypassOverride = false
    }
    if (!clip) return

    stopWaiting?.()
    request?.signal.removeEventListener('abort', clear)
    request = { sessionId, signal, clip }
    pinned = false
    pinnedClip = null
    signal.addEventListener('abort', clear, { once: true })
    if (place() || !request) return
    publish(null)
    const observer = new win.MutationObserver(place)
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'hidden', 'inert', 'style', 'aria-hidden', 'aria-disabled', 'contenteditable', 'disabled', 'readonly',
        'data-phase', 'data-sidebar-right-panel', 'data-omnimux-conversation-collapsed'],
    })
    const timer = win.setTimeout(clear, MOUNT_WAIT_MS)
    stopWaiting = () => {
      win.clearTimeout(timer)
      observer.disconnect()
      stopWaiting = undefined
    }
  }

  return {
    install() {
      workbench.attachClipContext = attachClipContext
      const stopOverride = workbench.setClipContextOverrideProvider?.(provideOverride, consumeTurnFreeze)
      const stopCatalogWatch = workbench.subscribeClipContextChanged?.(sid => refreshLive(sid))
      const stop = workbench.subscribe(() => {
        if (request && workbench.getCurrentSessionId() !== request.sessionId) clear()
      })
      return () => {
        stop()
        stopOverride?.()
        stopCatalogWatch?.()
        turnFreezes.clear()
        serializedMentions.clear()
        clear()
        if (workbench.attachClipContext === attachClipContext) delete workbench.attachClipContext
      }
    },
    subscribe(notify) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
    getSnapshot: () => snapshot,
    register(anchor, sessionId) {
      anchors.set(anchor, sessionId)
      if (stopWaiting) place()
      return () => {
        anchors.delete(anchor)
        if (snapshot?.anchor === anchor) clear()
      }
    },
    togglePin(anchor) {
      if (!snapshot || snapshot.anchor !== anchor || !request) return false
      if (!pinned) {
        const currentClip = readLiveClip(request.sessionId) ?? snapshot.clip
        pinned = true
        pinnedClip = { ...currentClip, frozen: true, frozenAt: Date.now() }
        publish({ anchor, clip: pinnedClip, pinned: true })
      } else {
        pinned = false
        pinnedClip = null
        const liveClip = readLiveClip(request.sessionId) ?? request.clip
        request = { ...request, clip: liveClip }
        publish({ anchor, clip: liveClip, pinned: false })
      }
      return pinned
    },
    recordSerializedMention,
    freezeForSubmit,
    dismiss(anchor) {
      if (snapshot?.anchor !== anchor) return
      clear()
      focusEditorElement(anchor.closest(COMPOSER_CARD))
    },
  }
}
