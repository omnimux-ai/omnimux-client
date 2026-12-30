import { createElement, useEffect, useState } from 'react'
import { createBotClient, bindComposerBlocks, ownSession } from './store.js'
import { BotDetailsAction, BotTree } from './tree.jsx'
import { GroupComposerReplyPicker } from './GroupReplyPicker.jsx'
import { GroupMentionButton, GroupStopButton, ROOM_MEMBER_TRIGGER_NAME, createRoomMemberTriggerSource } from './RoomMentionTrigger.jsx'
import { BotComposerModelPill, TaskActionDock, TaskHeaderBar } from './TaskHeaderBar.jsx'
import { NS, zh, en } from './locales.js'
import { bindBotConversationPresentation } from './conversation-presentation.js'
import { ensureWoolFilterDefs } from './wool-filters.js'
import styles from './styles.css'

const BOT_TOOLVIEW_KEYS = Object.freeze([
  'omnimux_bot_create',
  'omnimux_bot_delegate',
  'omnimux_bot_start_task',
  'omnimux_bot_remember',
  'omnimux_bot_forget',
  'omnimux_bot_recall',
  'omnimux_bot_group_create',
  'omnimux_bot_group_post',
])

let cachedStagePromise = null
let cachedStageModule = null
function loadStageChunk() {
  if (cachedStageModule) return Promise.resolve(cachedStageModule)
  if (!cachedStagePromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error('omnimux-bots: lazy chunk loader unavailable'))
    cachedStagePromise = Promise.resolve()
      .then(() => loader('./client.stage.js'))
      .then((mod) => { cachedStageModule = mod; return mod })
      .catch((err) => { cachedStagePromise = null; throw err })
  }
  return cachedStagePromise
}

function makeLazyView(exportName, { fallback = false } = {}) {
  return function LazyBotsView(props) {
    const [state, setState] = useState(() => ({ mod: cachedStageModule, error: null }))
    const [attempt, setAttempt] = useState(0)
    useEffect(() => {
      if (state.mod) return undefined
      let cancelled = false
      loadStageChunk()
        .then((mod) => { if (!cancelled) setState({ mod, error: null }) })
        .catch((error) => { if (!cancelled) setState({ mod: null, error }) })
      return () => { cancelled = true }
    }, [state.mod, attempt])
    const Comp = state.mod?.[exportName]
    if (!Comp) {
      if (!fallback) return null
      return createElement(
        'div',
        { role: state.error ? 'alert' : 'status', style: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', height: '100%', color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-base)' } },
        state.error
          ? [createElement('span', { key: 'm' }, '加载失败'), createElement('button', { key: 'r', type: 'button', onClick: () => { setState({ mod: null, error: null }); setAttempt((n) => n + 1) } }, '重试')]
          : null,
      )
    }
    return createElement(Comp, props)
  }
}

const LazyBotInspector = makeLazyView('BotInspector', { fallback: true })
const LazyGroupChatView = makeLazyView('GroupChatView', { fallback: true })
const LazyRoomConversationHost = makeLazyView('RoomConversationHost')
const LazyRoomComposerApprovalDock = makeLazyView('RoomComposerApprovalDock')
const LazyLocalAgentsPanel = makeLazyView('LocalAgentsPanel', { fallback: true })
const LazyBotToolView = makeLazyView('BotToolView')

function registerBotToolViews(ctx, { client, openSession, openRoom } = {}) {
  if (!ctx?.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') return []
  const disposers = []
  for (const key of BOT_TOOLVIEW_KEYS) {
    const stop = ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        {
          name: 'tool.call.toolview',
          key,
          id: key,
          locale: NS,
          inject: () => ({
            botsClient: client,
            hooks: client ? { bots: client } : undefined,
            openSession,
            openRoom,
          }),
        },
        LazyBotToolView,
      ),
    )
    if (typeof stop === 'function') disposers.push(stop)
  }
  return disposers
}

export const name = 'omnimux-bots'
export const inject = ['slots', 'locale', 'uiWorkspace', 'omnimuxHubEventClient']
const TAB = 'omnimux-bot-details'
const TASK_HEADER_SLOT_ID = 'omnimux-bot-tasks'
const TASK_DOCK_SLOT_ID = 'omnimux-bot-dock'
const BOT_LOCAL_MODEL_SLOT_ID = 'omnimux-bot-local-model'
const ROOM_PANEL_ID = 'omnimux-bots:room'

export function apply(ctx) {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'omnimux-bots: translations')
  ctx.effect(() => {
    const el = document.createElement('style')
    el.textContent = styles
    document.head.append(el)
    return () => el.remove()
  }, 'omnimux-bots: styles')
  ctx.effect(() => ensureWoolFilterDefs(document, { managed: true }), 'omnimux-bots: wool filter defs')
  const client = createBotClient({ fetcher: globalThis.fetch, events: ctx.omnimuxHubEventClient })
  const dispose = ctx.reflect.provide('omnimuxBotsClient', client)
  ctx.effect(() => () => {
    client.dispose()
    void dispose()
  }, 'omnimux-bots: client store')

  let panelState = { activePanelId: null }
  const panelListeners = new Set()
  const panelBridge = {
    getSnapshot: () => panelState,
    subscribe(listener) {
      panelListeners.add(listener)
      return () => panelListeners.delete(listener)
    },
  }
  let layoutRef
  function updatePanelState(next) {
    const nextId = next?.activePanelId ?? null
    if (panelState.activePanelId === nextId) return
    panelState = { activePanelId: nextId }
    for (const listener of panelListeners) listener()
  }
  ctx.inject(['layout'], scope => {
    if (!scope?.layout) return
    layoutRef = scope.layout
    const sync = () => updatePanelState(scope.layout.panelInfo?.getSnapshot?.())
    sync()
    const unsubscribe = scope.layout.panelInfo?.subscribe?.(sync)
    scope.effect(() => () => {
      if (typeof unsubscribe === 'function') unsubscribe()
      if (layoutRef === scope.layout) layoutRef = undefined
    }, 'omnimux-bots: layout panelInfo')
  })

  // The roster can restore before the Host session list. Workspace owns the
  // retry so its automatic startup navigation can wait for this selection.
  function openSession(sessionId) {
    const workspace = ctx.uiWorkspace
    try {
      return workspace.openSession(sessionId)
    } catch (error) {
      if (error?.message !== 'sessions.retain: unknown session ' + sessionId
        || typeof workspace.openSessionAfterCatalogRefresh !== 'function') throw error
    }
    return workspace.openSessionAfterCatalogRefresh(sessionId).then(result => {
      if (result === 'unavailable') ctx.get('contextMenus')?.notify(t('unavailable'))
      return result === 'opened'
    })
  }
  const openWorkspace = (workspaceId, adopt) => ctx.uiWorkspace?.openWorkspace?.(workspaceId, adopt)
  let sessionsSnapshot = null
  const sessionsListeners = new Set()
  const sessionsBridge = {
    getSnapshot: () => sessionsSnapshot,
    subscribe(listener) {
      sessionsListeners.add(listener)
      return () => sessionsListeners.delete(listener)
    },
  }
  function updateSessionsSnapshot(next) {
    const resolved = next ?? null
    if (sessionsSnapshot === resolved) return
    sessionsSnapshot = resolved
    for (const listener of sessionsListeners) listener()
  }
  const inputTriggersRef = { current: null }
  ctx.inject(['sessions'], scope => {
    updateSessionsSnapshot(scope.sessions)
    scope.effect(() => () => {
      if (sessionsSnapshot === (scope.sessions ?? null)) updateSessionsSnapshot(null)
    }, 'omnimux-bots: sessions ref')
  })
  ctx.inject(['inputTriggers'], scope => {
    inputTriggersRef.current = scope.inputTriggers ?? null
    const source = createRoomMemberTriggerSource({ client, t })
    scope.effect(() => {
      const unregister = scope.inputTriggers?.registerSource?.(source)
      return () => {
        if (typeof unregister === 'function') unregister()
        if (inputTriggersRef.current === (scope.inputTriggers ?? null)) {
          inputTriggersRef.current = null
        }
      }
    }, 'omnimux-bots: room mention trigger source')
  })
  const toggleRoomMemberMenu = (sessionId, hit = {}) => {
    const sessions = sessionsBridge.getSnapshot() ?? ctx.get?.('sessions')
    const triggers = inputTriggersRef.current ?? ctx.get?.('inputTriggers')
    if (!sessions || !triggers || !sessionId) return false
    const actx = sessions.scope?.(sessionId)
    if (!actx) return false
    const ctrl = triggers.sessionOf?.(actx)
    if (!ctrl || typeof ctrl.toggleSource !== 'function') return false
    ctrl.toggleSource(ROOM_MEMBER_TRIGGER_NAME, {
      trigger: '@',
      query: '',
      quoted: false,
      position: hit.position ?? 'inline',
      span: {
        start: hit.start ?? 0,
        end: hit.end ?? 0,
        draftRev: hit.draftRev ?? 0,
      },
    })
    return true
  }
  const openRoom = roomId => {
    if (roomId) client.setActiveRoomId(roomId)
    layoutRef?.selectPanel?.(ROOM_PANEL_ID)
  }
  const closeRoom = () => {
    layoutRef?.selectPanel?.(null)
  }
  const injectData = () => ({
    hooks: { bots: client, panelInfo: panelBridge },
    botsClient: client,
    panelBridge,
    run: client.run,
    refresh: client.refresh,
    readCatalogs: client.readCatalogs,
    createGroup: client.createGroup,
    sessionsBridge,
    getSessions: () => sessionsBridge.getSnapshot() ?? ctx.get?.('sessions'),
    openWorkspace,
    openSession,
    openRoom,
    closeRoom,
  })
  ctx.effect(() => ctx.slots.inject('omnimux.bots.tree', () => ctx.slots.register({
    name: 'omnimux.bots.tree', id: 'omnimux-bots', locale: NS, inject: injectData,
  }, BotTree)), 'omnimux-bots: sidebar tree')
  ctx.effect(() => ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
    name: 'plugins.detail.section', id: 'omnimux-bots:local-agents', locale: NS, inject: injectData,
  }, LazyLocalAgentsPanel)), 'omnimux-bots: local agents plugin detail')
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: ROOM_PANEL_ID,
    id: ROOM_PANEL_ID,
    locale: NS,
    children: {
      'omnimux-bots.room.conversation': { kind: 'single', scope: 'session' },
    },
    inject: injectData,
  }, LazyGroupChatView)), 'omnimux-bots: group chat main view')
  ctx.effect(() => ctx.slots.inject('omnimux-bots.room.conversation', () => ctx.slots.register({
    name: 'omnimux-bots.room.conversation',
    id: 'omnimux-bots-room-conversation',
    locale: NS,
    inject: () => ({ openWorkspace }),
  }, LazyRoomConversationHost)), 'omnimux-bots: room native conversation host')
  ctx.effect(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: 'omnimux-bots-room-mention',
    order: 15,
    locale: NS,
    inject: sessionId => ({
      hooks: { bots: client },
      botsClient: client,
      sessionId,
      toggleRoomMemberMenu,
    }),
  }, GroupMentionButton)), 'omnimux-bots: room mention button')
  ctx.effect(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: 'omnimux-bots-room-reply-picker',
    order: 18,
    locale: NS,
    inject: sessionId => ({
      hooks: { bots: client },
      botsClient: client,
      sessionId,
    }),
  }, GroupComposerReplyPicker)), 'omnimux-bots: room reply picker')
  ctx.effect(() => ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right',
    id: 'omnimux-bots-room-stop',
    order: 5,
    locale: NS,
    inject: sessionId => ({
      hooks: { bots: client },
      botsClient: client,
      sessionId,
    }),
  }, GroupStopButton)), 'omnimux-bots: room stop button')
  ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities',
    id: TASK_HEADER_SLOT_ID,
    order: 20,
    locale: NS,
    inject: sessionId => ({
      hooks: { bots: client },
      botsClient: client,
      sessionId,
      openSession,
    }),
  }, TaskHeaderBar)), 'omnimux-bots: task header bar')
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'omnimux-bots-room-approval-dock',
    order: 15,
    locale: NS,
    inject: sessionId => ({
      hooks: { bots: client },
      botsClient: client,
      sessionId,
    }),
  }, LazyRoomComposerApprovalDock)), 'omnimux-bots: room approval dock')
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: TASK_DOCK_SLOT_ID,
    order: 20,
    locale: NS,
    inject: sessionId => ({
      hooks: { bots: client },
      botsClient: client,
      sessionId,
      openSession,
    }),
  }, TaskActionDock)), 'omnimux-bots: task action dock')
  ctx.effect(() => {
    const disposers = registerBotToolViews(ctx, { client, openSession, openRoom })
    return () => {
      for (const dispose of disposers) {
        try { dispose() } catch {}
      }
    }
  }, 'omnimux-bots: in-chat bot tool views')
  ctx.inject(['conversation'], scope => {
    scope.effect(() => bindComposerBlocks(
      client,
      scope.conversation.blocks,
      scope.locale,
      () => t('blocked'),
      () => t('readOnlyWindowHint'),
    ), 'omnimux-bots: composer blocks')
  })
  ctx.inject(['uiConversation', 'sessions', 'sidebarRight'], scope => {
    scope.effect(() => bindBotConversationPresentation(client, {
      uiConversation: scope.uiConversation,
      sessions: scope.sessions,
      sidebarRight: scope.sidebarRight,
      uiSession: scope.get?.('uiSession') ?? ctx.get?.('uiSession'),
    }), 'omnimux-bots: native conversation presentation')
  })
  ctx.inject(['sidebarRight', 'sidebarRightTabs'], scope => {
    const sidebar = scope.sidebarRight
    let pendingDetails
    function showDetails(sessionId) {
      if (sidebar.mounted.getSnapshot() !== sessionId || !ownSession(client.getSnapshot().bots, sessionId)) return
      sidebar.openContent(TAB, { sessionId }, { key: sessionId, destination: 'sidebar' })
    }
    function navigate(sessionId, { details, from } = {}) {
      const mounted = sidebar.mounted.getSnapshot()
      if (mounted === sessionId || (from !== undefined && mounted != null && mounted !== '' && mounted !== from)) return
      const pending = details ? { from, sessionId } : undefined
      pendingDetails = pending
      const recovery = openSession(sessionId)
      if (pending && recovery) void recovery.then(opened => {
        if (!opened && pendingDetails === pending) pendingDetails = undefined
      })
    }
    function revealPendingDetails(sessionId) {
      if (pendingDetails?.sessionId !== sessionId || sidebar.mounted.getSnapshot() !== sessionId) return
      if (!ownSession(client.getSnapshot().bots, sessionId)) return
      pendingDetails = undefined
      showDetails(sessionId)
    }
    scope.effect(() => sidebar.mounted.subscribe(() => {
      const id = sidebar.mounted.getSnapshot()
      if (pendingDetails && id != null && id !== '' && id !== pendingDetails.sessionId && id !== pendingDetails.from) {
        pendingDetails = undefined
      }
    }), 'omnimux-bots: pending inspector navigation')
    scope.effect(() => scope.sidebarRightTabs.register({ id: TAB, kind: TAB, title: () => t('details') }), 'omnimux-bots: inspector type')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: TAB, locale: NS, inject: () => ({ ...injectData(), openSession: navigate }),
    }, LazyBotInspector)), 'omnimux-bots: inspector body')
    scope.effect(() => scope.slots.inject('conversation.session.header.actions', () => scope.slots.register({
      name: 'conversation.session.header.actions', id: TAB, locale: NS,
      inject: sessionId => ({
        hooks: { bots: client }, botsClient: client, sessionId, openDetails: () => showDetails(sessionId), revealPendingDetails,
      }),
    }, BotDetailsAction)), 'omnimux-bots: conversation action')
    scope.effect(() => scope.slots.inject('conversation.input.right', () => scope.slots.register({
      name: 'conversation.input.right',
      id: BOT_LOCAL_MODEL_SLOT_ID,
      order: 10,
      locale: NS,
      inject: sessionId => ({
        hooks: { bots: client },
        botsClient: client,
        sessionId,
        openDetails: () => showDetails(sessionId),
      }),
    }, BotComposerModelPill)), 'omnimux-bots: composer local model pill')
  })
}
