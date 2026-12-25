import { createElement } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'
import { NS, en, zh } from './locales.js'
import {
  INFLUENCER_EXPLORE_ITEM_ID,
  INFLUENCER_TAB_ID,
  mountSidebarEntry,
  registerMoreMenuEntry,
} from './sidebar-entry.js'
import { InfluencerStage } from './InfluencerStage.jsx'
import { IconStudioStar } from './icons.jsx'

export const name = 'omnimux-influencer'
export const inject = ['slots', 'locale']

export { INFLUENCER_EXPLORE_ITEM_ID, INFLUENCER_TAB_ID, registerMoreMenuEntry }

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
      component: (props) => createElement(InfluencerStage, { ...props, t }),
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
