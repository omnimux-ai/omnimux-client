import { createElement } from 'react'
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

  const registerInfluencerTab = (sidebar) => {
    if (!sidebar || typeof sidebar.registerTab !== 'function') return () => {}
    return sidebar.registerTab({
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
    ctx.inject(['betterSidebar'], (inner) => {
      const sidebar = inner.betterSidebar ?? inner.get?.('betterSidebar')
      bindWorkbench({ betterSidebar: sidebar })
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => registerInfluencerTab(sidebar), 'omnimux-influencer: workbench tab')
      } else {
        registerInfluencerTab(sidebar)
      }
    })
    ctx.inject(['layout', 'sessions'], (inner) => {
      bindWorkbench({ layout: inner.layout, sessions: inner.sessions })
    })
  }
}
