import { createElement, useEffect, useState } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'
import { NS, en, zh } from './locales.js'
import { EXPLORE_ITEM_ID, SOCIAL_TAB_ID, mountSidebarEntry, registerMoreMenuEntry } from './sidebar-entry.js'

export const name = 'omnimux-social'
export const inject = ['slots', 'locale']

export { EXPLORE_ITEM_ID, SOCIAL_TAB_ID, registerMoreMenuEntry }

let cachedStagePromise = null
let cachedStageModule = null
function loadStageChunk() {
  if (cachedStageModule) return Promise.resolve(cachedStageModule)
  if (!cachedStagePromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error('omnimux-social: lazy chunk loader unavailable'))
    cachedStagePromise = Promise.resolve()
      .then(() => loader('./client.stage.js'))
      .then((mod) => { cachedStageModule = mod; return mod })
      .catch((err) => { cachedStagePromise = null; throw err })
  }
  return cachedStagePromise
}

function LazySocialStage(props) {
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
  if (!state.mod?.SocialStage) {
    return createElement(
      'div',
      { role: state.error ? 'alert' : 'status', style: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', height: '100%', color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-base)' } },
      state.error
        ? [createElement('span', { key: 'm' }, '加载失败'), createElement('button', { key: 'r', type: 'button', onClick: () => { setState({ mod: null, error: null }); setAttempt((n) => n + 1) } }, '重试')]
        : null,
    )
  }
  return createElement(state.mod.SocialStage, props)
}

function renderSocialIcon(size = 16) {
  return createElement(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '1.35',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      xmlns: 'http://www.w3.org/2000/svg',
    },
    [
      createElement('circle', { key: 'c1', cx: '6', cy: '5.5', r: '2.5' }),
      createElement('path', { key: 'p1', d: 'M1.8 13.2a4.4 4.4 0 0 1 8.4 0' }),
      createElement('circle', { key: 'c2', cx: '11.8', cy: '5.8', r: '1.9' }),
      createElement('path', { key: 'p2', d: 'M11.6 9.8c1.6.3 2.7 1.5 2.9 3.4' }),
    ],
  )
}

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'omnimux-social: dictionaries')
  const t = ctx.locale.bind(NS)

  ctx.effect(() => mountSidebarEntry(null, t, ctx.locale), 'omnimux-social: sidebar entry')

  const registerSocialTab = (sidebarRightTabs, slots) => {
    if (!sidebarRightTabs || typeof sidebarRightTabs.register !== 'function' || !slots) return () => {}
    return registerNativeWorkbenchTab({
      sidebarRightTabs,
      slots,
      locale: ctx.locale,
    }, {
      id: SOCIAL_TAB_ID,
      title: () => {
        const value = t('nav')
        return value && value !== 'nav' ? value : '社媒运营（内测版）'
      },
      icon: renderSocialIcon,
      order: 19,
      hidden: false,
      single: true,
      component: (props) => createElement(LazySocialStage, { ...props, t }),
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
        registerEffect(() => registerSocialTab(sidebarRightTabs, slots), 'omnimux-social: workbench tab')
      } else {
        registerSocialTab(sidebarRightTabs, slots)
      }
    })
    ctx.inject(['layout', 'sessions'], (inner) => {
      bindWorkbench({ layout: inner.layout, sessions: inner.sessions })
    })
  }
}
