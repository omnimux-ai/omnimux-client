import { createElement, useEffect, useState } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'
import { NS, en, zh } from './locales.js'
import {
  INFLUENCER_EXPLORE_ITEM_ID,
  INFLUENCER_TAB_ID,
  mountSidebarEntry,
  registerMoreMenuEntry,
} from './sidebar-entry.js'
import { IconStudioStar } from './icons.jsx'

export const name = 'omnimux-influencer'
export const inject = ['slots', 'locale']

export { INFLUENCER_EXPLORE_ITEM_ID, INFLUENCER_TAB_ID, registerMoreMenuEntry }

let cachedStagePromise = null
let cachedStageModule = null
function loadStageChunk() {
  if (cachedStageModule) return Promise.resolve(cachedStageModule)
  if (!cachedStagePromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error('omnimux-influencer: lazy chunk loader unavailable'))
    cachedStagePromise = Promise.resolve()
      .then(() => loader('./client.stage.js'))
      .then((mod) => { cachedStageModule = mod; return mod })
      .catch((err) => { cachedStagePromise = null; throw err })
  }
  return cachedStagePromise
}

function LazyInfluencerStage(props) {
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
  if (!state.mod?.InfluencerStage) {
    return createElement(
      'div',
      { role: state.error ? 'alert' : 'status', style: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', height: '100%', color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-base)' } },
      state.error
        ? [createElement('span', { key: 'm' }, '加载失败'), createElement('button', { key: 'r', type: 'button', onClick: () => { setState({ mod: null, error: null }); setAttempt((n) => n + 1) } }, '重试')]
        : null,
    )
  }
  return createElement(state.mod.InfluencerStage, props)
}

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'omnimux-influencer: dictionaries')
  const t = ctx.locale.bind(NS)

  ctx.effect(() => mountSidebarEntry(null, t, ctx.locale), 'omnimux-influencer: sidebar entry')

  const registerInfluencerTab = (sidebarRightTabs, slots) => {
    if (!sidebarRightTabs || typeof sidebarRightTabs.register !== 'function' || !slots) return () => {}
    return registerNativeWorkbenchTab({
      sidebarRightTabs,
      slots,
      locale: ctx.locale,
    }, {
      id: INFLUENCER_TAB_ID,
      title: () => {
        const value = t('nav')
        return value && value !== 'nav' ? value : '角色工作台（内测版）'
      },
      icon: (size = 16) => createElement(IconStudioStar, { size }),
      order: 20,
      hidden: false,
      single: true,
      component: (props) => createElement(LazyInfluencerStage, { ...props, t }),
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
        registerEffect(() => registerInfluencerTab(sidebarRightTabs, slots), 'omnimux-influencer: workbench tab')
      } else {
        registerInfluencerTab(sidebarRightTabs, slots)
      }
    })
    ctx.inject(['layout', 'sessions'], (inner) => {
      bindWorkbench({ layout: inner.layout, sessions: inner.sessions })
    })
  }
}
