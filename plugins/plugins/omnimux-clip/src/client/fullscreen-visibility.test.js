import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import {
  beginClipFullscreenTransition,
  disposeClipFullscreenGuard,
  isClipEntryFullscreenPreserved,
  syncClipFullscreenState,
} from './live/fullscreen-guard.js'
import { CANVAS_TAB, STUDIO_TAB, createEditorSession } from './live/editor-session.js'

const clientDir = resolve(import.meta.dirname)
const binding = { workspaceId: 'ws_fs', nodeId: 'node-fs', projectId: 'clip_fs_canvas' }
const studioProject = { id: 'studio-fs', name: 'Studio FS', mediaLibrary: { items: [] } }
const canvasProject = { id: binding.projectId, name: 'Canvas FS', ...binding, mediaLibrary: { items: [] } }

function createDocumentMock() {
  const listeners = new Map()
  const doc = {
    visibilityState: 'visible',
    fullscreenElement: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    emit(type) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn()
    },
  }
  return doc
}

function createHarness(t, { mode = 'standalone', fullscreenGraceMs = 2000 } = {}) {
  const doc = createDocumentMock()
  const previewContainer = { ownerDocument: doc, label: 'preview' }
  const otherElement = { ownerDocument: doc, label: 'other' }
  const host = new Map([
    [canvasProject.id, { project: canvasProject, binding, revision: 1 }],
    [studioProject.id, { project: studioProject, revision: 1 }],
  ])
  const stored = new Map()
  let activeTabId = mode === 'canvas' ? CANVAS_TAB : STUDIO_TAB
  let activeSessionId = 'session-fs'
  let panelOpen = true
  let activeProject
  let suspendCalls = 0
  let releaseCalls = 0

  const native = {
    projectId: () => activeProject?.id,
    capture: () => ({ project: activeProject, media: {}, fingerprint: JSON.stringify(activeProject) }),
    suspend: () => { suspendCalls += 1 },
    welcome: () => { activeProject = undefined },
    async load({ project }, isCurrent) {
      if (!isCurrent()) return
      activeProject = project
    },
    subscribe: () => () => {},
  }
  const storage = {
    readLocal: async (id) => stored.get(id),
    writeLocal: async (record) => { stored.set(record.project.id, { ...record }) },
    readHost: async (id) => host.get(id),
    writeHost: async (record) => {
      host.set(record.project.id, { project: record.project, binding: record.binding, revision: record.revision })
      return host.get(record.project.id)
    },
  }
  const session = createEditorSession({
    storage,
    native,
    document: doc,
    fullscreenGraceMs,
    workbench: () => ({
      getActiveSurface: () => ({
        tabId: activeTabId,
        instanceId: activeTabId,
        sessionId: activeSessionId,
        panelOpen,
      }),
    }),
    onRelease: () => { releaseCalls += 1 },
  })

  const activeEntryId = mode === 'canvas' ? 'canvas-entry' : 'studio-entry'
  session.add({
    id: 'canvas-entry',
    mode: 'canvas',
    tabId: CANVAS_TAB,
    sessionId: 'session-fs',
    getCanvas: () => binding,
    isVisible: () => activeTabId === CANVAS_TAB,
    containsNode: (node) => mode === 'canvas' && node === previewContainer,
  })
  session.add({
    id: 'studio-entry',
    mode: 'standalone',
    tabId: STUDIO_TAB,
    sessionId: 'session-fs',
    getStudioRequest: () => ({ projectId: studioProject.id, key: 'studio-fs-req' }),
    isVisible: () => activeTabId === STUDIO_TAB,
    containsNode: (node) => mode === 'standalone' && node === previewContainer,
  })

  t.after(async () => {
    session.dispose()
    await session.getWaiting()
    disposeClipFullscreenGuard(doc)
  })

  return {
    doc,
    session,
    previewContainer,
    otherElement,
    activeEntryId,
    suspendCalls: () => suspendCalls,
    releaseCalls: () => releaseCalls,
    switchTab(nextTabId) {
      activeTabId = nextTabId
      session.reconcile()
    },
    switchSession(nextSessionId) {
      activeSessionId = nextSessionId
      session.reconcile()
    },
    setPanelOpen(nextOpen) {
      panelOpen = nextOpen
      session.reconcile()
    },
  }
}

test('property matrix: active Clip seat stays editing across macOS fullscreen enter visibility transitions', async (t) => {
  for (const mode of ['standalone', 'canvas']) {
    for (const timing of ['hidden-before-fullscreenchange', 'hidden-after-fullscreenchange']) {
      await t.test(`${mode} / ${timing}`, async (st) => {
        const h = createHarness(st, { mode })
        await h.session.getWaiting()
        const owner = h.session.getOwner()
        assert.equal(h.session.getSnapshot().phase, 'editing')

        const finishEnter = beginClipFullscreenTransition('enter', h.previewContainer)
        if (timing === 'hidden-before-fullscreenchange') {
          h.doc.visibilityState = 'hidden'
          h.session.reconcile()
          assert.equal(h.session.getSnapshot().phase, 'editing')
          assert.equal(owner.token.signal.aborted, false)
          assert.equal(h.session.owns(owner), true)
          assert.equal(h.session.isVisibilityPreserved(), true)
          assert.equal(h.suspendCalls(), 0)

          h.doc.fullscreenElement = h.previewContainer
          h.session.syncFullscreen()
          finishEnter(true)
          h.session.reconcile()
        } else {
          h.doc.fullscreenElement = h.previewContainer
          h.session.syncFullscreen()
          finishEnter(true)
          h.doc.visibilityState = 'hidden'
          h.session.reconcile()
        }

        assert.equal(h.session.getSnapshot().phase, 'editing')
        assert.equal(owner.token.signal.aborted, false)
        assert.equal(h.session.owns(owner), true)
        assert.equal(h.session.isVisibilityPreserved(), true)
        assert.equal(h.suspendCalls(), 0)
        assert.equal(h.releaseCalls(), 0)

        h.doc.visibilityState = 'visible'
        h.session.reconcile()
        assert.equal(h.session.isVisibilityPreserved(), false)
        assert.equal(h.session.getSnapshot().phase, 'editing')
        assert.equal(h.suspendCalls(), 0)
      })
    }
  }
})

test('native Escape fullscreen exit preserves editor through exit visibility cycle then resumes normal hiding', async (t) => {
  const h = createHarness(t, { mode: 'standalone' })
  await h.session.getWaiting()
  const owner = h.session.getOwner()

  // Enter fullscreen cleanly
  h.doc.fullscreenElement = h.previewContainer
  h.session.syncFullscreen()
  h.session.reconcile()

  // Native Escape clears fullscreenElement without calling beginClipFullscreenTransition('exit')
  h.doc.fullscreenElement = null
  h.session.syncFullscreen()
  h.session.reconcile()

  // macOS Space exit briefly marks document hidden
  h.doc.visibilityState = 'hidden'
  h.session.reconcile()
  assert.equal(h.session.getSnapshot().phase, 'editing')
  assert.equal(owner.token.signal.aborted, false)
  assert.equal(h.session.isVisibilityPreserved(), true)
  assert.equal(h.suspendCalls(), 0)

  // Space exit finishes when visibility returns to visible
  h.doc.visibilityState = 'visible'
  h.session.reconcile()
  assert.equal(h.session.isVisibilityPreserved(), false)
  assert.equal(h.session.getSnapshot().phase, 'editing')

  // Later non-fullscreen hide must freeze and suspend as before
  h.doc.visibilityState = 'hidden'
  h.session.reconcile()
  await h.session.getWaiting()
  assert.equal(owner.token.signal.aborted, true)
  assert.equal(h.suspendCalls(), 1)
  assert.equal(h.session.getSnapshot().phase, 'hidden')
  assert.equal(h.releaseCalls(), 1)
})

test('exit button fullscreen transition preserves editor through hidden then visible cycle', async (t) => {
  const h = createHarness(t, { mode: 'canvas' })
  await h.session.getWaiting()
  const owner = h.session.getOwner()

  h.doc.fullscreenElement = h.previewContainer
  h.session.syncFullscreen()

  const finishExit = beginClipFullscreenTransition('exit', h.previewContainer)
  h.doc.fullscreenElement = null
  finishExit(true)
  h.doc.visibilityState = 'hidden'
  h.session.reconcile()

  assert.equal(h.session.getSnapshot().phase, 'editing')
  assert.equal(owner.token.signal.aborted, false)
  assert.equal(h.suspendCalls(), 0)

  h.doc.visibilityState = 'visible'
  h.session.reconcile()
  assert.equal(h.session.isVisibilityPreserved(), false)
  assert.equal(h.session.getSnapshot().phase, 'editing')
})

test('exit grace expires and releases a hidden editor when no exit visibility cycle occurred', async (t) => {
  const h = createHarness(t, { mode: 'standalone', fullscreenGraceMs: 40 })
  await h.session.getWaiting()
  const owner = h.session.getOwner()

  h.doc.fullscreenElement = h.previewContainer
  h.session.syncFullscreen()
  h.doc.fullscreenElement = null
  h.session.syncFullscreen()
  h.session.reconcile()

  h.doc.visibilityState = 'hidden'
  h.session.reconcile()
  assert.equal(h.session.getSnapshot().phase, 'editing')

  await new Promise((resolve) => setTimeout(resolve, 75))
  await h.session.getWaiting()
  assert.equal(owner.token.signal.aborted, true)
  assert.equal(h.suspendCalls(), 1)
  assert.equal(h.session.getSnapshot().phase, 'hidden')
  assert.equal(h.releaseCalls(), 1)
})

test('rejected exitFullscreen racing with native Escape keeps exit grace active until Space settles', async (t) => {
  const h = createHarness(t, { mode: 'standalone' })
  await h.session.getWaiting()
  const owner = h.session.getOwner()

  h.doc.fullscreenElement = h.previewContainer
  h.session.syncFullscreen()
  h.session.reconcile()

  // User clicks Exit Full Screen while exitFullscreen() is still pending
  const finishExit = beginClipFullscreenTransition('exit', h.previewContainer)
  // Native Escape clears fullscreenElement and macOS starts Space exit animation
  h.doc.fullscreenElement = null
  h.session.syncFullscreen()
  h.doc.visibilityState = 'hidden'
  h.session.reconcile()

  // Superseded exitFullscreen() promise now rejects because fullscreen is already gone
  finishExit(false)
  await h.session.getWaiting()
  assert.equal(h.session.getSnapshot().phase, 'editing')
  assert.equal(owner.token.signal.aborted, false)
  assert.equal(h.session.isVisibilityPreserved(), true)
  assert.equal(h.suspendCalls(), 0)

  // Once Space exit completes, normal hidden freezing resumes
  h.doc.visibilityState = 'visible'
  h.session.reconcile()
  assert.equal(h.session.isVisibilityPreserved(), false)
  h.doc.visibilityState = 'hidden'
  h.session.reconcile()
  await h.session.getWaiting()
  assert.equal(owner.token.signal.aborted, true)
  assert.equal(h.suspendCalls(), 1)
  assert.equal(h.session.getSnapshot().phase, 'hidden')
})

test('disposed sibling session does not clear holding fullscreen ownership for an active session', async (t) => {
  const h = createHarness(t, { mode: 'standalone' })
  await h.session.getWaiting()
  const owner = h.session.getOwner()

  h.doc.fullscreenElement = h.previewContainer
  h.session.syncFullscreen()
  h.session.reconcile()

  const sibling = createEditorSession({
    storage: {
      readLocal: async () => undefined,
      writeLocal: async () => {},
      readHost: async () => undefined,
      writeHost: async () => ({ revision: 1 }),
    },
    native: {
      projectId: () => undefined,
      capture: () => null,
      suspend: () => {},
      welcome: () => {},
      load: async () => {},
      subscribe: () => () => {},
    },
    document: h.doc,
    workbench: () => ({ getActiveSurface: () => null }),
  })
  sibling.dispose()
  sibling.syncFullscreen()

  // Active session must still transition through exit grace on native Escape
  h.doc.fullscreenElement = null
  h.session.syncFullscreen()
  h.doc.visibilityState = 'hidden'
  h.session.reconcile()
  assert.equal(h.session.getSnapshot().phase, 'editing')
  assert.equal(owner.token.signal.aborted, false)
  assert.equal(h.suspendCalls(), 0)
})

test('rejected requestFullscreen clears pending guard immediately', async (t) => {
  const h = createHarness(t, { mode: 'standalone' })
  await h.session.getWaiting()
  const owner = h.session.getOwner()

  const finishEnter = beginClipFullscreenTransition('enter', h.previewContainer)
  assert.equal(isClipEntryFullscreenPreserved(h.doc, { id: 'studio-entry', containsNode: (n) => n === h.previewContainer }), true)

  h.doc.visibilityState = 'hidden'
  finishEnter(false)
  await h.session.getWaiting()
  assert.equal(isClipEntryFullscreenPreserved(h.doc, { id: 'studio-entry', containsNode: (n) => n === h.previewContainer }), false)
  assert.equal(owner.token.signal.aborted, true)
  assert.equal(h.suspendCalls(), 1)
  assert.equal(h.session.getSnapshot().phase, 'hidden')
})

test('unrelated fullscreen element and non-fullscreen hidden tab still freeze and suspend', async (t) => {
  const h = createHarness(t, { mode: 'standalone' })
  await h.session.getWaiting()
  const owner = h.session.getOwner()

  h.doc.fullscreenElement = h.otherElement
  syncClipFullscreenState(h.doc, { findOwnerEntryId: () => null })
  h.doc.visibilityState = 'hidden'
  h.session.reconcile()
  await h.session.getWaiting()

  assert.equal(owner.token.signal.aborted, true)
  assert.equal(h.suspendCalls(), 1)
  assert.equal(h.session.getSnapshot().phase, 'hidden')
})

test('tab switch, session switch, and panel close still hand off even while fullscreen is held', async (t) => {
  for (const action of ['tab', 'session', 'panel']) {
    await t.test(`handoff on ${action}`, async (st) => {
      const h = createHarness(st, { mode: 'standalone' })
      await h.session.getWaiting()
      const owner = h.session.getOwner()

      h.doc.fullscreenElement = h.previewContainer
      h.session.syncFullscreen()
      h.session.reconcile()
      assert.equal(h.session.getSnapshot().phase, 'editing')

      if (action === 'tab') h.switchTab(CANVAS_TAB)
      else if (action === 'session') h.switchSession('session-other')
      else h.setPanelOpen(false)

      await h.session.getWaiting()
      assert.equal(owner.token.signal.aborted, true)
      assert.equal(h.suspendCalls(), 1)
      if (action === 'tab') {
        assert.equal(h.session.getSnapshot().phase, 'editing')
        assert.equal(h.session.getOwner().site.mode, 'canvas')
      } else {
        assert.equal(h.session.getSnapshot().phase, 'hidden')
      }
    })
  }
})

test('wiring contract: EditorSeat, runtime, Preview, and apple-hig.css keep fullscreen hooks intact', () => {
  const seatSource = readFileSync(resolve(clientDir, 'live/EditorSeat.jsx'), 'utf8')
  assert.match(seatSource, /containsNode:\s*node\s*=>/)

  const runtimeSource = readFileSync(resolve(clientDir, 'live/runtime.js'), 'utf8')
  assert.match(runtimeSource, /addEventListener\('fullscreenchange',/)
  assert.match(runtimeSource, /removeEventListener\('fullscreenchange',/)
  assert.match(runtimeSource, /session\.isVisibilityPreserved\?\.\(\)/)

  const previewSource = readFileSync(resolve(clientDir, 'openreel/web/components/editor/Preview.tsx'), 'utf8')
  assert.match(previewSource, /if \(document\.fullscreenElement !== container\)/)
  assert.match(previewSource, /beginClipFullscreenTransition\("enter", container\)/)
  assert.match(previewSource, /beginClipFullscreenTransition\("exit", container\)/)
  assert.match(previewSource, /fullscreenPendingRef/)
  assert.match(previewSource, /setIsFullscreen\(document\.fullscreenElement === containerRef\.current\)/)

  const cssSource = readFileSync(resolve(clientDir, 'theme/apple-hig.css'), 'utf8')
  const fsBlock = cssSource.slice(cssSource.indexOf('[data-tour="preview"]:fullscreen'))
  assert.match(fsBlock, /var\(--screen-bg, var\(--stage-bg\)\)/)
  assert.match(fsBlock, /padding:\s*0 !important/)
  assert.doesNotMatch(fsBlock.slice(0, fsBlock.indexOf('/* ── Timeline')), /#[0-9a-fA-F]{3,8}\b/)
})
