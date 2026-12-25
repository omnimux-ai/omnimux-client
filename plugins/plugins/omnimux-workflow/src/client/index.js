/** Client half: locale dictionaries, sidebar「项目」row,
 *  the project library tab, and the
 *  project-session canvas tab on native ui-sidebar-right. */
import { createElement } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'
import '../shared/validation/installLineConstraintResolver.ts'
import { NS, en, zh } from './locales.js'
import { mountSidebarEntry } from './sidebar-entry.js'
import { ProjectLibraryPage, WORKFLOW_LIBRARY_TAB_ID } from './projects/ProjectLibraryPage.jsx'
import { CanvasTab } from './projects/CanvasTab.jsx'
import { AppTab } from './projects/AppTab.jsx'
import { bindNativeSidebar, CANVAS_TAB_ID, APP_TAB_ID } from './projects/projectCanvas.js'
import { createClipMediaReturn } from './projects/clipMediaReturn.js'
import { installWorkflowGlobal } from './projects/workflow-global.js'
import { createWorkspaceContextStore } from './projects/workspace-context.js'
import { createCanvasPresence } from './projects/canvas-presence.js'

export const name = 'omnimux-workflow'
export const inject = ['locale', 'sessions', 'workspaces', 'layout']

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
    } catch {
      // ignore: 老壳没有该服务，由调用方回退 sessions.open 或报可见失败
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
  let canvasPresence = null

  // Cross-plugin seam: inspiration (and future callers) create a project
  // without importing this package. Disposer deletes window.__omnimuxWorkflow.
  const seamDeps = {
    sessions: ctx.sessions,
    workspaces: ctx.workspaces,
    layout: ctx.layout,
    stage: null,
    getSessionNavigation,
    getSidebarRight,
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
      component: (props) => createElement(ProjectLibraryPage, {
        ...props,
        t,
        sessions: ctx.sessions,
        workspaces: ctx.workspaces,
        layout: ctx.layout,
        getSessionNavigation,
        getSidebarRight,
        getSidebarRightTabs,
        presence: canvasPresence,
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
      component: (props) => createElement(CanvasTab, {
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
        presence: canvasPresence,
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
      component: (props) => createElement(AppTab, {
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
    } catch {}
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['sidebarRight', 'sidebarRightTabs', 'slots'], (inner) => {
      const sidebarRight = inner.sidebarRight ?? inner.get?.('sidebarRight')
      const sidebarRightTabs = inner.sidebarRightTabs ?? inner.get?.('sidebarRightTabs')
      const slots = inner.slots ?? inner.get?.('slots')
      canvasPresence = createCanvasPresence({
        sessions: ctx.sessions,
        workspaces: ctx.workspaces,
        getSidebarRight: () => sidebarRight ?? getSidebarRight(),
        getSidebarRightTabs: () => sidebarRightTabs ?? getSidebarRightTabs(),
        getSessionNavigation,
        layout: ctx.layout,
        t,
      })
      inner.effect(() => () => canvasPresence?.dispose(), 'omnimux-workflow: canvas presence')
      bindWorkbench({ sidebarRight, sidebarRightTabs, layout: ctx.layout, sessions: ctx.sessions })
      inner.effect(() => bindNativeSidebar({ sidebarRight, sidebarRightTabs }), 'omnimux-workflow: sidebar binding')
      inner.effect(() => registerWorkflowLibraryTab(sidebarRightTabs, slots), 'omnimux-workflow: library tab')
      inner.effect(() => registerCanvas(sidebarRightTabs, slots), 'omnimux-workflow: canvas tab')
      inner.effect(() => registerAppTab(sidebarRightTabs, slots), 'omnimux-workflow: app tab')
    })
  }
}
