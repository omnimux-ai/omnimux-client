import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createRuntimeSnapshot, extractPreviewFromEvents } from './index-snapshot.js'

const here = dirname(fileURLToPath(import.meta.url))

function flushAsync(ms = 120) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

test('extractPreviewFromEvents surfaces Interrupted by user when latest turn/end is aborted', () => {
  const events = [
    { type: 'user/message', ts: 100, source: { kind: 'user' }, data: { source: { kind: 'user' }, content: 'Check logs' } },
    { type: 'assistant/message', ts: 120, data: { content: 'Starting analysis' } },
    { type: 'turn/end', ts: 150, data: { reason: 'aborted' } },
  ]
  assert.deepEqual(extractPreviewFromEvents(events), { preview: 'Interrupted by user', at: 150 })

  const objectUserAbort = [
    ...events.slice(0, 2),
    { type: 'turn/end', ts: 160, data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } },
  ]
  assert.deepEqual(extractPreviewFromEvents(objectUserAbort), { preview: 'Interrupted by user', at: 160 })

  const objectInterrupted = [
    ...events.slice(0, 2),
    { type: 'turn/end', ts: 170, data: { reason: { kind: 'interrupted' } } },
  ]
  assert.deepEqual(extractPreviewFromEvents(objectInterrupted), { preview: 'Interrupted by user', at: 170 })

  const objectDisposed = [
    ...events.slice(0, 2),
    { type: 'turn/end', ts: 180, data: { reason: { kind: 'aborted', reason: { kind: 'disposed' } } } },
  ]
  assert.deepEqual(extractPreviewFromEvents(objectDisposed), { preview: 'Starting analysis', at: 180 })

  const afterReply = [
    ...events,
    { type: 'assistant/message', ts: 200, data: { content: 'Recovered final answer' } },
  ]
  assert.deepEqual(extractPreviewFromEvents(afterReply), { preview: 'Recovered final answer', at: 200 })
})

test('cold session preview hydration reads passively via sessionController.events and notifies once hydrated', async () => {
  const calls = []
  let hydratedCount = 0
  const eventsBySession = {
    's-cold-1': [
      { type: 'assistant/message', ts: 5000, data: { content: '你好！你想让我先跟进哪项社媒工作？' } },
    ],
    's-cold-2': [
      { type: 'turn/end', ts: 6000, data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } },
    ],
    's-cold-3': [],
  }
  const ctx = {
    sessions: new Map(),
    agents: new Map(),
    sessionController: {
      async events(request) {
        calls.push(request.address.sessionId)
        const list = eventsBySession[request.address.sessionId] ?? []
        return {
          cursor: list.length,
          records: list.map(event => ({ event })),
          hasMore: false,
        }
      },
    },
    logger: { warn() {} },
  }
  const state = {
    revision: 1,
    mainBotIds: ['b1'],
    bots: {
      b1: { id: 'b1', sessionId: 's-cold-1', updatedAt: 100, tasks: [] },
      b2: { id: 'b2', sessionId: 's-cold-2', updatedAt: 100, tasks: [] },
      b3: { id: 'b3', sessionId: 's-cold-3', updatedAt: 100, tasks: [] },
    },
    sections: [],
    rooms: {},
    privateArchives: [],
    prefs: {},
  }
  const snapApi = createRuntimeSnapshot(ctx, {
    getState: () => state,
    getOwned: () => new Map([['s-cold-1', {}], ['s-cold-2', {}], ['s-cold-3', {}]]),
    isQuarantined: () => false,
    getRoomRelay: () => ({ view: () => ({}) }),
    services: {},
    onActivityHydrated: () => { hydratedCount += 1 },
  })

  try {
    // Non-preview event on an unhydrated cold session must not poison the cache or suppress hydration.
    snapApi.recordSessionEvent('s-cold-1', { type: 'turn/start', ts: 4000, data: {} })
    const first = snapApi.snapshot()
    assert.equal(first.botActivity.b1.lastMessagePreview, '')
    await flushAsync(140)
    assert.equal(hydratedCount, 1)

    const second = snapApi.snapshot()
    assert.equal(second.botActivity.b1.lastMessagePreview, '你好！你想让我先跟进哪项社媒工作？')
    assert.equal(second.botActivity.b1.lastActivityAt, 5000)
    assert.equal(second.botActivity.b2.lastMessagePreview, 'Interrupted by user')
    assert.equal(second.botActivity.b2.lastActivityAt, 6000)
    assert.equal(second.botActivity.b3.lastMessagePreview, '')
    assert.deepEqual(calls.sort(), ['s-cold-1', 's-cold-2', 's-cold-3'])

    // Empty session is cached and not re-queried on subsequent snapshots.
    snapApi.snapshot()
    await flushAsync(120)
    assert.equal(calls.length, 3)

    // recordSessionEvent updates preview immediately and schedules hydrated notification.
    const notifyBefore = hydratedCount
    snapApi.recordSessionEvent('s-cold-1', { type: 'assistant/message', ts: 9000, data: { content: '实时最新回复' } })
    const third = snapApi.snapshot()
    assert.equal(third.botActivity.b1.lastMessagePreview, '实时最新回复')
    assert.equal(third.botActivity.b1.lastActivityAt, 9000)
    await flushAsync(140)
    assert.equal(hydratedCount, notifyBefore + 1)

    // Stale out-of-order event must not overwrite a newer preview.
    snapApi.recordSessionEvent('s-cold-1', { type: 'assistant/message', ts: 3000, data: { content: '过期旧回复' } })
    assert.equal(snapApi.snapshot().botActivity.b1.lastMessagePreview, '实时最新回复')
  } finally {
    snapApi.dispose()
  }
})

test('live timestamp-less preview survives in-flight cold read', async () => {
  let resolveCold
  let calls = 0
  const ctx = {
    sessions: new Map(),
    agents: new Map(),
    sessionController: {
      events() {
        calls += 1
        return new Promise(resolve => { resolveCold = resolve })
      },
    },
    logger: { warn() {} },
  }
  const snapApi = createRuntimeSnapshot(ctx, {
    getState: () => ({
      revision: 1,
      mainBotIds: [],
      bots: { b1: { id: 'b1', sessionId: 's-race', updatedAt: 1, tasks: [] } },
      sections: [],
      rooms: {},
      privateArchives: [],
      prefs: {},
    }),
    getOwned: () => new Map([['s-race', { blocked: false }]]),
    isQuarantined: () => false,
    getRoomRelay: () => ({ view: () => ({}) }),
    services: {},
    onActivityHydrated: () => {},
  })
  try {
    snapApi.snapshot()
    snapApi.recordSessionEvent('s-race', { type: 'assistant/message', data: { content: '无时间戳实时回复' } })
    resolveCold({
      cursor: 1,
      records: [{ event: { type: 'assistant/message', ts: 5000, data: { content: '历史旧回复' } } }],
      hasMore: false,
    })
    await flushAsync(100)
    assert.equal(calls, 1)
    assert.equal(snapApi.snapshot().botActivity.b1.lastMessagePreview, '无时间戳实时回复')
  } finally {
    snapApi.dispose()
  }
})

test('cold preview hydration cancels in-flight reads on dispose and contains zero synchronous fs I/O', async () => {
  const source = readFileSync(join(here, 'index-snapshot.js'), 'utf8')
  assert.doesNotMatch(source, /\b(readFileSync|writeFileSync|existsSync|readdirSync|statSync)\b/)

  let aborted = false
  let hydrated = false
  const ctx = {
    sessions: new Map(),
    agents: new Map(),
    sessionController: {
      events(_req, signal) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true
            reject(new DOMException('aborted', 'AbortError'))
          }, { once: true })
        })
      },
    },
    logger: { warn() {} },
  }
  const snapApi = createRuntimeSnapshot(ctx, {
    getState: () => ({
      revision: 1,
      mainBotIds: [],
      bots: { b1: { id: 'b1', sessionId: 's-hang', updatedAt: 1, tasks: [] } },
      sections: [],
      rooms: {},
      privateArchives: [],
      prefs: {},
    }),
    getOwned: () => new Map(),
    isQuarantined: () => false,
    getRoomRelay: () => ({ view: () => ({}) }),
    services: {},
    onActivityHydrated: () => { hydrated = true },
  })
  snapApi.snapshot()
  snapApi.dispose()
  await flushAsync(100)
  assert.equal(aborted, true)
  assert.equal(hydrated, false)
})
