import test from 'node:test'
import assert from 'node:assert/strict'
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

test('presence extraction covers clip_edit/view/analyze/export, expands newly created clips, and excludes clip_get', () => {
  assert.equal(PRESENCE_OPERATIONS.has('clip_get'), false)
  assert.equal(PRESENCE_OPERATIONS.has('clip_edit'), true)
  assert.equal(PRESENCE_OPERATIONS.has('clip_view'), true)
  assert.equal(PRESENCE_OPERATIONS.has('clip_analyze'), true)
  assert.equal(PRESENCE_OPERATIONS.has('clip_export'), true)

  const project = {
    id: 'proj-pres',
    timeline: {
      duration: 12,
      tracks: [
        {
          id: 't1',
          clips: [
            { id: 'c1', mediaId: 'm1', startTime: 2.0, duration: 3.0 },
            { id: 'member-1', graphicInstanceId: 'gfx-a', startTime: 6.0, duration: 2.0 },
          ],
        },
      ],
      graphicInstances: [{ id: 'gfx-a', startTime: 6.0, duration: 2.0 }],
    },
  }

  const editStart = extractPresenceFromCommand({
    projectId: 'proj-pres',
    operation: 'clip_edit',
    args: {
      operations: [
        { type: 'set_transform', clipId: 'c1', scale: 1.2 },
        { type: 'update_graphic_params', instanceId: 'gfx-a', params: [] },
      ],
    },
  }, project)
  assert.deepEqual(editStart.clipIds, ['c1', 'gfx-a', 'member-1'])
  assert.deepEqual(editStart.range, { startSec: 2, endSec: 8 })
  assert.equal(editStart.playheadSec, 2)

  const afterImport = {
    ...project,
    timeline: {
      ...project.timeline,
      tracks: [
        {
          id: 't1',
          clips: [
            ...project.timeline.tracks.at(0).clips,
            { id: 'c-created', mediaId: 'm2', startTime: 8.5, duration: 2.5 },
          ],
        },
      ],
    },
  }
  const editDone = extractPresenceFromResult(
    { projectId: 'proj-pres', operation: 'clip_edit', args: {} },
    { projectId: 'proj-pres', results: [{ type: 'import_media', clipId: 'c-created' }] },
    afterImport,
  )
  assert.deepEqual(editDone.clipIds, ['c-created'])
  assert.deepEqual(editDone.range, { startSec: 8.5, endSec: 11 })
  assert.equal(editDone.playheadSec, 8.5)

  const analyzeCmd = extractPresenceFromCommand({
    projectId: 'proj-pres',
    operation: 'clip_analyze',
    args: { mode: 'beats', mediaId: 'm1' },
  }, project)
  assert.deepEqual(analyzeCmd.clipIds, ['c1'])
  assert.deepEqual(analyzeCmd.range, { startSec: 2, endSec: 5 })
})
