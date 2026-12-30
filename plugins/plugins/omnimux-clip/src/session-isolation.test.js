import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ClipDomainError, clipErrorStatus, clipErrorValue } from './errors.js'
import { createClipDispatcher } from './http/routes.js'
import { createClipCommandBroker } from './live/command-broker.js'
import { resolveClipPaths } from './paths.js'
import { createNativeProject } from './store/nativeProject.js'
import { createProjectStore } from './store/projectStore.js'
import { createClipTools, registerClipTools } from './tools.js'

async function tempStore(t) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'clip-session-iso-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const paths = resolveClipPaths({ homeDir: home })
  const store = createProjectStore({ paths })
  return { home, paths, store }
}

function makeWindow(id, sessionId, sent = []) {
  let alive = true
  let viewport = sessionId ? {
    ok: true,
    sessionId,
    surface: { panelOpen: true, tabId: 'omnimux-clip:studio', instanceId: `tab-${id}` },
    view: { extra: { clip: { mode: 'standalone', visible: true, projectId: 'proj-a', editorInstanceId: `ed-${id}`, revision: 1, revisionEpoch: 0 } } },
  } : null
  return {
    windowInstanceId: id,
    isAlive: () => alive,
    kill: () => { alive = false },
    getViewport: () => viewport,
    setViewport: (next) => { viewport = next },
    send: (type, payload) => {
      if (!alive) return false
      sent.push({ windowId: id, type, payload })
      return true
    },
  }
}

test('projectStore: persists ownerSessionId, excludes it on canvas bindings, and scopes list()', async (t) => {
  const { store } = await tempStore(t)
  store.create('proj-a', createNativeProject('proj-a', 'Session A Project'), { ownerSessionId: 'sess-a' })
  store.create('proj-b', createNativeProject('proj-b', 'Session B Project'), { ownerSessionId: 'sess-b' })
  store.create('proj-legacy', createNativeProject('proj-legacy', 'Legacy Unowned'))
  store.create('clip_node_1', createNativeProject('clip_node_1', 'Canvas Node'), {
    binding: { workspaceId: 'ws_demo', nodeId: 'node-1', projectId: 'clip_node_1' },
    ownerSessionId: 'sess-a',
  })

  // ownerSessionId is omitted on canvas bindings
  assert.equal(store.load('clip_node_1').ownerSessionId, undefined)
  assert.equal(store.load('proj-a').ownerSessionId, 'sess-a')
  assert.equal(store.load('proj-legacy').ownerSessionId, undefined)

  // Saving preserves original ownerSessionId even when omitted or different
  const updated = store.save('proj-a', createNativeProject('proj-a', 'Renamed A'), {
    expectedRevision: 1,
    ownerSessionId: 'sess-b',
  })
  assert.equal(updated.ownerSessionId, 'sess-a')

  // Default store.list() remains backwards-compatible ('all')
  const allList = store.list()
  assert.equal(allList.scope, 'all')
  assert.equal(allList.projects.length, 4)
  assert.equal(allList.otherProjectsCount, 0)

  // Scoped session list returns only projects owned by sess-a
  const scopedA = store.list({ sessionId: 'sess-a', scope: 'session' })
  assert.equal(scopedA.scope, 'session')
  assert.deepEqual(scopedA.projects.map(p => p.id), ['proj-a'])
  assert.equal(scopedA.projects[0].ownedByCurrentSession, true)
  assert.equal(scopedA.otherProjectsCount, 3)

  // scope: 'all' with sessionId flags ownership cleanly
  const allWithSession = store.list({ sessionId: 'sess-a', scope: 'all' })
  assert.equal(allWithSession.projects.find(p => p.id === 'proj-a').ownedByCurrentSession, true)
  assert.equal(allWithSession.projects.find(p => p.id === 'proj-legacy').ownedByCurrentSession, false)

  // Rejects invalid ownerSessionId tokens
  assert.throws(
    () => store.create('proj-bad', createNativeProject('proj-bad', 'Bad'), { ownerSessionId: 'default' }),
    (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
  )

  // P1 #1: scope: 'session' without a valid sessionId fails closed
  const missingSessionList = store.list({ scope: 'session' })
  assert.equal(missingSessionList.scope, 'session')
  assert.equal(missingSessionList.projects.length, 0)
  assert.equal(missingSessionList.otherProjectsCount, 4)
  const defaultSessionList = store.list({ sessionId: 'default', scope: 'session' })
  assert.equal(defaultSessionList.projects.length, 0)
  assert.equal(defaultSessionList.otherProjectsCount, 4)
})

test('command-broker & tools: clip_create stamps owner, clip_list defaults to session, clip_edit guards EDITOR_LEASE_ACTIVE', async (t) => {
  const { store } = await tempStore(t)
  const sent = []
  const winA = makeWindow('win-a', 'sess-a', sent)
  const broker = createClipCommandBroker({
    getHubEvents: () => ({
      getWindows: (sid) => (winA.getViewport()?.sessionId === sid ? [winA] : []),
      getAllWindows: () => (winA.isAlive() ? [winA] : []),
    }),
  })
  t.after(() => broker.dispose())
  const tools = createClipTools({ store, broker })
  const byName = new Map(tools.map(tool => [tool.name, tool]))

  const createdA = await byName.get('clip_create').execute({ name: 'A Video' }, { session: { id: 'sess-a' } })
  const createdB = await byName.get('clip_create').execute({ name: 'B Video' }, { session: { id: 'sess-b' } })
  assert.equal(createdA.ownerSessionId, 'sess-a')
  assert.equal(createdB.ownerSessionId, 'sess-b')

  // Legacy unowned project
  store.create('legacy-1', createNativeProject('legacy-1', 'Old Video'))

  // clip_list defaults to scope='session' when trusted session exists
  const listA = await byName.get('clip_list').execute({}, { session: { id: 'sess-a' } })
  assert.equal(listA.scope, 'session')
  assert.deepEqual(listA.projects.map(p => p.id), [createdA.projectId])
  assert.equal(listA.otherProjectsCount, 2)

  // scope='all' reveals all projects including legacy unowned
  const listAll = await byName.get('clip_list').execute({ scope: 'all' }, { session: { id: 'sess-a' } })
  assert.equal(listAll.scope, 'all')
  assert.equal(listAll.count, 3)

  // No session falls back to 'all'
  const listNoSess = await byName.get('clip_list').execute({}, {})
  assert.equal(listNoSess.scope, 'all')
  assert.equal(listNoSess.count, 3)

  // Register live lease for sess-a on createdA
  winA.setViewport({
    ok: true,
    sessionId: 'sess-a',
    surface: { panelOpen: true, tabId: 'omnimux-clip:studio', instanceId: 'tab-a' },
    view: { extra: { clip: { mode: 'standalone', visible: true, projectId: createdA.projectId, editorInstanceId: 'ed-a', revision: 1, revisionEpoch: 0 } } },
  })
  broker.lease(winA, {
    mode: 'standalone',
    projectId: createdA.projectId,
    editorInstanceId: 'ed-a',
    tabInstanceId: 'tab-a',
    revision: 1,
    revisionEpoch: 0,
  })
  assert.equal(broker.getLiveLeaseSession(createdA.projectId), 'sess-a')

  // Background sess-b attempting clip_edit against sess-a's leased project fails with EDITOR_LEASE_ACTIVE
  await assert.rejects(
    () => byName.get('clip_edit').execute({
      projectId: createdA.projectId,
      baseRevision: 1,
      description: 'Conflicting background edit',
      operations: [{ type: 'add_track', trackType: 'video', name: 'extra' }],
    }, { session: { id: 'sess-b' } }),
    (err) => {
      assert.equal(err.code, 'EDITOR_LEASE_ACTIVE')
      assert.equal(clipErrorStatus(err), 409)
      assert.equal(clipErrorValue(err).details?.heldByOtherSession, true)
      return true
    },
  )

  // Background clip_open for sess-b while foreground is on sess-a queues without switching focus
  const openB = await byName.get('clip_open').execute({
    projectId: createdB.projectId,
    requestId: 'req-open-b',
  }, { session: { id: 'sess-b' } })
  assert.equal(openB.status, 'queued')
  assert.equal(openB.visible, false)
  assert.equal(openB.sessionId, 'sess-b')
  assert.equal(openB.projectId, createdB.projectId)
  assert.equal(sent.some(e => e.type === 'omnimux:clip:open'), false)
  assert.equal(sent.some(e => e.type === 'omnimux:clip:open-queued' && e.payload.sessionId === 'sess-b'), true)

  // P1 #4: reusing requestId with different presentation throws REQUEST_ID_CONFLICT
  await assert.rejects(
    () => byName.get('clip_open').execute({
      projectId: createdB.projectId,
      requestId: 'req-open-b',
      presentation: 'background',
    }, { session: { id: 'sess-b' } }),
    (err) => err.code === 'REQUEST_ID_CONFLICT',
  )

  // Switching window to sess-b and consuming pending opens delivers it once
  const winB = makeWindow('win-b', 'sess-b', sent)
  const consumed = broker.consumePendingOpens(winB)
  assert.equal(consumed.sessionId, 'sess-b')
  assert.equal(consumed.opens.length, 1)
  assert.equal(consumed.opens[0].view.clip.projectId, createdB.projectId)
  assert.equal(consumed.opens[0].presentation, 'foreground')
  assert.equal(broker.consumePendingOpens(winB).opens.length, 0)

  // P2 #9: pendingOpens stays bounded (evicts oldest beyond 128)
  for (let i = 0; i < 140; i++) {
    store.create(`proj_cap_${i}`, createNativeProject(`proj_cap_${i}`, `Cap ${i}`), { ownerSessionId: 'sess-cap' })
    await byName.get('clip_open').execute({
      projectId: `proj_cap_${i}`,
      requestId: `req-cap-${i}`,
      presentation: 'background',
    }, { session: { id: 'sess-cap' } })
  }
  const winCap = makeWindow('win-cap', 'sess-cap', sent)
  const capConsumed = broker.consumePendingOpens(winCap)
  assert.equal(capConsumed.opens.length, 128)
  assert.equal(capConsumed.opens[0].view.clip.projectId, 'proj_cap_12')
  winCap.kill()

  // When no windows are alive at all, clip_open fails loudly with EDITOR_OFFLINE
  winA.kill()
  winB.kill()
  await assert.rejects(
    () => byName.get('clip_open').execute({
      projectId: createdB.projectId,
      requestId: 'req-open-offline',
    }, { session: { id: 'sess-b' } }),
    (err) => err.code === 'EDITOR_OFFLINE',
  )
})

test('http/routes: GET /projects?scope=session, PUT ownerSessionId guard, and POST /live/consume-pending-opens', async (t) => {
  const { paths, store } = await tempStore(t)
  const winA = makeWindow('win-a', 'sess-a')
  const winB = makeWindow('win-b', 'sess-b')
  const broker = createClipCommandBroker({
    getHubEvents: () => ({
      getWindows: (sid) => [winA, winB].filter(w => w.getViewport()?.sessionId === sid),
      getAllWindows: () => [winA, winB].filter(w => w.isAlive()),
    }),
  })
  t.after(() => broker.dispose())
  const dispatcher = createClipDispatcher({ paths, store, broker })

  // PUT creates proj-a owned by sess-a when called from winA
  const putOk = await dispatcher.dispatch({
    method: 'PUT',
    url: '/omnimux-clip/api/projects/proj-a',
    window: winA,
    body: {
      project: createNativeProject('proj-a', 'HTTP A'),
      expectedRevision: 0,
      revision: 1,
    },
  })
  assert.equal(putOk.status, 200)
  assert.equal(putOk.body.ownerSessionId, 'sess-a')

  // Spoofed ownerSessionId rejected
  const putSpoof = await dispatcher.dispatch({
    method: 'PUT',
    url: '/omnimux-clip/api/projects/proj-spoof',
    window: winA,
    body: {
      project: createNativeProject('proj-spoof', 'Spoof'),
      expectedRevision: 0,
      revision: 1,
      ownerSessionId: 'sess-b',
    },
  })
  assert.equal(putSpoof.status, 403)
  assert.equal(putSpoof.body.error, 'WINDOW_UNAUTHORIZED')

  // Create proj-b owned by sess-b
  store.create('proj-b', createNativeProject('proj-b', 'HTTP B'), { ownerSessionId: 'sess-b' })

  const listSession = await dispatcher.dispatch({
    method: 'GET',
    url: '/omnimux-clip/api/projects?scope=session',
    window: winA,
  })
  assert.equal(listSession.status, 200)
  assert.deepEqual(listSession.body.projects.map(p => p.id), ['proj-a'])
  assert.equal(listSession.body.otherProjectsCount, 1)

  const listAll = await dispatcher.dispatch({
    method: 'GET',
    url: '/omnimux-clip/api/projects',
    window: winA,
  })
  assert.equal(listAll.status, 200)
  assert.equal(listAll.body.projects.length, 2)

  // P1 #1: GET /projects?scope=session without registered viewport fails closed
  const winNoViewport = makeWindow('win-empty', null)
  const listNoViewport = await dispatcher.dispatch({
    method: 'GET',
    url: '/omnimux-clip/api/projects?scope=session',
    window: winNoViewport,
  })
  assert.equal(listNoViewport.status, 200)
  assert.equal(listNoViewport.body.scope, 'session')
  assert.equal(listNoViewport.body.projects.length, 0)
  assert.equal(listNoViewport.body.otherProjectsCount, 2)

  // P1 #3: viewport-less PUT with spoofed ownerSessionId rejects with 403 WINDOW_UNAUTHORIZED
  const putNoViewportSpoof = await dispatcher.dispatch({
    method: 'PUT',
    url: '/omnimux-clip/api/projects/proj-spoof-2',
    window: winNoViewport,
    body: {
      project: createNativeProject('proj-spoof-2', 'Spoof 2'),
      expectedRevision: 0,
      revision: 1,
      ownerSessionId: 'sess-a',
    },
  })
  assert.equal(putNoViewportSpoof.status, 403)
  assert.equal(putNoViewportSpoof.body.error, 'WINDOW_UNAUTHORIZED')

  // Queue an open for sess-c via broker, then consume over HTTP
  const winC = makeWindow('win-c', 'sess-c')
  await broker.open({
    sessionId: 'sess-c',
    selector: { projectId: 'proj-b' },
    presentation: 'background',
    requestId: 'req-c-1',
    timeoutMs: 5000,
    resolveTarget: () => ({ projectId: 'proj-b', mode: 'standalone', title: 'HTTP B', revision: 1 }),
  })
  const consumed = await dispatcher.dispatch({
    method: 'POST',
    url: '/omnimux-clip/api/live/consume-pending-opens',
    window: winC,
    body: {},
  })
  assert.equal(consumed.status, 200)
  assert.equal(consumed.body.opens.length, 1)
  assert.equal(consumed.body.opens[0].view.clip.projectId, 'proj-b')
})

test('command-broker: unpinned mid-flight session switch degrades clip_open to queued; pinned windowInstanceId still fails EDITOR_NOT_VISIBLE (#1137)', async (t) => {
  const sent = []
  const win = makeWindow('win-switch', 'sess-a', sent)
  const broker = createClipCommandBroker({
    pollMs: 10,
    getHubEvents: () => ({
      getWindows: (sid) => (win.getViewport()?.sessionId === sid ? [win] : []),
      getAllWindows: () => (win.isAlive() ? [win] : []),
    }),
  })
  t.after(() => broker.dispose())

  // Unpinned clip_open starts while window is on sess-a, then viewport switches to sess-b.
  const unpinnedPromise = broker.open({
    sessionId: 'sess-a',
    selector: { projectId: 'proj-switch' },
    presentation: 'foreground',
    requestId: 'req-switch-unpinned',
    timeoutMs: 2000,
    resolveTarget: () => ({ projectId: 'proj-switch', mode: 'standalone', title: 'Switch Video', revision: 1 }),
  })
  assert.equal(sent.at(-1).type, 'omnimux:clip:open')
  win.setViewport({ ...win.getViewport(), sessionId: 'sess-b' })
  const unpinnedResult = await unpinnedPromise
  assert.equal(unpinnedResult.status, 'queued')
  assert.equal(unpinnedResult.visible, false)
  assert.equal(unpinnedResult.sessionId, 'sess-a')
  assert.equal(unpinnedResult.projectId, 'proj-switch')
  assert.equal(
    sent.some(e => e.type === 'omnimux:clip:open-queued' && e.payload.requestId === 'req-switch-unpinned' && e.payload.sessionId === 'sess-a'),
    true,
  )

  // Returning to sess-a consumes the queued open once.
  win.setViewport({ ...win.getViewport(), sessionId: 'sess-a' })
  const consumed = broker.consumePendingOpens(win)
  assert.equal(consumed.opens.length, 1)
  assert.equal(consumed.opens[0].requestId, 'req-switch-unpinned')
  assert.equal(consumed.opens[0].view.clip.projectId, 'proj-switch')
  assert.equal(broker.consumePendingOpens(win).opens.length, 0)

  // Pinned windowInstanceId must still fail loudly with EDITOR_NOT_VISIBLE.
  const pinnedPromise = broker.open({
    sessionId: 'sess-a',
    selector: { projectId: 'proj-switch-pinned', windowInstanceId: 'win-switch' },
    presentation: 'foreground',
    requestId: 'req-switch-pinned',
    timeoutMs: 2000,
    resolveTarget: () => ({ projectId: 'proj-switch-pinned', mode: 'standalone', title: 'Pinned Video', revision: 1 }),
  })
  win.setViewport({ ...win.getViewport(), sessionId: 'sess-b' })
  await assert.rejects(
    () => pinnedPromise,
    (err) => err instanceof ClipDomainError && err.code === 'EDITOR_NOT_VISIBLE',
  )

  // Unpinned mid-flight session switch with no alive windows left fails cleanly with EDITOR_OFFLINE.
  win.setViewport({ ...win.getViewport(), sessionId: 'sess-a' })
  let noAliveWindows = false
  const offlineBroker = createClipCommandBroker({
    pollMs: 10,
    getHubEvents: () => ({
      getWindows: (sid) => (!noAliveWindows && win.getViewport()?.sessionId === sid ? [win] : []),
      getAllWindows: () => (!noAliveWindows && win.isAlive() ? [win] : []),
    }),
  })
  t.after(() => offlineBroker.dispose())
  const offlineSwitchPromise = offlineBroker.open({
    sessionId: 'sess-a',
    selector: { projectId: 'proj-switch-offline' },
    presentation: 'foreground',
    requestId: 'req-switch-offline',
    timeoutMs: 2000,
    resolveTarget: () => ({ projectId: 'proj-switch-offline', mode: 'standalone', title: 'Offline Video', revision: 1 }),
  })
  noAliveWindows = true
  win.setViewport({ ...win.getViewport(), sessionId: 'sess-b' })
  await assert.rejects(
    () => offlineSwitchPromise,
    (err) => err instanceof ClipDomainError && err.code === 'EDITOR_OFFLINE',
  )
})

test('tools & broker: background autoOpen fails fast on queued open and distinguishes conversation-inactive EDITOR_OFFLINE', async (t) => {
  const { store } = await tempStore(t)
  const sent = []
  const winA = makeWindow('win-fg-a', 'sess-a', sent)
  const broker = createClipCommandBroker({
    getHubEvents: () => ({
      getWindows: (sid) => (winA.isAlive() && winA.getViewport()?.sessionId === sid ? [winA] : []),
      getAllWindows: () => (winA.isAlive() ? [winA] : []),
    }),
  })
  t.after(() => broker.dispose())
  let exportBegins = 0
  const exportJobs = {
    begin() {
      exportBegins += 1
      return { exportJobId: exportBegins, uploadToken: 'tok_bg_unused' }
    },
    get: () => null,
  }
  const tools = createClipTools({ store, broker, exportJobs })
  const registered = new Map()
  registerClipTools({ tools: { register(tool) { registered.set(tool.name, tool); return () => {} } } }, tools)

  const createdB = await registered.get('clip_create').execute({ name: 'Background B' }, { session: { id: 'sess-b' } })

  // autoOpen=true from background sess-b queues open without stealing focus and fails fast with EDITOR_NOT_VISIBLE (untruncated)
  await assert.rejects(
    () => registered.get('clip_snapshot').execute({
      projectId: createdB.projectId,
      times: [0],
      autoOpen: true,
      requestId: 'req-bg-snap',
    }, { session: { id: 'sess-b' } }),
    (err) => {
      assert.equal(err instanceof ClipDomainError, true)
      assert.equal(err.code, 'EDITOR_NOT_VISIBLE')
      assert.equal(err.details?.reason, 'open-queued')
      assert.equal(err.details?.requestId, 'req-bg-snap:open')
      assert.match(err.message, /then retry\./i)
      return true
    },
  )
  assert.equal(sent.some((e) => e.type === 'omnimux:clip:open-queued' && e.payload.sessionId === 'sess-b'), true)
  assert.equal(sent.every((e) => e.type === 'omnimux:clip:open-queued'), true)

  // Retrying while still backgrounded stays deduplicated (no duplicate open-queued push)
  const queuedPushesBefore = sent.filter((e) => e.type === 'omnimux:clip:open-queued').length
  await assert.rejects(
    () => registered.get('clip_snapshot').execute({
      projectId: createdB.projectId,
      times: [0],
      autoOpen: true,
      requestId: 'req-bg-snap',
    }, { session: { id: 'sess-b' } }),
    (err) => err instanceof ClipDomainError && err.code === 'EDITOR_NOT_VISIBLE' && err.details?.reason === 'open-queued',
  )
  assert.equal(sent.filter((e) => e.type === 'omnimux:clip:open-queued').length, queuedPushesBefore)

  // clip_export with autoOpen=true also fails fast with open-queued before live export dispatch
  await assert.rejects(
    () => registered.get('clip_export').execute({
      projectId: createdB.projectId,
      confirm: true,
      autoOpen: true,
      requestId: 'req-bg-exp',
    }, { session: { id: 'sess-b' } }),
    (err) => {
      assert.equal(err instanceof ClipDomainError, true)
      assert.equal(err.code, 'EDITOR_NOT_VISIBLE')
      assert.equal(err.details?.reason, 'open-queued')
      assert.equal(err.details?.requestId, 'req-bg-exp:open')
      return true
    },
  )
  assert.equal(exportBegins, 0)

  // autoOpen=false while another window is alive on sess-a reports untruncated conversation-inactive reason
  // on live-only commands with explicit projectId and on unaddressed clip_snapshot (headless fallback requires projectId).
  await assert.rejects(
    () => registered.get('clip_export').execute({
      projectId: createdB.projectId,
      confirm: true,
    }, { session: { id: 'sess-b' } }),
    (err) => {
      assert.equal(err instanceof ClipDomainError, true)
      assert.equal(err.code, 'EDITOR_OFFLINE')
      assert.equal(err.details?.reason, 'conversation-inactive')
      assert.match(err.message, /another conversation is active.*then retry\./i)
      return true
    },
  )
  assert.equal(exportBegins, 0)
  await assert.rejects(
    () => registered.get('clip_snapshot').execute({
      times: [0],
    }, { session: { id: 'sess-b' } }),
    (err) => {
      assert.equal(err instanceof ClipDomainError, true)
      assert.equal(err.code, 'EDITOR_OFFLINE')
      assert.equal(err.details?.reason, 'conversation-inactive')
      assert.match(err.message, /another conversation is active.*then retry\./i)
      return true
    },
  )

  // Switch active window to sess-b and lease createdB: retrying with SAME requestId 'req-bg-snap' proceeds to live command
  winA.setViewport({
    ok: true,
    sessionId: 'sess-b',
    surface: { panelOpen: true, tabId: 'omnimux-clip:studio', instanceId: 'tab-b' },
    view: { extra: { clip: { mode: 'standalone', visible: true, projectId: createdB.projectId, editorInstanceId: 'ed-b', revision: 1, revisionEpoch: 0 } } },
  })
  broker.lease(winA, {
    mode: 'standalone',
    projectId: createdB.projectId,
    editorInstanceId: 'ed-b',
    tabInstanceId: 'tab-b',
    revision: 1,
    revisionEpoch: 0,
  })

  // Pinned stale windowInstanceId while sess-b window is alive must NOT claim conversation-inactive
  await assert.rejects(
    () => registered.get('clip_export').execute({
      projectId: createdB.projectId,
      windowInstanceId: 'win-stale',
      confirm: true,
    }, { session: { id: 'sess-b' } }),
    (err) => err instanceof ClipDomainError && err.code === 'EDITOR_OFFLINE' && err.details?.reason === undefined,
  )

  // Viewport-less alive window must NOT claim conversation-inactive
  const prevVp = winA.getViewport()
  winA.setViewport(null)
  await assert.rejects(
    () => registered.get('clip_export').execute({
      projectId: createdB.projectId,
      confirm: true,
    }, { session: { id: 'sess-b' } }),
    (err) => err instanceof ClipDomainError && err.code === 'EDITOR_OFFLINE' && err.details?.reason === undefined,
  )
  winA.setViewport(prevVp)

  // Same-requestId retry now dispatches live omnimux:clip:command (aborted immediately after observing dispatch)
  const retryAbort = new AbortController()
  const retryPromise = registered.get('clip_snapshot').execute({
    projectId: createdB.projectId,
    times: [0],
    autoOpen: true,
    requestId: 'req-bg-snap',
  }, { session: { id: 'sess-b' }, signal: retryAbort.signal })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(sent.some((e) => e.type === 'omnimux:clip:command' && e.payload.requestId === 'req-bg-snap'), true)
  retryAbort.abort(new Error('retry-dispatch-verified'))
  await assert.rejects(() => retryPromise, /retry-dispatch-verified|REQUEST_EXPIRED/)

  // Once all windows disconnect, EDITOR_OFFLINE keeps plain message without conversation-inactive reason
  winA.kill()
  await assert.rejects(
    () => registered.get('clip_export').execute({
      projectId: createdB.projectId,
      confirm: true,
    }, { session: { id: 'sess-b' } }),
    (err) => {
      assert.equal(err instanceof ClipDomainError, true)
      assert.equal(err.code, 'EDITOR_OFFLINE')
      assert.equal(err.details?.reason, undefined)
      return true
    },
  )
  assert.equal(exportBegins, 0)
})
