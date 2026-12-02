import assert from 'node:assert/strict'
import test from 'node:test'
import {
  approvalsForChat,
  createBotClient,
  isActiveTask,
  isMainBot,
  pausedWorksForBot,
  resolveApprovalReason,
  tasksForChat,
  worksForBot,
} from './store.js'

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
