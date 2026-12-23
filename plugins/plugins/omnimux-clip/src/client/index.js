import { createElement } from 'react'
import { OpenReelStudioTab } from './OpenReelStudioTab.jsx'
import { createStageStore } from './stage-store.js'
import { createAndMountCanvasBridge } from './CanvasBridge.js'
import { ClipStage } from './ClipStage.jsx'
import { createClipRuntime } from './live/runtime.js'

export const name = 'omnimux-clip'
export const inject = ['slots', 'locale']

const NS = 'omnimux.clip'

const zh = {
  'tab.title': '视频剪辑',
  'tab.untitled': '未命名剪辑',
  'tab.createTitle': '新建剪辑项目',
  'tab.nameLabel': '项目名称',
  'tab.namePlaceholder': '我的短视频',
  'tab.sizeLabel': '分辨率',
  'tab.landscape': '横屏',
  'tab.portrait': '竖屏',
  'tab.square': '方形',
  'tab.fpsLabel': '帧率',
  'tab.create': '创建并进入编辑器',
  'tab.openOfficial': '打开欢迎页',
  'tab.save': '保存',
  'tab.saved': '已保存',
  'tab.saving': '保存中…',
  'tab.saveFailed': '保存失败',
  'tab.opening': '正在打开剪辑项目…',
  'tab.openFailed': '无法打开剪辑项目',
  'tab.retry': '重试',
  'tab.offline': '本地草稿已暂存（离线）',
  'tab.conflictTitle': '本地草稿与已保存版本不同',
  'tab.keepLocal': '保留本地草稿并保存',
  'tab.useSaved': '采用最新保存版本',
  'tab.saveCopy': '将本地草稿另存为新工程',
  'tab.switchProject': '切换工程',
  'tab.newProject': '新建剪辑工程',
  'tab.openExisting': '已有工程',
  'tab.scopeAll': '全部',
  'tab.scopeSession': '本会话',
  'tab.noProjects': '当前会话暂无工程',
  'tab.loadFailed': '工程列表加载失败',
  'tab.emptyHint': '可切换至「全部」查看历史工程',
  'tab.saveToNode': '保存草稿至节点',
  'tab.savedToNode': '已保存至节点',
  'tab.canvasMode': '画布联动模式',
  'tab.returnToCanvas': '退出编辑',
  'tab.exitEditor': '退出编辑',
  'tab.close': '关闭',
}

const en = {
  'tab.title': 'Video Clip',
  'tab.untitled': 'Untitled clip',
  'tab.createTitle': 'New clip project',
  'tab.nameLabel': 'Project name',
  'tab.namePlaceholder': 'My video',
  'tab.sizeLabel': 'Resolution',
  'tab.landscape': 'Landscape',
  'tab.portrait': 'Portrait',
  'tab.square': 'Square',
  'tab.fpsLabel': 'Frame rate',
  'tab.create': 'Create and open editor',
  'tab.openOfficial': 'Open welcome page',
  'tab.save': 'Save',
  'tab.saved': 'Saved',
  'tab.saving': 'Saving…',
  'tab.saveFailed': 'Save failed',
  'tab.opening': 'Opening clip project…',
  'tab.openFailed': 'Could not open clip project',
  'tab.retry': 'Try again',
  'tab.offline': 'Draft saved locally (offline)',
  'tab.conflictTitle': 'Local draft differs from saved version',
  'tab.keepLocal': 'Keep and save local draft',
  'tab.useSaved': 'Use latest saved version',
  'tab.saveCopy': 'Save local draft as a new project',
  'tab.switchProject': 'Switch project',
  'tab.newProject': 'New clip project',
  'tab.openExisting': 'Existing projects',
  'tab.scopeAll': 'All',
  'tab.scopeSession': 'This chat',
  'tab.noProjects': 'No projects in this chat yet',
  'tab.loadFailed': 'Could not load projects',
  'tab.emptyHint': 'Switch to All to open older projects',
  'tab.saveToNode': 'Save draft to node',
  'tab.savedToNode': 'Saved to node',
  'tab.canvasMode': 'Canvas sync mode',
  'tab.returnToCanvas': 'Exit editor',
  'tab.exitEditor': 'Exit editor',
  'tab.close': 'Close',
}

function renderClipIcon(size = 16) {
  return createElement('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    xmlns: 'http://www.w3.org/2000/svg',
  }, [
    createElement('rect', {
      key: 'frame',
      x: '1.75',
      y: '3.25',
      width: '12.5',
      height: '9.5',
      rx: '1.75',
      stroke: 'currentColor',
      strokeWidth: '1.5',
    }),
    createElement('path', {
      key: 'play',
      d: 'M6.4 5.6v4.8L10.6 8 6.4 5.6Z',
      fill: 'currentColor',
    }),
  ])
}

/**
 * OmniMux Clip client entry.
 * Mounts:
 * 1. Locale dictionaries (NS: omnimux.clip)
 * 2. Overlay `ClipStage` kept only for the canvas-node portal
 * 3. Better Sidebar Tab (`omnimux-clip:studio`) — P1 main seat (open via canvas / Agent)
 * 4. CanvasBridge event listener for omnimux-workflow integration
 *
 * Left sidebar row under 新会话 is intentionally not mounted (hidden from the rail).
 * `sidebar-entry.js` remains for a future re-enable.
 *
 * @param {{
 *   locale?: { bind?: Function, register?: Function },
 *   slots?: { inject: Function, register: Function },
 *   inject?: Function,
 *   effect?: Function,
 * }} ctx
 */
export function apply(ctx) {
  if (ctx.locale && typeof ctx.locale.register === 'function') {
    const register = () => ctx.locale.register(NS, { zh, en })
    if (typeof ctx.effect === 'function') ctx.effect(register, 'omnimux-clip: dictionaries')
    else register()
  }

  const t = ctx.locale && typeof ctx.locale.bind === 'function'
    ? ctx.locale.bind(NS)
    : (key) => zh[key] || key

  const stage = createStageStore(() => window.__omnimuxStage)
  let betterSidebarRef = null
  const runtime = typeof window !== 'undefined'
    ? createClipRuntime(window, stage, { getBetterSidebar: () => betterSidebarRef })
    : undefined
  const stageFace = () => ({ t, stage, runtime, locale: ctx.locale })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      runtime?.dispose()
      stage.dispose?.()
    }, 'omnimux-clip: editor session')
  }

  // Mount Canvas Bridge to connect canvas workflow with stage
  const mountCanvasBridge = () => createAndMountCanvasBridge({ stage, acceptMediaReturn: runtime?.mediaHandoff.acceptCanvasReturn })
  if (typeof ctx.effect === 'function') {
    ctx.effect(mountCanvasBridge, 'omnimux-clip: canvas bridge')
  } else {
    mountCanvasBridge()
  }

  if (ctx.slots && typeof ctx.slots.inject === 'function') {
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay',
      id: 'omnimux-clip-stage',
      order: 35,
      locale: NS,
      inject: stageFace,
    }, ClipStage))
  }

  const registerStudio = (sidebar) => {
    if (!sidebar || typeof sidebar.registerTab !== 'function') return () => {}
    const resolveTitle = () => {
      try {
        const value = t('tab.title')
        if (value && value !== 'tab.title') return value
      } catch { /* fall through */ }
      return '视频剪辑'
    }
    const nextTabId = () => {
      const uid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      return `omnimux-clip:studio:${uid}`
    }
    return sidebar.registerTab({
      id: 'omnimux-clip:studio',
      title: resolveTitle,
      icon: renderClipIcon,
      order: 10,
      hidden: false,
      multiple: true,
      dedupeKey: (tab) => {
        const projectId = tab?.meta?.clip?.projectId
        if (typeof projectId === 'string' && projectId) return `clip:${projectId}`
        return typeof tab?.id === 'string' && tab.id ? `tab:${tab.id}` : 'clip:new'
      },
      createTab: () => ({
        tab: { id: nextTabId(), title: resolveTitle() },
      }),
      component: (props) => createElement(OpenReelStudioTab, { ...props, t, runtime, locale: ctx.locale }),
    })
  }

  const bindWorkbench = (patch) => {
    try {
      window.__omnimuxWorkbench?.bind?.(patch)
    } catch { /* hub global not installed */ }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['betterSidebar'], (inner) => {
      const sidebar = inner.betterSidebar ?? inner.get?.('betterSidebar')
      betterSidebarRef = sidebar
      bindWorkbench({ betterSidebar: sidebar })
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => () => {
          if (betterSidebarRef === sidebar) betterSidebarRef = null
        }, 'omnimux-clip: sidebar ref')
        ctx.effect(() => registerStudio(sidebar), 'omnimux-clip: studio tab')
      } else {
        registerStudio(sidebar)
      }
    })
    ctx.inject(['layout', 'sessions'], (inner) => {
      bindWorkbench({ layout: inner.layout, sessions: inner.sessions })
    })
  }
}
