import { Context } from '@deepseek-ai/cordis'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import {
  createRemoteHostApi,
  type HostConnectionLike,
  type TypertGatewayLike,
} from '../src/remote-host-api.ts'
import type { HostRpcCall } from '../src/host-api.ts'

function call(method: string, payload: unknown, rpcId = 'rpc-1'): HostRpcCall {
  return { rpcId, method, payload, signal: new AbortController().signal }
}

function abortWait(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
}

function harness(options: {
  invoke?: TypertGatewayLike['invoke']
  open?: TypertGatewayLike['wireStream']['open']
  fetch?: ReturnType<HostConnectionLike['createSharedFetchHandler']>['fetch']
  withObservers?: boolean
} = {}) {
  const invoke = vi.fn(options.invoke ?? (async () => ({ accepted: true })))
  const peer = new Peer(new Context(), { principal: { kind: 'owner' } })
  const open = vi.fn<TypertGatewayLike['wireStream']['open']>(async (...args) => {
    const [endpoint, , , , signal] = args
    if (!options.withObservers && (endpoint === 'session/observeProjections' || endpoint === 'session/observeState')) {
      return {
        async *[Symbol.asyncIterator]() {
          if (endpoint === 'session/observeProjections') yield { type: 'ready' }
          await abortWait(signal)
        },
      }
    }
    if (options.open !== undefined) return options.open(...args)
    return { async *[Symbol.asyncIterator]() { await abortWait(signal) } }
  })
  const fetch = vi.fn(options.fetch ?? (async (request, _peer) => {
    const body = await request.clone().json() as { rpcId: string }
    return Response.json({ type: 'server-response', rpcId: body.rpcId, result: { ok: true } })
  }))
  const gateway: TypertGatewayLike = {
    invoke,
    wireStream: {
      open,
      failure: (error: unknown) => {
        const value = error as { code?: unknown; message?: unknown; details?: unknown }
        return {
          code: typeof value.code === 'string' ? value.code : 'internal',
          message: typeof value.message === 'string' ? value.message : String(error),
          details: typeof value.details === 'object' && value.details !== null ? value.details : {},
        }
      },
    },
  }
  const connection: HostConnectionLike = {
    browserPeer: peer,
    createSharedFetchHandler: () => ({ fetch }),
  }
  return { api: createRemoteHostApi(gateway, connection), invoke, open, fetch, peer }
}

it('adapts the published 0.1.5-rc.3 Gateway and Connection without a Peer or uplink', async () => {
  const invoke = vi.fn(async () => ({ groups: [] }))
  const open = vi.fn(async (_endpoint: string, _payload: unknown, signal: AbortSignal) => ({
    async *[Symbol.asyncIterator]() {
      yield { type: 'ready', clientId: 'legacy-client', host: { home: '/home/test' } }
      // This event is not owned by the extension, so it should be delegated.
      yield { type: 'waterfall', event: 'fixture/request', eventId: 'fixture-event', agentId: 'fixture-agent', request: {} }
      await abortWait(signal)
    },
  }))
  const fetch = vi.fn(async (request: Request) => {
    const body = await request.json() as { rpcId: string }
    return Response.json({ type: 'server-response', rpcId: body.rpcId, result: { ok: true } })
  })
  const api = createRemoteHostApi({
    invoke,
    wireStream: { open, failure: error => ({ code: 'internal', message: String(error), details: {} }) },
  }, {
    createSharedFetchHandler: () => ({ fetch }),
  })
  const lookup = call('session.modelCatalog', {})
  await expect(api.call(lookup)).resolves.toEqual({ ok: true, value: { groups: [] } })
  expect(invoke).toHaveBeenCalledExactlyOnceWith({
    namespace: 'models', method: 'catalog', args: {}, signal: lookup.signal,
  })

  const abort = new AbortController()
  const events = api.events(abort.signal)[Symbol.asyncIterator]()
  const pending = events.next()
  try {
    await vi.waitFor(() => {
      expect(open).toHaveBeenCalledExactlyOnceWith('$events', { args: {} }, expect.any(AbortSignal))
      expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.any(Request))
    })
  } finally {
    abort.abort()
    await pending
    await events.return?.()
  }
})

describe('dsh 0.2.1-rc.3 Remote Host adapter', () => {
  it('preserves V3 durable streams and orders reconnect baselines before transient frames without advancing the durable cursor', async () => {
    const baseline = {
      revision: 2,
      activeAttempt: {
        attemptId: 'attempt-1', turn: 1, step: 0, startedAfterSeq: 8, nextIndex: 1,
        stream: [{ type: 'text-chunks', time0: 10, index: 0, dt: [], texts: ['Hello'] }],
      },
    }
    const previousMessage = {
      type: 'assistant/message', seq: 8, time: 9, surfaceOp: 'append',
      data: {
        turn: 0, step: 0,
        message: { role: 'assistant', content: [{ type: 'text', text: 'Previous' }] },
        stream: [{ type: 'text-chunks', time0: 8, index: 0, dt: [], texts: ['Previous'] }],
      },
    }
    const chunk = {
      type: 'chunk', attemptId: 'attempt-1', revision: 3, index: 1, time: 11,
      chunk: { type: 'text-delta', index: 0, text: ' world' },
    }
    const { api, invoke } = harness({
      invoke: async () => ({ records: [], hasMore: false }),
      open: async (endpoint, _payload, _uplink, _peer, signal) => ({
        async *[Symbol.asyncIterator]() {
          if (endpoint === '$events') yield { type: 'ready', clientId: 'client-1' }
          else {
            yield { type: 'snapshot', cursor: 8, records: [{ type: 'event', event: previousMessage }],
              hasMore: true, assistantStream: baseline }
            yield { type: 'assistant-stream', frame: chunk }
          }
          await abortWait(signal)
        },
      }),
    })
    const abort = new AbortController()
    const events = api.events(abort.signal)[Symbol.asyncIterator]()
    const opening = events.next()
    await expect(api.call(call('session.history', { sessionId: 'session-1' }))).resolves.toEqual({
      ok: true,
      value: { events: [{ event: previousMessage }], hasMore: true, assistantStream: baseline, snapshotId: expect.any(String) },
    })
    await expect(opening).resolves.toMatchObject({ value: {
      method: 'session/assistant-stream', payload: { sessionId: 'session-1', frame: { type: 'snapshot', baseline } },
    } })
    await expect(events.next()).resolves.toMatchObject({ value: {
      method: 'session/assistant-stream', payload: { sessionId: 'session-1', frame: chunk },
    } })
    await api.call(call('session.history', { sessionId: 'session-1', beforeSeq: 5 }))
    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({
      namespace: 'session',
      method: 'events',
      args: { request: { address: { kind: 'session', sessionId: 'session-1' }, beforeSeq: 5 } },
    }))
    abort.abort()
    await events.return?.()
  })

  it('maps unary extension calls to exact Typert namespaces and named args', async () => {
    const { api, invoke } = harness({
      invoke: async ({ namespace, method }) => {
        if (`${namespace}/${method}` === 'credentials/describe') return { TOKEN: { configured: true } }
        if (`${namespace}/${method}` === 'llm/discoverModels') return [{ id: 'deepseek-chat' }]
        return { accepted: true }
      },
    })

    await api.call(call('session.list', {}))
    await api.call(call('session.prompt', { sessionId: 'session-1', mode: 'queue', content: [] }, 'prompt-id'))
    await api.call(call('settings.mutate', { ns: 'llm-pi-ai', ops: [] }))
    await expect(api.call(call('credentials.describe', { refs: ['TOKEN'] }))).resolves.toEqual({
      ok: true, value: { credentials: { TOKEN: { configured: true } } },
    })
    await expect(api.call(call('llm.discoverModels', {
      settingsNs: 'llm-pi-ai', provider: 'relay', baseURL: 'https://relay.example',
    }))).resolves.toEqual({ ok: true, value: { models: [{ id: 'deepseek-chat' }] } })

    expect(invoke).toHaveBeenNthCalledWith(1, expect.objectContaining({
      namespace: 'session', method: 'list', args: { _request: {} },
    }))
    expect(invoke).toHaveBeenNthCalledWith(2, expect.objectContaining({
      namespace: 'session',
      method: 'prompt',
      args: { request: { requestId: 'prompt-id', sessionId: 'session-1', mode: 'queue', content: [] } },
    }))
    expect(invoke).toHaveBeenNthCalledWith(3, expect.objectContaining({
      namespace: 'settings', method: 'mutate', args: { ns: 'llm-pi-ai', ops: [] },
    }))
    expect(invoke).toHaveBeenNthCalledWith(5, expect.objectContaining({
      namespace: 'llm',
      method: 'discoverModels',
      args: {
        settingsNs: 'llm-pi-ai',
        request: { provider: 'relay', baseURL: 'https://relay.example' },
      },
    }))
  })

  it('maps session.modelCatalog to models/catalog on DSH 0.2.3-alpha.3+ and falls back to session/modelCatalog only when models/catalog is absent', async () => {
    const catalog = {
      default: { provider: 'chatgpt', model: 'gpt-5.5' },
      routableProviders: ['chatgpt'],
      groups: [{ id: 'chatgpt', name: 'ChatGPT (Codex)', models: [{ id: 'gpt-5.5', name: 'GPT-5.5' }] }],
      failures: [],
    }
    // 1. Modern DSH 0.2.3-alpha.3+ / 0.3.0-alpha.1 Host exporting models/catalog.
    const modern = harness({
      invoke: async ({ namespace, method }) => {
        if (`${namespace}/${method}` === 'models/catalog') return catalog
        return { accepted: true }
      },
    })
    await expect(modern.api.call(call('session.modelCatalog', {}))).resolves.toEqual({
      ok: true, value: catalog,
    })
    await expect(modern.api.call(call('session.modelCatalog', undefined))).resolves.toEqual({
      ok: true, value: catalog,
    })
    expect(modern.invoke).toHaveBeenCalledTimes(2)
    expect(modern.invoke).toHaveBeenNthCalledWith(1, expect.objectContaining({
      namespace: 'models', method: 'catalog', args: {}, peer: modern.peer,
    }))
    expect(modern.invoke).toHaveBeenNthCalledWith(2, expect.objectContaining({
      namespace: 'models', method: 'catalog', args: {}, peer: modern.peer,
    }))

    // 2. Legacy Host (pre-0.2.3-alpha.3) lacking models/catalog falls back to session/modelCatalog.
    const legacy = harness({
      invoke: async ({ namespace, method }) => {
        if (`${namespace}/${method}` === 'models/catalog') {
          throw Object.assign(new Error('no active Remote method exports this endpoint'), {
            code: 'gateway/invocation-unavailable',
          })
        }
        if (`${namespace}/${method}` === 'session/modelCatalog') return catalog
        return { accepted: true }
      },
    })
    await expect(legacy.api.call(call('session.modelCatalog', {}))).resolves.toEqual({
      ok: true, value: catalog,
    })
    expect(legacy.invoke).toHaveBeenCalledTimes(2)
    expect(legacy.invoke).toHaveBeenNthCalledWith(1, expect.objectContaining({
      namespace: 'models', method: 'catalog', args: {}, peer: legacy.peer,
    }))
    expect(legacy.invoke).toHaveBeenNthCalledWith(2, expect.objectContaining({
      namespace: 'session', method: 'modelCatalog', args: {}, peer: legacy.peer,
    }))

    // 3. Non-missing-endpoint errors (e.g. access denied or owner-only rejection) never fall back.
    const denied = harness({
      invoke: async () => {
        throw Object.assign(new Error('access denied'), { code: 'remote-access/denied' })
      },
    })
    const deniedRes = await denied.api.call(call('session.modelCatalog', {}))
    expect(deniedRes.ok).toBe(false)
    expect(denied.invoke).toHaveBeenCalledTimes(1)
  })

  it('uses a session/follow snapshot for history and keeps that iterator for live events', async () => {
    const { api, open } = harness({
      open: async (endpoint, _payload, _uplink, _peer, signal) => {
        if (endpoint === '$events') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'ready', clientId: 'client-1', host: { home: '/home/test' } }
              await abortWait(signal)
            },
          }
        }
        if (endpoint === 'session/follow') {
          return {
            async *[Symbol.asyncIterator]() {
              yield {
                type: 'snapshot',
                cursor: 3,
                records: [
                  { type: 'event', event: { type: 'user/message', seq: 0, time: 1, data: {} } },
                  {
                    type: 'chunks',
                    event: {
                      type: 'chunkrow/text-chunks',
                      seq: 1,
                      time: 2,
                      data: { turn: 0, step: 0, index: 0, dt: [2, -1], texts: ['Hel', 'lo', '!'] },
                    },
                  },
                ],
                hasMore: false,
                projections: { asOfSeq: 1, values: { imageLimits: { maxImageBytes: 10 } } },
              }
              yield { type: 'event', event: { type: 'turn/start', seq: 2, time: 3, data: {} } }
              await abortWait(signal)
            },
          }
        }
        throw new Error(endpoint)
      },
    })
    const abort = new AbortController()
    const events = api.events(abort.signal)[Symbol.asyncIterator]()
    const live = events.next()
    await vi.waitFor(() => { expect(open).toHaveBeenCalledWith('$events', { args: {} }, expect.any(Object), expect.objectContaining({ principal: { kind: 'owner' } }), expect.any(AbortSignal)) })

    await expect(api.call(call('session.history', {
      sessionId: 'session-1',
      maxMessages: 2,
    }))).resolves.toEqual({
      ok: true,
      value: {
        events: [
          { event: { type: 'user/message', seq: 0, time: 1, data: {} } },
          {
            event: {
              type: 'assistant/chunk', seq: 1, time: 2,
              data: { turn: 0, step: 0, chunk: { type: 'text-delta', index: 0, text: 'Hel' } },
            },
          },
          {
            event: {
              type: 'assistant/chunk', seq: 2, time: 4,
              data: { turn: 0, step: 0, chunk: { type: 'text-delta', index: 0, text: 'lo' } },
            },
          },
          {
            event: {
              type: 'assistant/chunk', seq: 3, time: 3,
              data: { turn: 0, step: 0, chunk: { type: 'text-delta', index: 0, text: '!' } },
            },
          },
        ],
        hasMore: false,
        projections: { asOfSeq: 1, values: { imageLimits: { maxImageBytes: 10 } } },
      },
    })
    await expect(live).resolves.toEqual({
      done: false,
      value: expect.objectContaining({
        method: 'session/event',
        payload: {
          type: 'session/event',
          sessionId: 'session-1',
          event: { type: 'turn/start', seq: 2, time: 3, data: {} },
        },
      }),
    })
    expect(open).toHaveBeenCalledWith('session/follow', {
      args: {
        request: {
          address: { kind: 'session', sessionId: 'session-1' },
          maxMessages: 2,
          activate: false,
          assistantStream: true,
        },
      },
    }, expect.any(Object), expect.objectContaining({ principal: { kind: 'owner' } }), expect.any(AbortSignal))
    const endpoints = open.mock.calls.map(([endpoint]) => endpoint)
    expect(endpoints.indexOf('session/observeProjections')).toBeLessThan(endpoints.indexOf('session/follow'))
    expect(endpoints).toContain('session/observeState')
    abort.abort()
    await events.return?.()
  })

  it('forwards tail-page size through a one-shot session/follow snapshot', async () => {
    const { api, open } = harness({
      open: async (endpoint) => {
        if (endpoint !== 'session/follow') throw new Error(endpoint)
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'snapshot', cursor: -1, records: [], hasMore: false }
          },
        }
      },
    })

    await expect(api.call(call('session.history', {
      sessionId: 'session-one-shot',
      maxMessages: 12,
    }))).resolves.toEqual({
      ok: true,
      value: { events: [], hasMore: false },
    })
    expect(open).toHaveBeenCalledWith('session/follow', {
      args: {
        request: {
          address: { kind: 'session', sessionId: 'session-one-shot' },
          maxMessages: 12,
          activate: false,
          assistantStream: true,
        },
      },
    }, expect.any(Object), expect.objectContaining({ principal: { kind: 'owner' } }), expect.any(AbortSignal))
  })

  it('rejects invalid history pagination before calling the Host', async () => {
    const { api, invoke, open } = harness()

    await expect(api.call(call('session.history', {
      sessionId: 'session-1',
      beforeSeq: -1,
    }))).resolves.toEqual({
      ok: false,
      error: { code: 'bad-request', message: 'beforeSeq must be a non-negative safe integer', details: {} },
    })
    await expect(api.call(call('session.history', {
      sessionId: 'session-1',
      maxMessages: 0,
    }))).resolves.toEqual({
      ok: false,
      error: { code: 'bad-request', message: 'maxMessages must be a positive safe integer', details: {} },
    })
    expect(open).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('reads older history through passive session/events without opening a follower', async () => {
    const { api, invoke, open } = harness({
      invoke: async ({ namespace, method, args }) => {
        if (`${namespace}/${method}` !== 'session/events') throw new Error(`${namespace}/${method}`)
        expect(args).toEqual({
          request: {
            address: { kind: 'session', sessionId: 'session-1' },
            beforeSeq: 10,
            maxMessages: 20,
          },
        })
        return {
          records: [{ type: 'event', event: { type: 'user/message', seq: 9, time: 1, data: {} } }],
          hasMore: true,
        }
      },
    })

    await expect(api.call(call('session.history', {
      sessionId: 'session-1',
      beforeSeq: 10,
      maxMessages: 20,
    }))).resolves.toEqual({
      ok: true,
      value: {
        events: [{ event: { type: 'user/message', seq: 9, time: 1, data: {} } }],
        hasMore: true,
      },
    })
    expect(open).not.toHaveBeenCalled()
    expect(invoke).toHaveBeenCalledOnce()
  })

  it('loads generated older history pages without opening a live follower (#535)', async () => {
    // For a supported older-history cursor and page size, the same-session records and pagination flag must be returned through a passive request without opening a follower.
    const pages = fc.record({
      session: fc.integer({ min: 1, max: 999 }),
      beforeSeq: fc.integer({ min: 1, max: 400 }),
      maxMessages: fc.integer({ min: 1, max: 40 }),
      hasMore: fc.boolean(),
    })
    await fc.assert(fc.asyncProperty(pages, async ({ session, beforeSeq, maxMessages, hasMore }) => {
      const sessionId = `session-${session}`
      const event = { type: 'user/message', seq: beforeSeq - 1, time: 1, data: {} }
      const { api, invoke, open } = harness({
        open: async (endpoint) => { throw new Error(`Unexpected history stream ${endpoint}`) },
        invoke: async ({ namespace, method, args }) => {
          expect(`${namespace}/${method}`).toBe('session/events')
          expect(args).toEqual({ request: { address: { kind: 'session', sessionId }, beforeSeq, maxMessages } })
          return { records: [{ type: 'event', event }], hasMore }
        },
      })
      await expect(api.call(call('session.history', { sessionId, beforeSeq, maxMessages })))
        .resolves.toEqual({ ok: true, value: { events: [{ event }], hasMore } })
      expect(open).not.toHaveBeenCalled()
      expect(invoke).toHaveBeenCalledOnce()
    }), {
      seed: 535,
      numRuns: 20,
      examples: [[{ session: 1, beforeSeq: 10, maxMessages: 20, hasMore: true }]],
    })
  })

  it('reports malformed session/events pages', async () => {
    const { api } = harness({
      invoke: async ({ namespace, method }) => {
        if (`${namespace}/${method}` !== 'session/events') throw new Error(`${namespace}/${method}`)
        return { records: 'not-an-array' }
      },
    })

    await expect(api.call(call('session.history', {
      sessionId: 'session-1',
      beforeSeq: 3,
    }))).resolves.toEqual({
      ok: false,
      error: {
        code: 'internal',
        message: 'session/events returned an invalid history page',
        details: {},
      },
    })
  })

  it('reports session/events records without a usable event envelope', async () => {
    const { api } = harness({
      invoke: async ({ namespace, method }) => {
        if (`${namespace}/${method}` !== 'session/events') throw new Error(`${namespace}/${method}`)
        return {
          records: [
            { type: 'event', event: { type: 'user/message', seq: 1, time: 1, data: {} } },
            { type: 'event' },
          ],
          hasMore: false,
        }
      },
    })

    await expect(api.call(call('session.history', {
      sessionId: 'session-1',
      beforeSeq: 3,
    }))).resolves.toEqual({
      ok: false,
      error: {
        code: 'internal',
        message: 'session history carried an invalid record',
        details: {},
      },
    })
  })

  it('drops buffered events from a session follower after it is replaced', async () => {
    let releaseStale!: () => void
    let releaseFresh!: () => void
    let staleClosed = false
    let opened = 0
    const staleGate = new Promise<void>((resolve) => { releaseStale = resolve })
    const freshGate = new Promise<void>((resolve) => { releaseFresh = resolve })
    const { api } = harness({
      open: async (endpoint, payload, _uplink, _peer, signal) => {
        if (endpoint === '$events') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'ready', clientId: 'client-1', host: { home: '/home/test' } }
              await abortWait(signal)
            },
          }
        }
        if (endpoint !== 'session/follow') throw new Error(endpoint)
        expect((payload as { args: { request: { address: { sessionId: string } } } })
          .args.request.address.sessionId).toBe('session-new')
        const stale = ++opened === 1
        return {
          async *[Symbol.asyncIterator]() {
            try {
              yield { type: 'snapshot', cursor: -1, records: [], hasMore: false }
              // Deliberately ignore abort while this read is pending: some
              // iterators can still release one buffered frame after abort.
              await (stale ? staleGate : freshGate)
              yield {
                type: 'event',
                event: { type: 'turn/start', seq: stale ? 1 : 2, time: 3, data: {} },
              }
              await abortWait(signal)
            } finally {
              if (stale) staleClosed = true
            }
          },
        }
      },
    })
    const abort = new AbortController()
    const events = api.events(abort.signal)[Symbol.asyncIterator]()
    const nextEvent = events.next()

    await expect(api.call(call('session.history', { sessionId: 'session-new' })))
      .resolves.toMatchObject({ ok: true })
    await expect(api.call(call('session.history', { sessionId: 'session-new' })))
      .resolves.toMatchObject({ ok: true })

    releaseStale()
    await vi.waitFor(() => { expect(staleClosed).toBe(true) })
    releaseFresh()
    await expect(nextEvent).resolves.toEqual({
      done: false,
      value: expect.objectContaining({
        method: 'session/event',
        payload: {
          type: 'session/event',
          sessionId: 'session-new',
          event: { type: 'turn/start', seq: 2, time: 3, data: {} },
        },
      }),
    })

    abort.abort()
    await events.return?.()
  })

  it('reads workspace.list from the workspace/follow baseline', async () => {
    const { api, open } = harness({
      open: async (endpoint) => ({
        async *[Symbol.asyncIterator]() {
          if (endpoint === 'workspace/follow') {
            yield { type: 'baseline', value: { items: [{ workspaceId: 'w1' }], archivedSessionIds: ['s1'] } }
          }
        },
      }),
    })

    await expect(api.call(call('workspace.list', {}))).resolves.toEqual({
      ok: true,
      value: { items: [{ workspaceId: 'w1' }], archivedSessionIds: ['s1'] },
    })
    expect(open).toHaveBeenCalledWith('workspace/follow', { args: {} }, expect.any(Object), expect.objectContaining({ principal: { kind: 'owner' } }), expect.any(AbortSignal))
  })

  it('bridges user questions through $events/result and unwraps the extension answer', async () => {
    let releaseCancel: (() => void) | undefined
    const { api, fetch, open } = harness({
      open: async (endpoint, _payload, _uplink, _peer, signal) => {
        if (endpoint === 'session/follow') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'snapshot', cursor: -1, records: [], hasMore: false }
              await abortWait(signal)
            },
          }
        }
        if (endpoint !== '$events') throw new Error(endpoint)
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'ready', clientId: 'client-questions', host: { home: '/home/test' } }
            yield {
              type: 'waterfall',
              event: 'user-questions/request',
              eventId: 'question-1',
              agentId: 'session-1',
              request: { questions: [{ id: 'db', question: 'Database?' }] },
            }
            await new Promise<void>((resolve) => { releaseCancel = resolve })
            yield { type: 'cancel', eventId: 'question-1' }
            await abortWait(signal)
          },
        }
      },
    })
    // Extension ownership is claimed only after a successful prompt/create.
    await expect(api.call(call('session.prompt', {
      sessionId: 'session-1',
      mode: 'queue',
      content: [],
    }, 'prompt-id'))).resolves.toEqual({ ok: true, value: { accepted: true } })

    const abort = new AbortController()
    const events = api.events(abort.signal)[Symbol.asyncIterator]()

    await expect(events.next()).resolves.toEqual({
      done: false,
      value: {
        rpcId: 'question-1',
        method: 'question/requested',
        payload: {
          type: 'question/requested',
          sessionId: 'session-1',
          questions: [{ id: 'db', question: 'Database?' }],
        },
      },
    })
    await expect(api.respond('question-1', {
      ok: true,
      value: {
        sessionId: 'session-1',
        answer: { answers: [{ id: 'db', selected: ['SQLite'] }] },
      },
    }, abort.signal)).resolves.toEqual({ accepted: true })

    expect(fetch.mock.calls[0]?.[1]).toBe(open.mock.calls[0]?.[3])
    const request = fetch.mock.calls[0]?.[0] as Request
    expect(request.url).toBe('http://dsh.internal/api/$events/result')
    expect(await request.clone().json()).toMatchObject({
      type: 'client-request',
      method: '$events/result',
      payload: {
        args: {
          clientId: 'client-questions',
          eventId: 'question-1',
          outcome: { kind: 'result', value: { answers: [{ id: 'db', selected: ['SQLite'] }] } },
        },
      },
    })

    const resolved = events.next()
    releaseCancel?.()
    await expect(resolved).resolves.toEqual({
      done: false,
      value: expect.objectContaining({
        method: 'question/resolved',
        payload: {
          type: 'question/resolved', sessionId: 'session-1', questionRpcId: 'question-1',
        },
      }),
    })
    abort.abort()
    await events.return?.()
  })

  it('declines Desktop user-question waterfalls so the native UI can answer', async () => {
    const { api, fetch } = harness({
      open: async (endpoint, _payload, _uplink, _peer, signal) => {
        if (endpoint !== '$events') throw new Error(endpoint)
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'ready', clientId: 'client-desktop', host: { home: '/home/test' } }
            yield {
              type: 'waterfall',
              event: 'user-questions/request',
              eventId: 'question-desktop',
              agentId: 'desktop-session',
              request: { questions: [{ id: 'db', question: 'Database?' }] },
            }
            await abortWait(signal)
          },
        }
      },
    })

    const abort = new AbortController()
    const iterator = api.events(abort.signal)[Symbol.asyncIterator]()
    const pending = iterator.next()
    await vi.waitFor(() => { expect(fetch).toHaveBeenCalledOnce() })
    expect(await (fetch.mock.calls[0]?.[0] as Request).clone().json()).toMatchObject({
      payload: { args: { eventId: 'question-desktop', outcome: { kind: 'next' } } },
    })
    abort.abort()
    await expect(pending).resolves.toEqual({ done: true, value: undefined })
  })

  it('does not claim session ownership when prompt fails', async () => {
    const error = Object.assign(new Error('rejected'), { code: 'bad-request', details: {} })
    const { api, fetch } = harness({
      invoke: async () => { throw error },
      open: async (endpoint, _payload, _uplink, _peer, signal) => {
        if (endpoint === 'session/follow') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'snapshot', cursor: -1, records: [], hasMore: false }
              await abortWait(signal)
            },
          }
        }
        if (endpoint !== '$events') throw new Error(endpoint)
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'ready', clientId: 'client-fail', host: { home: '/home/test' } }
            yield {
              type: 'waterfall',
              event: 'user-questions/request',
              eventId: 'question-fail',
              agentId: 'session-fail',
              request: { questions: [{ id: 'db', question: 'Database?' }] },
            }
            await abortWait(signal)
          },
        }
      },
    })

    await expect(api.call(call('session.prompt', {
      sessionId: 'session-fail',
      mode: 'queue',
      content: [],
    }))).resolves.toEqual({
      ok: false,
      error: { code: 'bad-request', message: 'rejected', details: {} },
    })

    const abort = new AbortController()
    const iterator = api.events(abort.signal)[Symbol.asyncIterator]()
    const pending = iterator.next()
    await vi.waitFor(() => { expect(fetch).toHaveBeenCalledOnce() })
    expect(await (fetch.mock.calls[0]?.[0] as Request).clone().json()).toMatchObject({
      payload: { args: { eventId: 'question-fail', outcome: { kind: 'next' } } },
    })
    abort.abort()
    await expect(pending).resolves.toEqual({ done: true, value: undefined })
  })

  it('delegates unhandled waterfalls and preserves Gateway failure fields', async () => {
    const error = Object.assign(new Error('gone'), { code: 'session-not-found', details: { sessionId: 's1' } })
    const { api, fetch } = harness({
      invoke: async () => { throw error },
      open: async (endpoint, _payload, _uplink, _peer, signal) => ({
        async *[Symbol.asyncIterator]() {
          if (endpoint === '$events') {
            yield { type: 'ready', clientId: 'client-1', host: { home: '/home/test' } }
            yield { type: 'waterfall', event: 'approval/request', eventId: 'approval-1', agentId: 's1', request: {} }
            await abortWait(signal)
          }
        },
      }),
    })

    await expect(api.call(call('session.cancel', { sessionId: 's1' }))).resolves.toEqual({
      ok: false,
      error: { code: 'session-not-found', message: 'gone', details: { sessionId: 's1' } },
    })

    const abort = new AbortController()
    const iterator = api.events(abort.signal)[Symbol.asyncIterator]()
    const pending = iterator.next()
    await vi.waitFor(() => { expect(fetch).toHaveBeenCalledOnce() })
    expect(await (fetch.mock.calls[0]?.[0] as Request).clone().json()).toMatchObject({
      payload: { args: { eventId: 'approval-1', outcome: { kind: 'next' } } },
    })
    abort.abort()
    await expect(pending).resolves.toEqual({ done: true, value: undefined })
  })

  it('keeps concurrent session followers isolated across distinct sessions', async () => {
    const closed: string[] = []
    let pushA!: (event: unknown) => void
    const eventA = new Promise<unknown>((resolve) => { pushA = resolve })
    const { api } = harness({
      open: async (endpoint, payload, _uplink, _peer, signal) => {
        if (endpoint === '$events') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'ready', clientId: 'client-multi', host: { home: '/home/test' } }
              await abortWait(signal)
            },
          }
        }
        if (endpoint !== 'session/follow') throw new Error(endpoint)
        const sid = (payload as { args: { request: { address: { sessionId: string } } } }).args.request.address.sessionId
        return {
          async *[Symbol.asyncIterator]() {
            try {
              yield { type: 'snapshot', cursor: 0, records: [], hasMore: false }
              if (sid === 'session-a') {
                yield await eventA
              }
              await abortWait(signal)
            } finally {
              closed.push(sid)
            }
          },
        }
      },
    })

    const abort = new AbortController()
    const events = api.events(abort.signal)[Symbol.asyncIterator]()
    const nextEvent = events.next()
    await expect(api.call(call('session.history', { sessionId: 'session-a' }))).resolves.toMatchObject({ ok: true })
    await expect(api.call(call('session.history', { sessionId: 'session-b' }))).resolves.toMatchObject({ ok: true })
    expect(closed).toEqual([])

    pushA({ type: 'event', event: { type: 'turn/start', seq: 1, time: 2, data: {} } })
    await expect(nextEvent).resolves.toMatchObject({
      value: {
        method: 'session/event',
        payload: { sessionId: 'session-a', event: { type: 'turn/start', seq: 1 } },
      },
    })
    abort.abort()
    await events.return?.()
  })

  it('isolates every generated session follower and labels each live event with its session (#535)', async () => {
    // For several distinct sessions followed from one connection, loading another session must leave earlier followers alive and every released event must retain its source session ID.
    const schedules = fc.record({
      ids: fc.uniqueArray(fc.integer({ min: 1, max: 50 }), { minLength: 2, maxLength: 4 }),
      reverse: fc.boolean(),
    })
    await fc.assert(fc.asyncProperty(schedules, async ({ ids, reverse }) => {
      const sessions = ids.map((id) => `session-${id}`)
      const gates = new Map(sessions.map((id) => [id, Promise.withResolvers<unknown>()]))
      const followerSignals = new Map<string, AbortSignal>()
      const { api } = harness({
        open: async (endpoint, payload, _uplink, _peer, signal) => {
          if (endpoint === '$events') {
            return {
              async *[Symbol.asyncIterator]() {
                yield { type: 'ready', clientId: 'client-multi', host: { home: '/home/test' } }
                await abortWait(signal)
              },
            }
          }
          if (endpoint !== 'session/follow') throw new Error(endpoint)
          const session = (payload as { args: { request: { address: { sessionId: string } } } }).args.request.address.sessionId
          followerSignals.set(session, signal)
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'snapshot', cursor: 0, records: [], hasMore: false }
              yield await gates.get(session)!.promise
              await abortWait(signal)
            },
          }
        },
      })

      const abort = new AbortController()
      const events = api.events(abort.signal)[Symbol.asyncIterator]()
      let next = events.next()
      try {
        for (const sessionId of sessions) {
          await expect(api.call(call('session.history', { sessionId }))).resolves.toMatchObject({ ok: true })
        }
        expect([...followerSignals.keys()]).toEqual(sessions)
        expect([...followerSignals.values()].map((signal) => signal.aborted)).toEqual(sessions.map(() => false))

        const emissionOrder = reverse ? [...sessions].reverse() : sessions
        for (const [i, sessionId] of emissionOrder.entries()) {
          const time = i + 2
          gates.get(sessionId)!.resolve({ type: 'event', event: { type: 'turn/start', seq: 1, time, data: {} } })
          await expect(next).resolves.toMatchObject({
            value: {
              method: 'session/event',
              payload: { sessionId, event: { type: 'turn/start', seq: 1, time } },
            },
          })
          next = events.next()
        }
      } finally {
        abort.abort()
        for (const gate of gates.values()) gate.resolve({ type: 'event', event: { type: 'turn/start', seq: 1, time: 1, data: {} } })
        await next
        await events.return?.()
      }
    }), {
      seed: 535,
      numRuns: 12,
      examples: [[{ ids: [1, 2], reverse: false }]],
    })
  })

  it('maps session.state and workspace.unarchiveSession and emits projection/state/history-baseline frames', async () => {
    const baseline = { revision: 1, activeAttempt: { attemptId: 'att-1', turn: 0, step: 0, startedAfterSeq: 0, nextIndex: 0, stream: [] } }
    const { api, invoke, open } = harness({
      withObservers: true,
      open: async (endpoint, _payload, _uplink, _peer, signal) => {
        if (endpoint === '$events') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'ready', clientId: 'client-obs', host: { home: '/home/test' } }
              await abortWait(signal)
            },
          }
        }
        if (endpoint === 'session/observeProjections') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'ready' }
              yield { type: 'projection', seq: 1, changes: [{ key: 'title', val: 'Stale' }] }
              yield { type: 'projection', seq: 3, changes: [{ key: 'title', val: 'Fresh Title' }] }
              await abortWait(signal)
            },
          }
        }
        if (endpoint === 'session/observeState') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { cursor: 2, active: true, running: true, queue: [], pendingInput: [] }
              await abortWait(signal)
            },
          }
        }
        if (endpoint === 'session/follow') {
          return {
            async *[Symbol.asyncIterator]() {
              yield {
                type: 'snapshot',
                cursor: 2,
                records: [],
                hasMore: false,
                projections: { asOfSeq: 2, values: {} },
                assistantStream: baseline,
              }
              await abortWait(signal)
            },
          }
        }
        throw new Error(endpoint)
      },
    })

    await api.call(call('session.state', { sessionId: 'session-obs' }))
    await api.call(call('workspace.unarchiveSession', { sessionId: 'session-obs' }))
    expect(invoke).toHaveBeenNthCalledWith(1, expect.objectContaining({
      namespace: 'session', method: 'state', args: { request: { sessionId: 'session-obs' } },
    }))
    expect(invoke).toHaveBeenNthCalledWith(2, expect.objectContaining({
      namespace: 'workspace', method: 'unarchiveSession', args: { request: { sessionId: 'session-obs' } },
    }))

    const abort = new AbortController()
    const events = api.events(abort.signal)[Symbol.asyncIterator]()
    const firstFrame = events.next()
    await vi.waitFor(() => { expect(open).toHaveBeenCalledWith('$events', { args: {} }, expect.any(Object), expect.any(Object), expect.any(AbortSignal)) })
    await expect(api.call(call('session.history', { sessionId: 'session-obs' }))).resolves.toMatchObject({ ok: true })
    const collected = [await firstFrame, await events.next(), await events.next()]
    const methods = collected.map(item => (item.value as { method: string; payload: unknown }))
    expect(methods.find(m => m.method === 'session/assistant-stream')?.payload).toMatchObject({
      sessionId: 'session-obs',
      history: { events: [], hasMore: false, assistantStream: baseline },
      frame: { type: 'snapshot', baseline },
    })
    expect(methods.filter(m => m.method === 'session/projection').map(m => m.payload)).toEqual([
      { sessionId: 'session-obs', type: 'projection', seq: 3, changes: [{ key: 'title', val: 'Fresh Title' }] },
    ])
    expect(methods.find(m => m.method === 'session/state')?.payload).toMatchObject({
      sessionId: 'session-obs', active: true, running: true,
    })
    abort.abort()
    await events.return?.()
  })
})
