import assert from 'node:assert/strict'
import test from 'node:test'
import { CANVAS_TAB, STUDIO_TAB, createEditorSession } from './live/editor-session.js'
import { fromHost, LiveClipError } from './live/persistence.js'
import { createLiveChannel } from './live/live-channel.js'

const binding = { workspaceId: 'ws_a', nodeId: 'node-a', projectId: 'clip_node_a' }
const mediaLibrary = { items: [] }
const canvas = { ...binding, name: 'Canvas', id: binding.projectId, mediaLibrary }
const studio = { name: 'Studio', id: 'studio', mediaLibrary }

function deferred() {
  let resolve
  const promise = new Promise(finish => { resolve = finish })
  return { promise, resolve }
}

function harness(t, { startInStudio = false } = {}) {
  const trace = []
  const requests = []
  const stored = new Map()
  const backups = []
  const host = new Map([[canvas.id, { project: canvas, binding, revision: 1 }], [studio.id, { project: studio, revision: 1 }]])
  const document = { visibilityState: 'visible' }
  let tabId = startInStudio ? STUDIO_TAB : CANVAS_TAB
  let tabInstanceId = tabId
  let activeProject
  let subscription
  let pendingWrite
  let pausedLocalWrite
  let offline = false
  const native = {
    projectId: () => activeProject?.id,
    capture: () => ({ project: activeProject, media: {}, fingerprint: JSON.stringify(activeProject) }),
    suspend: () => trace.push('suspend'),
    welcome: () => { activeProject = undefined },
    async load({ project }, isCurrent) {
      if (!isCurrent()) return
      trace.push(`load:${project.id}:${project.name}`)
      activeProject = project
    },
    subscribe(callback) { subscription = callback; return () => {} },
  }
  const storage = {
    async readLocal(id) { return stored.get(id) },
    async writeLocal(record, receipt) {
      if (pausedLocalWrite?.id === record.project.id && --pausedLocalWrite.remaining === 0) {
        pausedLocalWrite.started.resolve()
        await pausedLocalWrite.resume.promise
      }
      trace.push(`local:${record.project.id}:${record.revision}`)
      stored.set(record.project.id, { ...record })
      if (receipt) trace.push(`receipt:${receipt.requestId}`)
    },
    async backupLocal(record) { backups.push(record) },
    async readHost(id) {
      requests.push({ method: 'GET', id })
      if (offline) throw new LiveClipError('EDITOR_OFFLINE', 'offline')
      return host.get(id)
    },
    async writeHost(record, options) {
      const { project, binding } = record
      requests.push({ method: 'PUT', id: project.id, expectedRevision: options?.expectedRevision ?? record.localBaseRevision })
      trace.push(`put:${project.id}:${record.revision}`)
      if (pendingWrite) await pendingWrite.promise
      if (offline) throw new LiveClipError('EDITOR_OFFLINE', 'offline')
      const latest = host.get(project.id)
      const expected = options?.expectedRevision ?? record.localBaseRevision
      const revision = options?.revision ?? record.revision
      if ((latest?.revision ?? 0) !== expected) throw new LiveClipError('REVISION_CONFLICT', 'changed')
      if (options?.backupCurrent) backups.push(latest)
      host.set(project.id, { project, binding, revision })
      return host.get(project.id)
    },
  }
  const session = createEditorSession({
    storage, native, document,
    workbench: () => ({ getActiveSurface: () => ({ tabId, instanceId: tabInstanceId, sessionId: 'session-a', panelOpen: Boolean(tabId) }) }),
    onRelease: owner => trace.push(`release:${owner.site.projectId}`),
  })
  session.add({ id: 'canvas-entry', mode: 'canvas', tabId: CANVAS_TAB, getCanvas: () => binding, isVisible: () => tabId === CANVAS_TAB })
  const studioEntry = {
    id: 'studio-entry', mode: 'standalone', tabId: STUDIO_TAB,
    getStudioRequest: () => startInStudio ? undefined : { projectId: studio.id, key: 'opened-studio' },
    isVisible: () => tabId === STUDIO_TAB,
  }
  const closeStudio = session.add(studioEntry)
  t.after(async () => { session.dispose(); await session.getWaiting() })
  return {
    session, trace, requests, stored, host, backups,
    active: () => activeProject,
    change(name) { activeProject = { ...activeProject, name }; subscription() },
    openNative(project, freshlyCreated = false) { activeProject = project; subscription(freshlyCreated) },
    switchTo(next, instance = next) { tabId = next; tabInstanceId = instance; session.reconcile() },
    closeStudio,
    reopenStudio(instance) { tabId = STUDIO_TAB; tabInstanceId = instance; session.add(studioEntry) },
    pauseLocalWrite(id, remaining) {
      pausedLocalWrite = { id, remaining, started: deferred(), resume: deferred() }
      return pausedLocalWrite
    },
    setOffline(value) { offline = value },
    pauseHost() { pendingWrite = deferred(); return pendingWrite },
  }
}

test('a freshly created Studio project saves at revision zero without an initial Host read', async t => {
  const h = harness(t, { startInStudio: true })
  await h.session.getWaiting()
  assert.equal(h.session.getSnapshot().phase, 'welcome')
  const project = { ...studio, id: 'new-studio' }
  h.openNative(project, true)
  await h.session.getWaiting()

  assert.deepEqual(h.requests, [{ method: 'PUT', id: project.id, expectedRevision: 0 }])
  assert.equal(h.host.get(project.id).revision, 1)
  assert.equal(h.stored.get(project.id).localBaseRevision, 1)

  h.switchTo(CANVAS_TAB)
  await h.session.getWaiting()
  h.requests.length = 0
  h.switchTo(STUDIO_TAB)
  await h.session.getWaiting()
  assert.deepEqual(h.requests, [{ method: 'GET', id: project.id }])
  assert.equal(h.session.getSnapshot().projectId, project.id)
})

test('returning to the same Studio before its first Host save still starts with a revision-zero write', async t => {
  const h = harness(t, { startInStudio: true })
  await h.session.getWaiting()
  const project = { ...studio, id: 'paused-studio' }
  const local = h.pauseLocalWrite(project.id, 2)
  h.openNative(project, true)
  await local.started.promise
  h.switchTo(CANVAS_TAB)
  local.resume.resolve()
  await h.session.getWaiting()

  assert.deepEqual(h.requests.filter(request => request.id === project.id), [])
  assert.equal(h.stored.get(project.id).localBaseRevision, 0)
  h.switchTo(STUDIO_TAB)
  await h.session.getWaiting()
  assert.deepEqual(h.requests.filter(request => request.id === project.id), [
    { method: 'PUT', id: project.id, expectedRevision: 0 },
  ])
  assert.equal(h.session.getSnapshot().projectId, project.id)
  assert.equal(h.stored.get(project.id).localBaseRevision, 1)
})

test('opening an interrupted draft in another Studio tab or after renderer shutdown reads Host first', async t => {
  const project = { ...studio, id: 'interrupted-studio' }
  for (const exit of ['tab', 'renderer']) {
    const h = harness(t, { startInStudio: true })
    await h.session.getWaiting()
    const local = h.pauseLocalWrite(project.id, 2)
    h.openNative(project, true)
    await local.started.promise
    if (exit === 'tab') h.closeStudio()
    else h.session.dispose()
    local.resume.resolve()
    await h.session.getWaiting()
    assert.deepEqual(h.requests, [])
    assert.equal(h.stored.get(project.id).localBaseRevision, 0)

    const resumed = exit === 'tab' ? h : harness(t, { startInStudio: true })
    if (exit === 'tab') resumed.reopenStudio('reopened-studio-tab')
    else resumed.stored.set(project.id, h.stored.get(project.id))
    await resumed.session.getWaiting()
    assert.equal(resumed.session.selectStudioProject(project.id), true)
    await resumed.session.getWaiting()
    assert.deepEqual(resumed.requests, [
      { method: 'GET', id: project.id },
      { method: 'PUT', id: project.id, expectedRevision: 0 },
    ])
  }
})

test('a first write already attempted before switching away uses normal recovery on return', async t => {
  const h = harness(t, { startInStudio: true })
  await h.session.getWaiting()
  const project = { ...studio, id: 'attempted-studio' }
  const pendingPut = h.pauseHost()
  h.openNative(project, true)
  await new Promise(setImmediate)
  const beforeSwitch = h.requests.slice()
  h.switchTo(null)
  h.setOffline(true)
  pendingPut.resolve()
  await h.session.getWaiting()

  assert.deepEqual(beforeSwitch, [{ method: 'PUT', id: project.id, expectedRevision: 0 }])
  assert.equal(h.stored.get(project.id).localBaseRevision, 0)
  h.setOffline(false)
  h.switchTo(STUDIO_TAB)
  await h.session.getWaiting()
  assert.deepEqual(h.requests, [
    { method: 'PUT', id: project.id, expectedRevision: 0 },
    { method: 'GET', id: project.id },
    { method: 'PUT', id: project.id, expectedRevision: 0 },
  ])
  assert.equal(h.stored.get(project.id).localBaseRevision, 1)
})

test('an imported project and an existing local draft still read Host first', async t => {
  const importHarness = harness(t, { startInStudio: true })
  await importHarness.session.getWaiting()
  importHarness.openNative({ ...studio, name: 'Imported Studio' })
  await importHarness.session.getWaiting()
  assert.deepEqual(importHarness.requests, [
    { method: 'GET', id: studio.id },
    { method: 'PUT', id: studio.id, expectedRevision: 0 },
    { method: 'GET', id: studio.id },
  ])
  assert.equal(importHarness.host.get(studio.id).project.name, studio.name)
  assert.equal(importHarness.session.getSnapshot().conflict, true)

  const localHarness = harness(t, { startInStudio: true })
  await localHarness.session.getWaiting()
  const localProject = { ...studio, name: 'Older Studio draft' }
  localHarness.stored.set(studio.id, { project: localProject, media: {}, revision: 2, localBaseRevision: 1 })
  localHarness.openNative({ ...studio, name: 'New Studio' }, true)
  await localHarness.session.getWaiting()
  assert.deepEqual(localHarness.requests, [
    { method: 'GET', id: studio.id },
    { method: 'PUT', id: studio.id, expectedRevision: 1 },
  ])
  assert.equal(localHarness.host.get(studio.id).project.name, localProject.name)
})

test('a competing first save preserves the Host project and exposes a conflict', async t => {
  const h = harness(t, { startInStudio: true })
  await h.session.getWaiting()
  const pendingPut = h.pauseHost()
  const local = { ...studio, id: 'competing-studio', name: 'Local draft' }
  const remote = { ...local, name: 'Saved from another window' }
  h.openNative(local, true)
  await new Promise(setImmediate)
  const beforeConflict = h.requests.slice()
  h.host.set(remote.id, { project: remote, revision: 1 })
  pendingPut.resolve()
  await h.session.getWaiting()
  assert.deepEqual(beforeConflict, [{ method: 'PUT', id: local.id, expectedRevision: 0 }])
  assert.deepEqual(h.requests.at(-1), { method: 'GET', id: remote.id })
  assert.equal(h.session.getSnapshot().conflict, true)
  assert.equal(h.stored.get(local.id).project.name, local.name)
  assert.equal(h.host.get(remote.id).project.name, remote.name)
})

test('handover invalidates the old execution immediately and saves before releasing and loading', async t => {
  const h = harness(t)
  await h.session.getWaiting()
  const old = h.session.getOwner()
  h.change('Canvas edit')
  h.trace.length = 0
  const put = h.pauseHost()
  h.switchTo(STUDIO_TAB)
  assert.equal(h.session.owns(old), false)
  assert.equal(old.token.signal.aborted, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.trace, ['suspend', 'local:clip_node_a:2', 'put:clip_node_a:2'])
  assert.equal(h.active().name, 'Canvas edit')
  put.resolve()
  await h.session.getWaiting()
  assert.deepEqual(h.trace.slice(-4), ['local:clip_node_a:2', 'release:clip_node_a', 'load:studio:Studio', 'local:studio:1'])
  assert.equal(h.host.get(canvas.id).project.name, 'Canvas edit')
  h.change('Studio edit')
  h.host.set(canvas.id, { project: { ...canvas, name: 'Latest Canvas' }, binding, revision: 3 })
  h.switchTo(CANVAS_TAB)
  await h.session.getWaiting()
  assert.equal(h.active().name, 'Latest Canvas')
  assert.equal(h.host.get(studio.id).project.name, 'Studio edit')
  assert.equal(h.session.getOwner().record.revision, 3)
})

test('offline CAS reconnect keeps both sides until each conflict choice is applied', async t => {
  for (const choice of ['local', 'host', 'copy']) {
    const h = harness(t)
    await h.session.getWaiting()
    h.setOffline(true)
    h.change('Local draft')
    const saved = await h.session.save()
    assert.deepEqual(saved, { persisted: true, synchronized: false })
    assert.equal(h.session.getSnapshot().status, 'offline')
    assert.equal(h.stored.get(canvas.id).project.name, 'Local draft')
    h.host.set(canvas.id, { project: { ...canvas, name: 'Concurrent save' }, binding, revision: 2 })
    h.setOffline(false)
    h.session.reconnect()
    await h.session.getWaiting()
    assert.equal(h.session.getSnapshot().conflict, true)
    assert.equal(h.active().name, 'Local draft')
    assert.equal(h.host.get(canvas.id).project.name, 'Concurrent save')
    assert.equal(await h.session.resolveConflict(choice), true)
    assert.equal(h.session.getSnapshot().conflict, undefined)
    assert.equal(h.host.get(canvas.id).project.name, choice === 'local' ? 'Local draft' : 'Concurrent save')
    assert.equal(h.active().name, choice === 'local' ? 'Local draft' : 'Concurrent save')
    assert.equal(h.backups[0].project.name, choice === 'local' ? 'Concurrent save' : 'Local draft')
    const copies = [...h.host.values()].filter(entry => entry.project.id !== canvas.id && entry.project.id !== studio.id)
    assert.equal(copies.length, choice === 'copy' ? 1 : 0)
    if (choice === 'copy') assert.equal(copies[0].project.name, 'Local draft')
  }
})

test('adopting a newer source does not attach the previous bytes under the same media ID', () => {
  const localItem = { id: 'original', type: 'video', omnimuxSource: { id: 'source', version: 'a' } }
  const project = { ...studio, mediaLibrary: { items: [localItem] } }
  const blob = new Blob(['old video'])
  const local = { project, media: { original: blob } }
  assert.equal(fromHost({ project, revision: 3 }, local).media.original, blob)
  const current = { ...project, mediaLibrary: { items: [{ ...localItem, omnimuxSource: { id: 'source', version: 'b' } }] } }
  assert.equal(fromHost({ project: current, revision: 4 }, local).media.original, undefined)
})

test('reconnecting sends the durable original edit receipt without claiming or applying the edit again', async t => {
  const listeners = new Map()
  const receipts = new Map()
  const trace = []
  let windowId = 'window-a'
  let disconnectReceipt = true
  let applications = 0
  const owner = {
    site: { mode: 'standalone', sessionId: 'session-a', tabInstanceId: 'tab-a', entry: { id: 'editor-a' } },
    record: { project: studio, revision: 1 }, token: new AbortController(),
  }
  const storage = {
    readReceipt: id => receipts.get(id),
    saveReceipt: (id, receipt) => receipts.set(id, structuredClone(receipt)),
    async markReceiptDelivered(id) { receipts.get(id).delivered = true },
    async recoverReceipts() { return [...receipts.values()].filter(item => !item.delivered) },
  }
  const events = {
    getWindowId: () => windowId,
    pushViewport: async () => true,
    subscribe(kind, callback) { listeners.set(kind, callback); return () => listeners.delete(kind) },
    async windowFetch(path, init) {
      const body = JSON.parse(init.body)
      const route = path.split('/').at(-1)
      trace.push(route)
      if (route === 'lease' || route === 'renew') return Response.json({ leaseId: 'lease-a', expiresAt: Date.now() + 6000 })
      if (route === 'claim') return Response.json({ command: {
        protocolVersion: 1, operation: 'clip_edit', requestId: body.requestId, projectId: studio.id,
        mode: 'standalone', tabInstanceId: 'tab-a', editorInstanceId: 'editor-a', baseRevision: 1,
        deadlineAt: Date.now() + 30_000, receiptToken: 'fixture-receipt',
      } })
      if (route === 'receipt') {
        if (disconnectReceipt) throw new LiveClipError('EDITOR_OFFLINE', 'lost response')
        assert.equal(body.receiptToken, 'fixture-receipt')
        assert.equal(body.result.revision, 2)
        return Response.json({ status: 'succeeded' })
      }
      throw new Error('Unexpected test request')
    },
  }
  const window = {
    __omnimuxHubEvents: events,
    __omnimuxWorkbench: { getCurrentSessionId: () => 'session-a' },
    setInterval, clearInterval,
  }
  const session = {
    getOwner: () => owner, owns: value => value === owner, capture() {}, reconcile() {},
    async save() { return { persisted: true, synchronized: false } },
  }
  const native = { subscribeContext: () => () => {}, isEditorReady: () => true }
  const first = createLiveChannel({ session, storage, native, window, execute: async (_command, run) => {
    run.assertCurrent()
    ++applications
    owner.record.revision = 2
    return { undoStep: true }
  } })
  t.after(() => first.dispose())
  await first.renew()
  listeners.get('omnimux:clip:command')({ payload: { requestId: 'edit-original' } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(receipts.get('edit-original').body.result.revision, 2)
  assert.equal(receipts.get('edit-original').delivered, undefined)
  first.dispose()
  windowId = 'window-reconnected'
  disconnectReceipt = false
  const second = createLiveChannel({ session, storage, native, window, execute: async () => { ++applications } })
  t.after(() => second.dispose())
  await second.renew()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(receipts.get('edit-original').delivered, true)
  assert.equal(trace.filter(route => route === 'claim').length, 1)
  assert.equal(trace.filter(route => route === 'receipt').length, 2)
  assert.equal(applications, 1)
})
