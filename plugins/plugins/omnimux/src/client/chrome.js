import { configFromWindow, startOverlay } from '../brand/overlay.js'
import { ensureProductStageChrome } from './conversation-box.js'
import { installStageGlobal } from './stage.js'
import { installSidebarGlobal } from './sidebar-coordinator.js'
import { installAuthGlobal } from './auth-gate.js'
import { installWorkbenchGlobal, installWorkbenchLeftRailObserver, installSidebarActivation, installSplitConversationMin, hydrateConversationCollapsed, reconcileRightbarFromRatio, requestRailActivationSync, sweepRetiredWorkbenchTabs } from './workbench.js'
import { notifyWorkbenchChange } from './workbench/event-bus.js'
import { installChatToggle } from './chat-toggle.js'
import { ensureConversationCollapseChrome } from './conversation-collapse.js'
import { ensureComposerCompactChrome, installComposerCompactObserver } from './composer-compact.js'
import { ensureConversationScrollbarChrome, installConversationScrollbarReveal } from './conversation-scrollbar.js'
import { installWelcomeGreetingObserver } from './welcome-greeting.js'
import { installFullscreenCollapseSync } from './workbench/fullscreen-collapse-sync.js'
import { installRightbarStateMirror } from './workbench/rightbar-state-mirror.js'
import { installComposerWidthGuard } from './composer-width-guard.js'
import { installTabViewportReconciler } from './workbench/tab-viewport-reconciler.js'
import { installAgentPresetAvatarEnhancer } from './agent-preset-enhancer.js'
import { installSidebarToggleTopbar, setTopbarGeometryHook } from './sidebar-toggle-topbar.js'
import { installSidebarPanelChrome } from './sidebar-panel-chrome.js'
import { installProjectsCollapse } from './projects-collapse.js'
import { installNavRail } from './nav-rail.js'
import { installCollapsedPanelFill } from './rightbar-collapsed-fill.js'
import { registerBotWorkspace } from './bot-workspace/index.js'
import { NS, en, zh } from './locales.js'
import {
  bindWorkbenchDeps,
  flushPendingNativeOpens,
  getWorkbenchPluginNavigation,
  getWorkbenchSessionNavigation,
  getWorkbenchSidebarRight,
  getWorkbenchSidebarRightTabs,
  getWorkbenchUiWorkspace,
  getWorkbenchWorkspaces,
  mountedSessionId,
  recordMountedSessionId,
} from './workbench/host-adapter.js'
import { installWorkspaceLinkIntercept } from './workspace-link-intercept.js'
import { clearSessionSingletonRetries, reconcileSessionSingletonTabs } from './workbench/session-singleton.js'
import { clearPreviewSlotRetries, installPreviewChipDblClickPin, reconcilePreviewSlot } from './workbench/preview-slot.js'
// x.ai 全壳 overrideTokens 已临时关闭：发送钮在暗色下变成白底白箭头。
// 恢复时：重新 import applyXaiShellTheme，并把 'theme' 加回 inject + package.json dsh.client.inject。
// import { applyXaiShellTheme } from './xai-theme.js'

export const LOCALE_GLOBAL_KEY = '__omnimuxLocale'

/**
 * Publish the active Host `locale` service on `window.__omnimuxLocale` as the single
 * Hub-owned producer so vertical and Hub UI consumers share consistent language detection.
 * @param {unknown} locale
 * @param {Record<string, any> | undefined} [target]
 * @returns {() => void}
 */
export function installLocaleGlobal(locale, target = typeof window !== 'undefined' ? window : undefined) {
  if (!target || !locale) return () => {}
  target[LOCALE_GLOBAL_KEY] = locale
  return () => {
    if (target[LOCALE_GLOBAL_KEY] === locale) {
      delete target[LOCALE_GLOBAL_KEY]
    }
  }
}

/**
 * Install hub-owned client globals (stage, sidebar, auth, brand overlay).
 * Settings seats stay in index.js so placement contract tests keep reading
 * inject ids from that file.
 * @param {{
 *   locale: { register: Function, bind: Function },
 *   effect?: Function,
 * }} ctx
 * @returns {(key: string) => string}
 */
export function installHubChrome(ctx) {
  installStageGlobal()
  installSidebarGlobal()
  installAuthGlobal()
  const workbench = installWorkbenchGlobal()
  // 会话导航懒解析：DSH 0.1.7+ 用 uiWorkspace.openSession 切主区会话；
  // 不写入顶层 inject，避免老壳卡在 waiting for activation。
  const getSessionNavigation = () => {
    if (typeof ctx.get !== 'function') return undefined
    try {
      return ctx.get('uiWorkspace')
    } catch (error) {
      console.debug('[omnimux-workbench] lazy uiWorkspace lookup failed', error)
      return undefined
    }
  }
  ctx.effect(() => {
    bindWorkbenchDeps({ getSessionNavigation })
    return () => {
      if (getWorkbenchSessionNavigation() === getSessionNavigation) {
        bindWorkbenchDeps({ getSessionNavigation: null })
      }
    }
  }, 'omnimux: session navigation lookup')
  // 插件导航懒解析：ui-plugin-manager 仅在当前 Peer 具备 pluginManager/listBundles 权限时提供；
  // 绝不能写进顶层 inject，避免受限 Peer 卡在 waiting for activation。
  const getPluginNavigation = () => {
    if (typeof ctx.get !== 'function') return undefined
    try {
      return ctx.get('pluginNavigation')
    } catch (error) {
      console.debug('[omnimux-workbench] lazy pluginNavigation lookup failed', error)
      return undefined
    }
  }
  ctx.effect(() => {
    bindWorkbenchDeps({ getPluginNavigation })
    return () => {
      if (getWorkbenchPluginNavigation() === getPluginNavigation) {
        bindWorkbenchDeps({ getPluginNavigation: null })
      }
    }
  }, 'omnimux: plugin navigation lookup')
  // Optional services: layout/sessions/sidebarRight ship with the web client.
  // Never read them on the top-level inject list.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['omnimuxBotsClient', 'modules', 'workspaces', 'sessions'], (inner) => {
      inner.effect(() => registerBotWorkspace(inner), 'omnimux: Bot workspace slot')
    }, 'omnimux: Bot and project navigation')
    // layout service is ready asynchronously; align rightbar track & subscribe for global panel switches.
    ctx.inject(['layout', 'sessions'], (inner) => {
      workbench.bind({ layout: inner.layout, sessions: inner.sessions })
      // layout 异步就绪时立即对齐外壳 panels.rightbar，避免首开与刷新后分隔线把手停在 45% 默认位。
      reconcileRightbarFromRatio(undefined, { doc: document })
      const layoutObservable = typeof inner.layout?.panelInfo?.subscribe === 'function'
        ? inner.layout.panelInfo
        : (typeof inner.layout?.subscribe === 'function' ? inner.layout : null)
      if (layoutObservable) {
        inner.effect(() => layoutObservable.subscribe(() => {
          requestRailActivationSync()
          notifyWorkbenchChange()
        }), 'omnimux: layout panel change listener')
      }
    })
    ctx.inject(['workspaces'], (inner) => {
      inner.effect(() => {
        const workspaces = inner.workspaces ?? inner.get?.('workspaces')
        workbench.bind({ workspaces })
        return () => {
          if (getWorkbenchWorkspaces() === workspaces) workbench.bind({ workspaces: null })
        }
      }, 'omnimux: workspaces context')
    })
    ctx.inject(['uiWorkspace'], (inner) => {
      inner.effect(() => {
        const uiWorkspace = inner.uiWorkspace ?? inner.get?.('uiWorkspace')
        workbench.bind({ uiWorkspace })
        return () => {
          if (getWorkbenchUiWorkspace() === uiWorkspace) workbench.bind({ uiWorkspace: null })
        }
      }, 'omnimux: uiWorkspace context')
    })
    ctx.inject(['sidebarRightTabs'], (inner) => {
      inner.effect(() => {
        const tabs = inner.sidebarRightTabs ?? inner.get?.('sidebarRightTabs')
        workbench.bind({ sidebarRightTabs: tabs })
        const runReconcile = () => {
          const existingSidebarRight = getWorkbenchSidebarRight()
          const currentMounted = existingSidebarRight ? mountedSessionId(existingSidebarRight) : undefined
          if (currentMounted) {
            reconcileSessionSingletonTabs({
              sessionId: currentMounted,
              sidebarRight: existingSidebarRight,
              sidebarRightTabs: tabs,
              getSidebarRightTabs: getWorkbenchSidebarRightTabs,
            })
          }
        }
        runReconcile()
        const unsubscribeTabs = typeof tabs?.subscribe === 'function'
          ? tabs.subscribe(runReconcile)
          : () => {}
        return () => {
          unsubscribeTabs()
          if (getWorkbenchSidebarRightTabs() === tabs) workbench.bind({ sidebarRightTabs: null })
        }
      }, 'omnimux: native sidebar tabs registry')
    })
    ctx.inject(['sidebarRight'], (inner) => {
      inner.effect(() => {
        bindWorkbenchDeps({ sidebarRight: inner.sidebarRight })
        // 在屏会话是工作台唯一的会话真源（Issue #3800）：会话切换后必须立刻
        // 让左栏激活位与工作台状态跟上，否则入口点击会继续拿旧/空会话。
        const mounted = inner.sidebarRight?.mounted
        const initialMounted = mountedSessionId(inner.sidebarRight)
        recordMountedSessionId(initialMounted)
        if (initialMounted) {
          sweepRetiredWorkbenchTabs()
          reconcileSessionSingletonTabs({
            sessionId: initialMounted,
            sidebarRight: inner.sidebarRight,
            getSidebarRightTabs: getWorkbenchSidebarRightTabs,
          })
          reconcilePreviewSlot({
            sessionId: initialMounted,
            sidebarRight: inner.sidebarRight,
            doc: document,
          })
          flushPendingNativeOpens(initialMounted, { sidebarRight: inner.sidebarRight })
        }
        const unsubscribeMounted = typeof mounted?.subscribe === 'function'
          ? mounted.subscribe(() => {
              const nextMounted = mountedSessionId(inner.sidebarRight)
              recordMountedSessionId(nextMounted)
              if (nextMounted) {
                sweepRetiredWorkbenchTabs()
                reconcileSessionSingletonTabs({
                  sessionId: nextMounted,
                  sidebarRight: inner.sidebarRight,
                  getSidebarRightTabs: getWorkbenchSidebarRightTabs,
                })
                reconcilePreviewSlot({
                  sessionId: nextMounted,
                  sidebarRight: inner.sidebarRight,
                  doc: document,
                })
                flushPendingNativeOpens(nextMounted, { sidebarRight: inner.sidebarRight })
              }
              requestRailActivationSync()
              notifyWorkbenchChange()
              reconcileRightbarFromRatio(undefined, { doc: document })
            })
          : () => {}
        const openTabs = inner.sidebarRight?.openTabs
        const unsubscribeOpenTabs = typeof openTabs?.subscribe === 'function'
          ? openTabs.subscribe(() => {
              const currentMounted = mountedSessionId(inner.sidebarRight)
              if (currentMounted) {
                reconcileSessionSingletonTabs({
                  sessionId: currentMounted,
                  sidebarRight: inner.sidebarRight,
                  getSidebarRightTabs: getWorkbenchSidebarRightTabs,
                })
                reconcilePreviewSlot({
                  sessionId: currentMounted,
                  sidebarRight: inner.sidebarRight,
                  doc: document,
                })
              }
              requestRailActivationSync()
              notifyWorkbenchChange()
            })
          : () => {}
        return () => {
          unsubscribeMounted()
          unsubscribeOpenTabs()
          clearSessionSingletonRetries()
          clearPreviewSlotRetries()
          bindWorkbenchDeps({ sidebarRight: null })
        }
      }, 'omnimux: native sidebar context')
    })
  }
  ctx.effect(
    () => startOverlay(document, configFromWindow(window)),
    'omnimux: brand overlay',
  )
  ctx.effect(() => {
    ensureProductStageChrome()
    ensureConversationCollapseChrome()
    ensureComposerCompactChrome()
    ensureConversationScrollbarChrome()
    hydrateConversationCollapsed()
    // 左侧栏激活位仲裁器：观察宿主三栏状态，裁决变化走既有 notifyWorkbenchChange 广播。
    const unsubActivation = installSidebarActivation()
    const unsubNavRail = installNavRail()
    const unsubToggle = installChatToggle()
    const unsubLeftRail = installWorkbenchLeftRailObserver()
    const unsubSplitMin = installSplitConversationMin()
    const unsubCompact = installComposerCompactObserver()
    const unsubSidebarTopbar = installSidebarToggleTopbar()
    // 官方 panel 行对齐产品行度量 + 官方「更多」菜单右侧弹出并去透明（#3802）。
    const unsubPanelChrome = installSidebarPanelChrome()
    const unsubProjectsCollapse = installProjectsCollapse()
    // 缩放后中栏按新比例重算，右栏面板宽与分隔线把手必须同一次跟上（D7-S1′）：
    // 顶栏模块只写中栏变量，面板宽由工作台协调写，两者挂在同一次 resize 上（透传 doc 杜绝分叉，M-2）。
    setTopbarGeometryHook((doc) => { reconcileRightbarFromRatio(undefined, { doc }) })
    const unsubCollapsedFill = installCollapsedPanelFill()
    const unsubPresetAvatars = installAgentPresetAvatarEnhancer()
    const unsubWelcome = installWelcomeGreetingObserver()
    const unsubScrollbar = installConversationScrollbarReveal()
    const unsubFullscreenCollapse = installFullscreenCollapseSync()
    const unsubRightbarMirror = installRightbarStateMirror(document, {
      onStateChange: (state, targetDoc) => {
        if (state.open && !state.fullscreen) reconcileRightbarFromRatio(undefined, { doc: targetDoc })
      },
    })
    const unsubWidthGuard = installComposerWidthGuard()
    const unsubTabReconciler = installTabViewportReconciler()
    const unsubWorkspaceLinks = installWorkspaceLinkIntercept(document)
    const unsubPreviewDblClick = installPreviewChipDblClickPin(document)
    return () => {
      unsubActivation?.()
      unsubNavRail?.()
      unsubToggle?.()
      unsubLeftRail?.()
      unsubSplitMin?.()
      unsubCompact?.()
      unsubSidebarTopbar?.()
      unsubPanelChrome?.()
      unsubProjectsCollapse?.()
      setTopbarGeometryHook(null)
      unsubCollapsedFill?.()
      unsubPresetAvatars?.()
      unsubWelcome?.()
      unsubScrollbar?.()
      unsubFullscreenCollapse?.()
      unsubRightbarMirror?.()
      unsubWidthGuard?.()
      unsubTabReconciler?.()
      unsubWorkspaceLinks?.()
      unsubPreviewDblClick?.()
    }
  }, 'omnimux: product-stage chrome, chat toggle, topbar sidebar toggle & workbench left-rail sync')
  // 临时关闭：ctx.effect(() => applyXaiShellTheme(ctx), 'omnimux: xai shell theme')
  ctx.effect(() => installLocaleGlobal(ctx.locale), 'omnimux: locale global seam')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'omnimux: dictionaries')
  return ctx.locale.bind(NS)
}
