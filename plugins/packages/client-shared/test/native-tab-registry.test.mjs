import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  clearNativeTabDedupeKeysForTests,
  createNativeTabOverlayStore,
  getNativeTabDedupeKey,
  registerNativeWorkbenchTab,
  resolveNativeTabTitle,
} from '../src/workbench/native-tab-registry.js'

function createMockCtx(localeRef = { active: 'zh' }) {
  const types = []
  const slots = []
  const disposed = []
  const localeListeners = new Set()
  const ctx = {
    sidebarRightTabs: {
      register(def) {
        types.push(def)
        return () => { disposed.push(`type:${def.kind}`) }
      },
    },
    slots: {
      inject(name, cb) {
        return cb()
      },
      register(opts, component) {
        slots.push({ opts, component })
        return () => { disposed.push(`slot:${opts.name}:${opts.key}`) }
      },
    },
    locale: {
      getSnapshot: () => ({ active: localeRef.active }),
      subscribe(fn) {
        localeListeners.add(fn)
        return () => localeListeners.delete(fn)
      },
      setLocale(next) {
        localeRef.active = next
        for (const fn of localeListeners) fn()
      },
    },
  }
  return { ctx, types, slots, disposed }
}

test('createNativeTabOverlayStore merges meta, preserves explicit nulls, syncs newer revisions, and cleans up on abort', () => {
  const store = createNativeTabOverlayStore()
  const events = []
  const unsub = store.subscribe(() => events.push('change'))

  const controller = new AbortController()
  assert.equal(store.syncFromNavigation('tab-1', {
    revision: 1,
    params: { title: 'Initial', meta: { clip: { nodeId: 'n1' }, pageId: 'p1' } },
  }, controller.signal), true)
  assert.deepEqual(store.get('tab-1'), {
    navigationRevision: 1,
    title: 'Initial',
    meta: { clip: { nodeId: 'n1' }, pageId: 'p1' },
  })

  // Stale or duplicate navigation revision must not overwrite overlay mutations.
  assert.equal(store.updateTab('tab-1', { title: 'Renamed', meta: { clip: null } }), true)
  assert.equal(store.get('tab-1').title, 'Renamed')
  assert.equal(store.get('tab-1').meta.clip, null)
  assert.equal(store.get('tab-1').meta.pageId, 'p1')
  assert.equal(store.syncFromNavigation('tab-1', {
    revision: 1,
    params: { title: 'Stale', meta: { clip: { nodeId: 'stale' } } },
  }, controller.signal), false)
  assert.equal(store.get('tab-1').title, 'Renamed')
  assert.equal(store.get('tab-1').meta.clip, null)

  // Newer navigation revision merges fresh params.
  assert.equal(store.syncFromNavigation('tab-1', {
    revision: 2,
    params: { title: 'Fresh', meta: { clip: { nodeId: 'n2' } } },
  }, controller.signal), true)
  assert.equal(store.get('tab-1').title, 'Fresh')
  assert.deepEqual(store.get('tab-1').meta, { clip: { nodeId: 'n2' }, pageId: 'p1' })

  // Aborting tab signal drops entry and prevents future leaks.
  controller.abort()
  assert.equal(store.get('tab-1'), undefined)
  assert.ok(events.length >= 4)

  // Already-aborted signal must not insert.
  assert.equal(store.syncFromNavigation('tab-dead', { revision: 1, params: { title: 'No' } }, controller.signal), false)
  assert.equal(store.get('tab-dead'), undefined)

  // Child effect calling updateTab before parent syncFromNavigation must preserve local overrides.
  assert.equal(store.updateTab('tab-child-first', { title: 'Child Title', meta: { clip: null } }), true)
  assert.equal(store.syncFromNavigation('tab-child-first', {
    revision: 1,
    params: { title: 'Param Title', meta: { clip: { nodeId: 'n1' }, pageId: 'p9' } },
  }), true)
  assert.deepEqual(store.get('tab-child-first'), {
    navigationRevision: 1,
    title: 'Child Title',
    meta: { clip: null, pageId: 'p9' },
  })

  // Empty/whitespace titles must not overwrite an existing non-empty title.
  assert.equal(store.updateTab('tab-child-first', { title: '   ' }), false)
  assert.equal(store.get('tab-child-first').title, 'Child Title')

  // Later revision (rev 1 -> rev 2) replaces earlier rev 1 mutations.
  assert.equal(store.syncFromNavigation('tab-child-first', {
    revision: 2,
    params: { title: 'Rev 2 Title', meta: { clip: { nodeId: 'n2' } } },
  }), true)
  assert.deepEqual(store.get('tab-child-first'), {
    navigationRevision: 2,
    title: 'Rev 2 Title',
    meta: { clip: { nodeId: 'n2' }, pageId: 'p9' },
  })

  // Post-abort updateTab must not re-insert leaked entry.
  assert.equal(store.updateTab('tab-1', { title: 'After Abort' }), false)
  assert.equal(store.get('tab-1'), undefined)
  unsub()
})

test('registerNativeWorkbenchTab honors multiple: true, refreshes title on locale revision, and places NavSyncSentinel before BodyComponent', async () => {
  const { readFileSync } = await import('node:fs')
  const { ctx, types, slots } = createMockCtx({ active: 'zh' })
  const localeState = { active: 'zh', revision: 1 }
  let dictTitle = '视频剪辑'
  ctx.locale.getSnapshot = () => ({ ...localeState })
  registerNativeWorkbenchTab(ctx, {
    id: 'omnimux-clip:studio',
    title: () => dictTitle,
    multiple: true,
    component: (props) => React.createElement('div', null, `${props.tab.meta?.clip?.nodeId}:${props.tab.title}`),
  })
  assert.equal(types[0].multiple, true)

  const bodySlot = slots.find((s) => s.opts.name === 'sidebar.right.pane.tab')
  const titleSlot = slots.find((s) => s.opts.name === 'sidebar.right.pane.tab.title')
  const useTabInfo = () => ({
    tab: {
      id: 'tab-clip-1',
      kind: 'omnimux-clip:studio',
      title: '视频剪辑',
      visible: true,
      navigation: { revision: 2, params: { meta: { clip: { nodeId: 'n2' } } } },
      signal: new AbortController().signal,
      actions: { close() {} },
    },
    sidebar: { expanded: true, fullscreen: false },
    panel: { id: 'pane-1', isFloating: false },
  })
  const html = renderToStaticMarkup(React.createElement(bodySlot.component, { sessionId: 's-1', useTabInfo }))
  assert.match(html, /n2:视频剪辑/)
  assert.equal(renderToStaticMarkup(React.createElement(titleSlot.component, { useTabInfo })), '视频剪辑')

  dictTitle = 'Clip Studio'
  localeState.revision = 2
  assert.equal(renderToStaticMarkup(React.createElement(titleSlot.component, { useTabInfo })), 'Clip Studio')

  const src = readFileSync(new URL('../src/workbench/native-tab-registry.js', import.meta.url), 'utf8')
  const sentinelIdx = src.indexOf('createElement(NavSyncSentinel')
  const bodyIdx = src.indexOf('createElement(BodyComponent')
  assert.ok(sentinelIdx > 0 && bodyIdx > sentinelIdx, 'NavSyncSentinel must precede BodyComponent in Fragment')
})

test('resolveNativeTabTitle supports thunk, seed title, static string, and fallback', () => {
  assert.equal(resolveNativeTabTitle(() => '资产库'), '资产库')
  assert.equal(resolveNativeTabTitle((seed) => seed?.title || 'AI Apps', { title: 'My App' }), 'My App')
  assert.equal(resolveNativeTabTitle(() => { throw new Error('early') }, { title: 'Seed' }), 'Seed')
  assert.equal(resolveNativeTabTitle('Static', undefined, 'fb'), 'Static')
  assert.equal(resolveNativeTabTitle('', undefined, 'fb'), 'fb')
})

test('registerNativeWorkbenchTab registers exact kind, omnimux-tab implId, body/title bridges, and idempotent disposer', () => {
  const prevWin = globalThis.window
  const overlay = createNativeTabOverlayStore()
  overlay.updateTab('native-tab-7', { title: 'Live App Name', meta: { appId: 'app-1', clip: null } })
  globalThis.window = {
    __omnimuxWorkbench: {
      getTabOverlay: (id) => overlay.get(id),
      subscribeTabOverlay: (fn) => overlay.subscribe(fn),
    },
  }
  try {
    const { ctx, types, slots, disposed } = createMockCtx({ active: 'zh' })
    let receivedProps = null
    let closedCount = 0
    const dispose = registerNativeWorkbenchTab(ctx, {
      id: 'omnimux-workflow:app',
      title: (seed) => seed?.title || 'AI 应用',
      icon: (size) => React.createElement('svg', { width: size, height: size, 'data-icon': 'app' }),
      single: false,
      component: (props) => {
        receivedProps = props
        return React.createElement('div', null, `${props.tab.title}:${props.scope.sessionId}:${props.tab.meta?.appId}`)
      },
    })

    assert.equal(types.length, 1)
    assert.equal(types[0].id, 'omnimux-tab:omnimux-workflow:app')
    assert.equal(types[0].kind, 'omnimux-workflow:app')
    assert.equal(types[0].multiple, true)
    assert.equal(types[0].keepMounted, false)
    assert.equal(types[0].priority, 'extension')
    assert.equal(types[0].title(), 'AI 应用')

    const bodySlot = slots.find((s) => s.opts.name === 'sidebar.right.pane.tab')
    const titleSlot = slots.find((s) => s.opts.name === 'sidebar.right.pane.tab.title')
    assert.equal(bodySlot?.opts.key, 'omnimux-tab:omnimux-workflow:app')
    assert.equal(titleSlot?.opts.key, 'omnimux-tab:omnimux-workflow:app')

    const useTabInfo = () => ({
      tab: {
        id: 'native-tab-7',
        kind: 'omnimux-workflow:app',
        title: 'Fallback Title',
        contentId: 'page://app/1',
        visible: true,
        navigation: {
          revision: 0,
          params: { path: 'app://app-1', meta: { appId: 'app-1', clip: { nodeId: 'old' } }, extra: { manifest: { id: 1 } } },
        },
        signal: new AbortController().signal,
        actions: { close: () => { closedCount += 1 } },
      },
      sidebar: { expanded: true, fullscreen: false },
      panel: { id: 'pane-1', isFloating: false },
    })

    const bodyHtml = renderToStaticMarkup(React.createElement(bodySlot.component, { sessionId: 's-1', useTabInfo }))
    assert.match(bodyHtml, /Live App Name:s-1:app-1/)
    assert.equal(receivedProps.tab.type, 'omnimux-workflow:app')
    assert.equal(receivedProps.tab.meta.clip, null)
    assert.equal(receivedProps.tab.path, 'app://app-1')
    assert.deepEqual(receivedProps.extra, { manifest: { id: 1 } })
    receivedProps.onClose()
    assert.equal(closedCount, 1)

    const titleHtml = renderToStaticMarkup(React.createElement(titleSlot.component, { useTabInfo }))
    assert.match(titleHtml, /data-icon="app"/)
    assert.match(titleHtml, /width="16"/)
    assert.match(titleHtml, /Live App Name/)

    dispose()
    dispose()
    assert.deepEqual(disposed, [
      'slot:sidebar.right.pane.tab.title:omnimux-tab:omnimux-workflow:app',
      'slot:sidebar.right.pane.tab:omnimux-tab:omnimux-workflow:app',
      'type:omnimux-workflow:app',
    ])
  } finally {
    globalThis.window = prevWin
  }
})

test('registerNativeWorkbenchTab registers and disposes dedupeKey on __omnimuxWorkbench', () => {
  const prevWin = globalThis.window
  const dedupeKey = (tab) => (tab?.meta?.clip?.projectId ? `clip:${tab.meta.clip.projectId}` : undefined)
  try {
    // Works even before Hub installs window.__omnimuxWorkbench.
    globalThis.window = undefined
    const { ctx, types } = createMockCtx({ active: 'zh' })
    const disposeWithoutHub = registerNativeWorkbenchTab(ctx, {
      id: 'omnimux-clip:studio',
      title: '视频剪辑',
      multiple: true,
      dedupeKey,
      component: () => null,
    })
    assert.equal(types[0].multiple, true)
    assert.equal(getNativeTabDedupeKey('omnimux-clip:studio'), dedupeKey)
    disposeWithoutHub()
    disposeWithoutHub()
    assert.equal(getNativeTabDedupeKey('omnimux-clip:studio'), undefined)

    // Also works when Hub global is already present.
    globalThis.window = { __omnimuxWorkbench: {} }
    const disposeWithHub = registerNativeWorkbenchTab(ctx, {
      id: 'omnimux-clip:studio',
      title: '视频剪辑',
      multiple: true,
      dedupeKey,
      component: () => null,
    })
    assert.equal(getNativeTabDedupeKey('omnimux-clip:studio'), dedupeKey)
    disposeWithHub()
    disposeWithHub()
    assert.equal(getNativeTabDedupeKey('omnimux-clip:studio'), undefined)
  } finally {
    clearNativeTabDedupeKeysForTests()
    globalThis.window = prevWin
  }
})

test('registerNativeWorkbenchTab defaults keepMounted to false, honors explicit true, and preserves overlay across unmount/remount until signal aborts', () => {
  const prevWin = globalThis.window
  const overlay = createNativeTabOverlayStore()
  const controller = new AbortController()
  globalThis.window = {
    __omnimuxWorkbench: {
      getTabOverlay: (id) => overlay.get(id),
      subscribeTabOverlay: (fn) => overlay.subscribe(fn),
    },
  }
  try {
    const { ctx, types, slots } = createMockCtx({ active: 'zh' })
    registerNativeWorkbenchTab(ctx, {
      id: 'omnimux-test:default',
      title: 'Default',
      component: (props) => React.createElement('div', null, `${props.tab.title}:${props.tab.meta?.projectId}`),
    })
    registerNativeWorkbenchTab(ctx, {
      id: 'omnimux-test:explicit-false',
      title: 'Explicit False',
      keepMounted: false,
      component: () => null,
    })
    registerNativeWorkbenchTab(ctx, {
      id: 'omnimux-test:explicit-true',
      title: 'Explicit True',
      keepMounted: true,
      component: () => null,
    })

    assert.equal(types[0].keepMounted, false)
    assert.equal(types[1].keepMounted, false)
    assert.equal(types[2].keepMounted, true)

    overlay.syncFromNavigation('tab-persist-1', { revision: 1, params: { meta: { projectId: 'p-1' } } }, controller.signal)
    overlay.updateTab('tab-persist-1', { title: 'Saved Title', meta: { projectId: 'p-2' } })

    const bodySlot = slots.find((s) => s.opts.name === 'sidebar.right.pane.tab' && s.opts.key === 'omnimux-tab:omnimux-test:default')
    const useTabInfo = () => ({
      tab: {
        id: 'tab-persist-1',
        kind: 'omnimux-test:default',
        title: 'Fallback',
        visible: true,
        navigation: { revision: 1, params: { meta: { projectId: 'p-1' } } },
        signal: controller.signal,
      },
    })

    // Simulate unmount + remount without aborting tab.signal: overlay must persist.
    const firstHtml = renderToStaticMarkup(React.createElement(bodySlot.component, { sessionId: 's-1', useTabInfo }))
    const remountHtml = renderToStaticMarkup(React.createElement(bodySlot.component, { sessionId: 's-1', useTabInfo }))
    assert.match(firstHtml, /Saved Title:p-2/)
    assert.match(remountHtml, /Saved Title:p-2/)

    // Aborting tab.signal clears overlay state.
    controller.abort()
    assert.equal(overlay.get('tab-persist-1'), undefined)
  } finally {
    globalThis.window = prevWin
  }
})

test('createNativeTabOverlayStore increments metaRevision only when meta changes', () => {
  const store = createNativeTabOverlayStore()
  const ac = new AbortController()
  assert.equal(store.getMetaRevision('tab-1'), 0)
  assert.equal(store.syncFromNavigation('tab-1', { revision: 0, params: { title: 'A', meta: { clip: { projectId: 'proj-a' } } } }, ac.signal), true)
  const m1 = store.getMetaRevision('tab-1')
  assert.ok(m1 > 0)

  // Unchanged updateTab and title-only updates must not bump metaRevision.
  assert.equal(store.updateTab('tab-1', { title: 'A' }), false)
  assert.equal(store.getMetaRevision('tab-1'), m1)
  assert.equal(store.updateTab('tab-1', { title: 'A Renamed' }), true)
  assert.equal(store.getMetaRevision('tab-1'), m1)

  // Meta update bumps metaRevision even when navigation.revision stays 0 and projectId repeats.
  assert.equal(store.updateTab('tab-1', { title: 'A Renamed', meta: { clip: { mode: 'standalone', projectId: 'proj-a' } } }), true)
  const m2 = store.getMetaRevision('tab-1')
  assert.ok(m2 > m1)

  assert.equal(store.syncFromNavigation('tab-1', { revision: 1, params: { title: 'B', meta: { clip: { projectId: 'proj-b' } } } }, ac.signal), true)
  const m3 = store.getMetaRevision('tab-1')
  assert.ok(m3 > m2)

  // Aborting clears metaRevision cleanly.
  ac.abort()
  assert.equal(store.getMetaRevision('tab-1'), 0)

  // Pre-synced updateTab followed by initial syncFromNavigation(rev=0) does not double-bump metaRevision.
  const ac2 = new AbortController()
  assert.equal(store.updateTab('tab-2', { title: 'Init', meta: { clip: { projectId: 'proj-c' } } }), true)
  const preRev = store.getMetaRevision('tab-2')
  assert.ok(preRev > 0)
  assert.equal(store.syncFromNavigation('tab-2', { revision: 0, params: { title: 'Init', meta: { clip: { projectId: 'proj-c' } } } }, ac2.signal), true)
  assert.equal(store.getMetaRevision('tab-2'), preRev)
  ac2.abort()
})

test('Issue #1881: overlay store isolates identical tabIds across sessions for title, revision, meta, and abort', () => {
  const prevWin = globalThis.window
  const store = createNativeTabOverlayStore()
  const acS1 = new AbortController()
  const acS2 = new AbortController()

  // (a) S1 tab1 (项目, rev 1) and S2 tab1 (创作画布, rev 1) coexist without dropping S2 sync.
  assert.equal(store.syncFromNavigation('tab1', {
    revision: 1,
    params: { title: '项目', meta: { library: true, pageId: 'p-s1' } },
  }, acS1.signal, 'sess-1'), true)
  assert.equal(store.syncFromNavigation('tab1', {
    revision: 1,
    params: { title: '创作画布', meta: { canvasWorkspaceId: 'ws-s2', pageId: 'p-s2' } },
  }, acS2.signal, 'sess-2'), true)
  assert.equal(store.get('tab1', 'sess-1').title, '项目')
  assert.equal(store.get('tab1', 'sess-2').title, '创作画布')

  // Unscoped lookup does not match either session-scoped bucket.
  assert.equal(store.get('tab1'), undefined)

  // (b) Meta and title mutations on S1 tab1 never leak to S2 tab1 (and vice versa).
  const s2MetaRevBefore = store.getMetaRevision('tab1', 'sess-2')
  assert.equal(store.updateTab('tab1', { title: '项目', meta: { canvasWorkspaceId: 'ws-s1-leak', extra: 's1' } }, 'sess-1'), true)
  assert.equal(store.get('tab1', 'sess-2').title, '创作画布')
  assert.deepEqual(store.get('tab1', 'sess-2').meta, { canvasWorkspaceId: 'ws-s2', pageId: 'p-s2' })
  assert.equal(store.getMetaRevision('tab1', 'sess-2'), s2MetaRevBefore)

  assert.equal(store.updateTab('tab1', { meta: { pageId: 'p-s2-updated' } }, 'sess-2'), true)
  assert.equal(store.get('tab1', 'sess-1').meta.pageId, 'p-s1')
  assert.equal(store.get('tab1', 'sess-2').meta.pageId, 'p-s2-updated')

  // Verify NativeTabTitleBridge & NativeTabBodyBridge pass sessionId for both foreground and background tabs.
  globalThis.window = {
    __omnimuxWorkbench: {
      getTabOverlay: (id, sid) => store.get(id, sid),
      subscribeTabOverlay: (fn) => store.subscribe(fn),
      syncNativeTabNavigation: (id, nav, sig, sid) => store.syncFromNavigation(id, nav, sig, sid),
    },
  }
  try {
    const { ctx, slots } = createMockCtx({ active: 'zh' })
    registerNativeWorkbenchTab(ctx, {
      id: 'omnimux-workflow:library',
      title: () => '项目',
      component: (props) => React.createElement('div', null, `${props.tab.title}:${props.tab.meta?.pageId}`),
    })
    registerNativeWorkbenchTab(ctx, {
      id: 'omnimux-workflow:canvas',
      title: () => '创作画布',
      component: (props) => React.createElement('div', null, `${props.tab.title}:${props.tab.meta?.pageId}`),
    })
    const libTitle = slots.find((s) => s.opts.name === 'sidebar.right.pane.tab.title' && s.opts.key === 'omnimux-tab:omnimux-workflow:library')
    const libBody = slots.find((s) => s.opts.name === 'sidebar.right.pane.tab' && s.opts.key === 'omnimux-tab:omnimux-workflow:library')
    const canvasTitle = slots.find((s) => s.opts.name === 'sidebar.right.pane.tab.title' && s.opts.key === 'omnimux-tab:omnimux-workflow:canvas')
    const canvasBody = slots.find((s) => s.opts.name === 'sidebar.right.pane.tab' && s.opts.key === 'omnimux-tab:omnimux-workflow:canvas')

    const makeUseTabInfo = (kind, title, pageId, signal, visible) => () => ({
      tab: { id: 'tab1', kind, title, visible, navigation: { revision: 1, params: { title, meta: { pageId } } }, signal, actions: { close() {} } },
    })

    // S1 tab1 renders 项目 even while marked background/hidden (visible: false).
    assert.equal(renderToStaticMarkup(React.createElement(libTitle.component, {
      sessionId: 'sess-1',
      useTabInfo: makeUseTabInfo('omnimux-workflow:library', '项目', 'p-s1', acS1.signal, false),
    })), '项目')
    assert.match(renderToStaticMarkup(React.createElement(libBody.component, {
      sessionId: 'sess-1',
      useTabInfo: makeUseTabInfo('omnimux-workflow:library', '项目', 'p-s1', acS1.signal, false),
    })), /项目:p-s1/)

    // S2 tab1 renders 创作画布 instead of inheriting S1's 项目.
    assert.equal(renderToStaticMarkup(React.createElement(canvasTitle.component, {
      sessionId: 'sess-2',
      useTabInfo: makeUseTabInfo('omnimux-workflow:canvas', '创作画布', 'p-s2', acS2.signal, true),
    })), '创作画布')
    assert.match(renderToStaticMarkup(React.createElement(canvasBody.component, {
      sessionId: 'sess-2',
      useTabInfo: makeUseTabInfo('omnimux-workflow:canvas', '创作画布', 'p-s2', acS2.signal, true),
    })), /创作画布:p-s2-updated/)
  } finally {
    globalThis.window = prevWin
  }

  // (c) Aborting S1 tab1 removes only S1's entry and does not poison S2 tab1.
  acS1.abort()
  assert.equal(store.get('tab1', 'sess-1'), undefined)
  assert.equal(store.updateTab('tab1', { title: 'After Abort' }, 'sess-1'), false)
  assert.equal(store.get('tab1', 'sess-2').title, '创作画布')
  assert.equal(store.updateTab('tab1', { title: '创作画布 2', meta: { pageId: 'p-s2-after' } }, 'sess-2'), true)
  assert.equal(store.get('tab1', 'sess-2').title, '创作画布 2')
  assert.equal(store.get('tab1', 'sess-2').meta.pageId, 'p-s2-after')
  acS2.abort()
})
