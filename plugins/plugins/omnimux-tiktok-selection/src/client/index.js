import { createElement, useEffect, useState } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'
import { NS, en, zh } from './locales.js'
import { EXPLORE_ITEM_ID, mountSidebarEntry, registerMoreMenuEntry, SELECTION_TAB_ID } from './sidebar-entry.js'

export const name = 'omnimux-tiktok-selection'
export const inject = ['slots', 'locale']

export { EXPLORE_ITEM_ID, registerMoreMenuEntry, SELECTION_TAB_ID }

let cachedStagePromise = null
let cachedStageModule = null
function loadStageChunk() {
  if (cachedStageModule) return Promise.resolve(cachedStageModule)
  if (!cachedStagePromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error('omnimux-tiktok-selection: lazy chunk loader unavailable'))
    cachedStagePromise = Promise.resolve()
      .then(() => loader('./client.stage.js'))
      .then((mod) => { cachedStageModule = mod; return mod })
      .catch((err) => { cachedStagePromise = null; throw err })
  }
  return cachedStagePromise
}

function LazySelectionStage(props) {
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
  if (!state.mod?.TiktokSelectionStage) {
    return createElement(
      'div',
      { role: state.error ? 'alert' : 'status', style: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', height: '100%', color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-base)' } },
      state.error
        ? [createElement('span', { key: 'm' }, '加载失败'), createElement('button', { key: 'r', type: 'button', onClick: () => { setState({ mod: null, error: null }); setAttempt((n) => n + 1) } }, '重试')]
        : null,
    )
  }
  return createElement(state.mod.TiktokSelectionStage, props)
}

function renderSelectionIcon(size = 16) {
  return createElement(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '1.3',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      xmlns: 'http://www.w3.org/2000/svg',
    },
    [
      createElement('path', { key: 'p1', d: 'M3 5.5h10l-.8 8a1.5 1.5 0 0 1-1.5 1.3H5.3a1.5 1.5 0 0 1-1.5-1.3L3 5.5Z' }),
      createElement('path', { key: 'p2', d: 'M5.5 5.5V4.2a2.5 2.5 0 0 1 5 0v1.3' }),
      createElement('path', { key: 'p3', d: 'M6 10.8 7.6 9.2l1.2 1.2L10.6 8.2' }),
    ]
  )
}

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'omnimux-tiktok-selection: dictionaries')
  const t = ctx.locale.bind(NS)

  ctx.effect(() => mountSidebarEntry(null, t, ctx.locale), 'omnimux-tiktok-selection: sidebar entry')

  const registerSelectionTab = (sidebarRightTabs, slots) => {
    if (!sidebarRightTabs || typeof sidebarRightTabs.register !== 'function' || !slots) return () => {}
    return registerNativeWorkbenchTab({
      sidebarRightTabs,
      slots,
      locale: ctx.locale,
    }, {
      id: SELECTION_TAB_ID,
      title: () => {
        const value = t('nav')
        return value && value !== 'nav' ? value : 'TikTok 选品（内测版）'
      },
      icon: renderSelectionIcon,
      order: 19,
      hidden: false,
      single: true,
      component: (props) => createElement(LazySelectionStage, { ...props, t }),
    })
  }

  const bindWorkbench = (patch) => {
    if (typeof window !== 'undefined' && typeof window.__omnimuxWorkbench?.bind === 'function') {
      window.__omnimuxWorkbench.bind(patch)
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['sidebarRight', 'sidebarRightTabs', 'slots'], (inner) => {
      const sidebarRight = inner.sidebarRight ?? inner.get?.('sidebarRight')
      const sidebarRightTabs = inner.sidebarRightTabs ?? inner.get?.('sidebarRightTabs')
      const slots = inner.slots ?? inner.get?.('slots')
      bindWorkbench({ sidebarRight, sidebarRightTabs })
      const registerEffect = typeof inner.effect === 'function' ? inner.effect.bind(inner) : (typeof ctx.effect === 'function' ? ctx.effect.bind(ctx) : null)
      if (registerEffect) {
        registerEffect(() => registerSelectionTab(sidebarRightTabs, slots), 'omnimux-tiktok-selection: workbench tab')
      } else {
        registerSelectionTab(sidebarRightTabs, slots)
      }
    })
    ctx.inject(['layout', 'sessions'], (inner) => {
      bindWorkbench({ layout: inner.layout, sessions: inner.sessions })
    })
  }
}
