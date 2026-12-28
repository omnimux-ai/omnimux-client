import { createElement, useEffect, useState } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'
import { NS, en, zh } from './locales.js'
import { mountSidebarEntry } from './sidebar-entry.js'
import { bindOfficialSessions } from './new-session-click.js'
import { mountSessionGuide } from '../explore/mount.js'

export const name = 'omnimux-inspiration'
export const inject = ['slots', 'locale']

export const INSPIRATION_TAB_ID = 'omnimux-inspiration:library'
const INSPIRATION_SOCIAL_TOOLVIEW_KEYS = Object.freeze([
  'inspiration_search',
  'inspiration_get',
  'inspiration_rival_posts',
  'inspiration_rival_post',
])

let cachedStagePromise = null
let cachedStageModule = null
function loadStageChunk() {
  if (cachedStageModule) return Promise.resolve(cachedStageModule)
  if (!cachedStagePromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error('omnimux-inspiration: lazy chunk loader unavailable'))
    cachedStagePromise = Promise.resolve()
      .then(() => loader('./client.stage.js'))
      .then((mod) => { cachedStageModule = mod; return mod })
      .catch((err) => { cachedStagePromise = null; throw err })
  }
  return cachedStagePromise
}

let cachedExplorePromise = null
let cachedExploreModule = null
function loadExploreChunk() {
  if (cachedExploreModule) return Promise.resolve(cachedExploreModule)
  if (!cachedExplorePromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error('omnimux-inspiration: lazy chunk loader unavailable'))
    cachedExplorePromise = Promise.resolve()
      .then(() => loader('./client.explore.js'))
      .then((mod) => { cachedExploreModule = mod; return mod })
      .catch((err) => { cachedExplorePromise = null; throw err })
  }
  return cachedExplorePromise
}

function makeLazyView(exportName, { fallback = null } = {}) {
  return function LazyInspirationView(props) {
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
      if (!fallback) return null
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

const LazyInspirationStage = makeLazyView('InspirationStage', { fallback: true })
const LazyInspirationSocialToolView = makeLazyView('InspirationSocialToolView')

function resolveInspirationToolViewLocale(props, ctx) {
  const fromProp = typeof props?.locale === 'string' ? props.locale : undefined
  const fromGetter = typeof props?.getLocale === 'function' ? props.getLocale() : undefined
  const runtime = props?.localeRuntime ?? ctx?.locale
  let fromCtx
  try { fromCtx = runtime?.getSnapshot?.()?.active } catch { fromCtx = undefined }
  const fromDom = typeof document !== 'undefined' ? document.documentElement?.lang : undefined
  const candidate = String(fromProp || fromGetter || fromCtx || fromDom || 'zh').trim().toLowerCase()
  return candidate.startsWith('en') ? 'en' : 'zh'
}

function registerLazyPreviewService(t, target = window) {
  target.__omnimuxInspirationPreview?.dispose?.('replaced')
  let disposed = false
  let delegateDispose = null
  let delegateService = null
  const service = {
    open(options) {
      if (disposed) return () => {}
      if (delegateService) {
        return delegateService.open?.(options) ?? (() => {})
      }
      let closed = false
      let closeDelegate = null
      loadStageChunk()
        .then((mod) => {
          if (disposed || closed || typeof mod?.registerPreviewService !== 'function') return
          if (!delegateDispose) {
            if (target.__omnimuxInspirationPreview === service) {
              delete target.__omnimuxInspirationPreview
            }
            delegateDispose = mod.registerPreviewService(t, target)
            delegateService = target.__omnimuxInspirationPreview ?? null
          }
          closeDelegate = (delegateService ?? target.__omnimuxInspirationPreview)?.open?.(options) ?? null
        })
        .catch(() => { options?.onClose?.('unavailable') })
      return (reason = 'dismissed') => {
        if (closed) return
        closed = true
        if (closeDelegate) closeDelegate(reason)
        else options?.onClose?.(reason)
      }
    },
    dispose(reason = 'unavailable') {
      if (disposed) return
      disposed = true
      if (delegateDispose) {
        const stop = delegateDispose
        delegateDispose = null
        delegateService = null
        stop()
      }
      if (target.__omnimuxInspirationPreview === service) delete target.__omnimuxInspirationPreview
      void reason
    },
  }
  target.__omnimuxInspirationPreview = service
  const EventConstructor = target.Event || (typeof Event !== 'undefined' ? Event : null)
  if (EventConstructor) target.dispatchEvent(new EventConstructor('omnimux:inspiration-preview:ready'))
  return () => service.dispose()
}

function registerInspirationSocialToolViews(ctx) {
  if (!ctx?.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') return []
  const disposers = []
  const getLocale = () => resolveInspirationToolViewLocale(undefined, ctx)
  for (const key of INSPIRATION_SOCIAL_TOOLVIEW_KEYS) {
    const stop = ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        {
          name: 'tool.call.toolview',
          key,
          id: key,
          locale: NS,
          inject: () => ({ localeRuntime: ctx.locale, getLocale }),
        },
        LazyInspirationSocialToolView,
      ),
    )
    if (typeof stop === 'function') disposers.push(stop)
  }
  return disposers
}
function renderInspirationIcon(size = 16) {
  return createElement('svg', {
    width: size,
    height: size,
    viewBox: '0 0 22 22',
    fill: 'none',
    xmlns: 'http://www.w3.org/2000/svg',
  }, [
    createElement('path', {
      key: 'p1',
      fill: 'currentColor',
      fillRule: 'evenodd',
      clipRule: 'evenodd',
      d: 'M1.833 4.813a2.52 2.52 0 0 1 2.521-2.521h6.875a2.52 2.52 0 0 1 2.521 2.52v12.375a2.52 2.52 0 0 1-2.52 2.521H4.353a2.52 2.52 0 0 1-2.52-2.52V4.813Zm2.521-.688h6.875c.38 0 .688.308.688.688v12.375c0 .38-.308.687-.688.687H4.354a.687.687 0 0 1-.687-.688V4.813c0-.38.307-.688.687-.688Z',
    }),
    createElement('path', {
      key: 'p2',
      fill: 'currentColor',
      d: 'm20.9 7.428-1.65-.953v9.05l1.65-.953V7.428Zm-3.483-2.011-1.834-1.059v13.284l1.834-1.059V5.417Z',
    }),
  ])
}

/**
 * Inspiration renders as a workbench tab in native ui-sidebar-right.
 * @param {{
 *   locale: { register: Function, bind: Function },
 *   slots: { inject: Function, register: Function },
 *   inject?: Function,
 *   effect?: Function,
 * }} ctx
 */
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'omnimux-inspiration: dictionaries')
  const t = ctx.locale.bind(NS)
  // The components only ever see `t`; pinning the locale service onto it lets
  // formatting read the language's real source (ctx.locale snapshot) instead
  // of probing dictionary values (R5-⑦).
  try { t.hostLocale = ctx.locale } catch { /* a frozen translator keeps the dictionary fallback */ }
  ctx.effect(() => registerLazyPreviewService(t), 'omnimux-inspiration: shared preview')
  registerInspirationSocialToolViews(ctx)


  mountSessionGuide(ctx, { loadExploreChunk, getCachedExplore: () => cachedExploreModule })
  ctx.effect(() => mountSidebarEntry(null, t, ctx.locale), 'omnimux-inspiration: sidebar entry')
  const registerInspirationTab = (sidebarRightTabs, slots) => {
    if (!sidebarRightTabs || typeof sidebarRightTabs.register !== 'function' || !slots) return () => {}
    return registerNativeWorkbenchTab({
      sidebarRightTabs,
      slots,
      locale: ctx.locale,
    }, {
      id: INSPIRATION_TAB_ID,
      title: () => {
        try {
          const value = t('nav')
          if (value && value !== 'nav') return value
        } catch (error) {
          console.debug('[omnimux-inspiration] nav title lookup failed', error)
        }
        return '灵感社区'
      },
      icon: renderInspirationIcon,
      order: 18,
      hidden: false,
      single: true,
      component: (props) => createElement(LazyInspirationStage, { ...props, t }),
    })
  }

  const bindWorkbench = (patch) => {
    try {
      window.__omnimuxWorkbench?.bind?.(patch)
    } catch (error) {
      console.debug('[omnimux-inspiration] workbench bind unavailable', error)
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
        registerEffect(() => registerInspirationTab(sidebarRightTabs, slots), 'omnimux-inspiration: library tab')
      } else {
        registerInspirationTab(sidebarRightTabs, slots)
      }
    })
    ctx.inject(['layout', 'sessions'], (inner) => {
      bindWorkbench({ layout: inner.layout, sessions: inner.sessions })
      bindOfficialSessions(inner.sessions)
    })
  }
}
