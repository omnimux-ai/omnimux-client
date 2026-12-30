import { createElement, Fragment, useCallback, useMemo } from 'react'
import { workspaceBrowserSources } from './projection.js'
import { createProjectSearch } from './project-search.js'
import { SidebarBotsProjectsSplit } from './sidebar-split.js'

const WORKSPACE_SLOT = 'sidebar.workspaces'
const NATIVE_MODULE = '@deepseek-ai/dsh-client-ui-workspace'
const MANAGED_PRIORITY = -10
const DSH_VERSION = '0.4.0-rc.1'
// The packaged Client publishes the seven-character form in its boot manifest.
const DSH_COMMIT = 'a27af8b2726eccfcbdbffc1c79b5100248bb81bc'

export const BOT_TREE_SLOT = 'omnimux.bots.tree'

// These are leaf seats of WorkspaceBrowser at the pinned commit. The global
// Session context-menu content and its legacy menu-item seat stay with DSH.
const BROWSER_SLOTS = [
  { native: 'sidebar.workspaces.directoryFlow', alias: 'omnimux.bots.projects.directoryFlow', kind: 'single' },
  { native: 'sidebar.workspaces.header.action', alias: 'omnimux.bots.projects.header.action', kind: 'list' },
  { native: 'sidebar.workspaces.session.row.action', alias: 'omnimux.bots.projects.row.action', kind: 'list' },
  { native: 'sidebar.session.row.leading', alias: 'omnimux.bots.projects.row.leading', kind: 'list', inline: true },
  { native: 'sidebar.session.row.trailing', alias: 'omnimux.bots.projects.row.trailing', kind: 'list', inline: true },
  { native: 'sidebar.session.row.hover', alias: 'omnimux.bots.projects.row.hover', kind: 'list' },
]
const ALIAS_BY_NAME = new Map(BROWSER_SLOTS.map(slot => [slot.native, slot.alias]))
const EMPTY_OWNERSHIP = Object.freeze({ ownedSessionIds: Object.freeze([]) })
const PROJECTS_TITLE = Object.freeze({
  zh: '项目', en: 'Projects', ja: 'プロジェクト', es: 'Proyectos', fr: 'Projets', de: 'Projekte', ru: 'Проекты', pt: 'Projetos',
})
const SPLIT_RESIZE_LABEL = Object.freeze({
  zh: '调整 Bots 与项目分栏高度', en: 'Resize Bots and Projects split',
})
const SPLIT_RESIZE_TOOLTIP = Object.freeze({
  zh: '拖动调整高度，双击恢复默认', en: 'Drag to resize, double-click to reset',
})
const RESTORE_BOTS_LABEL = Object.freeze({
  zh: '开启 Bots 栏', en: 'Show Bots',
})

function supportsRelease(release) {
  return release?.version === DSH_VERSION
    && (release.commit === DSH_COMMIT || release.commit === DSH_COMMIT.slice(0, 7))
}

/** Read the native descriptor and check the private composition shape we reuse. */
function readNativeEntry(slots) {
  const seat = slots.spec(WORKSPACE_SLOT)
  if (seat?.scope !== 'root' || seat.kind !== 'single' || typeof seat.inject?.hooks?.sectionScroller !== 'function') return undefined
  const candidates = slots.entries(WORKSPACE_SLOT).filter(entry => entry.module === NATIVE_MODULE)
  if (candidates.length !== 1) return undefined
  const [entry] = candidates
  if (typeof entry.component !== 'function' || typeof entry.inject !== 'function'
    || typeof entry.store?.create !== 'function' || entry.locale !== 'workspace'
    || (entry.options.priority ?? 0) !== 0 || Object.keys(entry.children ?? {}).length !== BROWSER_SLOTS.length) return undefined
  const matches = BROWSER_SLOTS.every(({ native, kind, inline }) => {
    const spec = entry.children[native]
    return spec?.kind === kind && spec.scope === 'root' && spec.inline === inline && slots.spec(native) === spec
  })
  return matches ? entry : undefined
}

function createWorkspaceRegion(NativeWorkspaceBrowser, readProjectsTitle, readSplitLabel, readSplitTooltip, readRestoreBotsLabel) {
  return function BotWorkspaceRegion({
    renderSlot, t, wide, expandSidebar, useBotTreeAvailable, useProjectOwnership, searchSessions, ...nativeProps
  }) {
    const botTreeAvailable = useBotTreeAvailable(value => value)
    const owned = useProjectOwnership(value => value)
    // An empty list can mean Bots is still loading. Only the Host can decide
    // which excerpts are visible. Rebinding cancels the previous search.
    // WorkspaceBrowser keeps previous pages on rebind. Keep their short
    // references for the lifetime of this browser, never across mounts.
    const searchProjects = useMemo(createProjectSearch, [])
    const search = useMemo(() => searchProjects.bind(null), [owned, searchSessions, searchProjects])
    const renderBrowserSlot = useCallback((name, owner, options) => {
      const alias = ALIAS_BY_NAME.get(name)
      if (alias === undefined) throw new Error(`omnimux: unsupported workspace browser child ${name}`)
      return renderSlot(alias, owner, options)
    }, [renderSlot])
    const translate = useCallback(
      (key, params) => botTreeAvailable && key === 'section.workspaces' ? readProjectsTitle() : t(key, params),
      [botTreeAvailable, t],
    )

    const botsSlot = renderSlot(BOT_TREE_SLOT, { wide, expandSidebar })
    const projectsSlot = createElement(NativeWorkspaceBrowser, {
      ...nativeProps,
      wide,
      expandSidebar,
      searchSessions: search,
      renderSlot: renderBrowserSlot,
      t: translate,
    })

    if (wide && botTreeAvailable) {
      return createElement(SidebarBotsProjectsSplit, {
        botsSlot,
        projectsSlot,
        resizeLabel: readSplitLabel(),
        resizeTooltip: readSplitTooltip(),
        restoreBotsLabel: readRestoreBotsLabel(),
      })
    }

    return createElement(Fragment, null, botsSlot, projectsSlot)
  }
}

function registerRegion(slots, native, sources, readProjectsTitle, readSplitLabel, readSplitTooltip, readRestoreBotsLabel) {
  const component = createWorkspaceRegion(native.component, readProjectsTitle, readSplitLabel, readSplitTooltip, readRestoreBotsLabel)
  const children = { [BOT_TREE_SLOT]: { kind: 'single', scope: 'root' } }
  for (const { native: name, alias } of BROWSER_SLOTS) children[alias] = native.children[name]
  const dispose = slots.register({
    name: WORKSPACE_SLOT,
    id: 'omnimux-bot-workspace',
    priority: MANAGED_PRIORITY,
    children,
    store: native.store,
    locale: native.locale,
    inject: (...args) => {
      const bindings = native.inject(...args)
      return { ...bindings, hooks: { ...bindings.hooks, ...sources } }
    },
  }, component)
  return { native, component, dispose, aliases: new Map() }
}

/** Mirror live leaf registrations while keeping unchanged entries mounted. */
function syncAlias(slots, name, entries, aliases) {
  const active = new Set(entries)
  for (const [entry, dispose] of aliases) {
    if (active.has(entry)) continue
    dispose()
    aliases.delete(entry)
  }
  for (const entry of entries) {
    if (aliases.has(entry)) continue
    aliases.set(entry, slots.register({
      ...entry.options,
      name,
      store: entry.store,
      inject: entry.inject,
      locale: entry.locale,
      registrant: entry.registrant,
    }, entry.component))
  }
}

function followNativeRegion(slots, sources, readProjectsTitle, readSplitLabel, readSplitTooltip, readRestoreBotsLabel) {
  let region
  let failedNative
  const clearRegion = () => {
    const previous = region
    region = undefined
    if (previous === undefined) return
    for (const aliases of previous.aliases.values()) {
      for (const dispose of aliases.values()) dispose()
    }
    previous.dispose()
  }

  const reconcile = () => {
    const native = readNativeEntry(slots)
    const winner = slots.entriesOfSlot(WORKSPACE_SLOT)[0]
    if (native === undefined || (winner !== native && winner?.component !== region?.component)) {
      clearRegion()
      return
    }
    if (native === failedNative) return
    if (region?.native === native && winner === native) {
      // The renderer has abdicated the managed entry. Leave DSH elected for
      // this native generation, including after alias contributions change.
      failedNative = native
      clearRegion()
      return
    }
    const registrations = BROWSER_SLOTS.map(({ native: name }) => slots.entriesOfSlot(name))
    if (registrations.some(entries => entries.some(entry => entry.children !== undefined || entry.select !== undefined))) {
      clearRegion()
      return
    }
    try {
      if (region?.native !== native) {
        clearRegion()
        region = registerRegion(slots, native, sources, readProjectsTitle, readSplitLabel, readSplitTooltip, readRestoreBotsLabel)
      }
      BROWSER_SLOTS.forEach(({ alias }, index) => {
        let mirrored = region.aliases.get(alias)
        if (mirrored === undefined) {
          mirrored = new Map()
          region.aliases.set(alias, mirrored)
        }
        syncAlias(slots, alias, registrations[index], mirrored)
      })
    } catch (error) {
      // Registry refusal leaves the native entry elected. Retry on a new
      // native registration, since disposing our shadow also ticks this slot.
      failedNative = native
      clearRegion()
      console.warn('[omnimux] Workspace sidebar composition unavailable', error)
    }
  }

  const subscriptions = [WORKSPACE_SLOT, ...BROWSER_SLOTS.map(slot => slot.native)]
    .map(name => slots.subscribe(name, reconcile))
  reconcile()
  return () => {
    for (const unsubscribe of subscriptions) unsubscribe()
    clearRegion()
  }
}

/**
 * Compose Bots and the official WorkspaceBrowser in the same native seat.
 * Call from Hub's optional Client inject for modules, sessions, workspaces,
 * and omnimuxBotsClient. Removing that service restores the native occupant.
 */
export function registerBotWorkspace(ctx) {
  if (!supportsRelease(ctx.modules?.manifest?.release)) return
  const { slots, locale, omnimuxBotsClient } = ctx
  const botTreeAvailable = {
    getSnapshot: () => slots.entriesOfSlot(BOT_TREE_SLOT).length > 0,
    subscribe: listener => slots.subscribe(BOT_TREE_SLOT, listener),
  }
  // A Bot service can arrive before its UI, or the UI can abdicate on error.
  // Keep sessions reachable through Projects until the Bot tree can show them.
  const visibleOwnership = {
    getSnapshot: () => botTreeAvailable.getSnapshot() ? omnimuxBotsClient.getSnapshot() : EMPTY_OWNERSHIP,
    subscribe: listener => {
      const unsubscribeTree = botTreeAvailable.subscribe(listener)
      const unsubscribeOwnership = omnimuxBotsClient.subscribe(listener)
      return () => {
        unsubscribeTree()
        unsubscribeOwnership()
      }
    },
  }
  const sources = { ...workspaceBrowserSources(omnimuxBotsClient, visibleOwnership, ctx.workspaces.list, ctx.sessions.list), botTreeAvailable }
  return slots.inject(
    WORKSPACE_SLOT,
    () => followNativeRegion(
      slots,
      sources,
      () => locale.resolveText(PROJECTS_TITLE),
      () => locale.resolveText(SPLIT_RESIZE_LABEL),
      () => locale.resolveText(SPLIT_RESIZE_TOOLTIP),
      () => locale.resolveText(RESTORE_BOTS_LABEL),
    ),
  )
}
