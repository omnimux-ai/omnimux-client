import { createElement, useEffect, useState, useSyncExternalStore } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'
import { createStageStore } from './stage-store.js'
import { createAndMountCanvasBridge } from './CanvasBridge.js'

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

let cachedStudioPromise = null
let cachedStudioModule = null

function loadStudioChunk() {
  if (cachedStudioModule) return Promise.resolve(cachedStudioModule)
  if (!cachedStudioPromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) {
      return Promise.reject(new Error('omnimux-clip: lazy chunk loader unavailable'))
    }
    cachedStudioPromise = Promise.resolve()
      .then(() => loader('./client.studio.js'))
      .then((mod) => {
        cachedStudioModule = mod
        return mod
      })
      .catch((error) => {
        cachedStudioPromise = null
        throw error
      })
  }
  return cachedStudioPromise
}

function useStudioBundle(active, ensureRuntime) {
  const [state, setState] = useState(() => (
    cachedStudioModule
      ? { mod: cachedStudioModule, runtime: ensureRuntime(cachedStudioModule), error: null }
      : { mod: null, runtime: null, error: null }
  ))
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!active || state.mod) return undefined
    let cancelled = false
    loadStudioChunk()
      .then((mod) => {
        if (cancelled) return
        setState({ mod, runtime: ensureRuntime(mod), error: null })
      })
      .catch((error) => {
        if (cancelled) return
        setState({ mod: null, runtime: null, error })
      })
    return () => { cancelled = true }
  }, [active, state.mod, attempt, ensureRuntime])

  const retry = () => {
    setState({ mod: null, runtime: null, error: null })
    setAttempt((n) => n + 1)
  }

  return { ...state, retry }
}

function ClipChunkPlaceholder({ t, error, onRetry }) {
  return createElement(
    'div',
    {
      role: error ? 'alert' : 'status',
      style: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '12px',
        height: '100%',
        width: '100%',
        padding: '24px',
        boxSizing: 'border-box',
        color: 'var(--dsw-alias-label-secondary)',
        background: 'var(--dsw-alias-bg-base)',
      },
    },
    error
      ? [
          createElement('div', { key: 'msg' }, t('tab.openFailed')),
          createElement(
            'button',
            {
              key: 'retry',
              type: 'button',
              onClick: onRetry,
              style: {
                padding: '6px 14px',
                borderRadius: '8px',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-2)',
                color: 'var(--dsw-alias-label-primary)',
                cursor: 'pointer',
              },
            },
            t('tab.retry'),
          ),
        ]
      : createElement('div', null, t('tab.opening')),
  )
}

/**
 * OmniMux Clip client entry.
 * Keeps the eager shell lightweight by deferring OpenReel, styles, workers, and
 * editor runtime to the native package-local chunk `client.studio.js`.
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
  let disposed = false
  let runtime = null
  const ensureRuntime = (studioMod) => {
    if (!runtime && !disposed && typeof window !== 'undefined' && studioMod?.createClipRuntime) {
      runtime = studioMod.createClipRuntime(window, stage)
    }
    return runtime
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      disposed = true
      runtime?.dispose()
      runtime = null
      stage.dispose?.()
    }, 'omnimux-clip: editor session')
  }

  // Mount Canvas Bridge immediately so canvas-to-clip events trigger lazy chunk load.
  const mountCanvasBridge = () => createAndMountCanvasBridge({
    stage,
    acceptMediaReturn: (detail) => Boolean(runtime?.mediaHandoff?.acceptCanvasReturn?.(detail)),
    acceptMediaReturnAsync: async (detail) => {
      if (disposed) return false
      const mod = await loadStudioChunk()
      if (disposed) return false
      const rt = ensureRuntime(mod)
      return Boolean(rt?.mediaHandoff?.acceptCanvasReturn?.(detail))
    },
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(mountCanvasBridge, 'omnimux-clip: canvas bridge')
  } else {
    mountCanvasBridge()
  }

  function LazyClipStageOverlay(props) {
    const currentSessionId = useSyncExternalStore(
      (cb) => (typeof window !== 'undefined' ? window.__omnimuxWorkbench?.subscribe?.(cb) : undefined) ?? (() => {}),
      () => (typeof window !== 'undefined' ? window.__omnimuxWorkbench?.getCurrentSessionId?.() : undefined),
      () => undefined,
    )
    const open = useSyncExternalStore(
      (cb) => stage.subscribe(cb),
      () => stage.getSnapshot(currentSessionId),
      () => false,
    )
    const activeSession = useSyncExternalStore(
      (cb) => stage.subscribe(cb),
      () => stage.getSessionSnapshot(currentSessionId),
      () => null,
    )
    const [everActive, setEverActive] = useState(() => Boolean(open || activeSession))
    useEffect(() => {
      if ((open || activeSession) && !everActive) setEverActive(true)
    }, [open, activeSession, everActive])

    const { mod, runtime: rt } = useStudioBundle(everActive || open || Boolean(activeSession), ensureRuntime)
    if (!everActive && !open && !activeSession) return null
    if (!mod?.ClipStage) return null
    return createElement(mod.ClipStage, { ...props, t: props.t ?? t, stage: props.stage ?? stage, runtime: rt, locale: props.locale ?? ctx.locale })
  }

  function LazyOpenReelStudioTab(props) {
    const { mod, runtime: rt, error, retry } = useStudioBundle(true, ensureRuntime)
    if (!mod?.OpenReelStudioTab) {
      return createElement(ClipChunkPlaceholder, { t, error, onRetry: retry })
    }
    return createElement(mod.OpenReelStudioTab, { ...props, t, runtime: rt, locale: ctx.locale })
  }

  const stageFace = () => ({ t, stage, locale: ctx.locale })

  if (ctx.slots && typeof ctx.slots.inject === 'function') {
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay',
      id: 'omnimux-clip-stage',
      order: 35,
      locale: NS,
      inject: stageFace,
    }, LazyClipStageOverlay))
  }

  const registerStudio = (sidebarRightTabs) => {
    if (!sidebarRightTabs || typeof sidebarRightTabs.register !== 'function') return () => {}
    const resolveTitle = () => {
      try {
        const value = t('tab.title')
        if (value && value !== 'tab.title') return value
      } catch { /* fall through */ }
      return '视频剪辑'
    }
    return registerNativeWorkbenchTab({
      sidebarRightTabs,
      slots: ctx.slots,
      locale: ctx.locale,
    }, {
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
      component: (props) => createElement(LazyOpenReelStudioTab, props),
    })
  }

  const bindWorkbench = (patch) => {
    try {
      window.__omnimuxWorkbench?.bind?.(patch)
    } catch { /* hub global not installed */ }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['sidebarRight', 'sidebarRightTabs'], (inner) => {
      const sidebarRight = inner.sidebarRight ?? inner.get?.('sidebarRight')
      const sidebarRightTabs = inner.sidebarRightTabs ?? inner.get?.('sidebarRightTabs')
      bindWorkbench({ sidebarRight, sidebarRightTabs })
      const registerEffect = typeof inner.effect === 'function' ? inner.effect.bind(inner) : ctx.effect?.bind(ctx)
      if (registerEffect) {
        registerEffect(() => registerStudio(sidebarRightTabs), 'omnimux-clip: studio tab')
      } else {
        registerStudio(sidebarRightTabs)
      }
    })
    ctx.inject(['layout', 'sessions'], (inner) => {
      bindWorkbench({ layout: inner.layout, sessions: inner.sessions })
    })
  }
}
