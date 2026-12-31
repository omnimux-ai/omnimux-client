/** Client half: locale dictionaries, sidebar entry under 新会话, and the
 *  assets workbench tabs on native ui-sidebar-right. */
import { createElement, useEffect, useState } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'
import { NS, en, zh } from './locales.js'
import { NS as PRODUCTS_NS, en as productsEn, zh as productsZh } from 'omnimux-products/locales'
import { mountSidebarEntry } from './sidebar-entry.js'
import { ASSET_HUB_TAB_ID } from '@omnimux/client-shared/asset-hub-store'

export const name = 'omnimux-assets'
export const inject = ['slots', 'locale']

export { ASSET_HUB_TAB_ID }
export const ASSETS_TAB_ID = 'omnimux-assets:library'

let cachedStagePromise = null
let cachedStageModule = null
function loadStageChunk() {
  if (cachedStageModule) return Promise.resolve(cachedStageModule)
  if (!cachedStagePromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error('omnimux-assets: lazy chunk loader unavailable'))
    cachedStagePromise = Promise.resolve()
      .then(() => loader('./client.stage.js'))
      .then((mod) => { cachedStageModule = mod; return mod })
      .catch((err) => { cachedStagePromise = null; throw err })
  }
  return cachedStagePromise
}

function makeLazyComponent(exportName) {
  return function LazyAssetView(props) {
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
    const Comp = state.mod?.[exportName]
    if (!Comp) {
      return createElement(
        'div',
        { role: state.error ? 'alert' : 'status', style: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', height: '100%', color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-base)' } },
        state.error
          ? [createElement('span', { key: 'm' }, '加载失败'), createElement('button', { key: 'r', type: 'button', onClick: () => { setState({ mod: null, error: null }); setAttempt((n) => n + 1) } }, '重试')]
          : null,
      )
    }
    return createElement(Comp, props)
  }
}

const LazyAssetsStage = makeLazyComponent('AssetsStage')
const LazyAssetHubPanel = makeLazyComponent('AssetHubPanel')

let cachedQuickPromptsPromise = null
let cachedQuickPromptsModule = null
function loadQuickPromptsChunk() {
  if (cachedQuickPromptsModule) return Promise.resolve(cachedQuickPromptsModule)
  if (!cachedQuickPromptsPromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error('omnimux-assets: lazy chunk loader unavailable'))
    cachedQuickPromptsPromise = Promise.resolve()
      .then(() => loader('./client.quick-prompts.js'))
      .then((mod) => { cachedQuickPromptsModule = mod; return mod })
      .catch((err) => { cachedQuickPromptsPromise = null; throw err })
  }
  return cachedQuickPromptsPromise
}

function makeLazyQuickPromptsComponent(exportName) {
  return function LazyQuickPromptsView(props) {
    const [mod, setMod] = useState(() => cachedQuickPromptsModule)
    useEffect(() => {
      if (mod) return undefined
      let cancelled = false
      loadQuickPromptsChunk()
        .then((loaded) => { if (!cancelled) setMod(loaded) })
        .catch((error) => {
          console.warn?.('[omnimux-assets:quick-prompts] lazy chunk load failed:', error instanceof Error ? error.message : String(error))
        })
      return () => { cancelled = true }
    }, [mod])
    const Comp = mod?.[exportName]
    return Comp ? createElement(Comp, props) : null
  }
}

const LazyQuickPromptsFloatRow = makeLazyQuickPromptsComponent('QuickPromptsFloatRow')
const LazyQuickPromptsTrigger = makeLazyQuickPromptsComponent('QuickPromptsTrigger')

function LazyProductImportActionCard(props) {
  const [state, setState] = useState(() => ({ mod: cachedStageModule, error: null }))
  useEffect(() => {
    if (state.mod) return undefined
    let cancelled = false
    loadStageChunk()
      .then((mod) => { if (!cancelled) setState({ mod, error: null }) })
      .catch((error) => {
        console.debug?.('[omnimux-assets:action-card] stage chunk load failed:', error instanceof Error ? error.message : String(error))
        if (!cancelled) setState({ mod: null, error })
      })
    return () => { cancelled = true }
  }, [state.mod])
  const Comp = state.mod?.ProductImportActionCard
  if (Comp) return createElement(Comp, props)
  if (state.error) return props.fallback
  return createElement('div', { role: 'status' }, props.summary)
}

function renderAssetsIcon(size = 16) {
  return createElement('svg', {
    width: size,
    height: size,
    viewBox: '0 0 22 22',
    fill: 'none',
    xmlns: 'http://www.w3.org/2000/svg',
  }, [
    createElement('path', {
      key: 'p',
      fill: 'currentColor',
      fillRule: 'evenodd',
      clipRule: 'evenodd',
      d: 'm7.249 11.552-1.691.323A2.335 2.335 0 0 0 6 16.5h10a2.333 2.333 0 0 0 .443-4.625l-1.691-.323.216-1.708a4 4 0 1 0-7.936 0l.217 1.708ZM5.167 9.333a5.833 5.833 0 1 1 11.62.741 4.168 4.168 0 0 1-.787 8.26H6a4.167 4.167 0 0 1-.787-8.26 5.89 5.89 0 0 1-.046-.74Z',
    }),
  ])
}

/**
 * @param {{
 *   locale: { register: Function, bind: Function },
 *   slots: { inject: Function, register: Function },
 *   inject?: Function,
 *   effect?: Function,
 * }} ctx
 */
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'omnimux-assets: dictionaries')
  ctx.effect(
    () => ctx.locale.register(PRODUCTS_NS, { zh: productsZh, en: productsEn }),
    'omnimux-assets: products dictionaries',
  )
  const t = ctx.locale.bind(NS)
  const productT = ctx.locale.bind(PRODUCTS_NS)

  ctx.effect(() => mountSidebarEntry(null, t, ctx.locale), 'omnimux-assets: sidebar entry')
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'omnimux-quick-prompts-bar',
    order: -10,
    locale: NS,
    inject: (sessionId) => ({ sessionId, t }),
  }, LazyQuickPromptsFloatRow)), 'omnimux-assets: quick prompts float bar')
  ctx.effect(() => ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right',
    id: 'omnimux-quick-prompts-trigger',
    order: 15,
    locale: NS,
    inject: (sessionId) => ({ sessionId, t }),
  }, LazyQuickPromptsTrigger)), 'omnimux-assets: quick prompts trigger')

  const registerAssetsTab = (sidebarRightTabs) => {
    if (!sidebarRightTabs || typeof sidebarRightTabs.register !== 'function') return () => {}
    const tabCtx = {
      sidebarRightTabs,
      slots: ctx.slots,
      locale: ctx.locale,
      get: typeof ctx.get === 'function' ? ctx.get.bind(ctx) : undefined,
      inject: typeof ctx.inject === 'function' ? ctx.inject.bind(ctx) : undefined,
    }
    const unregisterAssets = registerNativeWorkbenchTab(tabCtx, {
      id: ASSETS_TAB_ID,
      title: () => {
        try {
          const value = t('nav')
          if (value && value !== 'nav') return value
        } catch {}
        return '资产库'
      },
      icon: renderAssetsIcon,
      order: 15,
      hidden: false,
      single: true,
      component: (props) => createElement(LazyAssetsStage, { ...props, t, productT }),
    })
    const unregisterAssetHub = registerNativeWorkbenchTab(tabCtx, {
      id: ASSET_HUB_TAB_ID,
      title: () => {
        try {
          const value = t('assetHub.tabTitle')
          if (value && value !== 'assetHub.tabTitle') return value
        } catch {}
        return '素材工作台'
      },
      order: 6,
      hidden: false,
      single: true,
      component: (props) => createElement(LazyAssetHubPanel, { ...props, t, sessions: ctx.get?.('sessions') }),
    })
    return () => {
      unregisterAssets?.()
      unregisterAssetHub?.()
    }
  }

  const bindWorkbench = (patch) => {
    try {
      window.__omnimuxWorkbench?.bind?.(patch)
    } catch {}
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['sidebarRight', 'sidebarRightTabs'], (inner) => {
      const sidebarRight = inner.sidebarRight ?? inner.get?.('sidebarRight')
      const sidebarRightTabs = inner.sidebarRightTabs ?? inner.get?.('sidebarRightTabs')
      bindWorkbench({ sidebarRight, sidebarRightTabs })
      const registerEffect = typeof inner.effect === 'function' ? inner.effect.bind(inner) : ctx.effect?.bind(ctx)
      if (registerEffect) {
        registerEffect(() => registerAssetsTab(sidebarRightTabs), 'omnimux-assets: library tab')
      } else {
        registerAssetsTab(sidebarRightTabs)
      }
    })
    ctx.inject(['layout', 'sessions'], (inner) => {
      bindWorkbench({ layout: inner.layout, sessions: inner.sessions })
    })
    ctx.inject(['actionCards'], (inner) => {
      const actionCards = inner.actionCards ?? inner.get?.('actionCards')
      if (!actionCards || typeof actionCards.register !== 'function') return
      const registerCard = () => actionCards.register({
        action: 'omnimux_product_import_plan',
        locale: PRODUCTS_NS,
        Body: LazyProductImportActionCard,
      })
      const registerEffect = typeof inner.effect === 'function' ? inner.effect.bind(inner) : ctx.effect?.bind(ctx)
      if (registerEffect) registerEffect(registerCard, 'omnimux-assets: product import action card')
      else registerCard()
    })
  }
}
