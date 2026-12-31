import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import * as clientStore from '@deepseek-ai/dsh-client-store'

const hooks = vi.hoisted(() => ({ effects: [] as (() => unknown)[], states: [] as unknown[], cursor: 0 }))
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: (effect: () => unknown) => { hooks.effects.push(effect) },
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => {
    const index = hooks.cursor++
    if (!(index in hooks.states)) hooks.states[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    return [hooks.states[index], (next: unknown) => {
      hooks.states[index] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(hooks.states[index]) : next
    }]
  },
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: 'button', PluginArtworkDefault: 'svg', PluginArtworkSubagent: 'svg', Switch: 'input', StateDot: 'span',
  Toast: 'aside', Modal: 'dialog', IconSettingsOutlineRegular: 'svg',
  IconWarningOutlineRegular: 'svg', Tag: 'span',
}))
import { registerPluginControls } from '../src/client/plugin-controls.tsx'
import { ComputerUseSettings } from '../src/client/computer-use.tsx'

afterEach(() => { hooks.effects = []; hooks.states = []; hooks.cursor = 0; vi.unstubAllGlobals() })

type Node = { type: string | ((props: any) => Node); props: Record<string, any> }
const jsx = (type: Node['type'], props: Node['props']): Node => ({ type, props })
const nodes = (value: unknown): Node[] => Array.isArray(value) ? value.flatMap(nodes)
  : value && typeof value === 'object' && 'type' in value && 'props' in value
    ? [value as Node, ...nodes((value as Node).props.children)] : []
const component = (tree: Node, name: string): Node | undefined => nodes(tree).find(node => typeof node.type === 'function' && node.type.name === name)
const render = (node: Node): Node => (node.type as (props: Node['props']) => Node)(node.props)
const detailHero = (detail: Node): Node => component(render(detail), 'PluginDetailHero')!
const switchOf = (detail: Node): Node => render(component(detailHero(detail).props.actions, 'PluginEnableButton')!)
const workspace = (tree: Node): Node => component(tree, 'MyPluginsWorkspace')!
function railGroups(tree: Node): Array<{
  id: string; label: string; keepWhenEmpty?: boolean; headerAction?: { onClick(): void }
  entries: Array<{
    id: string; label: string; enabled?: boolean; iconSrc?: string; packageName?: string; itemId?: string
  }>
}> {
  return workspace(tree).props.groups
}
const entries = (tree: Node) => railGroups(tree).flatMap(group => group.entries)
const groups = (tree: Node) => railGroups(tree).filter(group => group.keepWhenEmpty || group.entries.length > 0).map(group => group.id)
const openEntry = (tree: Node, entryId: string): void => {
  expect(entries(tree).some(entry => entry.id === entryId)).toBe(true)
  workspace(tree).props.onSelect(entryId)
}

/** Execute the installed official page, replacing only its external services and React hook scheduler. */
function fixture() {
  const hookState: unknown[] = []
  let cursor = 0
  let renderingPage = false
  // Layout effects run after each render, before the next one; the page's scroll memory runs there.
  const layoutEffects: (() => void)[] = []
  let Page: (props: Record<string, unknown>) => Node
  let navigation: any
  let mainChildren: Record<string, unknown> | undefined
  let mainInject: (() => Record<string, unknown>) | undefined
  let apply: (context: unknown) => void
  const body = { scrollTop: 0 }
  const slotEntries = new Map<string, Array<{ options: Record<string, unknown> }>>()
  const slotVersions = new Map<string, number>()
  const slotFactories = new Map<string, Node['type']>()
  const source = readFileSync(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-client-ui-plugin-manager/client'), 'utf8')
  const require = (id: string) => {
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' }
    if (id === 'react') return {
      useState(initial: unknown) {
        if (!renderingPage) return [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}]
        const index = cursor++
        if (!(index in hookState)) hookState[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
        return [hookState[index], (value: unknown) => {
          hookState[index] = typeof value === 'function' ? (value as (previous: unknown) => unknown)(hookState[index]) : value
        }]
      },
      useCallback: (fn: unknown) => fn, useEffect() {}, useId: () => 'description',
      useMemo: (memo: () => unknown) => memo(),
      useRef: (initial: unknown) => {
        if (!renderingPage) return { current: initial }
        const index = cursor++
        return hookState[index] ??= { current: initial }
      },
      useLayoutEffect(effect: () => void) { layoutEffects.push(effect) },
    }
    if (id === 'react-dom') return {}
    if (id === '@deepseek-ai/dsh-client-ui-primitives/client') return new Proxy({}, { get: (_, name) => (props: Node['props']) => jsx(String(name), props) })
    if (id === '@deepseek-ai/dsh-client-ui-slots/client') return { resolveSlotLabel: (label: unknown) => label }
    if (id === '@deepseek-ai/dsh-client-store') return clientStore
    throw new Error(`Unexpected browser dependency: ${id}`)
  }
  runInNewContext(source, {
    dshDesktop: {},
    window: { __ModuleLoader__: { load: (entry: { factory: (require: unknown) => { apply: typeof apply } }) => { apply = entry.factory(require).apply } } },
  })
  const noop = () => () => {}
  // The optional input-trigger service used for @-mentions is absent in this page fixture.
  apply!({ effect: (effect: () => void) => effect(), on: noop, provide: noop, inject: noop,
    locale: { register: noop, bind: () => (key: string) => key, resolveText: (text: string) => text,
      getSnapshot: () => ({ revision: 0 }), subscribe: noop }, remote: { $on: noop },
    // The page mounts only while the Peer may list bundles; this fixture always may.
    remoteAccess: { whenAccess: (_method: string, body: () => Iterable<unknown>) => { [...body()] } },
    layout: { panelInfo: clientStore.createSnapshotStore({ activePanelId: 'plugins' }), selectPanel: vi.fn() }, reflect: { provide: noop },
    modules: { entries: { state: { subscribe: noop, getSnapshot: () => ({ syncing: false, failures: [] }) }, retry: vi.fn(async () => {}) } },
    configForms: { describe: () => ({ getSnapshot: () => ({}), subscribe: noop }), get: () => undefined },
    slots: {
      registerFactory: ({ name }: { name: string }, view: Node['type']) => {
        slotFactories.set(name, view)
        return () => { slotFactories.delete(name) }
      },
      entries: (name: string) => slotEntries.get(name) ?? [],
      getVersion: (name: string) => slotVersions.get(name) ?? 0,
      subscribe: noop,
      inject: (_name: string, register: () => unknown) => {
        const result = register()
        if (result && typeof result === 'object' && Symbol.iterator in result) [...result as Iterable<unknown>]
      },
      register: (options: { name: string; store?: any; children?: Record<string, unknown>; inject?: () => Record<string, unknown> }, view: typeof Page) => {
        if (options.name === 'main') {
          Page = view
          navigation = options.store.create()
          mainChildren = options.children
          mainInject = options.inject
        }
        return () => {}
      },
    },
  })
  const remote = { name: '@agents-anywhere/dsh-bridge-next', enabled: true, installed: false, optional: true, official: true, availability: 'installation',
    version: '0.1.0', description: 'Remote connection', rows: [{ entryId: undefined as string | undefined, rowId: 'bridge', moduleName: 'bridge', enabled: true, phase: 'active' }] }
  const official = { ...remote, name: 'official-team', rows: [] }
  const state = { status: 'ready', refreshStatus: 'idle', packages: [official, remote] as Array<Record<string, unknown>>, busy: [] as string[], notice: null, highlight: null, confirm: null,
    install: { open: false }, versions: {}, update: null }
  const item = { id: 'desktop-next-computer-use', label: 'Computer Use (Next)' }
  // dsh 0.2.3 also lists settings sections the Plugins page shows on bundle rows; Desktop adds its bundle groups.
  const ledger = { items: [item], hasOverview: true, bundles: new Set([remote.name]), rows: new Set(), sections: [],
    groups: [] as { id: string; label: string; bundles: string[] }[],
    hiddenBundles: new Set([remote.name]), listedBundles: new Set<string>(), hiddenItems: new Set([item.id]) }
  let overview: { onOpenBundle(name: string): void; onOpenItem(id: string): void }
  let tab: { openPackage(name: string): void }
  // Tabs other plugins contribute through `plugins.tab`.
  const tabs: { id: string; label: string }[] = []
  const setEnabled = vi.fn()
  const setRowEnabled = vi.fn()
  const props = {
    useStore: (select: (state: unknown) => unknown) => select(navigation.getSnapshot()), actions: navigation.actions,
    t: (key: string) => key, ensure: vi.fn(), resolveText: (text: string) => text,
    useConfigurations: () => [], usePluginManager: () => state, useConfigLedger: () => ledger, usePluginTabs: () => tabs, setEnabled, setRowEnabled,
    useMediaQuery: () => false, useTheme: () => 'light', useSections: () => [],
    // dsh 0.2.3 reports the page's own plugin synchronization.
    useClientSync: (select: (sync: { syncing: boolean; failures: unknown[] }) => unknown) => select({ syncing: false, failures: [] }), retryClient: vi.fn(),
    useBundleDetails: (select: (details: unknown) => unknown) => select({}), useLocale: (select: (locale: { active: string }) => unknown) => select({ active: 'en' }),
    createHeaderRef: () => () => {}, useDocumentPortal: () => 'document-portal',
    ensureVersions: vi.fn(), loadDetail: vi.fn(), retryDetail: vi.fn(), detailImage: () => undefined,
    renderSlot: (name: string, owner: Record<string, unknown>, options?: unknown) => {
      if (name === 'plugins.overview') overview = owner as typeof overview
      if (name === 'plugins.tab') tab = owner as typeof tab
      return jsx('slot', { name, owner, options })
    },
    renderFactorySlot: (name: string, owner: Record<string, unknown>) => jsx(slotFactories.get(name) ?? 'slot-factory', { name, ...owner }),
  }
  return { state, remote, item, ledger, tabs, body, actions: navigation.actions, setEnabled, setRowEnabled, mainChildren, mainInject, slotEntries, slotVersions,
    page: () => {
      cursor = 0
      let tree: Node
      renderingPage = true
      try { tree = Page!(props) } finally { renderingPage = false }
      const pageBody = nodes(tree).find(node => node.props['data-plugin-body'] !== undefined)
      if (pageBody?.props.ref) pageBody.props.ref.current = body
      for (const effect of layoutEffects.splice(0)) effect()
      return tree
    },
    overview: () => overview!, tab: () => tab!,
  }
}

it('opens an overview-owned bundle through the official detail with native header actions, switch, settings and component rows', () => {
  const app = fixture()
  const list = app.page()
  expect(groups(list)).toEqual(['experimental'])
  expect(entries(list)).toHaveLength(1)
  app.overview().onOpenBundle(app.remote.name)
  const page = app.page()
  expect(nodes(page).some(node => node.props.name === 'plugins.overview')).toBe(false)
  const detail = component(page, 'PackageDetail')!
  expect(detail.props.pkg.name).toBe(app.remote.name)
  const body = render(detail)
  const hero = detailHero(detail)
  expect(nodes(render(hero)).some(node => node.props.name === 'plugins.detail.actions')).toBe(true)
  const toggle = switchOf(detail)
  expect(toggle.props['aria-checked']).toBe(true)
  toggle.props.onClick()
  expect(app.setEnabled).toHaveBeenCalledWith(app.remote.name, false)
  expect(nodes(body).some(node => node.props.name === 'plugins.bundle.config')).toBe(true)
  expect(component(body, 'RowsSection')?.props.rows).toEqual(app.remote.rows)
  detail.props.onBack()
  expect(nodes(app.page()).some(node => node.props.name === 'plugins.overview')).toBe(true)
})

it('uses the official item detail without adding Computer Use to the basic group or changing the card count', () => {
  const app = fixture()
  app.page()
  app.overview().onOpenItem(app.item.id)
  const page = app.page()
  const detail = component(page, 'ItemDetail')!
  const body = render(detail)
  const action = nodes(body).find(node => node.props.name === 'plugins.detail.actions')!
  expect(action.props.owner.subject).toEqual({ kind: 'item', id: app.item.id })
  expect(nodes(body).some(node => node.props.name === 'plugins.item' && node.props.owner.view === 'page')).toBe(true)
  component(page, 'DetailTop')!.props.onBack()
  expect(groups(app.page())).toEqual(['experimental'])
  expect(entries(app.page())).toHaveLength(1)
  app.overview().onOpenItem('missing')
  expect(component(app.page(), 'ItemDetail')).toBeUndefined()
  app.overview().onOpenBundle('missing')
  expect(component(app.page(), 'PackageDetail')).toBeUndefined()
})

it('keeps the built-in Computer Use item and its control in the native Plugins page', () => {
  const app = fixture()
  app.ledger.items.push({ id: 'ui-cua', label: 'Computer Use' })
  const page = app.page()
  expect(railGroups(page).find(group => group.id === 'builtin')?.entries).toMatchObject([{ itemId: 'ui-cua' }])
  openEntry(page, 'item:ui-cua')
  const detail = component(app.page(), 'ItemDetail')!
  expect(detail.props.item.id).toBe('ui-cua')
  const body = render(detail)
  expect(nodes(body).find(node => node.props.name === 'plugins.item.control')?.props.options.entryKey).toBe('ui-cua')
  const settings = nodes(body).find(node => node.props.name === 'plugins.item' && node.props.owner.view === 'page')!
  expect(settings.props.options.only).toBe('ui-cua')
  expect(app.setEnabled).not.toHaveBeenCalled()
  expect(app.setRowEnabled).not.toHaveBeenCalled()

  app.actions.setView({ kind: 'list' })
  app.page()
  app.overview().onOpenItem(app.item.id)
  expect(component(app.page(), 'ItemDetail')!.props.item.id).toBe(app.item.id)
})

it('labels the Computer Use (Next) item in the active language', () => {
  let language = 'zh'
  const items: { name: string; label?: () => string }[] = []
  const ctx = {
    inject: (_services: unknown, callback: (context: unknown) => void) => { callback(ctx) },
    locale: { bind: () => (key: string) => key === 'language' ? language : key },
    slots: {
      inject: (_name: string, callback: () => unknown) => { callback() },
      register: (options: { name: string; label?: () => string }) => { items.push(options); return () => {} },
    },
  }
  registerPluginControls(ctx as unknown as Context)
  const item = items.find(options => options.name === 'plugins.item')!
  expect(item.label?.()).toBe('电脑操作')
  language = 'en'
  expect(item.label?.()).toBe('Computer Use')
})

it('preserves ordinary official cards and their navigation when no overview entries are hidden', () => {
  const app = fixture()
  app.ledger.hiddenBundles.clear()
  app.ledger.hiddenItems.clear()
  const list = app.page()
  expect(groups(list)).toEqual(['builtin', 'experimental'])
  expect(entries(list)).toHaveLength(3)
  openEntry(list, 'experimental:official-team')
  expect(component(app.page(), 'PackageDetail')?.props.pkg.name).toBe('official-team')
})

it('keeps an official optional bundle in the extensions group with its artwork, badge, native switches and component details under Next composition', () => {
  const app = fixture()
  const ctx = {
    inject: (_services: unknown, callback: (context: unknown) => void) => { callback(ctx) },
    slots: {
      inject: (_name: string, callback: () => unknown) => { callback() },
      register: (options: { name: string; key?: string }) => {
        if (options.name === 'plugins.bundle.hidden') app.ledger.hiddenBundles.add(options.key!)
        return () => {}
      },
    },
  }
  registerPluginControls(ctx as unknown as Context)
  // Every followed upstream release keeps this optional bundle on the main list.
  const name = '@deepseek-ai/dsh-experimental-voice-input-bundle'
  const { meta } = JSON.parse(readFileSync(createRequire(import.meta.url).resolve(`${name}/locale/zh.json`), 'utf8'))
  const voiceInput = { ...app.remote, name, enabled: false, meta: { ...meta, icon: '/voice-input/icon.svg' },
    rows: [{ rowId: 'voice-input', moduleName: '@deepseek-ai/dsh-experimental-client-ui-voice-input', entryId: 'include:voice-input', enabled: false, phase: 'disabled' }] }
  app.state.packages.push(voiceInput)
  const list = app.page()
  expect(groups(list)).toEqual(['experimental'])
  expect(entries(list)).toHaveLength(2)
  expect(entries(list).find(entry => entry.packageName === name)).toMatchObject({
    label: '语音输入', iconSrc: '/voice-input/icon.svg', enabled: false,
  })
  openEntry(list, `experimental:${name}`)
  const detail = () => component(app.page(), 'PackageDetail')!
  const hero = detailHero(detail())
  expect(hero.props.description).toBe(meta.description)
  expect(nodes(hero.props.badges).some(node => node.props.children === 'statusBeta')).toBe(true)
  const toggle = switchOf(detail())
  expect(toggle.props['aria-checked']).toBe(false)
  toggle.props.onClick()
  expect(app.setEnabled).toHaveBeenCalledExactlyOnceWith(name, true)
  voiceInput.enabled = true
  expect(switchOf(detail()).props['aria-checked']).toBe(true)
  expect(component(render(detail()), 'RowsSection')?.props.rows).toEqual(voiceInput.rows)
  switchOf(detail()).props.onClick()
  expect(app.setEnabled).toHaveBeenLastCalledWith(name, false)
})

it('draws a Desktop bundle group like the official experimental group, with its own More page, notice and member pages', () => {
  const app = fixture()
  const shipped = { ...app.remote, name: 'shipped-member', enabled: false, rows: [] }
  const onDemand = { ...app.remote, name: 'on-demand-member', enabled: false, installed: false, availability: 'missing', rows: [] }
  app.state.packages.push(shipped, onDemand)
  app.ledger.groups.push({ id: 'beta', label: 'Beta plugins', bundles: [shipped.name, onDemand.name] })
  const members = (tree: Node) => nodes(tree).filter(node => node.props['data-plugin-package'] !== undefined)
  // The members leave the official experimental group; the group's section comes first, with its title and More.
  const list = app.page()
  expect(groups(list)).toEqual(['desktop-beta', 'experimental'])
  const beta = railGroups(list).find(group => group.id === 'desktop-beta')!
  expect(beta.label).toBe('Beta plugins')
  expect(beta.entries).toEqual([])
  expect(entries(list).map(entry => entry.packageName)).toEqual(['official-team'])
  beta.headerAction!.onClick()
  // Its More page is the official one, with the group's title, its notice and its members in group order.
  const more = app.page()
  expect(nodes(more).some(node => node.type === 'h2' && node.props.children === 'Beta plugins')).toBe(true)
  const notice = nodes(more).find(node => node.props.name === 'plugins.group')!
  expect([notice.props.owner, notice.props.options]).toEqual([{ group: 'beta' }, { only: 'beta' }])
  expect(members(more).map(row => row.props['data-plugin-package'])).toEqual([shipped.name, onDemand.name])
  // A member's page names the group in its breadcrumb and returns to the group's More page.
  members(more)[0]!.props.onClick()
  const detail = component(app.page(), 'PackageDetail')!
  expect([detail.props.returnCrumb, detail.props.returnCrumbText]).toEqual([true, 'Beta plugins'])
  const back = nodes(render(detail)).find(node => node.props['aria-label'] === 'backToPackage')!
  expect(nodes(back).some(node => node.props.children === 'Beta plugins')).toBe(true)
  back.props.onClick()
  expect(members(app.page()).map(row => row.props['data-plugin-package'])).toEqual([shipped.name, onDemand.name])
  // A member the profile enabled joins the group's section on the main list, as an enabled experimental bundle does.
  shipped.enabled = true
  component(app.page(), 'DetailTop')!.props.onBack()
  expect(railGroups(app.page()).find(group => group.id === 'desktop-beta')?.entries.map(entry => entry.packageName)).toEqual([shipped.name])
  // Without a Desktop group the official experimental entries remain in the ordinary rail.
  app.ledger.groups.length = 0
  const official = app.page()
  expect(groups(official)).toEqual(['experimental'])
  expect(entries(official).some(entry => entry.packageName === shipped.name)).toBe(true)
  expect(nodes(official).some(node => node.props.name === 'plugins.group')).toBe(false)
})

it('returns from item, plugin and row pages, a More list and a contributed tab to the scroll position each was left at', () => {
  const app = fixture()
  const extension = { ...app.remote, name: 'desktop-extension' }
  app.state.packages.push(extension)
  app.ledger.groups.push({ id: 'beta', label: 'Beta plugins', bundles: [extension.name] })
  app.page()
  app.overview().onOpenItem(app.item.id)
  const item = app.page()
  app.body.scrollTop = 700
  component(item, 'DetailTop')!.props.onBack()
  app.page()
  expect(app.body.scrollTop).toBe(0)
  app.body.scrollTop = 480
  app.overview().onOpenBundle(app.remote.name)
  const opened = component(app.page(), 'PackageDetail')!
  expect(app.body.scrollTop).toBe(0)
  app.body.scrollTop = 260
  opened.props.onBack()
  app.page()
  expect(app.body.scrollTop).toBe(480)
  // The installed rail owns its own scroll offset across detail transitions.
  workspace(app.page()).props.onScrollTopChange(125)
  railGroups(app.page()).find(group => group.id === 'desktop-beta')!.headerAction!.onClick()
  const more = app.page()
  app.body.scrollTop = 150
  nodes(more).find(node => node.props['data-plugin-package'] === extension.name)!.props.onClick()
  const remote = component(app.page(), 'PackageDetail')!
  app.body.scrollTop = 90
  remote.props.configure.open(extension.rows[0])
  const row = app.page()
  expect(component(row, 'RowDetail')?.props.row.rowId).toBe('bridge')
  app.body.scrollTop = 0
  component(render(component(row, 'RowDetail')!), 'DetailTop')!.props.onBack()
  const remoteAgain = component(app.page(), 'PackageDetail')!
  expect(app.body.scrollTop).toBe(90)
  remoteAgain.props.onBack()
  const group = app.page()
  expect(nodes(group).some(node => node.props['data-plugin-group'] === 'desktop-beta')).toBe(true)
  expect(app.body.scrollTop).toBe(150)
  expect(workspace(group).props.initialScrollTop).toBe(125)
  component(group, 'DetailTop')!.props.onBack()
  expect(app.body.scrollTop).toBe(150)
  app.page()
  expect(app.body.scrollTop).toBe(480)
  // A plugin's page opened from a contributed tab returns to that tab.
  app.tabs.push({ id: 'discover', label: 'Discover' })
  app.actions.setTab('discover')
  app.page()
  app.body.scrollTop = 333
  app.tab().openPackage('official-team')
  const fromTab = app.page()
  expect(component(fromTab, 'PackageDetail')?.props.pkg.name).toBe('official-team')
  app.body.scrollTop = 0
  component(fromTab, 'PackageDetail')!.props.onBack()
  expect(nodes(app.page()).some(node => node.props.name === 'plugins.tab' && node.props.options.only === 'discover')).toBe(true)
  expect(app.body.scrollTop).toBe(333)
})


it('seeds PluginControls, RemoteControlSettings, and ComputerUseSettings from the official snapshot and first-mount cache without disabling switches on remount', async () => {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  const packages = [
    { name: 'dsh-community-market', enabled: true },
    { name: 'dshmarket', enabled: false },
    { name: '@agents-anywhere/dsh-bridge-next', enabled: true },
  ]
  const cuaRow = {
    entryId: 'include:cua',
    moduleName: '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native',
    enabled: true,
    fiberPhase: 'active',
  }
  const listBundles = vi.fn(async () => ({ ok: true as const, value: packages }))
  const listPlugins = vi.fn(async () => ({ ok: true as const, value: [cuaRow] }))
  let OverviewView: ((props: any) => Node) | undefined
  const ctx: any = {
    get: (key: string) => key === 'slots' ? ctx.slots : undefined,
    on: () => () => {},
    inject: (_services: unknown, callback: (context: unknown) => void) => { callback(ctx) },
    remote: {
      $on: () => () => {},
      pluginManager: { listBundles, listPlugins, setBundleEnabled: vi.fn(), setPluginEnabled: vi.fn() },
      pluginMarket: { listIndexes: vi.fn(async () => ({ ok: true as const, value: [] })) },
    },
    slots: {
      _core: {
        entries: (name: string) => name === 'main' ? [{
          options: { key: 'plugins' },
          inject: () => ({
            hooks: {
              pluginManager: {
                getSnapshot: () => ({ status: 'ready', packages }),
              },
            },
          }),
        }] : [],
      },
      inject: (_name: string, callback: () => unknown) => { callback() },
      register: (options: { name: string }, view: (props: any) => Node) => {
        if (options.name === 'plugins.overview') OverviewView = view
        return () => {}
      },
    },
  }
  registerPluginControls(ctx as Context)
  // Registration must not reach the Host: both listings block its event loop
  // and would delay the first window's account and onboarding state.
  await Promise.resolve()
  expect(listBundles).not.toHaveBeenCalled()
  expect(listPlugins).not.toHaveBeenCalled()

  // The first mount loads the listings and fills the per-context cache.
  const props = {
    context: ctx,
    t: (key: string) => key === 'language' ? 'zh' : key,
    onOpenBundle: vi.fn(),
    onOpenItem: vi.fn(),
  }
  render(component(OverviewView!(props), 'ComputerUseSettings')!)
  for (const effect of hooks.effects.splice(0)) effect()
  await vi.waitFor(() => {
    expect(listBundles).toHaveBeenCalledExactlyOnceWith({})
    expect(listPlugins).toHaveBeenCalledTimes(1)
  })
  await Promise.all([listBundles.mock.results[0]!.value, listPlugins.mock.results[0]!.value])
  await new Promise(resolve => setTimeout(resolve, 0))

  // Simulate remounting the Installed Plugins page while background refresh RPCs are still in flight
  listBundles.mockReturnValue(new Promise(() => {}))
  listPlugins.mockReturnValue(new Promise(() => {}))
  hooks.states = []
  hooks.cursor = 0
  hooks.effects = []

  const tree = OverviewView!(props)
  const marketSwitch = nodes(tree).find(node => node.type === 'input' && node.props.label === '启用插件市场')!
  expect(marketSwitch.props.checked).toBe(true)
  expect(marketSwitch.props.disabled).toBe(false)

  const remoteNode = render(component(tree, 'RemoteControlSettings')!)
  const remoteSwitch = nodes(remoteNode).find(node => node.type === 'input' && node.props.label === '启用远程控制')!
  expect(remoteSwitch.props.checked).toBe(true)
  expect(remoteSwitch.props.disabled).toBe(false)

  const cuaCard = nodes(tree).find(
    node => typeof node.type === 'function' && node.type.name === 'PluginCard' && node.props.title === '电脑操作',
  )!
  expect(typeof cuaCard.props.icon.type === 'function' && cuaCard.props.icon.type.name).toBe('ComputerUsePluginArtwork')
  const cuaNode = render(component(tree, 'ComputerUseSettings')!)
  const cuaSwitch = nodes(cuaNode).find(node => node.type === 'input' && node.props.label === '启用电脑操作')!
  expect(cuaSwitch.props.checked).toBe(true)
  expect(cuaSwitch.props.disabled).toBe(false)
})

it('renders the on-demand /computer-use command sub-switch on the Computer Use detail page (default on) and updates it via the Host route', async () => {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), desktopNext: { permissions: {} } })
  let savedCommandMode = true
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as { commandMode?: boolean }
      savedCommandMode = Boolean(body.commandMode)
    }
    return {
      ok: true,
      json: async () => ({ commandMode: savedCommandMode }),
    }
  })
  vi.stubGlobal('fetch', fetchMock)

  const cuaRow = {
    entryId: 'include:cua',
    moduleName: '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native',
    enabled: true,
    fiberPhase: 'active',
  }
  const listBundles = vi.fn(async () => ({ ok: true as const, value: [] }))
  const ctx: any = {
    on: () => () => {},
    remote: {
      $on: () => () => {},
      pluginManager: {
        listBundles,
        listPlugins: vi.fn(async () => ({ ok: true as const, value: [cuaRow] })),
        setPluginEnabled: vi.fn(),
      },
    },
  }

  hooks.cursor = 0
  let pageTree = ComputerUseSettings({ context: ctx as Context, zh: true, mode: 'page' }) as unknown as Node
  for (const effect of hooks.effects.splice(0)) effect()
  await new Promise(resolve => setTimeout(resolve, 0))

  hooks.cursor = 0
  pageTree = ComputerUseSettings({ context: ctx as Context, zh: true, mode: 'page' }) as unknown as Node
  expect(listBundles).not.toHaveBeenCalled()
  const rows = nodes(pageTree).filter(node => node.props['data-plugin-row'])
  expect(rows.map(node => node.props['data-plugin-row'])).toEqual(['computer-use-command'])
  const rowNode = rows[0]!
  expect(component(pageTree, 'PermissionDetails')).toBeDefined()
  const sectionCount = nodes(pageTree).find(node => node.props.className === 'dshNextComponentSectionCount')
  expect(sectionCount).toBeUndefined()
  expect(rowNode.props['data-state']).toBeUndefined()
  const rowIcon = nodes(rowNode).find(
    node => typeof node.type === 'function' && node.type.name === 'ComputerUsePluginArtwork',
  )!
  expect(rowIcon).toBeDefined()
  expect(rowIcon.props.size).toBe(30)
  const commandSwitch = nodes(pageTree).find(
    node => node.type === 'input' && node.props.label === '按需命令加载（/computer-use）',
  )!
  expect(commandSwitch).toBeDefined()
  expect(commandSwitch.props.checked).toBe(true)
  expect(commandSwitch.props.disabled).toBe(false)

  commandSwitch.props.onChange(false)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/desktop-next/computer-use',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ commandMode: false }),
    }),
  )

  hooks.cursor = 0
  pageTree = ComputerUseSettings({ context: ctx as Context, zh: true, mode: 'page' }) as unknown as Node
  const updatedSwitch = nodes(pageTree).find(
    node => node.type === 'input' && node.props.label === '按需命令加载（/computer-use）',
  )!
  expect(updatedSwitch.props.checked).toBe(false)
  const offRow = nodes(pageTree).find(node => node.props['data-plugin-row'] === 'computer-use-command')!
  expect(offRow.props['data-state']).toBe('off')

  // When the parent Computer Use plugin is disabled, the component row hides its switch and displays "已关闭"
  hooks.states = []
  hooks.effects = []
  hooks.cursor = 0
  cuaRow.enabled = false
  savedCommandMode = true
  const disabledCtx: any = {
    on: () => () => {},
    remote: {
      $on: () => () => {},
      pluginManager: {
        listBundles: vi.fn(async () => ({ ok: true as const, value: [] })),
        listPlugins: vi.fn(async () => ({ ok: true as const, value: [cuaRow] })),
        setPluginEnabled: vi.fn(),
      },
    },
  }
  pageTree = ComputerUseSettings({ context: disabledCtx as Context, zh: true, mode: 'page' }) as unknown as Node
  for (const effect of hooks.effects.splice(0)) effect()
  await new Promise(resolve => setTimeout(resolve, 0))

  hooks.cursor = 0
  pageTree = ComputerUseSettings({ context: disabledCtx as Context, zh: true, mode: 'page' }) as unknown as Node
  const disabledRow = nodes(pageTree).find(node => node.props['data-plugin-row'] === 'computer-use-command')!
  expect(disabledRow.props['data-state']).toBe('off')
  const disabledState = nodes(pageTree).find(node => node.props.className === 'dshNextComponentRowState')!
  expect(disabledState.props.children).toContain('已关闭')
  const hiddenSwitch = nodes(pageTree).find(
    node => node.type === 'input' && node.props.label === '按需命令加载（/computer-use）',
  )
  expect(hiddenSwitch).toBeUndefined()
})

it('hides core OmniMux base bundles, lists shipped business bundles without uninstall, and gates beta bundles by listedByDefault', () => {
  const app = fixture()
  // Verify the patched official main slot declares plugins.bundle.listed and its real configLedgerSource reads it.
  expect(app.mainChildren?.['plugins.bundle.listed']).toEqual({ kind: 'keyed', scope: 'root' })
  expect(app.mainChildren?.['plugins.bundle.hidden']).toEqual({ kind: 'keyed', scope: 'root' })

  const ctx = {
    inject: (_services: unknown, callback: (context: unknown) => void) => { callback(ctx) },
    slots: {
      inject: (_name: string, callback: () => unknown) => { callback() },
      register: (options: { name: string; key?: string }) => {
        const list = app.slotEntries.get(options.name) ?? []
        list.push({ options })
        app.slotEntries.set(options.name, list)
        app.slotVersions.set(options.name, (app.slotVersions.get(options.name) ?? 0) + 1)
        if (options.name === 'plugins.bundle.hidden') app.ledger.hiddenBundles.add(options.key!)
        if (options.name === 'plugins.bundle.listed') app.ledger.listedBundles.add(options.key!)
        return () => {}
      },
    },
  }
  registerPluginControls(ctx as unknown as Context)

  const realHooks = app.mainInject!().hooks as { configLedger?: { getSnapshot: () => { hiddenBundles: Set<string>; listedBundles: Set<string> } } }
  const realLedger = realHooks.configLedger!.getSnapshot()
  expect(realLedger.hiddenBundles.has('omnimux')).toBe(true)
  expect(realLedger.hiddenBundles.has('omnimux-analytics')).toBe(true)
  expect(realLedger.listedBundles.has('omnimux-workflow')).toBe(true)
  expect(realLedger.listedBundles.has('omnimux-bots')).toBe(true)
  expect(realLedger.listedBundles.has('omnimux-influencer')).toBe(true)
  expect(realLedger.listedBundles.has('omnimux-social')).toBe(true)
  expect(realLedger.listedBundles.has('omnimux-tiktok-selection')).toBe(true)
  expect(realLedger.listedBundles.has('omnimux-analytics')).toBe(false)
  expect(realLedger.listedBundles.has('omnimux')).toBe(false)

  const shippedBundle = (name: string, overrides: Record<string, unknown> = {}) => ({
    name,
    official: false,
    optional: false,
    availability: 'installation',
    installed: false,
    removable: false,
    enabled: true,
    version: '0.1.0',
    description: '',
    rows: [],
    overrides: [],
    ...overrides,
  })

  // 1. Fresh production install: core hidden, preview + user-facing beta visible & toggleable without uninstall, headless beta hidden while disabled.
  app.state.packages = [
    shippedBundle('omnimux', { readOnlyReason: 'management-required' }),
    shippedBundle('omnimux-workflow', { meta: { title: '创作画布', description: '在画布上编排和运行多步骤创作流程，管理本地项目。' } }),
    shippedBundle('omnimux-clip', { enabled: false, meta: { title: '视频剪辑', description: '提供多轨道时间轴剪辑、字幕编辑与视频导出。' } }),
    shippedBundle('omnimux-bots', { enabled: false, meta: { title: 'Bots（内测版）', description: '在项目工作区旁打开 Bot 主对话与任务会话。' } }),
    shippedBundle('omnimux-analytics', { enabled: false, listedByDefault: false, meta: { title: '数据分析', description: '统计使用数据，提供社媒发布效果与互动趋势看板。' } }),
    {
      name: 'community-demo-plugin',
      official: false,
      optional: false,
      availability: 'profile',
      installed: true,
      removable: true,
      enabled: true,
      version: '1.0.0',
      rows: [],
      overrides: [],
    },
  ]

  const packageNames = (tree: Node) => entries(tree).map(entry => entry.packageName)

  const prodList = app.page()
  expect(groups(prodList)).toEqual(['installed'])
  expect(packageNames(prodList)).toEqual(['omnimux-workflow', 'omnimux-clip', 'omnimux-bots', 'community-demo-plugin'])

  // Core hidden bundle (omnimux) stays out of the main list on fresh install (installed=false),
  // yet setting the package view directly (matching openBundle's view state) opens its read-only PackageDetail.
  app.actions.setView({ kind: 'package', name: 'omnimux' })
  const coreDetail = component(app.page(), 'PackageDetail')!
  expect(coreDetail).toBeDefined()
  expect(coreDetail.props.pkg.name).toBe('omnimux')
  expect(component(detailHero(coreDetail).props.actions, 'PackageMoreMenu')).toBeUndefined()
  expect(switchOf(coreDetail).props.disabled).toBe(true)
  app.actions.setView({ kind: 'list' })
  expect(packageNames(app.page())).toEqual(['omnimux-workflow', 'omnimux-clip', 'omnimux-bots', 'community-demo-plugin'])

  openEntry(app.page(), 'package:omnimux-bots')
  const botsDetail = component(app.page(), 'PackageDetail')!
  const botsSwitch = switchOf(botsDetail)
  expect(botsSwitch.props['aria-checked']).toBe(false)
  botsSwitch.props.onClick()
  expect(app.setEnabled).toHaveBeenCalledWith('omnimux-bots', true)

  // The official detail toggles a shipped bundle even when it was not downloaded to the Profile.
  openEntry(app.page(), 'package:omnimux-workflow')
  const freshDetail = component(app.page(), 'PackageDetail')!
  const workflowSwitch = switchOf(freshDetail)
  expect(workflowSwitch.props['aria-checked']).toBe(true)
  workflowSwitch.props.onClick()
  expect(app.setEnabled).toHaveBeenCalledWith('omnimux-workflow', false)

  // Detail page for shipped business bundle renders switch but NO uninstall button (both fresh install and Dev sync installed=true).
  const hasUninstallButton = (detailNode: Node) => component(detailHero(detailNode).props.actions, 'PackageMoreMenu') !== undefined
  expect(hasUninstallButton(botsDetail)).toBe(false)
  expect(freshDetail.props.pkg.name).toBe('omnimux-workflow')
  expect(hasUninstallButton(freshDetail)).toBe(false)

  // Simulate Dev omnimux:sync override (installed=true, availability='installation', removable=false):
  // omnimux core MUST remain hidden and omnimux-workflow detail MUST still omit uninstall.
  app.state.packages[0] = shippedBundle('omnimux', { installed: true, readOnlyReason: 'management-required' })
  app.state.packages[1] = shippedBundle('omnimux-workflow', { installed: true, meta: { title: '创作画布', description: '在画布上编排和运行多步骤创作流程，管理本地项目。' } })
  app.state.packages[4] = shippedBundle('omnimux-analytics', { enabled: true, listedByDefault: false, meta: { title: '数据分析', description: '统计使用数据，提供社媒发布效果与互动趋势看板。' } })

  const devDetail = component(app.page(), 'PackageDetail')!
  expect(hasUninstallButton(devDetail)).toBe(false)

  // Return to list: omnimux core and infrastructure analytics stay hidden despite installed=true / enabled=true.
  app.actions.setView({ kind: 'list' })
  const devList = app.page()
  expect(packageNames(devList)).toEqual(['omnimux-workflow', 'omnimux-clip', 'omnimux-bots', 'community-demo-plugin'])

  // Third-party profile-installed plugin retains its uninstall button.
  openEntry(devList, 'package:community-demo-plugin')
  const communityDetail = component(app.page(), 'PackageDetail')!
  expect(hasUninstallButton(communityDetail)).toBe(true)
})

it('reads the dshmarket download region from its status route, so quick configuration selects the Global index', async () => {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  // dshmarket reports its region only on its status route; a path it does not serve answers 404.
  const fetchMock = vi.fn(async (url: string) => url === '/dsh-market/status'
    ? { ok: true, json: async () => ({ region: 'global', regions: ['global', 'china'] }) }
    : { ok: false, status: 404, json: async () => ({ error: 'not found' }) })
  vi.stubGlobal('fetch', fetchMock)
  const packages = [
    { name: 'dsh-community-market', enabled: false },
    { name: 'dshmarket', enabled: true },
    { name: '@deepseek-ai/dsh-experimental-plugin-market-bundle', enabled: true },
  ]
  const custom = 'https://custom.example.com/index.json'
  const listIndexes = vi.fn(async () => ({ ok: true as const, value: [{ url: custom }] }))
  const setIndexes = vi.fn(async (_urls: string[]) => ({ ok: true as const, value: undefined }))
  let OverviewView: ((props: any) => Node) | undefined
  const ctx: any = {
    get: (key: string) => key === 'slots' ? ctx.slots : undefined,
    on: () => () => {},
    inject: (_services: unknown, callback: (context: unknown) => void) => { callback(ctx) },
    remote: {
      $on: () => () => {},
      pluginManager: { listBundles: vi.fn(async () => ({ ok: true as const, value: packages })), setBundleEnabled: vi.fn() },
      pluginMarket: { listIndexes, setIndexes, search: vi.fn(async () => ({ ok: true as const, value: {} })) },
    },
    slots: {
      _core: {
        entries: (name: string) => name === 'main' ? [{
          options: { key: 'plugins' },
          inject: () => ({ hooks: { pluginManager: { getSnapshot: () => ({ status: 'ready', packages }) } } }),
        }] : [],
      },
      inject: (_name: string, callback: () => unknown) => { callback() },
      register: (options: { name: string }, view: (props: any) => Node) => {
        if (options.name === 'plugins.overview') OverviewView = view
        return () => {}
      },
    },
  }
  registerPluginControls(ctx as Context)
  const props = { context: ctx, t: (key: string) => key === 'language' ? 'zh' : key, onOpenBundle: vi.fn(), onOpenItem: vi.fn() }
  const closed = component(render(component(OverviewView!(props), 'MarketSourcesButton')!), 'MarketSourcesDialog')!
  const Dialog = closed.type as (props: Node['props']) => Node
  // The overview's own state setters would write into the dialog's hook slots below.
  const dialogProps = { ...closed.props, open: true, onClose: vi.fn(), onChanged: vi.fn() }

  // Open the source configuration on hook slots of its own and run its mount effects.
  hooks.states = []
  hooks.effects = []
  hooks.cursor = 0
  Dialog(dialogProps)
  for (const effect of hooks.effects.splice(0)) effect()
  await vi.waitFor(() => { expect(listIndexes).toHaveBeenCalledTimes(1) })
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/dsh-market/status', expect.objectContaining({ cache: 'no-store' }))

  hooks.cursor = 0
  const quick = nodes(Dialog(dialogProps)).find(node => node.type === 'button' && node.props.children === '快速配置')!
  quick.props.onClick()
  await vi.waitFor(() => { expect(setIndexes).toHaveBeenCalledTimes(2) })
  const global = 'https://realguan.github.io/dsh-plugin-market/dsh-index.json'
  // The selected index is saved alone first, then the full list with it in front.
  expect(setIndexes).toHaveBeenNthCalledWith(1, [global])
  expect(setIndexes).toHaveBeenNthCalledWith(2, [global, 'https://api.dshfind.com/market/dsh-index.json', custom])
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(dialogProps.onChanged).toHaveBeenCalledTimes(1)
  hooks.cursor = 0
  expect(nodes(Dialog(dialogProps)).filter(node => node.props.role === 'alert')).toEqual([])
})
