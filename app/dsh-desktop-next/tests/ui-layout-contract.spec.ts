/**
 * DP-007 contract regression test: verify that the patched
 * @deepseek-ai/dsh-client-ui-layout runtime bundle exposes
 * ctx.layout.getSnapshot() (including rightbarAuthored to distinguish the 45%
 * openRightbar seed from explicit setRightbar writes) and ctx.layout.setRightbar(px).
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import type { ILayout, LayoutSnapshot } from '@deepseek-ai/dsh-client-ui-layout/client'
import * as clientStore from '@deepseek-ai/dsh-client-store'
import { describe, expect, it } from 'vitest'

const requireFromHere = createRequire(import.meta.url)

interface LoadedClientModule {
  apply: (ctx: unknown) => void
  LayoutController: new (...args: unknown[]) => ILayout
  computeColumns: (
    viewport: number,
    sidebar: number,
    rightbar: number,
    collapsedWidth?: number,
    centeredSidebar?: boolean,
  ) => { sidebar: number; center: number; rightbar: number }
}

function loadPatchedUiLayoutClient(
  viewportWidth = 1728,
  widths = clientStore.createSnapshotStore<unknown>(null),
): LoadedClientModule {
  const clientEntry = requireFromHere.resolve('@deepseek-ai/dsh-client-ui-layout/client')
  const source = readFileSync(clientEntry, 'utf8')

  let loadedFactory: ((req: (id: string) => unknown) => LoadedClientModule) | null = null
  const fakeDoc = {
    querySelector: () => null,
    createElement: () => ({
      dataset: {},
      textContent: '',
      name: '',
      content: '',
      isConnected: false,
      remove: () => {},
    }),
    head: { append: () => {}, appendChild: () => {} },
    body: {
      style: { setProperty: () => {}, removeProperty: () => {} },
      setAttribute: () => {},
      removeAttribute: () => {},
    },
    documentElement: {
      dataset: { platform: 'darwin' },
      style: { colorScheme: '', removeProperty: () => {} },
      setAttribute: () => {},
      removeAttribute: () => {},
      hasAttribute: () => false,
    },
  }
  const fakeWindow = {
    innerWidth: viewportWidth,
    __ModuleLoader__: {
      load(spec: { id: string; factory: (req: (id: string) => unknown) => LoadedClientModule }) {
        loadedFactory = spec.factory
      },
    },
  }

  const script = new Script(source, { filename: clientEntry })
  script.runInNewContext({
    window: fakeWindow,
    document: fakeDoc,
    getComputedStyle: () => ({ backgroundColor: 'rgb(20, 20, 22)' }),
    AbortController,
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } },
    matchMedia: undefined,
    console,
    Math,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Symbol,
    Error,
    Map,
    Set,
    Promise,
  })

  const factory = loadedFactory as ((req: (id: string) => unknown) => LoadedClientModule) | null
  if (!factory) throw new Error('DP-007 test: failed to capture __ModuleLoader__ factory')
  return factory((id: string) => {
    if (id === '@deepseek-ai/dsh-client-store') {
      return {
        ...clientStore,
        createSnapshotStore: (initial: unknown, options?: { persist?: { name: string } }) =>
          options?.persist?.name === 'dsh.layout.widths' ? widths : clientStore.createSnapshotStore(initial),
      }
    }
    if (id === 'react') {
      return {
        useRef: () => ({ current: null }),
        useState: (init: unknown) => [init, () => {}],
        useEffect: () => {},
        useLayoutEffect: () => {},
        useCallback: (fn: unknown) => fn,
        useMemo: (fn: () => unknown) => fn(),
      }
    }
    if (id === 'react/jsx-runtime') {
      return { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') }
    }
    throw new Error(`Unexpected module request in ui-layout client: ${id}`)
  })
}

function mountLayoutService(viewportWidth = 1728, savedWidths: unknown = null) {
  const widths = clientStore.createSnapshotStore(savedWidths)
  const mod = loadPatchedUiLayoutClient(viewportWidth, widths)
  let providedLayout: ILayout | null = null
  const disposers: Array<() => void> = []

  const fakeCtx = {
    effect(fn: () => void | (() => void)) {
      const cleanup = fn()
      if (typeof cleanup === 'function') disposers.push(cleanup)
    },
    locale: {
      register: () => () => {},
      bind: () => (k: string) => k,
    },
    slots: {
      entries: () => [],
      subscribe: () => () => {},
      provideRoot: () => () => {},
      register: () => () => {},
    },
    reflect: {
      provide(name: string, service: unknown) {
        if (name === 'layout') providedLayout = service as ILayout
        return () => {}
      },
    },
    shortcuts: {
      register: () => () => {},
    },
    theme: {
      getTheme: () => ({
        preference: 'dark',
        active: { colorScheme: 'dark', tokens: {} },
        fontSizes: { text: 14, code: 13, terminal: 13 },
        fontFamilies: { text: '', code: '', terminal: '' },
      }),
    },
    on: () => () => {},
  }

  mod.apply(fakeCtx)
  if (!providedLayout) throw new Error('DP-007 test: ctx.reflect.provide("layout") was not called')
  return {
    layout: providedLayout as ILayout,
    widths,
    disposeAll: () => {
      for (const dispose of disposers) dispose()
    },
  }
}

describe('DP-007: dsh-client-ui-layout LayoutController contract', () => {
  it('exposes getSnapshot() and distinguishes openRightbar 45% seed from explicit setRightbar writes', () => {
    const { layout, disposeAll } = mountLayoutService(1728)
    try {
      expect(typeof layout.getSnapshot).toBe('function')
      expect(typeof layout.setRightbar).toBe('function')

      const initial = layout.getSnapshot() as LayoutSnapshot
      expect(initial).not.toBeNull()
      expect(initial.viewportWidth).toBe(1728)
      expect(initial.sidebar).toBe(280)
      expect(initial.rightbar).toBeNull()
      expect(initial.rightbarAuthored).toBe(false)
      expect(initial.rightbarShown).toBe(false)

      // First openRightbar seeds 45% (778px) without marking rightbarAuthored true (prevents H-1 new-user migration bug).
      layout.openRightbar(true, false)
      const afterSeed = layout.getSnapshot() as LayoutSnapshot
      expect(afterSeed.rightbar).toBe(Math.round(1728 * 0.45))
      expect(afterSeed.rightbarAuthored).toBe(false)
      expect(afterSeed.rightbarShown).toBe(true)
      expect(afterSeed.rightbarTrack).toBe(true)
      expect(afterSeed.rightbarFullscreen).toBe(false)

      // Explicit setRightbar persists requested width (within upstream clamp) and marks rightbarAuthored true.
      layout.setRightbar(1014)
      const afterSet = layout.getSnapshot() as LayoutSnapshot
      expect(afterSet.rightbar).toBe(1014)
      expect(afterSet.rightbarAuthored).toBe(true)
      expect(afterSet.rightbarInstant).toBe(false)
    } finally {
      disposeAll()
    }
  })

  it('persists a user write equal to the first-open width and marks it authored after reload', () => {
    const first = mountLayoutService(1728)
    try {
      first.layout.openRightbar(true, false)
      const width = Math.round(1728 * 0.45)
      expect(first.layout.getSnapshot()?.rightbar).toBe(width)
      expect(first.widths.getSnapshot()).toBeNull()

      first.layout.setRightbar(width)
      expect(first.widths.getSnapshot()).toEqual({ sidebar: 280, rightbar: width })

      const reopened = mountLayoutService(1280, first.widths.getSnapshot())
      try {
        reopened.layout.openRightbar(true, false)
        expect(reopened.layout.getSnapshot()).toMatchObject({ rightbar: width, rightbarAuthored: true })
      } finally {
        reopened.disposeAll()
      }
    } finally {
      first.disposeAll()
    }
  })

  it('clamps setRightbar to upstream [300, viewport * 0.7] bounds and returns a detached shallow snapshot copy', () => {
    const { layout, disposeAll } = mountLayoutService(1728)
    try {
      layout.setRightbar(120)
      expect(layout.getSnapshot()?.rightbar).toBe(300)

      layout.setRightbar(99999)
      expect(layout.getSnapshot()?.rightbar).toBe(1728 * 0.7)

      const snap = layout.getSnapshot() as unknown as Record<string, unknown>
      snap.rightbar = 42
      expect(layout.getSnapshot()?.rightbar).toBe(1728 * 0.7)
    } finally {
      disposeAll()
    }
  })

  it('uses optional viewport argument on setRightbar to avoid stale-viewport clamp on window-grow race', () => {
    // Store still holds stale viewportWidth=1200 before ResizeObserver rAF commits 1920.
    const { layout, disposeAll } = mountLayoutService(1200)
    try {
      layout.openRightbar(true, false)
      // Without explicit viewport arg, 1148 is clamped against stale 1200 * 0.7 = 840.
      layout.setRightbar(1148)
      expect(layout.getSnapshot()?.rightbar).toBe(1200 * 0.7)

      // With explicit live frame viewport=1920, 1148 is within 1920 * 0.7 = 1344 and preserved verbatim.
      layout.setRightbar(1148, 1920)
      expect(layout.getSnapshot()?.rightbar).toBe(1148)
      expect(layout.getSnapshot()?.rightbarAuthored).toBe(true)
    } finally {
      disposeAll()
    }
  })

  it('ignores non-finite setRightbar widths without poisoning rightbar or rightbarAuthored', () => {
    const { layout, disposeAll } = mountLayoutService(1728)
    try {
      layout.openRightbar(true, false)
      const seeded = layout.getSnapshot()?.rightbar
      expect(seeded).toBe(Math.round(1728 * 0.45))

      layout.setRightbar(Number.NaN)
      layout.setRightbar(Number.POSITIVE_INFINITY)
      layout.setRightbar(Number.NEGATIVE_INFINITY)

      const after = layout.getSnapshot()
      expect(after?.rightbar).toBe(seeded)
      expect(after?.rightbarAuthored).toBe(false)
    } finally {
      disposeAll()
    }
  })

  it('DP-007 computeColumns clamps expanded sidebar on >= 964px three-column split to preserve rightbar canShow while restoring on wide windows and keeping < 1024 openRightbar collapse', () => {
    const mod = loadPatchedUiLayoutClient(1076)
    expect(typeof mod.computeColumns).toBe('function')

    // 1. Wide sidebar preference (420 / 360) in mid-width split preserves rightbar >= 300 (canShow = true)
    expect(mod.computeColumns(1076, 420, 440, 0, false)).toEqual({ sidebar: 376, center: 400, rightbar: 300 })
    expect(mod.computeColumns(1024, 360, 440, 0, false)).toEqual({ sidebar: 324, center: 400, rightbar: 300 })

    // 2. Non-destructive restore when window grows back to 1440px
    expect(mod.computeColumns(1440, 360, 440, 0, false)).toEqual({ sidebar: 360, center: 640, rightbar: 440 })

    // 3. Unclamped when rightbar is closed (pure chat) and upstream < 964 zero-rightbar fallback preserved
    expect(mod.computeColumns(1024, 360, 0, 0, false)).toEqual({ sidebar: 360, center: 664, rightbar: 0 })
    expect(mod.computeColumns(960, 280, 350, 0, false)).toEqual({ sidebar: 280, center: 680, rightbar: 0 })

    // 4. Upstream < 1024 openRightbar collapse remains intact
    const { layout, disposeAll } = mountLayoutService(960)
    try {
      layout.toggleSidebar()
      expect(layout.getSnapshot()?.narrowExpanded).toBe(true)
      layout.openRightbar(true, false)
      expect(layout.getSnapshot()?.narrowExpanded).toBe(false)
    } finally {
      disposeAll()
    }
  })
})
