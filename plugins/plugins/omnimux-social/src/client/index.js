import { createElement } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'
import { NS, en, zh } from './locales.js'
import { EXPLORE_ITEM_ID, SOCIAL_TAB_ID, mountSidebarEntry, registerMoreMenuEntry } from './sidebar-entry.js'
import { SocialStage } from './SocialStage.jsx'

export const name = 'omnimux-social'
export const inject = ['slots', 'locale']

export { EXPLORE_ITEM_ID, SOCIAL_TAB_ID, registerMoreMenuEntry }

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
      component: (props) => createElement(SocialStage, { ...props, t }),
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
