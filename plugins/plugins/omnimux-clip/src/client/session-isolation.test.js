import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createAndMountCanvasBridge } from './CanvasBridge.js'
import { OMNIMUX_CLIP_CLOSE, OMNIMUX_CLIP_OPEN, OMNIMUX_CLIP_PROGRESS, isCloseClipEditorPayload, isOpenClipEditorPayload } from './clip-events.js'
import { findCanvasHost } from './findCanvasHost.js'
import { createEditorSession } from './live/editor-session.js'
import { createLiveChannel } from './live/live-channel.js'
import { createClipPersistence } from './live/persistence.js'
import { createStageStore } from './stage-store.js'

const HERE = dirname(fileURLToPath(import.meta.url))

function makeStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  }
}

function makeCanvasEl({ workspaceId, sessionId }) {
  const attrs = new Map([
    ['data-omnimux-canvas-tab', ''],
    ['data-canvas-workspace-id', workspaceId],
    ['data-visible', 'true'],
  ])
  if (sessionId !== undefined) attrs.set('data-canvas-session-id', sessionId)
  return {
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => attrs.get(k) ?? null,
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
  }
}

test('stage-store + CanvasBridge + findCanvasHost: canvas clip editor stays scoped to opening session in shared workspace', () => {
  const hostA = makeCanvasEl({ workspaceId: 'ws_shared', sessionId: 'sess-a' })
  const hostB = makeCanvasEl({ workspaceId: 'ws_shared', sessionId: 'sess-b' })
  const doc = { querySelectorAll: () => [hostA, hostB] }
  assert.equal(findCanvasHost(doc, 'ws_shared', 'sess-a'), hostA)
  assert.equal(findCanvasHost(doc, 'ws_shared', 'sess-b'), hostB)
  assert.equal(findCanvasHost(doc, 'ws_shared', 'sess-c'), null)

  const target = new EventTarget()
  const prevWin = globalThis.window
  let currentSession = 'sess-a'
  const workbench = { getCurrentSessionId: () => currentSession }
  globalThis.window = { __omnimuxWorkbench: workbench, addEventListener() {}, removeEventListener() {} }
  const stage = createStageStore(() => ({ claim() {}, release() {}, readBox: () => ({ top: 0, left: 0, width: 800, height: 600 }) }))
  const unmount = createAndMountCanvasBridge({ stage, target, root: doc })
  try {
    const openPayload = {
      source: 'canvas',
      sessionId: 'sess-a',
      workspaceId: 'ws_shared',
      nodeId: 'node-n',
      projectId: 'clip_node_n',
      nodeTitle: 'Node N',
    }
    assert.equal(isOpenClipEditorPayload(openPayload), true)
    assert.equal(isCloseClipEditorPayload({ workspaceId: 'ws_shared', nodeId: 'node-n', projectId: 'clip_node_n', sessionId: 'sess-a' }), true)
    target.dispatchEvent(new CustomEvent(OMNIMUX_CLIP_OPEN, { detail: openPayload }))

    // Session A sees node N open
    assert.equal(stage.getSnapshot('sess-a'), true)
    assert.equal(stage.getSessionSnapshot('sess-a')?.projectId, 'clip_node_n')

    // Switching to Session B in the same workspace returns Session B to clean canvas
    currentSession = 'sess-b'
    assert.equal(stage.getSnapshot('sess-b'), false)
    assert.equal(stage.getSnapshot(), false)
    assert.equal(stage.getSessionSnapshot('sess-b'), null)
    assert.equal(stage.getSessionSnapshot(), null)

    // Session B export progress reply cannot hijack Session A's pending binding
    const startedA = stage.resolveCanvasReply(OMNIMUX_CLIP_PROGRESS, {
      sessionId: 'sess-a',
      workspaceId: 'ws_shared',
      nodeId: 'node-n',
      projectId: 'clip_node_n',
      status: 'rendering',
      renderProgress: 0,
    })
    assert.equal(startedA.sessionId, 'sess-a')
    assert.equal(stage.beginCanvasExportUpload('clip_node_n', 'sess-b'), null)
    assert.notEqual(stage.beginCanvasExportUpload('clip_node_n', 'sess-a'), null)

    // Closing Session B does not close Session A
    target.dispatchEvent(new CustomEvent(OMNIMUX_CLIP_CLOSE, {
      detail: { workspaceId: 'ws_shared', nodeId: 'node-n', projectId: 'clip_node_n', sessionId: 'sess-b' },
    }))
    assert.equal(stage.getSnapshot('sess-a'), true)

    // Switching back to Session A restores node N
    currentSession = 'sess-a'
    assert.equal(stage.getSnapshot(), true)
    assert.equal(stage.getSessionSnapshot()?.nodeId, 'node-n')
  } finally {
    unmount()
    stage.dispose()
    globalThis.window = prevWin
  }
})

test('persistence: persists studio tab-to-project mapping per session in localStorage with sessionStorage fallback', () => {
  const localStorage = makeStorage()
  const sessionStorage = makeStorage()
  const persistence = createClipPersistence({ localStorage, sessionStorage })
  const keyA = JSON.stringify(['sess-a', 'tab-1'])
  const keyB = JSON.stringify(['sess-b', 'tab-1'])

  persistence.rememberStudioProject(keyA, 'proj-a')
  assert.equal(persistence.studioProject(keyA), 'proj-a')
  assert.equal(persistence.studioProject(keyB), null)

  // Queued background project is consumed once
  persistence.rememberQueuedStudioProject('sess-b', 'proj-b-queued')
  assert.equal(persistence.consumeQueuedStudioProject('sess-b'), 'proj-b-queued')
  assert.equal(persistence.consumeQueuedStudioProject('sess-b'), null)

  // Forgetting removes mapping cleanly
  persistence.forgetStudioProject(keyA)
  assert.equal(persistence.studioProject(keyA), null)

  // Falls back to legacy sessionStorage value
  sessionStorage.setItem('omnimux-clip:studio:' + keyB, 'legacy-proj')
  assert.equal(persistence.studioProject(keyB), 'legacy-proj')
})

test('live-channel + editor-session: background open-queued never calls wb.open and queues tab cleanly', async (t) => {
  const listeners = new Map()
  const openedTabs = []
  let wbOpenCalls = 0
  let currentSession = 'sess-a'
  const localStorage = makeStorage()
  const sessionStorage = makeStorage()
  const win = {
    document: { visibilityState: 'visible' },
    localStorage,
    sessionStorage,
    setInterval,
    clearInterval,
    __omnimuxWorkbench: {
      getCurrentSessionId: () => currentSession,
      getActiveSurface: () => ({ sessionId: currentSession, tabId: 'omnimux-clip:studio', instanceId: 'tab-a', panelOpen: true }),
    },
    __omnimuxHubEvents: {
      getWindowId: () => 'win-1',
      pushViewport: async () => true,
      subscribe(type, cb) { listeners.set(type, cb); return () => listeners.delete(type) },
      async windowFetch(path) {
        if (path.endsWith('/consume-pending-opens')) return Response.json({ sessionId: currentSession, opens: [] })
        return Response.json({ ok: true })
      },
    },
  }
  const storage = createClipPersistence(win)
  const native = {
    projectId: () => null,
    capture: () => null,
    suspend() {},
    welcome: async () => {},
    load: async () => {},
    subscribe: () => () => {},
    subscribeContext: () => () => {},
    isEditorReady: () => false,
  }
  const stage = createStageStore(() => ({ claim() {}, release() {}, readBox: () => ({ top: 0, left: 0, width: 0, height: 0 }) }))
  const session = createEditorSession({
    storage,
    native,
    document: win.document,
    workbench: () => win.__omnimuxWorkbench,
  })
  win.__omnimuxWorkbench.open = async () => { wbOpenCalls += 1; return true }
  win.__omnimuxWorkbench.queueBackgroundOpen = (entry) => openedTabs.push(entry)
  const channel = createLiveChannel({
    session,
    storage,
    native,
    execute: async () => ({}),
    window: win,
    stage,
  })
  t.after(() => {
    channel.dispose()
    session.dispose()
    stage.dispose()
  })

  await channel.renew()
  listeners.get('omnimux:clip:open-queued')({
    payload: {
      requestId: 'req-bg-1',
      sessionId: 'sess-b',
      view: { clip: { mode: 'standalone', projectId: 'proj-b-1', title: 'BG Project', sessionId: 'sess-b' } },
    },
  })
  await new Promise(resolve => setImmediate(resolve))

  assert.equal(wbOpenCalls, 0, 'background open-queued must NEVER call wb.open')
  assert.equal(openedTabs.length, 1)
  assert.equal(openedTabs[0].sessionId, 'sess-b')
  assert.equal(openedTabs[0].kind, 'omnimux-clip:studio')
  assert.equal(openedTabs[0].dedupeKey, 'sess-b:omnimux-clip:studio')
  assert.equal(openedTabs[0].params.meta.clip.projectId, 'proj-b-1')
  assert.equal(storage.consumeQueuedStudioProject('sess-b'), 'proj-b-1')

  // Background canvas open-queued writes directly into sess-b bucket without affecting sess-a
  listeners.get('omnimux:clip:open-queued')({
    payload: {
      requestId: 'req-bg-canvas',
      sessionId: 'sess-b',
      view: {
        workspaceId: 'ws_demo',
        clip: { mode: 'canvas', workspaceId: 'ws_demo', nodeId: 'node-2', projectId: 'clip_node_2', sessionId: 'sess-b' },
      },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stage.getSnapshot('sess-a'), false)
  assert.equal(stage.getSessionSnapshot('sess-b')?.projectId, 'clip_node_2')
  assert.equal(stage.getSessionSnapshot('sess-b')?.queued, true)
  assert.equal(openedTabs.some(item => item.kind === 'omnimux-workflow:canvas' && item.sessionId === 'sess-b' && item.params.meta.workspaceId === 'ws_demo'), true)

  // Active-session explicit background open must NOT call wb.open or queueBackgroundOpen
  const tabsBeforeActiveBg = openedTabs.length
  listeners.get('omnimux:clip:open-queued')({
    payload: {
      requestId: 'req-bg-active',
      sessionId: 'sess-a',
      presentation: 'background',
      view: { clip: { mode: 'standalone', projectId: 'proj-a-bg', title: 'BG Active', sessionId: 'sess-a' } },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(wbOpenCalls, 0, 'explicit background open-queued on active session must NEVER call wb.open')
  assert.equal(openedTabs.length, tabsBeforeActiveBg, 'explicit background open-queued on active session must NOT call queueBackgroundOpen')
  assert.equal(storage.consumeQueuedStudioProject('sess-a'), 'proj-a-bg')

  // Active-session explicit background canvas open must NOT mutate stage or call queueBackgroundOpen
  listeners.get('omnimux:clip:open-queued')({
    payload: {
      requestId: 'req-bg-canvas-active',
      sessionId: 'sess-a',
      presentation: 'background',
      view: {
        workspaceId: 'ws_demo',
        clip: { mode: 'canvas', workspaceId: 'ws_demo', nodeId: 'node-active-bg', projectId: 'clip_active_bg', sessionId: 'sess-a' },
      },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stage.getSnapshot('sess-a'), false, 'active-session background canvas open must NOT alter stage')
  assert.equal(openedTabs.length, tabsBeforeActiveBg, 'active-session background canvas open must NOT call queueBackgroundOpen')

  // Foreground open() deduplicates subsequent open-queued only when wb.open succeeds
  let wbReturn = false
  win.__omnimuxWorkbench.open = async () => { wbOpenCalls += 1; return wbReturn }
  listeners.get('omnimux:clip:open')({
    payload: {
      requestId: 'req-open-fail-first',
      sessionId: 'sess-a',
      view: { clip: { mode: 'standalone', projectId: 'proj-a-retry', title: 'Retry', sessionId: 'sess-a' } },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(wbOpenCalls, 1)
  wbReturn = true
  listeners.get('omnimux:clip:open-queued')({
    payload: {
      requestId: 'req-open-fail-first',
      sessionId: 'sess-a',
      presentation: 'foreground',
      view: { clip: { mode: 'standalone', projectId: 'proj-a-retry', title: 'Retry', sessionId: 'sess-a' } },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(wbOpenCalls, 2, 'failed wb.open must NOT suppress subsequent open-queued retry')

  listeners.get('omnimux:clip:open')({
    payload: {
      requestId: 'req-open-ok',
      sessionId: 'sess-a',
      view: { clip: { mode: 'standalone', projectId: 'proj-a-ok', title: 'OK', sessionId: 'sess-a' } },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(wbOpenCalls, 3)
  listeners.get('omnimux:clip:open-queued')({
    payload: {
      requestId: 'req-open-ok',
      sessionId: 'sess-a',
      presentation: 'foreground',
      view: { clip: { mode: 'standalone', projectId: 'proj-a-ok', title: 'OK', sessionId: 'sess-a' } },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(wbOpenCalls, 3, 'successful wb.open must deduplicate subsequent open-queued')

  // open-queued -> open() returning false must NOT poison requestId
  wbReturn = false
  listeners.get('omnimux:clip:open-queued')({
    payload: {
      requestId: 'req-queued-retry',
      sessionId: 'sess-a',
      presentation: 'foreground',
      view: { clip: { mode: 'standalone', projectId: 'proj-a-qretry', title: 'QRetry', sessionId: 'sess-a' } },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(wbOpenCalls, 4)
  wbReturn = true
  listeners.get('omnimux:clip:open-queued')({
    payload: {
      requestId: 'req-queued-retry',
      sessionId: 'sess-a',
      presentation: 'foreground',
      view: { clip: { mode: 'standalone', projectId: 'proj-a-qretry', title: 'QRetry', sessionId: 'sess-a' } },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(wbOpenCalls, 5, 'open-queued whose wb.open returned false must remain retryable')

  // Foreground open-queued arriving while active window is hidden defers cleanly until visible
  win.document.visibilityState = 'hidden'
  listeners.get('omnimux:clip:open-queued')({
    payload: {
      requestId: 'req-hidden-fg-canvas',
      sessionId: 'sess-a',
      presentation: 'foreground',
      view: {
        workspaceId: 'ws_demo',
        clip: { mode: 'canvas', workspaceId: 'ws_demo', nodeId: 'node-hidden', projectId: 'clip_hidden_fg', sessionId: 'sess-a' },
      },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(wbOpenCalls, 5, 'hidden active window must defer foreground open-queued instead of firing immediately')
  assert.equal(stage.getSnapshot('sess-a'), false)
  win.document.visibilityState = 'visible'
  await channel.renew()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(wbOpenCalls, 6, 'deferred foreground open-queued must flush once window becomes visible')
})

test('editor-session: selectStudioProject and new project do not snap back on tabs opened with meta.clip', async (t) => {
  const localStorage = makeStorage()
  const sessionStorage = makeStorage()
  const win = {
    document: { visibilityState: 'visible' },
    localStorage,
    sessionStorage,
    setInterval,
    clearInterval,
    __omnimuxWorkbench: {
      getCurrentSessionId: () => 'sess-a',
      getActiveSurface: () => ({ sessionId: 'sess-a', tabId: 'omnimux-clip:studio', instanceId: 'tab-req', panelOpen: true }),
    },
  }
  const storage = createClipPersistence(win)
  storage.readHost = async (id) => ({ project: { id, name: id }, revision: 1 })
  storage.readLocal = async () => null
  storage.writeLocal = async () => {}
  storage.writeHost = async (record) => ({ revision: record.revision })
  let activeId = null
  const native = {
    projectId: () => activeId,
    capture: () => (activeId ? { project: { id: activeId, name: activeId }, fingerprint: activeId, media: {} } : null),
    suspend() {},
    welcome: async () => { activeId = null },
    load: async (record) => { activeId = record.project.id },
    subscribe: () => () => {},
    subscribeContext: () => () => {},
    isEditorReady: () => Boolean(activeId),
  }
  const session = createEditorSession({
    storage,
    native,
    document: win.document,
    workbench: () => win.__omnimuxWorkbench,
  })
  t.after(() => session.dispose())

  // Tab keeps returning static meta.clip requestId='req-1' for proj-a
  const detach = session.add({
    id: 'entry-req',
    tabId: 'omnimux-clip:studio',
    mode: 'standalone',
    sessionId: 'sess-a',
    tabInstanceId: 'tab-req',
    isVisible: () => true,
    getStudioRequest: () => ({ projectId: 'proj-a', key: 'req-1' }),
  })
  t.after(detach)
  await session.getWaiting()
  assert.equal(session.getSnapshot().projectId, 'proj-a')

  // Switching to proj-b must stick and NOT snap back to proj-a
  assert.equal(session.selectStudioProject('proj-b'), true)
  await session.getWaiting()
  assert.equal(session.getSnapshot().projectId, 'proj-b')
  assert.equal(storage.studioProject(JSON.stringify(['sess-a', 'tab-req'])), 'proj-b')

  // Triggering "New clip project" (null) must stay on welcome and NOT snap back to proj-a
  assert.equal(session.selectStudioProject(null), true)
  await session.getWaiting()
  assert.equal(session.getSnapshot().phase, 'welcome')
  assert.equal(session.getSnapshot().projectId, undefined)
})

test('editor-session: single-page A -> manual B -> external A (via metaRevision without requestId) auto-saves B and preserves conflict block', async (t) => {
  const localStorage = makeStorage()
  const sessionStorage = makeStorage()
  const writtenHost = []
  let activeId = null
  let dirty = false
  let hostRevisionById = new Map([['proj-a', 1], ['proj-b', 1]])
  let failWriteCode = null
  let metaRevision = 1
  const win = {
    document: { visibilityState: 'visible' },
    localStorage,
    sessionStorage,
    setInterval,
    clearInterval,
    __omnimuxWorkbench: {
      getCurrentSessionId: () => 'sess-a',
      getActiveSurface: () => ({ sessionId: 'sess-a', tabId: 'omnimux-clip:studio', instanceId: 'tab-single', panelOpen: true }),
    },
  }
  const storage = createClipPersistence(win)
  storage.readHost = async (id) => ({ project: { id, name: id }, revision: hostRevisionById.get(id) ?? 1 })
  storage.readLocal = async () => null
  storage.writeLocal = async () => {}
  storage.writeHost = async (record) => {
    if (failWriteCode) {
      const err = new Error(failWriteCode)
      err.code = failWriteCode
      throw err
    }
    const nextRev = (hostRevisionById.get(record.project.id) ?? 0) + 1
    hostRevisionById.set(record.project.id, nextRev)
    writtenHost.push({ id: record.project.id, revision: nextRev })
    return { revision: nextRev }
  }
  let changeListener = null
  const native = {
    projectId: () => activeId,
    capture: () => (activeId ? { project: { id: activeId, name: activeId }, fingerprint: `${activeId}:${dirty ? 'dirty' : 'clean'}`, media: {} } : null),
    suspend() {},
    welcome: async () => { activeId = null; dirty = false },
    load: async (record) => { activeId = record.project.id; dirty = false },
    subscribe: (fn) => { changeListener = fn; return () => { changeListener = null } },
    subscribeContext: () => () => {},
    isEditorReady: () => Boolean(activeId),
  }
  const session = createEditorSession({
    storage,
    native,
    debounce: 60_000,
    document: win.document,
    workbench: () => win.__omnimuxWorkbench,
  })
  t.after(() => session.dispose())

  let requestedProjectId = 'proj-a'
  const detach = session.add({
    id: 'entry-single',
    tabId: 'omnimux-clip:studio',
    mode: 'standalone',
    sessionId: 'sess-a',
    tabInstanceId: 'tab-single',
    isVisible: () => true,
    getStudioRequest: () => ({ projectId: requestedProjectId, key: `${requestedProjectId}#${metaRevision}` }),
  })
  t.after(detach)
  await session.getWaiting()
  assert.equal(session.getSnapshot().projectId, 'proj-a')

  // Manual switch to proj-b without bumping metaRevision must NOT bounce back to proj-a.
  assert.equal(session.selectStudioProject('proj-b'), true)
  await session.getWaiting()
  assert.equal(session.getSnapshot().projectId, 'proj-b')

  // Mutate proj-b, then externally re-open proj-a without requestId (metaRevision bumps).
  dirty = true
  changeListener?.()
  metaRevision = 2
  requestedProjectId = 'proj-a'
  session.reconcile()
  await session.getWaiting()
  assert.equal(writtenHost.some((item) => item.id === 'proj-b'), true, 'switching back to A must auto-save dirty B first')
  assert.equal(session.getSnapshot().projectId, 'proj-a')

  // If writeHost hits REVISION_CONFLICT during switch away, editor preserves conflict notice instead of dropping edits.
  dirty = true
  changeListener?.()
  failWriteCode = 'REVISION_CONFLICT'
  metaRevision = 3
  requestedProjectId = 'proj-b'
  session.reconcile()
  await session.getWaiting()
  assert.equal(session.getSnapshot().conflict, true)
  assert.equal(session.getSnapshot().phase, 'blocked')
})

test('Studio registration & OpenReel App source contracts enforce single-page studio registration and cut global autosave', () => {
  const indexSrc = readFileSync(join(HERE, 'index.js'), 'utf8')
  const tabSrc = readFileSync(join(HERE, 'OpenReelStudioTab.jsx'), 'utf8')
  const appSrc = readFileSync(join(HERE, 'openreel/web/App.tsx'), 'utf8')

  assert.match(indexSrc, /\bsingle:\s*true\b/)
  assert.doesNotMatch(indexSrc, /\bmultiple:\s*true\b/)
  assert.doesNotMatch(indexSrc, /\bdedupeKey:/)
  assert.match(indexSrc, /registerNativeWorkbenchTab/)
  assert.match(indexSrc, /'tab\.scopeAll':\s*'全部'/)
  assert.doesNotMatch(indexSrc, /全部工程/)
  assert.doesNotMatch(indexSrc, /·/)

  assert.match(tabSrc, /scope\?\.sessionId\s*\?\?\s*propSessionId/)
  assert.match(tabSrc, /ProjectSwitcher/)
  assert.doesNotMatch(tabSrc, /·/)

  assert.match(appSrc, /useProjectRecovery\(active && !canvasMode && !managed\)/)
})
