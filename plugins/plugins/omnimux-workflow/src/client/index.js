/** Client half: locale dictionaries, sidebar「项目」row,
 *  the project library tab, and the
 *  project-session canvas tab on native ui-sidebar-right. */
import { createElement, useEffect, useState } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'
import '../shared/validation/installLineConstraintResolver.ts'
import { NS, en, zh } from './locales.js'
import { mountSidebarEntry, WORKFLOW_LIBRARY_TAB_ID } from './sidebar-entry.js'
import {
  activateProjectCanvas,
  bindNativeSidebar,
  APP_TAB_ID,
  CANVAS_SENTINEL_PATH,
  CANVAS_TAB_ID,
} from './projects/projectCanvas.js'
import { createClipMediaReturn } from './projects/clipMediaReturn.js'
import { installWorkflowGlobal } from './projects/workflow-global.js'
import { createWorkspaceContextStore } from './projects/workspace-context.js'

let cachedStagePromise = null
let cachedStageModule = null
function loadStageChunk() {
  if (cachedStageModule) return Promise.resolve(cachedStageModule)
  if (!cachedStagePromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error('omnimux-workflow: lazy chunk loader unavailable'))
    cachedStagePromise = Promise.resolve()
      .then(() => loader('./client.stage.js'))
      .then((mod) => { cachedStageModule = mod; return mod })
      .catch((err) => { cachedStagePromise = null; throw err })
  }
  return cachedStagePromise
}

function makeLazyView(exportName) {
  return function LazyWorkflowView(props) {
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

const LazyProjectLibraryPage = makeLazyView('ProjectLibraryPage')
const LazyCanvasTab = makeLazyView('CanvasTab')
const LazyAppTab = makeLazyView('AppTab')

export const name = 'omnimux-workflow'
export const inject = ['locale', 'sessions', 'workspaces', 'layout']

function readForegroundSessionId(sessions, sidebarRight) {
  try {
    const mounted = sidebarRight?.mounted?.getSnapshot?.()
    if (typeof mounted === 'string' && mounted) return mounted
  } catch (error) {
    console.debug('[omnimux-workflow] foreground mounted read failed', error)
  }
  try {
    const current = sessions?.list?.getSnapshot?.()?.current
    return typeof current === 'string' && current ? current : undefined
  } catch (error) {
    console.debug('[omnimux-workflow] foreground current read failed', error)
    return undefined
  }
}

function findSessionCanvasTabId(sidebarRight, sessionId) {
  try {
    const openTabs = sidebarRight?.openTabs?.getSnapshot?.()
    if (!Array.isArray(openTabs)) return undefined
    return openTabs.find((row) => row?.sessionId === sessionId && row?.kind === CANVAS_TAB_ID)?.tabId
  } catch (error) {
    console.debug('[omnimux-workflow] openTabs snapshot unavailable', error)
    return undefined
  }
}

function mountSessionPageEventBridge({
  workspaceContext,
  sessions,
  layout,
  getSessionNavigation,
  getSidebarRight,
  getSidebarRightTabs,
  t,
}) {
  let stopped = false
  let unsubscribe = null
  let retryTimer = null
  const queuedBackgroundSessions = new Set()

  const onSessionPageChanged = (event) => {
    const payload = event?.payload
    if (!payload || typeof payload !== 'object') return
    const targetSessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
    const canvasWorkspaceId = typeof payload.canvasWorkspaceId === 'string' ? payload.canvasWorkspaceId.trim() : ''
    const pageId = typeof payload.pageId === 'string' ? payload.pageId.trim() : ''
    if (!targetSessionId || targetSessionId === 'default' || !canvasWorkspaceId) return

    workspaceContext.setSessionPage(targetSessionId, {
      pageId: pageId || null,
      canvasWorkspaceId,
    })

    const sidebarRight = getSidebarRight?.()
    const foregroundSessionId = readForegroundSessionId(sessions, sidebarRight)
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    const meta = {
      ...(pageId ? { pageId } : {}),
      canvasWorkspaceId,
      canvasSessionId: targetSessionId,
    }

    if (targetSessionId === foregroundSessionId) {
      queuedBackgroundSessions.delete(targetSessionId)
      const existingTabId = findSessionCanvasTabId(sidebarRight, targetSessionId)
      if (existingTabId) {
        wb?.updateTab?.(existingTabId, { meta })
      } else if (payload.openCanvas === true) {
        void activateProjectCanvas(
          { layout, t, sessions, getSessionNavigation, getSidebarRight, getSidebarRightTabs },
          {
            sessionId: targetSessionId,
            cwd: typeof payload.projectPath === 'string' ? payload.projectPath : undefined,
            projectId: typeof payload.projectId === 'string' ? payload.projectId : undefined,
            pageId: pageId || undefined,
            title: typeof payload.pageTitle === 'string' && payload.pageTitle ? payload.pageTitle : undefined,
            canvasWorkspaceId,
          },
        )
      }
      return
    }

    // Background session: never navigate or steal foreground focus.
    // Also refresh any already-queued background open payload when a newer switch arrives with openCanvas=false.
    const shouldRefreshQueued = queuedBackgroundSessions.has(targetSessionId)
    if ((payload.openCanvas === true || shouldRefreshQueued) && typeof wb?.queueBackgroundOpen === 'function') {
      queuedBackgroundSessions.add(targetSessionId)
      wb.queueBackgroundOpen({
        sessionId: targetSessionId,
        kind: CANVAS_TAB_ID,
        params: {
          title: typeof payload.pageTitle === 'string' && payload.pageTitle ? payload.pageTitle : t('details.canvasTab'),
          path: CANVAS_SENTINEL_PATH,
          meta,
          scope: {
            sessionId: targetSessionId,
            ...(typeof payload.projectPath === 'string' && payload.projectPath ? { cwd: payload.projectPath } : {}),
            canvasWorkspaceId,
          },
        },
        dedupeKey: `${targetSessionId}:${CANVAS_TAB_ID}`,
      })
    }
  }

  const attach = () => {
    if (stopped || unsubscribe) return true
    const hubEvents = typeof window !== 'undefined' ? window.__omnimuxHubEvents : undefined
    if (hubEvents && typeof hubEvents.subscribe === 'function') {
      unsubscribe = hubEvents.subscribe('omnimux:workflow:session-page-changed', onSessionPageChanged)
      return true
    }
    return false
  }

  if (!attach() && typeof setInterval === 'function') {
    const started = Date.now()
    retryTimer = setInterval(() => {
      if (attach() || Date.now() - started > 15_000) {
        clearInterval(retryTimer)
        retryTimer = null
      }
    }, 100)
  }

  return () => {
    stopped = true
    if (retryTimer !== null) {
      clearInterval(retryTimer)
      retryTimer = null
    }
    try { unsubscribe?.() } catch (error) { console.debug('[omnimux-workflow] session-page event unsubscribe failed', error) }
    unsubscribe = null
  }
}

/**
 * @param {{
 *   locale: { register: Function, bind: Function },
 *   sessions: { create: Function, open: Function, list: { getSnapshot: Function } },
 *   workspaces?: { list: { getSnapshot: Function } },
 *   layout: { openDetails: Function, closeDetails: Function },
 *   inject?: Function,
 *   effect?: Function,
 * }} ctx
 */
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'omnimux-workflow: dictionaries')
  const t = ctx.locale.bind(NS)

  // 侧栏：项目 row（rank 4）。官方新建会话保持单行通栏独占，新建项目统一通过项目库页创建。
  ctx.effect(() => mountSidebarEntry(null, t, ctx.locale), 'omnimux-workflow: sidebar entry')

  // 会话导航接缝懒解析：DSH 0.1.7 起用 uiWorkspace.openSession 取代 sessions.open。
  // 这里不在 apply 时取值：uiWorkspace 可能晚于本插件就绪，点击时再取。
  const getSessionNavigation = () => {
    try {
      if (typeof ctx.get === 'function') return ctx.get('uiWorkspace')
    } catch (error) {
      console.debug('[omnimux-workflow] uiWorkspace unavailable', error)
    }
    return undefined
  }

  // 官方右侧栏控制器懒解析：等目标会话 seat 挂载后补一次画布 tab（见 projectCanvas）。
  const getSidebarRight = () => {
    try {
      if (typeof ctx.get === 'function') return ctx.get('sidebarRight')
    } catch (error) {
      console.debug('[omnimux-workflow] sidebarRight unavailable', error)
    }
    return undefined
  }
  const getSidebarRightTabs = () => {
    try {
      if (typeof ctx.get === 'function') return ctx.get('sidebarRightTabs')
    } catch (error) {
      console.debug('[omnimux-workflow] sidebarRightTabs unavailable', error)
    }
    return undefined
  }

  const workspaceContext = createWorkspaceContextStore({
    sessions: ctx.sessions,
    workspaces: ctx.workspaces,
    getSidebarRight,
  })
  ctx.effect(() => () => workspaceContext.dispose(), 'omnimux-workflow: workspace context')
  const clipMediaReturn = createClipMediaReturn({
    workspaceContext,
    getSidebarRight,
    getSidebarRightTabs,
    t,
  })
  ctx.effect(() => () => clipMediaReturn.dispose(), 'omnimux-workflow: Clip media return')

  // Cross-plugin seam: inspiration (and future callers) create a project
  // without importing this package. Disposer deletes window.__omnimuxWorkflow.
  const seamDeps = {
    sessions: ctx.sessions,
    workspaces: ctx.workspaces,
    layout: ctx.layout,
    getSessionNavigation,
    getSidebarRight,
    getSidebarRightTabs,
    workspaceContext,
    prepareClipMediaReturn: clipMediaReturn.prepare,
    t,
  }
  ctx.effect(
    () => installWorkflowGlobal(typeof window !== 'undefined' ? window : undefined, seamDeps),
    'omnimux-workflow: global seam',
  )

  const renderWorkflowIcon = (size = 16) => createElement('svg', {
    width: size,
    height: size,
    viewBox: '0 0 20 20',
    fill: 'none',
    xmlns: 'http://www.w3.org/2000/svg',
  }, [
    createElement('path', {
      key: 'p',
      fill: 'currentColor',
      d: 'M2 5.5a1.5 1.5 0 0 1 3 0V6h10v-.5a1.5 1.5 0 0 1 3 0v4.757a5.5 5.5 0 0 0-1-.657V5.5a.5.5 0 0 0-1 0v3.707a5.5 5.5 0 0 0-1-.185V7H5v6h4.207a5.5 5.5 0 0 0-.185 1H5v.5a1.5 1.5 0 0 1-3 0zm2 0a.5.5 0 0 0-1 0v9a.5.5 0 0 0 1 0zm15 9a4.5 4.5 0 1 1-9 0a4.5 4.5 0 0 1 9 0m-2.287-.437l-2.97-1.65a.5.5 0 0 0-.743.437v3.3a.5.5 0 0 0 .743.437l2.97-1.65a.5.5 0 0 0 0-.874',
    }),
  ])

  const makeTabCtx = (sidebarRightTabs, slots) => ({
    sidebarRightTabs,
    slots,
    locale: ctx.locale,
    get: (serviceName) => {
      try {
        return typeof ctx.get === 'function' ? ctx.get(serviceName) : undefined
      } catch (error) {
        console.debug('[omnimux-workflow] optional service unavailable', serviceName, error)
        return undefined
      }
    },
    inject: (deps, cb) => {
      try {
        return typeof ctx.inject === 'function' ? ctx.inject(deps, cb) : () => {}
      } catch (error) {
        console.debug('[omnimux-workflow] optional service inject failed', deps, error)
        return () => {}
      }
    },
  })

  const registerWorkflowLibraryTab = (sidebarRightTabs, slots) => {
    if (!sidebarRightTabs || typeof sidebarRightTabs.register !== 'function' || !slots) return () => {}
    return registerNativeWorkbenchTab(makeTabCtx(sidebarRightTabs, slots), {
      id: WORKFLOW_LIBRARY_TAB_ID,
      title: () => t('nav') || '项目',
      icon: renderWorkflowIcon,
      order: 14,
      hidden: false,
      single: true,
      component: (props) => createElement(LazyProjectLibraryPage, {
        ...props,
        t,
        sessions: ctx.sessions,
        workspaces: ctx.workspaces,
        layout: ctx.layout,
        getSessionNavigation,
        getSidebarRight,
        getSidebarRightTabs,
        workspaceContext,
      }),
    })
  }

  const registerCanvas = (sidebarRightTabs, slots) => {
    if (!sidebarRightTabs || typeof sidebarRightTabs.register !== 'function' || !slots) return () => {}
    return registerNativeWorkbenchTab(makeTabCtx(sidebarRightTabs, slots), {
      id: CANVAS_TAB_ID,
      title: () => t('details.canvasTab'),
      icon: renderWorkflowIcon,
      order: 5,
      hidden: false,
      single: true,
      component: (props) => createElement(LazyCanvasTab, {
        ...props,
        t,
        sessions: ctx.sessions,
        workspaces: ctx.workspaces,
        layout: ctx.layout,
        getSessionNavigation,
        getSidebarRight,
        getSidebarRightTabs,
        workspaceContext,
        clipMediaReturn,
      }),
    })
  }

  const registerAppTab = (sidebarRightTabs, slots) => {
    if (!sidebarRightTabs || typeof sidebarRightTabs.register !== 'function' || !slots) return () => {}
    return registerNativeWorkbenchTab(makeTabCtx(sidebarRightTabs, slots), {
      id: APP_TAB_ID,
      title: (seed) => seed?.title || t('workflow.tab.aiApps') || t('projects.appCategoryUnknown') || 'AI Apps',
      icon: renderWorkflowIcon,
      order: 6,
      hidden: false,
      single: false,
      dedupeKey: (tab) => {
        const appId = tab?.meta?.appId
        return typeof appId === 'string' && appId ? `app:${appId}` : undefined
      },
      component: (props) => createElement(LazyAppTab, {
        ...props,
        t,
        sessions: ctx.sessions,
        workspaces: ctx.workspaces,
        layout: ctx.layout,
        getSessionNavigation,
        getSidebarRight,
        getSidebarRightTabs,
      }),
    })
  }

  const bindWorkbench = (patch) => {
    try {
      window.__omnimuxWorkbench?.bind?.(patch)
    } catch (error) {
      console.debug('[omnimux-workflow] workbench bind failed', error)
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['sidebarRight', 'sidebarRightTabs', 'slots'], (inner) => {
      const sidebarRight = inner.sidebarRight ?? inner.get?.('sidebarRight')
      const sidebarRightTabs = inner.sidebarRightTabs ?? inner.get?.('sidebarRightTabs')
      const slots = inner.slots ?? inner.get?.('slots')
      bindWorkbench({ sidebarRight, sidebarRightTabs, layout: ctx.layout, sessions: ctx.sessions })
      inner.effect(() => bindNativeSidebar({ sidebarRight, sidebarRightTabs }), 'omnimux-workflow: sidebar binding')
      inner.effect(() => mountSessionPageEventBridge({
        workspaceContext,
        sessions: ctx.sessions,
        layout: ctx.layout,
        getSessionNavigation,
        getSidebarRight: () => sidebarRight ?? getSidebarRight(),
        getSidebarRightTabs: () => sidebarRightTabs ?? getSidebarRightTabs(),
        t,
      }), 'omnimux-workflow: session page event bridge')
      inner.effect(() => registerWorkflowLibraryTab(sidebarRightTabs, slots), 'omnimux-workflow: library tab')
      inner.effect(() => registerCanvas(sidebarRightTabs, slots), 'omnimux-workflow: canvas tab')
      inner.effect(() => registerAppTab(sidebarRightTabs, slots), 'omnimux-workflow: app tab')
    })
  }
}
