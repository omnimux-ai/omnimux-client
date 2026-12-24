import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { registerBotRoutes } from '../../../omnimux/src/host/bot-http.js'
import { queryDeliveryStatus } from '../host/delivery.js'
import { createPartsSwitch } from '../host/parts-switch.js'
import { en, zh } from './locales.js'
import {
  activeSpeakersForRoom,
  approvalsForChat,
  approvalsForRoom,
  attentionItems,
  createBotClient,
  dedupWorksForTasks,
  formatDefaultPermissionLabel,
  formatWaitingDuration,
  isActiveTask,
  isMainBot,
  isNeverPermissionPreset,
  partitionSidebarTasks,
  pausedWorksForBot,
  pausedWorksForRoom,
  resolveApprovalReason,
  stoppedWorksForBot,
  tasksForChat,
  worksForBot,
} from './store.js'
import { BOTS_MEMORY_CHANGED, BOTS_ROOM_EVENT } from '../protocol.js'

const events = { subscribe: () => () => {} }
const snapshot = {
  bots: [{ id: 'bot-parent', name: 'Chief', sessionId: 'session-chief', segments: [], tasks: [] }],
  mainBotIds: ['bot-parent'],
  sections: [{ id: 'sec-1', name: 'Editorial', order: 0 }],
  rooms: [],
  privateArchives: [],
  prefs: { notifyMode: 'all' },
  ownedSessionIds: ['session-chief'],
  blockedSessionIds: [],
}

test('a recreated tab client retries unconfirmed task creation with the original request ID', async t => {
  const saved = new Map()
  const storage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => { saved.set(key, value) },
    removeItem: key => { saved.delete(key) },
  }
  const input = { action: 'createTask', botId: 'bot-parent', title: 'Opening scene', brief: 'Review the draft' }
  const received = []
  const result = { botId: 'bot-parent', taskId: 'task-review', sessionId: 'session-review' }
  function mount() {
    const client = createBotClient({ events, readStorage: () => storage, async fetcher(_path, options) {
      if (!options.body) return Response.json({ ok: true, snapshot })
      received.push(JSON.parse(options.body))
      if (received.length === 1) throw new Error('Response lost after acceptance')
      return Response.json({ ok: true, result })
    } })
    t.after(() => client.dispose())
    return client
  }
  const original = mount()
  await assert.rejects(original.run(input), { code: 'network' })
  original.dispose()
  assert.equal(saved.size, 1)
  const [[key, id]] = saved
  assert.match(key, /^omnimux:bots:pending:[a-f0-9]{64}$/u)
  assert.match(id, /^[0-9a-f-]{36}$/u)
  const reloaded = mount()
  assert.deepEqual(await reloaded.run(input), result)
  assert.deepEqual(received[1], received[0])
  assert.equal(saved.size, 0)
  await reloaded.run(input)
  assert.notEqual(received[2].requestId, id)
})

test('a recreated tab client retries a failed task follow-up with the same identity and retires it on success', async t => {
  const saved = new Map()
  const storage = {
    getItem: key => saved.get(key),
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  }
  const received = []
  function mount() {
    const client = createBotClient({ events, readStorage: () => storage, async fetcher(path, options) {
      if (!options.body) return Response.json({ ok: true, snapshot })
      assert.equal(path, '/omnimux/bots/tasks/task-1/send')
      received.push(JSON.parse(options.body))
      if (received.length === 1) return Response.json({ ok: false, code: 'unknown-delivery' }, { status: 503 })
      return Response.json({ ok: true, result: { sessionId: 'session-review' } })
    } })
    t.after(() => client.dispose())
    return client
  }
  const input = { text: 'Review the draft', steer: false }
  const original = mount()
  await assert.rejects(original.sendTask('task-1', input), { code: 'unknown-delivery' })
  original.dispose()
  const [[key, requestId]] = saved
  assert.match(key, /^omnimux:bots:pending:[a-f0-9]{64}$/u)
  assert.match(requestId, /^[a-f0-9-]{36}$/u)
  const reloaded = mount()
  await reloaded.sendTask('task-1', input)
  assert.deepEqual(received, [{ ...input, requestId }, { ...input, requestId }])
  assert.equal(saved.size, 0)
  await reloaded.sendTask('task-1', input)
  assert.notEqual(received[2].requestId, requestId)
})

test('store retains v2 snapshot fields and provides isMainBot helper', async t => {
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher() {
      return Response.json({ ok: true, snapshot })
    },
  })
  t.after(() => client.dispose())
  await client.refresh()
  const state = client.getSnapshot()
  assert.equal(state.phase, 'ready')
  assert.deepEqual(state.mainBotIds, ['bot-parent'])
  assert.deepEqual(state.sections, [{ id: 'sec-1', name: 'Editorial', order: 0 }])
  assert.deepEqual(state.prefs, { notifyMode: 'all' })
  assert.equal(isMainBot(state, 'bot-parent'), true)
  assert.equal(isMainBot(state, 'bot-other'), false)
})

test('run routes payloads larger than 24 KB to /omnimux/bots/actions while keeping idempotency', async t => {
  const calls = []
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher(path, options) {
      calls.push({ path, method: options?.method ?? 'GET' })
      if (!options?.body) return Response.json({ ok: true, snapshot })
      return Response.json({ ok: true, result: { bot: { id: 'b-big' } } })
    },
  })
  t.after(() => client.dispose())

  await client.run({ action: 'createBot', name: 'Small', workspaceId: 'ws-1' })
  const largeInstructions = 'x'.repeat(26 * 1024)
  await client.run({ action: 'createBot', name: 'Large', workspaceId: 'ws-1', instructions: largeInstructions })

  const postCalls = calls.filter(c => c.method === 'POST')
  assert.deepEqual(postCalls.map(c => c.path), ['/omnimux/bots', '/omnimux/bots/actions'])
})

test('readCatalogs fetches /omnimux/bots/catalogs with query params, deduplicates in-flight calls, and surfaces errors', async t => {
  const urls = []
  let releaseFirst
  let failNext = false
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher(path, options) {
      if (path === '/omnimux/bots' && !options?.body) return Response.json({ ok: true, snapshot })
      urls.push(path)
      if (failNext) {
        return Response.json({ ok: false, code: 'forbidden' }, { status: 403 })
      }
      if (urls.length === 1) {
        await new Promise(resolve => { releaseFirst = resolve })
      }
      return Response.json({
        ok: true,
        result: {
          models: [{ ref: 'deepseek/deepseek-chat', label: 'DeepSeek Chat', selectable: true }],
          agentPresets: [{ id: 'writer', name: 'Writer' }],
          permissions: { options: [{ value: 'ask', name: 'Ask' }], defaultPreset: 'ask' },
        },
      })
    },
  })
  t.after(() => client.dispose())

  const p1 = client.readCatalogs({ fresh: true, fit: true })
  const p2 = client.readCatalogs({ fresh: true, fit: true })
  assert.equal(p1, p2)
  assert.equal(urls.length, 1)
  assert.equal(urls[0], '/omnimux/bots/catalogs?fresh=1&fit=1')
  releaseFirst()
  const catalog = await p1
  assert.equal(catalog.models.length, 1)
  assert.equal(catalog.agentPresets[0].id, 'writer')
  assert.equal(catalog.permissions.defaultPreset, 'ask')

  failNext = true
  await assert.rejects(() => client.readCatalogs({ fresh: false, fit: false }), { code: 'forbidden' })
})

test('store normalizes M2 fields, subscribes to BOTS_APPROVAL, and calls all 7 M2 subroutes with JSON headers', async t => {
  const listeners = new Map()
  const mockEvents = {
    subscribe(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set())
      listeners.get(ev).add(fn)
      return () => listeners.get(ev).delete(fn)
    },
    emit(ev) {
      for (const fn of listeners.get(ev) ?? []) fn()
    },
  }
  const calls = []
  let readCount = 0
  const m2Snapshot = {
    ...snapshot,
    readOnly: true,
    tasks: [{ id: 'task-1', botId: 'bot-parent', sessionId: 's-task-1', title: 'Draft', status: 'running', origin: 'bot-handoff', startedAt: 100 }],
    works: [{ workId: 'w-1', ref: 'W1', kind: 'delegate', fromBotId: 'bot-parent', toBotId: 'bot-worker', status: 'waiting', rootWorkId: 'w-1', updatedAt: 100 }],
    pausedWorks: [{ id: 'w-2', ref: 'W2', from: 'bot-parent', fromName: 'Chief', to: 'bot-worker', toName: 'Writer', reason: 'idle_loop', kind: 'no_progress', goal: 'Write copy', at: 101 }],
    waiting: { 'bot-parent': { bots: ['bot-worker'], rooms: [], for: [], waits: [{ id: 'w-1', to: 'bot-worker', name: 'Writer' }] } },
    approvals: [{ id: 'app-1', sessionId: 's-task-1', botId: 'bot-parent', taskId: 'task-1', toolName: 'write', reason: 'Write file', displayReason: { zh: '写入文件', en: 'Write file' }, answerable: true }],
  }

  const client = createBotClient({
    events: mockEvents,
    readStorage: () => undefined,
    async fetcher(path, options = {}) {
      const method = options.method ?? 'GET'
      const headers = Object.fromEntries(new Headers(options.headers).entries())
      calls.push({ path, method, headers, body: options.body })
      if (path === '/omnimux/bots' && method === 'GET') {
        readCount += 1
        return Response.json({ ok: true, snapshot: m2Snapshot })
      }
      if (path.includes('/report')) {
        return Response.json({ ok: true, result: { taskId: 'task-1', totalLength: 10, offset: 0, limit: 8000, hasMore: false, content: 'Report text' } })
      }
      return Response.json({ ok: true, result: { ok: true, sessionId: 's-fg-bg' } })
    },
  })
  t.after(() => client.dispose())

  await client.refresh()
  const state = client.getSnapshot()
  assert.equal(state.readOnly, true)
  assert.equal(state.tasks.length, 1)
  assert.equal(state.works.length, 1)
  assert.equal(state.pausedWorks.length, 1)
  assert.equal(state.approvals.length, 1)

  const beforeApprovalRead = readCount
  mockEvents.emit('omnimux:bots-approval')
  await new Promise(r => setTimeout(r, 10))
  assert.ok(readCount > beforeApprovalRead)

  await client.sendTask('task-1', { text: 'Check tone', steer: false })
  await client.stopTask('task-1')
  const report = await client.readTaskReport('task-1', { botId: 'bot-parent', offset: 10, limit: 200 })
  assert.equal(report.content, 'Report text')
  const handoff = await client.fgHandoff({ botId: 'bot-parent', expectedSessionId: 'session-chief', operationId: 'op-1' })
  assert.equal(handoff.sessionId, 's-fg-bg')
  await client.resumeWork('w-2')
  await client.cancelWork('w-2')
  await client.resolveApproval('app-1', 'allowed-once')

  const postCalls = calls.filter(c => c.method === 'POST')
  assert.equal(postCalls.length, 6)
  for (const call of postCalls) {
    assert.equal(call.headers['content-type'], 'application/json')
    assert.ok(typeof call.body === 'string' && call.body.length >= 2)
  }
  assert.deepEqual(
    postCalls.map(c => c.path),
    [
      '/omnimux/bots/tasks/task-1/send',
      '/omnimux/bots/tasks/task-1/stop',
      '/omnimux/bots/fg-handoff',
      '/omnimux/bots/works/w-2/resume',
      '/omnimux/bots/works/w-2/cancel',
      '/omnimux/bots/approvals/app-1/resolve',
    ],
  )
  const getReport = calls.find(c => c.method === 'GET' && c.path.includes('/report'))
  assert.equal(getReport.path, '/omnimux/bots/tasks/task-1/report?botId=bot-parent&offset=10&limit=200')

  client.dispose()
  const afterDisposeCount = readCount
  mockEvents.emit('omnimux:bots-approval')
  await new Promise(r => setTimeout(r, 10))
  assert.equal(readCount, afterDisposeCount)
})

test('M2 selectors filter tasks, works, pausedWorks, approvals, and resolveApprovalReason cleanly', () => {
  const snap = {
    bots: [
      {
        id: 'b1',
        name: 'Lead',
        sessionId: 's-b1',
        segments: [],
        tasks: [
          { id: 't1', sessionId: 's-t1', title: 'T1', status: 'running', workId: 'w1', startedAt: 200 },
          { id: 't2', sessionId: 's-t2', title: 'T2', status: 'done', startedAt: 300 },
        ],
      },
      { id: 'b2', name: 'Writer', sessionId: 's-b2', segments: [], tasks: [] },
    ],
    tasks: [
      { id: 't1', botId: 'b1', sessionId: 's-t1', title: 'T1', status: 'running', workId: 'w1', startedAt: 200 },
      { id: 't2', botId: 'b1', sessionId: 's-t2', title: 'T2', status: 'done', startedAt: 300 },
      { id: 't-room', botId: 'b1', sessionId: 's-room-t', title: 'RoomT', status: 'running', roomId: 'r1', startedAt: 400 },
    ],
    works: [
      { workId: 'w1', fromBotId: 'b1', toBotId: 'b2', sessionId: 's-w1', status: 'running', rootWorkId: 'w1' },
      { workId: 'w-other', fromBotId: 'b3', toBotId: 'b4', status: 'running', rootWorkId: 'w-other' },
    ],
    pausedWorks: [
      { id: 'w1', from: 'b1', to: 'b2', reason: 'idle_loop' },
      { id: 'w-other', from: 'b3', to: 'b4', reason: 'paused' },
    ],
    approvals: [
      { id: 'a1', sessionId: 's-t1', botId: 'b1', taskId: 't1', reason: 'Fallback', displayReason: { zh: '写文件确认', en: 'Confirm write' } },
      { id: 'a2', sessionId: 's-b2', botId: 'b2', reason: 'Other' },
    ],
  }

  assert.equal(isActiveTask({ status: 'running' }), true)
  assert.equal(isActiveTask({ status: 'waiting_approval' }), true)
  assert.equal(isActiveTask({ status: 'done' }), false)
  assert.equal(isActiveTask({ status: 'stopped' }), false)

  assert.deepEqual(tasksForChat(snap, 'project-1'), [])
  assert.deepEqual(tasksForChat(snap, 's-b1').map(t => t.id), ['t1', 't2'])
  assert.deepEqual(tasksForChat(snap, 's-t1').map(t => t.id), ['t1'])

  assert.deepEqual(worksForBot(snap, 'b1').map(w => w.workId), ['w1'])
  assert.deepEqual(pausedWorksForBot(snap, 'b1').map(p => p.id), ['w1'])
  assert.deepEqual(approvalsForChat(snap, 's-b1', 'b1').map(a => a.id), ['a1'])
  assert.deepEqual(approvalsForChat(snap, 's-t1', 'b1', { id: 't1' }).map(a => a.id), ['a1'])

  assert.equal(resolveApprovalReason(snap.approvals[0], 'zh-CN'), '写文件确认')
  assert.equal(resolveApprovalReason(snap.approvals[0], 'en'), 'Confirm write')
  assert.equal(resolveApprovalReason(snap.approvals[1], 'zh'), 'Other')
})

test('M3 store handles BOTS_ROOM_EVENT streaming, activeSpeakers updates, and activeRoomId persistence', async t => {
  const listeners = new Map()
  const mockEvents = {
    subscribe(topic, fn) {
      if (!listeners.has(topic)) listeners.set(topic, new Set())
      listeners.get(topic).add(fn)
      return () => listeners.get(topic)?.delete(fn)
    },
    emit(topic, payload) {
      for (const fn of listeners.get(topic) ?? []) fn(payload)
    },
  }
  const saved = new Map([['omnimux:bots:activeRoomId', 'room-1']])
  const storage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => { saved.set(key, value) },
    removeItem: key => { saved.delete(key) },
  }
  const m3Snapshot = {
    ...snapshot,
    bots: [
      { id: 'b1', name: 'Writer', sessionId: 's1', segments: [], tasks: [] },
      { id: 'b2', name: 'Visual', sessionId: 's2', segments: [], tasks: [] },
    ],
    rooms: [{ id: 'room-1', name: 'Team Room', members: ['b1', 'b2'], seq: 1, tasks: {}, todos: [] }],
    roomRows: [{ id: 'room-1', name: 'Team Room', memberCount: 2, members: ['b1', 'b2'], seq: 1, activeSpeakers: [] }],
  }
  let todoDone = false
  const client = createBotClient({
    events: mockEvents,
    readStorage: () => storage,
    async fetcher() {
      const snap = structuredClone(m3Snapshot)
      if (todoDone) snap.rooms[0].todos = [{ id: 'td-1', text: 'Verify cover', done: false }]
      return Response.json({ ok: true, snapshot: snap })
    },
  })
  t.after(() => client.dispose())

  await client.refresh()
  assert.equal(client.getActiveRoomId(), 'room-1')
  assert.equal(client.getSnapshot().activeRoomId, 'room-1')

  const received = []
  const unsub = client.subscribeRoomEvents(ev => received.push(ev))

  mockEvents.emit(BOTS_ROOM_EVENT, {
    payload: { type: 'room-speaker', roomId: 'room-1', botId: 'b1', status: 'working', workId: 'w-1', startedAt: 1000 },
  })
  assert.deepEqual(
    activeSpeakersForRoom(client.getSnapshot(), 'room-1'),
    [{ botId: 'b1', workId: 'w-1', callId: undefined, elapsedMs: undefined, startedAt: 1000 }],
  )

  mockEvents.emit(BOTS_ROOM_EVENT, {
    payload: { type: 'room-row', roomId: 'room-1', row: { seq: 2, from: 'b1', text: 'Hello room' } },
  })
  assert.equal(client.getSnapshot().roomRows[0].seq, 2)

  mockEvents.emit(BOTS_ROOM_EVENT, {
    payload: { type: 'room-stopped', roomId: 'room-1', all: true },
  })
  assert.deepEqual(activeSpeakersForRoom(client.getSnapshot(), 'room-1'), [])

  todoDone = true
  mockEvents.emit(BOTS_ROOM_EVENT, {
    payload: { kind: 'todos', roomId: 'room-1' },
  })
  await new Promise(r => setTimeout(r, 15))
  assert.equal(client.getSnapshot().rooms[0].todos.length, 1)

  mockEvents.emit(BOTS_ROOM_EVENT, {
    payload: { type: 'room-deleted', roomId: 'room-1' },
  })
  assert.equal(client.getActiveRoomId(), undefined)
  assert.equal(saved.has('omnimux:bots:activeRoomId'), false)
  assert.equal(received.length, 5)
  unsub()
})

test('M3 group HTTP helpers hit expected methods, paths, and include botId on task updates', async t => {
  const calls = []
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher(path, options) {
      calls.push({
        path,
        method: options?.method ?? 'GET',
        body: options?.body ? JSON.parse(options.body) : undefined,
      })
      if (path === '/omnimux/bots' && (options?.method ?? 'GET') === 'GET') {
        return Response.json({ ok: true, snapshot })
      }
      if (path.includes('/rows')) {
        return Response.json({ ok: true, result: { roomId: 'r1', rows: [{ seq: 2, text: 'hi' }], hasMore: false } })
      }
      return Response.json({ ok: true, result: { room: { id: 'r1', name: 'Launch' } } })
    },
  })
  t.after(() => client.dispose())

  await client.readRoomRows('r1', { limit: 40, beforeSeq: 12 })
  await client.createGroup({ name: 'Launch', members: ['b1', 'b2'], mode: 'admin', admin: 'b1' })
  await client.updateGroup('r1', { name: 'Launch v2' })
  await client.postGroupMessage('r1', { text: '@b1 hello' })
  await client.stopGroup('r1', { botId: 'b1' })
  await client.applyGroupTask('r1', { action: 'note', taskId: 'gt-1', text: 'check light' })
  await client.updateGroupTask('r1', 'gt-1', { action: 'complete', botId: 'b1', summary: 'done' })
  await client.applyGroupTodo('r1', { action: 'add', text: 'Export banner' })
  await client.applyGroupGoal('r1', { action: 'start', title: 'Ship', prompt: 'Finish launch' })
  await client.deleteGroup('r1')

  const apiCalls = calls.filter(c => c.path !== '/omnimux/bots')
  assert.deepEqual(
    apiCalls.map(c => `${c.method} ${c.path}`),
    [
      'GET /omnimux/bots/groups/r1/rows?beforeSeq=12&limit=40',
      'POST /omnimux/bots/groups',
      'PATCH /omnimux/bots/groups/r1',
      'POST /omnimux/bots/groups/r1/post',
      'POST /omnimux/bots/groups/r1/stop',
      'POST /omnimux/bots/groups/r1/tasks',
      'PATCH /omnimux/bots/groups/r1/tasks/gt-1',
      'POST /omnimux/bots/groups/r1/todos',
      'POST /omnimux/bots/groups/r1/goal',
      'DELETE /omnimux/bots/groups/r1',
    ],
  )
  const taskPatch = apiCalls.find(c => c.method === 'PATCH' && c.path.includes('/tasks/'))
  assert.equal(taskPatch.body.botId, 'b1')
  assert.equal(taskPatch.body.action, 'complete')
})

test('group posts carry explicit request IDs and identical direct sends get their own IDs', async t => {
  const posted = []
  const storage = new Map()
  const client = createBotClient({
    events,
    readStorage: () => ({ getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) }),
    async fetcher(path, options) {
      if (path === '/omnimux/bots/groups/r1/post') {
        posted.push(JSON.parse(options.body))
        return Response.json({ ok: true, result: { seq: posted.length } })
      }
      return Response.json({ ok: true, snapshot })
    },
  })
  t.after(() => client.dispose())

  const text = '同一条样本文字'
  await client.postGroupMessage('r1', { text, requestId: 'explicit-send-id' })
  await client.postGroupMessage('r1', { text, requestId: 'explicit-send-id' })
  await client.postGroupMessage('r1', { text })
  await client.postGroupMessage('r1', { text })
  const ids = posted.map(post => post.requestId)
  assert.deepEqual(ids.slice(0, 2), ['explicit-send-id', 'explicit-send-id'])
  assert.ok(ids.slice(2).every(id => /^[a-f0-9-]{36}$/.test(id)))
  assert.equal(new Set(ids).size, 3)
  assert.ok([...storage.values()].every(value => !String(value).includes(text)))
})

test('M3 selectors filter room approvals, pausedWorks, and activeSpeakers accurately', () => {
  const snap = {
    rooms: [
      { id: 'r1', members: ['b1', 'b2'], activeSpeakers: [{ botId: 'b1', startedAt: 500 }] },
    ],
    roomRows: [
      { id: 'r1', activeSpeakers: [{ botId: 'b2', startedAt: 600 }] },
    ],
    approvals: [
      { id: 'a-room', sessionId: 's-hidden', botId: 'b1', roomId: 'r1', reason: 'Approve write' },
      { id: 'a-other', sessionId: 's-other', botId: 'b3', roomId: 'r2', reason: 'Other' },
    ],
    pausedWorks: [
      { id: 'w-room', from: 'b1', to: 'b2', roomId: 'r1', reason: 'idle_loop' },
      { id: 'w-dm', from: 'b1', to: 'b2', reason: 'paused' },
    ],
  }

  assert.deepEqual(approvalsForRoom(snap, 'r1').map(a => a.id), ['a-room'])
  assert.deepEqual(pausedWorksForRoom(snap, 'r1').map(w => w.id), ['w-room'])
  assert.deepEqual(activeSpeakersForRoom(snap, 'r1'), [{ botId: 'b2', startedAt: 600 }])
  assert.deepEqual(activeSpeakersForRoom(snap, 'missing'), [])
})

test('M4 memory store exposes all 13 memory HTTP methods, refreshes prefs on config, and routes BOTS_MEMORY_CHANGED', async t => {
  const listeners = new Map()
  const mockEvents = {
    subscribe(topic, fn) {
      if (!listeners.has(topic)) listeners.set(topic, new Set())
      listeners.get(topic).add(fn)
      return () => listeners.get(topic)?.delete(fn)
    },
    emit(topic, payload) {
      for (const fn of listeners.get(topic) ?? []) fn(payload)
    },
  }
  const calls = []
  let snapshotReadCount = 0
  let currentPrefs = { memoryAutoRecall: true, memoryLimits: { bot: 8000, group: 12000, team: 4000 } }

  const client = createBotClient({
    events: mockEvents,
    readStorage: () => undefined,
    async fetcher(path, options) {
      const method = options?.method ?? 'GET'
      const body = options?.body ? JSON.parse(options.body) : undefined
      calls.push({ path: String(path), method, body })
      if (String(path) === '/omnimux/bots' && method === 'GET') {
        snapshotReadCount += 1
        return Response.json({ ok: true, snapshot: { ...snapshot, prefs: currentPrefs } })
      }
      if (String(path).startsWith('/omnimux/bots/memory/history')) {
        return Response.json({ ok: true, result: { rows: [{ id: 'row-1', op: 'add', scope: 'own', text: 'Note' }], more: null } })
      }
      if (String(path) === '/omnimux/bots/memory/ask') {
        return Response.json({ ok: true, result: { reply: 'Updated', changes: [], view: { entries: [] } } })
      }
      if (String(path) === '/omnimux/bots/memory/config') {
        currentPrefs = { memoryAutoRecall: false, memoryLimits: { bot: 6000, group: 12000, team: 4000 } }
        return Response.json({ ok: true, result: { ok: true, ...currentPrefs } })
      }
      return Response.json({ ok: true, result: { entries: [], sizes: { own: 0, team: 0 }, limits: { own: 8000, team: 4000 } } })
    },
  })
  t.after(() => client.dispose())

  await client.refresh()
  const receivedEvents = []
  const unsub = client.subscribeMemoryEvents(ev => receivedEvents.push(ev))

  await client.readMemoryView({ botId: 'bot-parent', summarize: true, regenerate: true })
  await client.readMemoryHistory({ roomId: 'room-1', before: 'row-9' })
  await client.askMemory({ botId: 'bot-parent', text: 'What is our palette?' })
  await client.addMemory({ botId: 'bot-parent', scope: 'team', topic: 'style', text: 'Use warm light' })
  await client.editMemory({ botId: 'bot-parent', scope: 'own', text: 'Old', next: 'New' })
  await client.forgetMemory({ botId: 'bot-parent', scope: 'own', text: 'New' })
  await client.pinMemory({ botId: 'bot-parent', scope: 'own', text: 'Keep', pin: true })
  await client.layerMemory({ botId: 'bot-parent', text: 'Core rule', always: true })
  await client.moveMemory({ botId: 'bot-parent', scope: 'own', text: 'Share me', to: 'team' })
  await client.restoreMemory({ roomId: 'room-1', id: 'row-1' })
  await client.undoTidyMemory({ botId: 'bot-parent', scope: 'team', batch: 'b-1' })
  await client.undoTidyMemory({ roomId: 'room-1', batch: 'b-2' })
  await client.tidyMemory({ botId: 'bot-parent', scope: 'own' })

  const beforeConfigReads = snapshotReadCount
  await client.setMemoryConfig({ autoRecall: false, limits: { bot: 6000 } })
  await new Promise(r => setTimeout(r, 15))
  assert.ok(snapshotReadCount > beforeConfigReads)
  assert.equal(client.getSnapshot().prefs.memoryAutoRecall, false)

  const beforeEventReads = snapshotReadCount
  mockEvents.emit(BOTS_MEMORY_CHANGED, { payload: { op: 'config' } })
  await new Promise(r => setTimeout(r, 15))
  assert.ok(snapshotReadCount > beforeEventReads)
  assert.deepEqual(receivedEvents, [{ op: 'config' }])
  unsub()

  const memCalls = calls.filter(c => c.path.startsWith('/omnimux/bots/memory'))
  assert.deepEqual(
    memCalls.map(c => `${c.method} ${c.path}`),
    [
      'GET /omnimux/bots/memory?botId=bot-parent&summarize=1&regenerate=1',
      'GET /omnimux/bots/memory/history?roomId=room-1&before=row-9',
      'POST /omnimux/bots/memory/ask',
      'POST /omnimux/bots/memory/add',
      'POST /omnimux/bots/memory/edit',
      'POST /omnimux/bots/memory/forget',
      'POST /omnimux/bots/memory/pin',
      'POST /omnimux/bots/memory/layer',
      'POST /omnimux/bots/memory/move',
      'POST /omnimux/bots/memory/restore',
      'POST /omnimux/bots/memory/tidy-undo',
      'POST /omnimux/bots/memory/tidy-undo',
      'POST /omnimux/bots/memory/tidy',
      'POST /omnimux/bots/memory/config',
    ],
  )
  const tidyUndoCalls = memCalls.filter(c => c.path === '/omnimux/bots/memory/tidy-undo')
  assert.deepEqual(tidyUndoCalls[0].body, { botId: 'bot-parent', scope: 'team', batch: 'b-1' })
  assert.deepEqual(tidyUndoCalls[1].body, { roomId: 'room-1', scope: 'group', batch: 'b-2' })
})

test('M5 store provides isNeverPermissionPreset, readPrivateArchives, and releasePrivateArchive with confirmed guard', async t => {
  assert.equal(isNeverPermissionPreset('danger-full-access'), true)
  assert.equal(isNeverPermissionPreset('never'), true)
  assert.equal(isNeverPermissionPreset({ value: 'custom', approval: 'never' }), true)
  assert.equal(isNeverPermissionPreset({ value: 'ask', approval: 'ask' }), false)
  assert.equal(isNeverPermissionPreset('read-only'), false)
  assert.equal(isNeverPermissionPreset(''), false)

  const calls = []
  let archives = [
    { id: 'arch-1', name: '法务审校', workDir: '/private/legal', archivedAt: 1700000000000 },
  ]
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher(path, options) {
      const method = options?.method ?? 'GET'
      const body = options?.body ? JSON.parse(options.body) : undefined
      calls.push({ path: String(path), method, body })
      if (String(path) === '/omnimux/bots' && method === 'GET') {
        return Response.json({ ok: true, snapshot: { ...snapshot, privateArchives: structuredClone(archives) } })
      }
      if (String(path) === '/omnimux/bots/private-archives' && method === 'GET') {
        return Response.json({ ok: true, result: { archives: structuredClone(archives) } })
      }
      if (String(path) === '/omnimux/bots/private-archives/arch-1/release' && method === 'POST') {
        if (body?.confirmed !== true) {
          return Response.json({ ok: false, code: 'forbidden' }, { status: 403 })
        }
        const [removed] = archives.splice(0, 1)
        return Response.json({ ok: true, result: { releasedId: 'arch-1', archive: removed } })
      }
      return Response.json({ ok: false, code: 'not-found' }, { status: 404 })
    },
  })
  t.after(() => client.dispose())

  await client.refresh()
  assert.equal(client.getSnapshot().privateArchives.length, 1)

  const list = await client.readPrivateArchives()
  assert.equal(list.length, 1)
  assert.equal(list[0].id, 'arch-1')
  assert.equal(list[0].name, '法务审校')

  await assert.rejects(() => client.releasePrivateArchive('arch-1', { confirmed: false }), { code: 'forbidden' })
  assert.equal(archives.length, 1)

  const released = await client.releasePrivateArchive('arch-1', { confirmed: true })
  assert.equal(released.releasedId, 'arch-1')
  await new Promise(r => setTimeout(r, 15))
  assert.equal(client.getSnapshot().privateArchives.length, 0)

  const archiveCalls = calls.filter(c => c.path.includes('private-archives'))
  assert.deepEqual(
    archiveCalls.map(c => `${c.method} ${c.path}`),
    [
      'GET /omnimux/bots/private-archives',
      'POST /omnimux/bots/private-archives/arch-1/release',
      'POST /omnimux/bots/private-archives/arch-1/release',
    ],
  )
  assert.deepEqual(archiveCalls[1].body, { confirmed: false })
  assert.deepEqual(archiveCalls[2].body, { confirmed: true })
})

test('Wave 2 store preserves error.details, sends optional reject reason, and builds attentionItems / stoppedWorksForBot', async t => {
  const calls = []
  const closeGuardDetails = {
    kind: 'close_guard',
    blocked: true,
    openCalls: [{ callId: 'c1', childWorkId: 'w-child', targetBotId: 'bot-dev', summary: 'Fix tests' }],
    openWaits: [],
    pendingApprovals: [],
    activeChildTasks: [],
  }
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher(path, options) {
      const method = options?.method ?? 'GET'
      const body = options?.body ? JSON.parse(options.body) : undefined
      calls.push({ path: String(path), method, body })
      if (String(path) === '/omnimux/bots' && method === 'GET') {
        return Response.json({
          ok: true,
          snapshot: {
            ...snapshot,
            approvals: [
              { id: 'a2', botId: 'bot-dev', toolName: 'write', reason: 'Second', at: 200 },
              { id: 'a1', botId: 'bot-parent', toolName: 'bash', reason: 'First', at: 100 },
            ],
            pausedWorks: [
              { id: 'w-p1', ref: 'W3', from: 'bot-parent', to: 'bot-dev', sessionId: 's-w3', reason: 'idle_loop', goal: 'Check', at: 150 },
            ],
            recentStoppedWorks: [
              { workId: 'w-s1', fromBotId: 'bot-parent', toBotId: 'bot-dev', status: 'stopped', cancelCause: 'timeout', sessionId: 's-ws1' },
              { workId: 'w-s2', fromBotId: 'bot-other', toBotId: 'bot-other', status: 'stopped', cancelCause: 'user', sessionId: 's-ws2' },
            ],
          },
        })
      }
      if (String(path) === '/omnimux/bots' && method === 'POST') {
        return Response.json({ ok: false, code: 'busy', details: closeGuardDetails }, { status: 409 })
      }
      if (String(path).startsWith('/omnimux/bots/approvals/') && method === 'POST') {
        return Response.json({ ok: true, result: { approvalId: 'a1', outcome: body.decision, reason: body.reason } })
      }
      return Response.json({ ok: false, code: 'not-found' }, { status: 404 })
    },
  })
  t.after(() => client.dispose())

  await client.refresh()

  await assert.rejects(
    () => client.run({ action: 'finishTask', botId: 'bot-parent', taskId: 't1', expectedSessionId: 's1' }),
    err => err?.code === 'busy' && err?.details?.kind === 'close_guard' && err.details.openCalls.length === 1,
  )

  await client.resolveApproval('a1', 'rejected', { reason: '  范围不对  ' })
  await client.resolveApproval('a2', 'rejected')
  const resolveCalls = calls.filter(c => c.path.includes('/approvals/'))
  assert.deepEqual(resolveCalls[0].body, { decision: 'rejected', reason: '范围不对' })
  assert.deepEqual(resolveCalls[1].body, { decision: 'rejected' })

  const items = attentionItems(client.getSnapshot())
  assert.deepEqual(items.map(i => i.key), ['approval:a1', 'approval:a2', 'paused:w-p1'])
  assert.equal(items[2].sessionId, 's-w3')

  const stoppedForParent = stoppedWorksForBot(client.getSnapshot(), 'bot-parent')
  assert.deepEqual(stoppedForParent.map(w => w.workId), ['w-s1'])
})

test('Wave 3 store helpers send mode, format default permission name, fold >3 terminal tasks with keep-alive, and format wait durations', async t => {
  const calls = []
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher(path, options) {
      const method = options?.method ?? 'GET'
      const body = options?.body ? JSON.parse(options.body) : undefined
      calls.push({ path: String(path), method, body })
      if (String(path) === '/omnimux/bots' && method === 'GET') {
        return Response.json({ ok: true, snapshot })
      }
      return Response.json({ ok: true, result: { ok: true } })
    },
  })
  t.after(() => client.dispose())

  await client.sendTask('task-9', { text: 'Interrupt turn', steer: true, mode: 'interrupt' })
  await client.sendTask('task-9', { text: 'Default follow-up', steer: true })
  const sendCalls = calls.filter(c => c.path === '/omnimux/bots/tasks/task-9/send')
  assert.equal(typeof sendCalls[0].body.requestId, 'string')
  assert.equal(typeof sendCalls[1].body.requestId, 'string')
  assert.deepEqual(sendCalls[0].body, { text: 'Interrupt turn', steer: true, mode: 'interrupt', requestId: sendCalls[0].body.requestId })
  assert.deepEqual(sendCalls[1].body, { text: 'Default follow-up', steer: true, requestId: sendCalls[1].body.requestId })

  const mockT = (key, vars = {}) => {
    if (key === 'permissionDefault') return '跟随默认权限'
    if (key === 'permissionDefaultNamed') return `跟随默认权限（${vars.name}）`
    if (key === 'waitingElapsedSec') return `已等待 ${vars.seconds} 秒`
    if (key === 'waitingElapsedMin') return `已等待 ${vars.minutes} 分钟`
    return key
  }

  assert.equal(
    formatDefaultPermissionLabel({ defaultPreset: 'workspace-write', defaultPresetName: '工作区可写', options: [] }, mockT),
    '跟随默认权限（工作区可写）',
  )
  assert.equal(
    formatDefaultPermissionLabel({ defaultPreset: 'read-only', options: [{ value: 'read-only', name: '只读' }] }, mockT),
    '跟随默认权限（只读）',
  )
  assert.equal(formatDefaultPermissionLabel({ defaultPreset: 'default', defaultPresetName: 'default', options: [] }, mockT), '跟随默认权限')
  assert.equal(formatDefaultPermissionLabel({ options: [] }, mockT), '跟随默认权限')

  // B3: dedupWorksForTasks excludes works already represented by active/visible tasks
  const deduped = dedupWorksForTasks(
    [
      { workId: 'task:t-run-1', sessionId: 's-r1', status: 'running' },
      { workId: 'w-handoff-1', sessionId: 's-h1', status: 'running' },
      { workId: 'w-other', sessionId: 's-other', status: 'waiting' },
    ],
    [
      { id: 't-run-1', sessionId: 's-r1', workId: 'task:t-run-1', status: 'running' },
      { id: 't-handoff', sessionId: 's-h1', workId: 'w-handoff-1', status: 'running' },
    ],
  )
  assert.deepEqual(deduped.map(w => w.workId), ['w-other'])

  const tasks = [
    { id: 't-old-1', sessionId: 's-1', status: 'done', updatedAt: 100 },
    { id: 't-old-2', sessionId: 's-2', status: 'failed', updatedAt: 200 },
    { id: 't-old-3', sessionId: 's-3', status: 'stopped', updatedAt: 300 },
    { id: 't-old-4', sessionId: 's-4', status: 'done', updatedAt: 400 },
    { id: 't-old-5', sessionId: 's-5', status: 'done', updatedAt: 500 },
    { id: 't-run-1', sessionId: 's-r1', status: 'running', updatedAt: 600 },
  ]

  // Folded: active + latest 3 terminal descending (5, 4, 3); 2 older hidden
  const collapsed = partitionSidebarTasks(tasks, 's-fg', { limit: 3, expanded: false })
  assert.deepEqual(collapsed.visible.map(item => item.id), ['t-run-1', 't-old-5', 't-old-4', 't-old-3'])
  assert.equal(collapsed.hiddenCount, 2)
  assert.equal(collapsed.totalOlderCount, 2)

  // Selected historical task kept alive while collapsed
  const keptAlive = partitionSidebarTasks(tasks, 's-1', { limit: 3, expanded: false })
  assert.deepEqual(keptAlive.visible.map(item => item.id), ['t-run-1', 't-old-5', 't-old-4', 't-old-3', 't-old-1'])
  assert.equal(keptAlive.hiddenCount, 1)
  assert.equal(keptAlive.totalOlderCount, 2)

  // Expanded shows all while preserving totalOlderCount for collapse toggle
  const expanded = partitionSidebarTasks(tasks, 's-fg', { limit: 3, expanded: true })
  assert.equal(expanded.visible.length, 6)
  assert.equal(expanded.hiddenCount, 0)
  assert.equal(expanded.totalOlderCount, 2)

  const now = 1_700_000_200_000
  assert.equal(formatWaitingDuration(now - 25_000, mockT, now), '已等待 25 秒')
  assert.equal(formatWaitingDuration(now - 185_000, mockT, now), '已等待 3 分钟')
  assert.equal(formatWaitingDuration(undefined, mockT, now), '')
  assert.equal(formatWaitingDuration(0, mockT, now), '')
})

test('createBotClient preserves unavailable and busy error details for observation-aborted and delegated-work-wait', async t => {
  let nextReply = { status: 503, body: { ok: false, code: 'unavailable', details: { reason: 'observation-aborted' } } }
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher(_path, options) {
      if (!options?.body) return Response.json({ ok: true, snapshot })
      return Response.json(nextReply.body, { status: nextReply.status })
    },
  })
  t.after(() => client.dispose())

  await assert.rejects(
    client.run({ action: 'send', botId: 'bot-parent', text: 'ping' }),
    err => err.code === 'unavailable' && err.details?.reason === 'observation-aborted',
  )

  nextReply = { status: 409, body: { ok: false, code: 'busy', details: { reason: 'delegated-work-wait' } } }
  await assert.rejects(
    client.run({ action: 'nextPart', botId: 'bot-parent' }),
    err => err.code === 'busy' && err.details?.reason === 'delegated-work-wait',
  )
})

test('real Host BotError details.reason from delivery.js and parts-switch.js route through registerBotRoutes -> store.js -> errorKey()', async t => {
  const here = dirname(fileURLToPath(import.meta.url))
  const repoRoot = join(here, '../../../..')
  const require = createRequire(import.meta.url)
  const compiled = await esbuild.build({
    absWorkingDir: here,
    stdin: {
      contents: `export { errorKey } from './commands.jsx'`,
      resolveDir: here,
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime', 'dsh-ui-kit', 'dsh-ui-kit/native-file-picker', '@deepseek-ai/dsh-client-ui-primitives'],
    nodePaths: [join(repoRoot, 'node_modules'), join(here, '../../node_modules')],
    logLevel: 'silent',
  })
  const mod = { exports: {} }
  const stubProxy = new Proxy(() => null, { get: (_target, prop) => (prop === '__esModule' ? true : () => null) })
  const localRequire = id => {
    if (
      id === 'react'
      || id === 'react/jsx-runtime'
      || id === 'dsh-ui-kit'
      || id === 'dsh-ui-kit/native-file-picker'
      || id === '@deepseek-ai/dsh-client-ui-primitives'
    ) {
      return stubProxy
    }
    return require(id)
  }
  new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(mod, mod.exports, localRequire)
  const { errorKey } = mod.exports

  const hostCtx = {
    get(name) {
      if (name === 'sessionQuery') {
        return {
          async observeSession() {
            throw Object.assign(new Error('aborted'), { code: 'SESSION_QUERY_ABORTED' })
          },
        }
      }
      return undefined
    },
  }
  const switcher = createPartsSwitch({
    rt: {
      botOf: id => (id === 'bot-parent' ? { id: 'bot-parent', name: 'Chief', sessionId: 'session-chief', segments: [], tasks: [] } : undefined),
      roomOf: () => undefined,
      state: { bots: { 'bot-parent': { id: 'bot-parent', sessionId: 'session-chief', segments: [], tasks: [] } }, rooms: {} },
      coordDb: {
        isClosed: () => false,
        getForegroundWork: () => ({ workId: 'fg-1', sessionId: 'session-chief', status: 'waiting' }),
        getWorkBySessionId: () => undefined,
        listWorks: () => [],
        listWaits: ({ workId }) => (workId === 'fg-1' ? [{ id: 'wait-call-1', kind: 'call', required: true }] : []),
      },
    },
    ctx: hostCtx,
    isReadOnly: () => false,
    RECENT_TOKENS_CAP: 1000,
    NOTE_RETRY_TOKENS: 256,
    NOTE_TIMEOUT_MS: 1000,
    writeSegmentNote: async () => false,
    measureSessionTokens: () => ({ totalTokens: 0 }),
    tokensOf: () => 0,
    isLocalSession: () => false,
    workingSizeOf: () => 0,
    locateSessionOwner: sid => (sid === 'session-chief' ? { botId: 'bot-parent', foreground: true } : undefined),
    partsOf: () => [],
    partsOfThread: () => [],
    resolveRawNote: () => undefined,
    handoffPackage: () => '',
    handoffLines: async () => ({ recent: [], earlier: [], tools: [], unlisted: 0, complete: true }),
    resolveAuxPlan: async () => ({ limit: 256, window: 4096 }),
    invokeBridgeAux: async () => ({ text: '', finish: 'stop' }),
    resolveLinesForSession: async () => ({ check: 4000, hard: 8000 }),
    detectActiveWork: () => ({ liveActivity: false, reasons: [] }),
    decide: async () => 'none',
    condense: async () => true,
    clearMidTurnCondensed: () => {},
  })

  const routes = new Map()
  const host = '127.0.0.1:23567'
  const origin = `http://${host}`
  const disposeRoutes = registerBotRoutes(
    {
      register(entry) {
        routes.set(`${entry.kind}:${entry.path}`, entry)
        return () => routes.delete(`${entry.kind}:${entry.path}`)
      },
    },
    {
      snapshot: () => snapshot,
      async run(input) {
        if (input.action === 'send') {
          return queryDeliveryStatus(hostCtx, 'session-chief', { idempotencyKey: input.requestId })
        }
        if (input.action === 'nextPart') {
          return switcher.startSwitch({ id: 'session-chief', header: { id: 'session-chief' } }, { manual: true })
        }
        return { ok: true }
      },
    },
  )
  t.after(disposeRoutes)

  const exactRoute = routes.get('exact:/omnimux/bots')
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher(path, options = {}) {
      const req = Object.assign(
        Readable.from(options.body ? [Buffer.from(options.body)] : []),
        {
          method: options.method ?? 'GET',
          url: String(path),
          headers: { host, origin, ...(options.headers ?? {}) },
          socket: { encrypted: false },
        },
      )
      const response = await new Promise(resolve => {
        const res = Object.assign(new EventEmitter(), {
          status: 200,
          headers: {},
          writeHead(status, fields) {
            this.status = status
            this.headers = fields
          },
          end(body) {
            this.writableEnded = true
            resolve(new Response(body, { status: this.status, headers: this.headers }))
          },
        })
        void exactRoute.handler(req, res, { principal: { kind: 'owner' } })
      })
      return response
    },
  })
  t.after(() => client.dispose())

  let obsErr
  try {
    await client.run({ action: 'send', botId: 'bot-parent', text: 'ping' })
  } catch (err) {
    obsErr = err
  }
  assert.equal(obsErr?.code, 'unavailable')
  assert.equal(obsErr?.details?.reason, 'observation-aborted')
  const obsKey = errorKey(obsErr.code, obsErr.details)
  assert.equal(obsKey, 'observationAborted')
  assert.equal(zh[obsKey], '读取会话历史超时，请重试。')
  assert.equal(en[obsKey], 'Reading session history timed out. Try again.')

  let partErr
  try {
    await client.run({ action: 'nextPart', botId: 'bot-parent' })
  } catch (err) {
    partErr = err
  }
  assert.equal(partErr?.code, 'busy')
  assert.equal(partErr?.details?.reason, 'delegated-work-wait')
  const partKey = errorKey(partErr.code, partErr.details)
  assert.equal(partKey, 'delegatedWorkWait')
  assert.equal(zh[partKey], '请等已委派的任务完成后再换到新的一段。')
  assert.equal(en[partKey], 'Wait for the delegated work to finish before starting a new part.')
})
