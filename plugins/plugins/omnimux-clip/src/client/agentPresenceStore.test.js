import test from 'node:test'
import assert from 'node:assert/strict'
import { createLiveChannel } from './live/live-channel.js'
import {
  PRESENCE_OPERATIONS,
  createAgentPresenceStore,
  extractPresenceFromCommand,
  extractPresenceFromResult,
} from './presence/agentPresenceStore.js'

function createFakeClockTimers() {
  let nextId = 1
  const pending = new Map()
  return {
    pending,
    setTimer(fn, ms) {
      const id = nextId
      nextId += 1
      pending.set(id, { fn, ms })
      return id
    },
    clearTimer(id) {
      pending.delete(id)
    },
    flushAll() {
      for (const [id, entry] of [...pending.entries()]) {
        pending.delete(id)
        entry.fn()
      }
    },
  }
}

test('createAgentPresenceStore transitions idle -> working -> lingering -> idle and clears cleanly on cancel/disconnect', () => {
  const timers = createFakeClockTimers()
  const store = createAgentPresenceStore({
    lingerMs: 1800,
    now: () => 1000,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })
  const observed = []
  const unsubscribe = store.subscribe((snap) => observed.push(snap.phase))

  assert.equal(store.getState().phase, 'idle')
  assert.equal(store.getClipPresence('c1'), null)

  store.begin('req-1', {
    projectId: 'proj-1',
    operation: 'clip_edit',
    clipIds: ['c1', 'gfx-1'],
    range: { startSec: 1.0, endSec: 4.5 },
    playheadSec: 1.0,
  })
  assert.equal(store.getState().phase, 'working')
  assert.equal(store.getClipPresence('c1'), 'working')
  assert.equal(store.getClipPresence('anchor-1', 'gfx-1'), 'working')
  assert.equal(store.getClipPresence('c-other'), null)

  // Stale requestId must not finish or clear req-1
  store.finish('req-old', { clipIds: ['c2'] })
  store.clear('req-old')
  assert.equal(store.getState().phase, 'working')

  store.finish('req-1', { clipIds: ['c-new'], range: { startSec: 4.5, endSec: 6.0 }, playheadSec: 4.5 })
  assert.equal(store.getState().phase, 'lingering')
  assert.equal(store.getClipPresence('c-new'), 'lingering')
  assert.deepEqual(store.getState().range, { startSec: 1.0, endSec: 6.0 })
  assert.equal(timers.pending.size, 1)

  timers.flushAll()
  assert.equal(store.getState().phase, 'idle')
  assert.equal(store.getClipPresence('c1'), null)

  // Overlapping req-2 starts during lingering and error clear cancels everything
  store.begin('req-2', { projectId: 'proj-1', operation: 'clip_view', clipIds: ['c2'], playheadSec: 2.0 })
  store.finish('req-2', {})
  assert.equal(timers.pending.size, 1)
  store.clear()
  assert.equal(timers.pending.size, 0)
  assert.equal(store.getState().phase, 'idle')
  unsubscribe()
  assert.deepEqual(observed, ['working', 'lingering', 'idle', 'working', 'lingering', 'idle'])
})

test('presence extraction resolves real OpenReel top-level overlays, subtitles endTime, graphicInstances, and result clip IDs', () => {
  assert.equal(PRESENCE_OPERATIONS.has('clip_get'), false)
  assert.equal(PRESENCE_OPERATIONS.has('clip_edit'), true)
  assert.equal(PRESENCE_OPERATIONS.has('clip_view'), true)
  assert.equal(PRESENCE_OPERATIONS.has('clip_analyze'), true)
  assert.equal(PRESENCE_OPERATIONS.has('clip_export'), true)

  const project = {
    id: 'proj-openreel-schema',
    timeline: {
      duration: 15,
      tracks: [
        {
          id: 'trk-v1',
          clips: [{ id: 'c-vid', mediaId: 'm1', startTime: 2.0, duration: 3.0 }],
        },
      ],
      subtitles: [
        { id: 'sub-1', text: 'Headline line', startTime: 9.0, endTime: 11.5 },
      ],
    },
    textClips: [{ id: 'txt-1', trackId: 'trk-t', startTime: 0.5, duration: 2.0, text: 'Title' }],
    shapeClips: [{ id: 'shp-1', trackId: 'trk-g', startTime: 6.0, duration: 2.0, metadata: { graphicInstanceId: 'gfx-a' } }],
    svgClips: [{ id: 'svg-1', trackId: 'trk-g', startTime: 6.2, duration: 1.5, metadata: { graphicInstanceId: 'gfx-a' } }],
    stickerClips: [{ id: 'stk-1', trackId: 'trk-g', startTime: 12.0, duration: 1.2 }],
    graphicInstances: [{ id: 'gfx-a', trackId: 'trk-g', startTime: 6.0, duration: 2.0 }],
  }

  const editOverlays = extractPresenceFromCommand({
    projectId: 'proj-openreel-schema',
    operation: 'clip_edit',
    args: {
      operations: [
        { type: 'set_text', clipId: 'txt-1', content: 'Updated' },
        { type: 'set_transform', clipId: 'stk-1', scale: 1.2 },
        { type: 'set_caption_style', clipId: 'sub-1', color: '#fff' },
        { type: 'update_graphic_params', instanceId: 'gfx-a', params: [] },
      ],
    },
  }, project)
  assert.deepEqual(editOverlays.clipIds, ['txt-1', 'stk-1', 'sub-1', 'gfx-a', 'shp-1', 'svg-1'])
  assert.deepEqual(editOverlays.range, { startSec: 0.5, endSec: 13.2 })
  assert.equal(editOverlays.playheadSec, 0.5)

  const subView = extractPresenceFromCommand({
    projectId: 'proj-openreel-schema',
    operation: 'clip_view',
    args: { action: 'select_clips', clipIds: ['sub-1'] },
  }, project)
  assert.deepEqual(subView.range, { startSec: 9.0, endSec: 11.5 })

  const afterSplitAndTemplate = {
    ...project,
    timeline: {
      ...project.timeline,
      tracks: [
        {
          id: 'trk-v1',
          clips: [
            { id: 'c-vid', mediaId: 'm1', startTime: 2.0, duration: 1.5 },
            { id: 'c-right', mediaId: 'm1', startTime: 3.5, duration: 1.5 },
          ],
        },
      ],
    },
    textClips: [
      ...project.textClips,
      { id: 'txt-tmpl', trackId: 'trk-t', startTime: 8.5, duration: 2.0 },
    ],
  }
  const editDone = extractPresenceFromResult(
    { projectId: 'proj-openreel-schema', operation: 'clip_edit', args: {} },
    {
      projectId: 'proj-openreel-schema',
      results: [
        { type: 'split_clip', clipId: 'c-vid', rightClipId: 'c-right' },
        { type: 'apply_editing_template', addedOverlayClipIds: ['txt-tmpl'] },
        { type: 'add_graphic_instance', instanceId: 'gfx-a', memberClipIds: ['shp-1', 'svg-1'] },
        { type: 'set_caption_style', updatedClipIds: ['sub-1'] },
      ],
    },
    afterSplitAndTemplate,
  )
  assert.deepEqual(editDone.clipIds, ['c-vid', 'c-right', 'txt-tmpl', 'gfx-a', 'shp-1', 'svg-1', 'sub-1'])
  assert.deepEqual(editDone.range, { startSec: 2.0, endSec: 11.5 })

  const analyzeCmd = extractPresenceFromCommand({
    projectId: 'proj-openreel-schema',
    operation: 'clip_analyze',
    args: { mode: 'beats', mediaId: 'm1' },
  }, project)
  assert.deepEqual(analyzeCmd.clipIds, ['c-vid'])
  assert.deepEqual(analyzeCmd.range, { startSec: 2, endSec: 5 })
})

test('createLiveChannel wires presence lifecycle across command, validateOnly, clip_get, disconnect, error, release, and dispose', async () => {
  const timers = createFakeClockTimers()
  const presence = createAgentPresenceStore({
    lingerMs: 1800,
    now: () => 2000,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })
  const listeners = new Map()
  const receiptWaiters = new Map()
  const waitForReceipt = (reqId) => new Promise((resolve) => receiptWaiters.set(reqId, resolve))
  const owner = {
    token: { signal: new AbortController().signal },
    site: { mode: 'standalone', tabInstanceId: 'tab-1', sessionId: 'sess-1', entry: { id: 'ed-1', isEditorMounted: () => true } },
    lease: { leaseId: 'lease-1', windowId: 'win-1', expiresAt: Date.now() + 60_000 },
    record: {
      revision: 1,
      project: {
        id: 'proj-live',
        timeline: { duration: 10, tracks: [{ id: 't1', clips: [{ id: 'clip-1', startTime: 1, duration: 4 }] }] },
      },
    },
  }
  const hubEvents = {
    getWindowId: () => 'win-1',
    subscribe(eventName, fn) {
      listeners.set(eventName, fn)
      return () => listeners.delete(eventName)
    },
    async pushViewport() { return true },
    async windowFetch(path, init) {
      const jsonResponse = (payload) => new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
      if (path.endsWith('/live/claim')) {
        const body = JSON.parse(init.body)
        return jsonResponse(nextCommandPayload.get(body.requestId))
      }
      if (path.endsWith('/live/renew') || path.endsWith('/live/lease')) {
        return jsonResponse({ leaseId: 'lease-1', expiresAt: Date.now() + 60_000 })
      }
      if (path.endsWith('/live/receipt')) {
        const body = JSON.parse(init.body)
        queueMicrotask(() => receiptWaiters.get(body.requestId)?.())
      }
      return jsonResponse({ ok: true, status: 'succeeded' })
    },
  }
  const nextCommandPayload = new Map()
  const clearedProjects = []
  let executeBehavior = async () => ({ revision: 2, undoStep: true, results: [{ type: 'set_speed', clipId: 'clip-1' }] })
  const win = {
    document: { visibilityState: 'visible' },
    __omnimuxHubEvents: hubEvents,
    __omnimuxWorkbench: { getCurrentSessionId: () => 'sess-1' },
    setInterval() { return 1 },
    clearInterval() {},
  }
  const channel = createLiveChannel({
    session: {
      getOwner: () => owner,
      owns: (candidate) => candidate === owner,
      reconcile() {},
      capture() {},
      async save() { return { revision: 2, persisted: true, synchronized: true } },
    },
    storage: {
      writerId: 'writer-1',
      async readReceipt() { return null },
      async saveReceipt() {},
      async markReceiptDelivered() {},
      async recoverReceipts() { return [] },
    },
    native: {
      isEditorReady: () => true,
      projection: (revision) => ({ projectId: 'proj-live', revision }),
      subscribeContext: () => () => {},
      clearShadowDrafts: (projectId) => { clearedProjects.push(projectId ?? '*') },
    },
    execute: (cmd, ctx) => executeBehavior(cmd, ctx),
    window: win,
    presence,
  })

  await channel.renew()
  const onCommand = listeners.get('omnimux:clip:command')
  const onDisconnect = listeners.get('omnimux:disconnected')
  assert.equal(typeof onCommand, 'function')
  assert.equal(typeof onDisconnect, 'function')

  const makeCmd = (requestId, operation, args) => ({
    command: {
      protocolVersion: 1,
      requestId,
      operation,
      projectId: 'proj-live',
      mode: 'standalone',
      tabInstanceId: 'tab-1',
      editorInstanceId: 'ed-1',
      receiptToken: 'tok-1',
      baseRevision: 1,
      revisionEpoch: 0,
      deadlineAt: Date.now() + 30_000,
      args,
    },
  })

  // 1) clip_get stays idle
  nextCommandPayload.set('cmd-get-1', makeCmd('cmd-get-1', 'clip_get', { view: 'summary' }))
  let done = waitForReceipt('cmd-get-1')
  onCommand({ payload: { requestId: 'cmd-get-1' } })
  await done
  assert.equal(presence.getState().phase, 'idle')

  // 2) validateOnly dry-run clip_edit stays idle
  nextCommandPayload.set('cmd-dry-1', makeCmd('cmd-dry-1', 'clip_edit', {
    validateOnly: true,
    operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 2 }],
  }))
  done = waitForReceipt('cmd-dry-1')
  onCommand({ payload: { requestId: 'cmd-dry-1' } })
  await done
  assert.equal(presence.getState().phase, 'idle')

  // 3) real clip_edit sets working during execute then lingering after, cleared on omnimux:disconnected
  let phaseDuringExecute
  executeBehavior = async () => {
    phaseDuringExecute = presence.getState().phase
    return { revision: 2, undoStep: true, results: [{ type: 'set_speed', clipId: 'clip-1' }] }
  }
  nextCommandPayload.set('cmd-edit-1', makeCmd('cmd-edit-1', 'clip_edit', {
    operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 2 }],
  }))
  done = waitForReceipt('cmd-edit-1')
  onCommand({ payload: { requestId: 'cmd-edit-1' } })
  await done
  assert.equal(phaseDuringExecute, 'working')
  assert.equal(presence.getState().phase, 'lingering')
  assert.equal(timers.pending.size, 1)

  onDisconnect()
  assert.equal(presence.getState().phase, 'idle')
  assert.equal(timers.pending.size, 0)

  // Re-register viewport & lease after reconnect, then verify execute failure clears immediately
  owner.lease = { leaseId: 'lease-1', windowId: 'win-1', expiresAt: Date.now() + 60_000 }
  await channel.renew()
  executeBehavior = async () => { throw new Error('boom') }
  nextCommandPayload.set('cmd-err-1', makeCmd('cmd-err-1', 'clip_edit', {
    operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 2 }],
  }))
  done = waitForReceipt('cmd-err-1')
  onCommand({ payload: { requestId: 'cmd-err-1' } })
  await done
  assert.equal(presence.getState().phase, 'idle')
  assert.equal(timers.pending.size, 0)

  // 5) shadow draft stage/inspect/discard stay idle; committed_noop clears working indicator without lingering
  executeBehavior = async () => ({ revision: 1, undoStep: false, persisted: false, results: [{ type: 'set_speed', clipId: 'clip-1' }] })
  nextCommandPayload.set('cmd-stage-1', makeCmd('cmd-stage-1', 'clip_edit', {
    draft: { action: 'stage' },
    operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 1.5 }],
  }))
  done = waitForReceipt('cmd-stage-1')
  onCommand({ payload: { requestId: 'cmd-stage-1' } })
  await done
  assert.equal(presence.getState().phase, 'idle')

  executeBehavior = async () => ({ revision: 1, undoStep: false, persisted: false, compactedNoop: true, results: [] })
  nextCommandPayload.set('cmd-commit-noop', makeCmd('cmd-commit-noop', 'clip_edit', {
    draft: { action: 'commit', draftId: 'draft_1' },
  }))
  done = waitForReceipt('cmd-commit-noop')
  onCommand({ payload: { requestId: 'cmd-commit-noop' } })
  await done
  assert.equal(presence.getState().phase, 'idle')
  assert.equal(timers.pending.size, 0)

  // 6) release & dispose clear active lingering and purge live shadow drafts
  executeBehavior = async () => ({ revision: 2, undoStep: true, results: [{ type: 'set_speed', clipId: 'clip-1' }] })
  nextCommandPayload.set('cmd-edit-2', makeCmd('cmd-edit-2', 'clip_edit', {
    operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 1.5 }],
  }))
  done = waitForReceipt('cmd-edit-2')
  onCommand({ payload: { requestId: 'cmd-edit-2' } })
  await done
  assert.equal(presence.getState().phase, 'lingering')
  await channel.release(owner)
  assert.equal(presence.getState().phase, 'idle')
  assert.ok(clearedProjects.includes('proj-live'))

  owner.lease = { leaseId: 'lease-1', windowId: 'win-1', expiresAt: Date.now() + 60_000 }
  nextCommandPayload.set('cmd-edit-3', makeCmd('cmd-edit-3', 'clip_edit', {
    operations: [{ type: 'set_speed', clipId: 'clip-1', speed: 1.25 }],
  }))
  done = waitForReceipt('cmd-edit-3')
  onCommand({ payload: { requestId: 'cmd-edit-3' } })
  await done
  assert.equal(presence.getState().phase, 'lingering')
  channel.dispose()
  assert.equal(presence.getState().phase, 'idle')
  assert.equal(timers.pending.size, 0)
  assert.equal(clearedProjects.at(-1), '*')
})
