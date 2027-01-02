/**
 * Native DSH ui-sidebar-right registration adapter for OmniMux workbench tabs.
 *
 * Bridges OmniMux tab descriptors directly onto `ctx.sidebarRightTabs` and
 * the keyed `sidebar.right.pane.tab` / `sidebar.right.pane.tab.title` slots
 * without going through `dsh-better-sidebar`.
 */
import { createElement, Fragment, useEffect, useLayoutEffect, useSyncExternalStore } from 'react'

const CHIP_ICON_SIZE = 16
const IMPL_ID_PREFIX = 'omnimux-tab:'
const DEDUPE_REGISTRY_KEY = Symbol.for('omnimux.nativeTabDedupeKeys')

function getNativeTabDedupeRegistry() {
  const host = typeof globalThis !== 'undefined' ? globalThis : {}
  if (!(host[DEDUPE_REGISTRY_KEY] instanceof Map)) {
    host[DEDUPE_REGISTRY_KEY] = new Map()
  }
  return host[DEDUPE_REGISTRY_KEY]
}

/**
 * Register a cross-bundle dedupeKey resolver for a native workbench tab kind.
 * Stored on `globalThis[Symbol.for('omnimux.nativeTabDedupeKeys')]` so consumer
 * plugins loaded before the Hub never drop custom dedupe keys.
 * @param {string} kind
 * @param {(tab: { id?: string, meta?: Record<string, unknown> }) => string | undefined} fn
 * @returns {() => void}
 */
export function registerNativeTabDedupeKey(kind, fn) {
  if (typeof kind !== 'string' || !kind || typeof fn !== 'function') return () => {}
  const registry = getNativeTabDedupeRegistry()
  registry.set(kind, fn)
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    if (registry.get(kind) === fn) registry.delete(kind)
  }
}

/**
 * Look up the registered dedupeKey resolver for a native workbench tab kind.
 * @param {string} kind
 * @returns {((tab: { id?: string, meta?: Record<string, unknown> }) => string | undefined) | undefined}
 */
export function getNativeTabDedupeKey(kind) {
  if (typeof kind !== 'string' || !kind) return undefined
  return getNativeTabDedupeRegistry().get(kind)
}

/**
 * Test-only: clear all registered native tab dedupeKey resolvers.
 */
export function clearNativeTabDedupeKeysForTests() {
  getNativeTabDedupeRegistry().clear()
}

function getWorkbenchGlobal() {
  return typeof globalThis !== 'undefined' && globalThis.window
    ? globalThis.window.__omnimuxWorkbench
    : undefined
}

function getLocaleService(ctx) {
  if (!ctx || typeof ctx !== 'object') return undefined
  if (typeof ctx.get === 'function') {
    try {
      const resolved = ctx.get('locale')
      if (resolved) return resolved
    } catch {
      // Fall through to direct property access.
    }
  }
  try {
    return ctx.locale
  } catch {
    return undefined
  }
}

/**
 * Resolve a descriptor title callback or string into a non-empty display string.
 * @param {string | ((seed?: object) => string) | undefined} title
 * @param {object} [seed]
 * @param {string} [fallback]
 * @returns {string}
 */
export function resolveNativeTabTitle(title, seed, fallback = '') {
  if (typeof title === 'function') {
    try {
      const value = seed === undefined ? title() : title(seed)
      if (typeof value === 'string' && value.trim()) return value
    } catch {
      // Fall back to static seed title or tab id when locale lookup throws early.
    }
  } else if (typeof title === 'string' && title.trim()) {
    return title
  }
  if (typeof seed?.title === 'string' && seed.title.trim()) return seed.title
  return fallback
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function mergeMeta(paramsMeta, overlayMeta, overlayRev, navRev) {
  const hasParams = isPlainObject(paramsMeta)
  const hasOverlay = isPlainObject(overlayMeta)
  if (!hasParams && !hasOverlay) return undefined
  if (!hasOverlay) return paramsMeta
  if (!hasParams) return overlayMeta
  // Same navigation revision: overlay mutations (e.g. claimCanvasClipNavigation clearing clip: null)
  // win over the original params.meta. A newer navigation revision lets fresh params override old keys.
  if (overlayRev >= navRev || overlayRev === -1) {
    return { ...paramsMeta, ...overlayMeta }
  }
  return { ...overlayMeta, ...paramsMeta }
}

function resolveEffectiveTitle(descriptorTitle, params, overlay, tab, fallback) {
  const navRev = typeof tab?.navigation?.revision === 'number' ? tab.navigation.revision : 0
  const overlayRev = typeof overlay?.navigationRevision === 'number' ? overlay.navigationRevision : -2
  if ((overlayRev >= navRev || overlayRev === -1) && typeof overlay?.title === 'string' && overlay.title.trim()) {
    return overlay.title
  }
  if (typeof params?.title === 'string' && params.title.trim()) {
    return params.title
  }
  if (overlayRev >= 0 && overlayRev < navRev && typeof overlay?.title === 'string' && overlay.title.trim()) {
    return overlay.title
  }
  const resolved = resolveNativeTabTitle(descriptorTitle, params, '')
  if (resolved) return resolved
  if (typeof tab?.title === 'string' && tab.title.trim()) return tab.title
  return fallback
}

function normalizeSessionId(sessionId) {
  return typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : ''
}

function overlayKey(tabId, sessionId) {
  const sid = normalizeSessionId(sessionId)
  return sid ? `s:${JSON.stringify([sid, tabId])}` : `g:${tabId}`
}

/**
 * Create a per-workbench overlay store keyed by `(sessionId, tab.id)`.
 * DSH mints `tab.id` per session starting at 0 (`tab1`, `tab2`, ...) and keeps
 * off-screen session occurrences alive across session switches, so scoping by
 * `sessionId` prevents cross-session title/meta collisions and abort poisoning.
 */
export function createNativeTabOverlayStore() {
  /** @type {Map<string, { title?: string, meta?: Record<string, unknown>, navigationRevision: number }>} */
  const entries = new Map()
  /** @type {Map<string, number>} */
  const metaRevisions = new Map()
  let nextMetaRevision = 0
  /** @type {Map<string, { signal: AbortSignal, handler: () => void }>} */
  const abortBindings = new Map()
  /** @type {Set<string>} */
  const abortedIds = new Set()
  /** @type {Set<() => void>} */
  const listeners = new Set()

  const rememberAborted = (key) => {
    abortedIds.delete(key)
    abortedIds.add(key)
    if (abortedIds.size > 256) {
      const oldest = abortedIds.values().next().value
      if (oldest !== undefined) abortedIds.delete(oldest)
    }
  }

  const emit = () => {
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        console.error('[native-tab-overlay] listener error:', error)
      }
    }
  }

  const detachAbort = (key) => {
    const binding = abortBindings.get(key)
    if (!binding) return
    abortBindings.delete(key)
    try {
      binding.signal.removeEventListener?.('abort', binding.handler)
    } catch {
      // ignore
    }
  }

  const removeKey = (key) => {
    detachAbort(key)
    metaRevisions.delete(key)
    if (!entries.delete(key)) return false
    emit()
    return true
  }

  const bindSignal = (key, signal) => {
    if (!signal || typeof signal.addEventListener !== 'function') return false
    if (signal.aborted) {
      rememberAborted(key)
      removeKey(key)
      return true
    }
    abortedIds.delete(key)
    const existing = abortBindings.get(key)
    if (existing?.signal === signal) return false
    if (existing) detachAbort(key)
    const handler = () => {
      rememberAborted(key)
      removeKey(key)
    }
    signal.addEventListener('abort', handler, { once: true })
    abortBindings.set(key, { signal, handler })
    return false
  }

  return {
    get(tabId, sessionId) {
      if (typeof tabId !== 'string' || !tabId) return undefined
      return entries.get(overlayKey(tabId, sessionId))
    },

    getMetaRevision(tabId, sessionId) {
      if (typeof tabId !== 'string' || !tabId) return 0
      return metaRevisions.get(overlayKey(tabId, sessionId)) ?? 0
    },

    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    syncFromNavigation(tabId, navigation, signal, sessionId) {
      if (typeof tabId !== 'string' || !tabId) return false
      const key = overlayKey(tabId, sessionId)
      if (bindSignal(key, signal)) return false
      const revision = typeof navigation?.revision === 'number' ? navigation.revision : 0
      const prev = entries.get(key)
      if (prev && prev.navigationRevision >= 0 && revision <= prev.navigationRevision) return false
      const params = isPlainObject(navigation?.params) ? navigation.params : undefined
      const preSyncedMutation = Boolean(prev && prev.navigationRevision === -1)
      const next = {
        ...(prev || {}),
        navigationRevision: revision,
      }
      if (preSyncedMutation) {
        // React runs child effects before parent effects; preserve local mutations applied before initial sync.
        if (typeof next.title !== 'string' && typeof params?.title === 'string' && params.title.trim()) {
          next.title = params.title
        }
        if (isPlainObject(params?.meta)) {
          next.meta = isPlainObject(prev?.meta)
            ? { ...params.meta, ...prev.meta }
            : { ...params.meta }
        }
      } else {
        if (typeof params?.title === 'string' && params.title.trim()) {
          next.title = params.title
        }
        if (isPlainObject(params?.meta)) {
          next.meta = isPlainObject(prev?.meta)
            ? { ...prev.meta, ...params.meta }
            : { ...params.meta }
        }
      }
      if (isPlainObject(params?.meta) && !(preSyncedMutation && metaRevisions.has(key))) {
        metaRevisions.set(key, ++nextMetaRevision)
      }
      entries.set(key, next)
      emit()
      return true
    },

    updateTab(tabId, patch, sessionId) {
      if (typeof tabId !== 'string' || !tabId || !isPlainObject(patch)) return false
      const key = overlayKey(tabId, sessionId)
      if (abortedIds.has(key)) return false
      const prev = entries.get(key)
      let changed = false
      const next = {
        ...(prev || { navigationRevision: -1 }),
      }
      if (typeof patch.title === 'string' && patch.title.trim() && patch.title !== prev?.title) {
        next.title = patch.title
        changed = true
      }
      if (isPlainObject(patch.meta)) {
        // Explicit `null` values in patch.meta are preserved (used to clear consumed fields such as `clip: null`).
        next.meta = isPlainObject(prev?.meta)
          ? { ...prev.meta, ...patch.meta }
          : { ...patch.meta }
        metaRevisions.set(key, ++nextMetaRevision)
        changed = true
      }
      if (!changed) return false
      entries.set(key, next)
      emit()
      return true
    },

    delete(tabId, sessionId) {
      if (typeof tabId !== 'string' || !tabId) return false
      return removeKey(overlayKey(tabId, sessionId))
    },

    clear() {
      for (const key of [...abortBindings.keys()]) detachAbort(key)
      abortedIds.clear()
      metaRevisions.clear()
      if (entries.size === 0) return
      entries.clear()
      emit()
    },
  }
}

const NOOP_SUBSCRIBE = () => () => {}

function useTabOverlay(tabId, sessionId) {
  const wb = getWorkbenchGlobal()
  const subscribe = typeof wb?.subscribeTabOverlay === 'function'
    ? wb.subscribeTabOverlay
    : NOOP_SUBSCRIBE
  const getSnapshot = () => (tabId && typeof wb?.getTabOverlay === 'function' ? wb.getTabOverlay(tabId, sessionId) : undefined)
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function useLocaleRevision(locale) {
  return useSyncExternalStore(
    locale && typeof locale.subscribe === 'function'
      ? (listener) => locale.subscribe(listener)
      : NOOP_SUBSCRIBE,
    () => {
      if (!locale) return ''
      try {
        const snap = locale.getSnapshot?.()
        const active = snap?.active ?? locale.getLocale?.()?.active ?? ''
        const revision = snap?.revision ?? ''
        return `${active}:${revision}`
      } catch {
        return ''
      }
    },
    () => '',
  )
}

function buildTabIcon(icon) {
  if (typeof icon === 'function') {
    try {
      return icon(CHIP_ICON_SIZE)
    } catch {
      return null
    }
  }
  return icon ?? null
}

/**
 * Register an OmniMux workbench tab directly against DSH native `sidebarRightTabs`
 * and `sidebar.right.pane.tab` / `sidebar.right.pane.tab.title` slots.
 *
 * Preserves `kind === descriptor.id` so persisted layouts created under
 * `dsh-better-sidebar` continue rendering without migration.
 *
 * @param {{
 *   sidebarRightTabs: { register: (definition: object) => () => void },
 *   slots: { inject: (name: string, cb: () => (() => void)) => (() => void), register: (opts: object, component: Function) => (() => void) },
 *   locale?: { subscribe?: Function, getSnapshot?: Function, getLocale?: Function },
 *   effect?: (cb: () => (() => void), label?: string) => (() => void),
 * }} ctx
 * @param {{
 *   id: string,
 *   title: string | ((seed?: object) => string),
 *   icon?: ((size: number) => unknown) | unknown,
 *   order?: number,
 *   hidden?: boolean,
 *   single?: boolean,
 *   multiple?: boolean,
 *   dedupeKey?: (tab: { id?: string, meta?: Record<string, unknown> }) => string | undefined,
 *   keepMounted?: boolean, // defaults to false; opt in only when unmounting hidden tabs cannot safely recover active work (e.g. interactive video export)
 *   guide?: readonly object[],
 *   component: Function,
 * }} descriptor
 * @returns {() => void} idempotent composite disposer
 */
export function registerNativeWorkbenchTab(ctx, descriptor) {
  if (!ctx?.sidebarRightTabs || typeof ctx.sidebarRightTabs.register !== 'function') {
    throw new Error('registerNativeWorkbenchTab: ctx.sidebarRightTabs.register is required')
  }
  if (!ctx?.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') {
    throw new Error('registerNativeWorkbenchTab: ctx.slots.inject/register is required')
  }
  if (!descriptor || typeof descriptor.id !== 'string' || !descriptor.id) {
    throw new Error('registerNativeWorkbenchTab: descriptor.id is required')
  }
  if (typeof descriptor.component !== 'function') {
    throw new Error(`registerNativeWorkbenchTab(${descriptor.id}): descriptor.component is required`)
  }

  const kind = descriptor.id
  const implId = `${IMPL_ID_PREFIX}${kind}`
  const BodyComponent = descriptor.component
  let liveLocale = getLocaleService(ctx)
  const localeListeners = new Set()
  const subscribeLocale = (listener) => {
    localeListeners.add(listener)
    const unsubCurrent = liveLocale && typeof liveLocale.subscribe === 'function'
      ? liveLocale.subscribe(listener)
      : () => {}
    return () => {
      localeListeners.delete(listener)
      unsubCurrent()
    }
  }
  const localeAdapter = {
    subscribe: subscribeLocale,
    getSnapshot: () => liveLocale?.getSnapshot?.(),
    getLocale: () => liveLocale?.getLocale?.(),
  }

  function NavSyncSentinel({ sessionId, tabId, navigation, signal }) {
    const navRev = typeof navigation?.revision === 'number' ? navigation.revision : 0
    // Runs as the first sibling before BodyComponent so re-navigation revisions (e.g. rev 1 -> rev 2)
    // land before any child useLayoutEffect/useEffect calls updateTab().
    useLayoutEffect(() => {
      if (!tabId) return
      getWorkbenchGlobal()?.syncNativeTabNavigation?.(tabId, navigation, signal, sessionId)
    }, [sessionId, tabId, navigation, navRev, signal])
    return null
  }

  function NativeTabBodyBridge(props) {
    const info = typeof props?.useTabInfo === 'function' ? props.useTabInfo() : undefined
    const tab = info?.tab
    const sidebar = info?.sidebar
    const panel = info?.panel
    const tabId = tab?.id ?? kind
    const navigation = tab?.navigation
    const navRev = typeof navigation?.revision === 'number' ? navigation.revision : 0
    const params = isPlainObject(navigation?.params) ? navigation.params : undefined
    const sessionId = props?.sessionId ?? params?.scope?.sessionId
    const overlay = useTabOverlay(tab?.id, sessionId)
    const overlayRev = typeof overlay?.navigationRevision === 'number' ? overlay.navigationRevision : -2

    useEffect(() => {
      if (!tab?.id) return
      getWorkbenchGlobal()?.notifyNativeTabStateChange?.()
    }, [tab?.id, tab?.visible, navRev])

    const effectiveMeta = mergeMeta(params?.meta, overlay?.meta, overlayRev, navRev)
    const effectiveTitle = resolveEffectiveTitle(descriptor.title, params, overlay, tab, kind)
    const effectiveScope = {
      ...(isPlainObject(params?.scope) ? params.scope : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
    }

    return createElement(Fragment, null,
      createElement(NavSyncSentinel, { sessionId, tabId: tab?.id, navigation, signal: tab?.signal }),
      createElement(BodyComponent, {
        visible: tab?.visible !== false,
        tab: {
          id: tabId,
          type: kind,
          title: effectiveTitle,
          ...(params?.path !== undefined ? { path: params.path } : {}),
          ...(effectiveMeta !== undefined ? { meta: effectiveMeta } : {}),
          ...(tab?.contentId !== undefined ? { contentId: tab.contentId } : {}),
          ...(params?.extra !== undefined ? { extra: params.extra } : {}),
        },
        scope: effectiveScope,
        ...(params?.extra !== undefined ? { extra: params.extra } : {}),
        ...(params !== undefined ? { params } : {}),
        ...(sidebar !== undefined ? { sidebar } : {}),
        ...(panel !== undefined ? { panel } : {}),
        ...(navigation !== undefined ? { navigation } : {}),
        onClose: () => { tab?.actions?.close?.() },
      }),
    )
  }

  function NativeTabTitleBridge(props) {
    const info = typeof props?.useTabInfo === 'function' ? props.useTabInfo() : undefined
    const tab = info?.tab
    const params = isPlainObject(tab?.navigation?.params) ? tab.navigation.params : undefined
    const sessionId = props?.sessionId ?? params?.scope?.sessionId
    const overlay = useTabOverlay(tab?.id, sessionId)
    useLocaleRevision(localeAdapter)
    const title = resolveEffectiveTitle(descriptor.title, params, overlay, tab, kind)
    const icon = buildTabIcon(descriptor.icon)
    if (!icon) return title
    return createElement(Fragment, null, icon, title)
  }

  const disposers = []
  const track = (disposer) => {
    if (typeof disposer === 'function') disposers.push(disposer)
  }

  if (!liveLocale && typeof ctx.inject === 'function') {
    track(ctx.inject(['locale'], (inner) => {
      const nextLocale = getLocaleService(inner)
      if (!nextLocale) return () => {}
      liveLocale = nextLocale
      const off = typeof nextLocale.subscribe === 'function'
        ? nextLocale.subscribe(() => { for (const fn of localeListeners) fn() })
        : () => {}
      for (const fn of localeListeners) fn()
      return () => {
        off()
        if (liveLocale === nextLocale) liveLocale = undefined
      }
    }))
  }

  const definition = {
    id: implId,
    kind,
    multiple: descriptor.multiple === true || descriptor.single === false,
    keepMounted: descriptor.keepMounted === true,
    priority: 'extension',
    title: () => resolveNativeTabTitle(descriptor.title, undefined, kind),
    ...(Array.isArray(descriptor.guide) ? { guide: descriptor.guide } : {}),
  }

  track(ctx.sidebarRightTabs.register(definition))
  if (typeof descriptor.dedupeKey === 'function') {
    track(registerNativeTabDedupeKey(kind, descriptor.dedupeKey))
  }
  track(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab', key: implId },
    NativeTabBodyBridge,
  )))
  track(ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab.title', key: implId },
    NativeTabTitleBridge,
  )))

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      try {
        disposers[i]()
      } catch (error) {
        console.error(`[native-tab-registry] dispose failed for ${kind}:`, error)
      }
    }
  }
}
