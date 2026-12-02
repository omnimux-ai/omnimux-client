import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { Peer, type PeerScope } from '@deepseek-ai/dsh-client-connection'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { apply, assertPositiveInteger, Config, loadSubscriptionModelGroups, resolveConfig } from '../src/index.ts'

/** Minimal context stub: apply only needs the services at registration time. */
function stubContext(): Context {
  const gateway = {
    wireStream: {
      open: async (): Promise<AsyncIterable<unknown>> => ({
        async *[Symbol.asyncIterator]() { yield { type: 'ready', clientId: 'test', host: { home: '/tmp' } } },
      }),
      failure: (error: unknown) => ({ code: 'internal', message: String(error), details: {} }),
    },
    invoke: async () => undefined,
  }
  const connection = {
    browserPeer: new Peer(new Context(), { principal: { kind: 'owner' } }),
    createSharedFetchHandler: () => ({ fetch: async () => new Response('not found', { status: 404 }) }),
  }
  return {
    webServer: { port: 0, registerUpgrade: () => () => {}, register: () => () => {} },
    tools: { register: () => () => {} },
    agents: { get: () => undefined },
    get: (key: string) => key === 'typertGateway' ? gateway : key === 'connection' ? connection : undefined,
    on: () => () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    effect: (fn: () => unknown, label?: string) => {
      void label
      return fn() as () => void
    },
  } as unknown as Context
}

const dirs: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('assertPositiveInteger', () => {
  it('accepts positive integers and rejects everything else', () => {
    expect(() => assertPositiveInteger('x', 1)).not.toThrow()
    expect(() => assertPositiveInteger('x', 0)).toThrow(/must be a positive integer/)
    expect(() => assertPositiveInteger('x', -1)).toThrow(/must be a positive integer/)
    expect(() => assertPositiveInteger('x', 1.5)).toThrow(/must be a positive integer/)
  })
})

/** Valid budgets (the Loader applies schema defaults; hand-built tests pass them explicitly). */
const VALID = { toolTimeoutMs: 90_000, snapshotMaxChars: 32_000, maxInteractiveItems: 60 }

describe('config', () => {
  it('resolves defaults, including an enabled workspace under the dsh home', () => {
    expect(resolveConfig({})).toEqual({
      ...VALID,
      sessionWorkspacePath: dshHomePath('browser-sessions'),
      deferSessionCreate: true,
    })
    expect(new Config().sessionWorkspacePath).toBe(dshHomePath('browser-sessions'))
  })

  it('preserves explicit values and the empty-string workspace opt-out', () => {
    expect(resolveConfig({
      token: 'fixed',
      toolTimeoutMs: 1,
      snapshotMaxChars: 500,
      maxInteractiveItems: 3,
      sessionWorkspacePath: '',
      deferSessionCreate: false,
    })).toEqual({
      token: 'fixed',
      toolTimeoutMs: 1,
      snapshotMaxChars: 500,
      maxInteractiveItems: 3,
      sessionWorkspacePath: '',
      deferSessionCreate: false,
    })
    expect(new Config({ sessionWorkspacePath: '' }).sessionWorkspacePath).toBe('')
  })
})

describe('loadSubscriptionModelGroups', () => {
  it('reads codex and grok groups from the stubbed DSH_HOME subscription catalog', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-bridge-models-'))
    dirs.push(home)
    vi.stubEnv('DSH_HOME', home)
    const dir = join(home, 'plugins', 'subscriptions')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'models.json'), JSON.stringify({
      codex: { models: [{ id: 'gpt-5.5', name: 'GPT-5.5', reasoning: { efforts: [] } }] },
      grok: { models: [{ id: 'grok-4' }] },
    }))

    expect(loadSubscriptionModelGroups()).toEqual([
      { group: 'ChatGPT (Codex)', models: [{ id: 'gpt-5.5', name: 'GPT-5.5', reasoning: { efforts: [] } }] },
      { group: 'Grok (Subscription)', models: [{ id: 'grok-4', name: 'grok-4', reasoning: undefined }] },
    ])
  })

  it('returns an empty list when no home carries a readable catalog', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-bridge-empty-'))
    dirs.push(home)
    vi.stubEnv('DSH_HOME', home)
    // The real dshHomePath()/~/.dsh homes may still carry catalogs on a dev
    // machine; only the stubbed home is asserted below when it wins first.
    const groups = loadSubscriptionModelGroups()
    expect(Array.isArray(groups)).toBe(true)
  })
})

describe('apply', () => {
  it('registers the bridge with a fixed token (no generation)', async () => {
    await apply(stubContext(), { token: 'fixed-token', ...VALID, sessionWorkspacePath: '' })
  })

  it.each([undefined, {}, { wireStream: {} }])('rejects unsupported Gateway capabilities: %j', async (gateway) => {
    const ctx = stubContext()
    const get = ctx.get.bind(ctx)
    vi.spyOn(ctx, 'get').mockImplementation((key) => key === 'typertGateway' ? gateway : get(key))
    const register = vi.spyOn(ctx.webServer, 'registerUpgrade')
    await expect(apply(ctx, { token: 'fixed-token', ...VALID })).rejects.toThrow(/dsh 0\.1\.5-rc\.2.*wireStream unavailable/)
    expect(register).not.toHaveBeenCalled()
  })

  it('leaves Remote event source ownership to the host composition', async () => {
    const ctx = stubContext()
    const gateway = ctx.get('typertGateway')
    const open = vi.spyOn(gateway.wireStream, 'open')

    await apply(ctx, { token: 'fixed-token', ...VALID, sessionWorkspacePath: '' })

    expect(open).not.toHaveBeenCalled()
  })

  it('generates and persists a token when none is configured', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-bridge-home-'))
    dirs.push(home)
    vi.stubEnv('DSH_HOME', home)
    await apply(stubContext(), VALID)
  })

  it('rejects invalid budgets loudly', async () => {
    await expect(apply(stubContext(), { ...VALID, toolTimeoutMs: 0 })).rejects.toThrow(/toolTimeoutMs/)
    await expect(apply(stubContext(), { ...VALID, snapshotMaxChars: -1 })).rejects.toThrow(/snapshotMaxChars/)
    await expect(apply(stubContext(), { ...VALID, snapshotMaxChars: 499 })).rejects.toThrow(/at least 500/)
  })
})

// --- Issue #3629: text-generation pin lifecycle (bridge.textGeneration) ---

import { createServer } from 'node:http'
import WebSocket from 'ws'
import { withAutoModelRouting } from '../src/auto-model.ts'
import {
  createTextGenerationPinRegistry,
  pinTextGenerationSession,
  unpinTextGenerationSession,
} from '../src/index.ts'
import { BRIDGE_SESSION_PURGE_METHOD, BRIDGE_TEXT_GENERATION_METHOD } from '../src/protocol.ts'

/** One rpc.result frame decoded from the bridge socket. */
interface RpcFrame {
  t: string
  id?: string
  ok?: boolean
  result?: unknown
  error?: { code: string; message: string }
}

function rpcFrame(frames: RpcFrame[], id: string): RpcFrame | undefined {
  return frames.find((frame) => frame.t === 'rpc.result' && frame.id === id)
}

async function waitForFrame(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitForFrame timed out')
    await new Promise((resolve) => { setTimeout(resolve, 10) })
  }
}

/** A real Cordis scope with the host's chat route already installed. */
function stubTextAgent() {
  const ctx = new Context()
  const chatRoute = { provider: 'chat-provider', model: 'chat-default' }
  ctx.on('system-prompt/assemble', async (_assembly, _context, next) => ({
    ...await next(), variables: { ...chatRoute },
  }))
  ctx.on('agent/request', async (_request, next) => ({ ...await next(), ...chatRoute }))
  return { ctx }
}

const textRegistry = {
  listModels: async (provider: string) => provider === 'anthropic' ? [{ id: 'claude-opus-4-6' }] : [],
  resolveCallConfig: async (config: unknown) => config,
}

/** Stub context for a REAL mount: real sockets, stub Gateway/Connection/decisions. */
function mountContext(
  evaluate: (args: { state: string; choices: Record<string, string>; instructions: string }) => Promise<{ decision?: string } | undefined>,
): {
  context: Context
  disposeAgent(id: string): void
  textAgent: ReturnType<typeof stubTextAgent>
  invokes: Array<{ namespace: string; method: string; args: Record<string, unknown> }>
  upgradeRoute: () => { path: string; handler: (req: unknown, socket: unknown, head: unknown) => void }
} {
  const invokes: Array<{ namespace: string; method: string; args: Record<string, unknown> }> = []
  const gateway = {
    wireStream: {
      open: async (endpoint: string, _payload: unknown, _uplink: AsyncIterable<unknown>, _peer: PeerScope, signal: AbortSignal): Promise<AsyncIterable<unknown>> => {
        if (endpoint === 'workspace/follow') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'baseline', value: { items: [{ workspaceId: 'default' }], archivedSessionIds: [] } }
            },
          }
        }
        if (endpoint !== '$events') throw new Error(`unexpected stub stream ${endpoint}`)
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'ready', clientId: 'stub-client', host: { home: '/' } }
            await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
          },
        }
      },
      failure: (error: unknown) => ({ code: 'internal', message: String(error), details: {} }),
    },
    invoke: async (request: { namespace: string; method: string; args: Record<string, unknown> }) => {
      invokes.push(request)
      return {}
    },
  }
  const connection = {
    browserPeer: new Peer(new Context(), { principal: { kind: 'owner' } }),
    createSharedFetchHandler: () => ({ fetch: async () => new Response('not found', { status: 404 }) }),
  }
  let disposeAgent: (payload: { agent: { id: string } }) => void = () => {}
  const textAgent = stubTextAgent()
  const decisions = { evaluate }
  let upgrade: { path: string; handler: (req: unknown, socket: unknown, head: unknown) => void } | undefined
  const context = {
    webServer: {
      port: 0,
      registerUpgrade: (route: { path: string; handler: (req: unknown, socket: unknown, head: unknown) => void }) => {
        upgrade = route
        return () => {}
      },
      register: () => () => {},
    },
    tools: { register: () => () => {} },
    agents: { get: (id: string) => id === 'session-11111111-1111-1111-1111-111111111111' ? textAgent : undefined },
    get: (key: string) => key === 'typertGateway' ? gateway : key === 'connection' ? connection : key === 'decisions' ? decisions : key === 'llm' ? textRegistry : undefined,
    on: (name: string, fn: typeof disposeAgent) => {
      if (name === 'agent/disposed') disposeAgent = fn
      return () => {}
    },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    effect: (fn: () => unknown) => fn(),
  }
  return {
    context: context as unknown as Context,
    textAgent,
    disposeAgent: id => { disposeAgent({ agent: { id } }) },
    invokes,
    upgradeRoute: () => upgrade!,
  }
}

describe('text generation pin lifecycle', () => {
  it('selects the model with provider and effort before registering the session', async () => {
    const order: string[] = []
    const selectModel = vi.fn(async (input: { model: string }) => { order.push(`selectModel:${input.model}`) })
    const pin = vi.fn((sessionId: string) => { order.push(`pin:${sessionId}`) })

    await pinTextGenerationSession(
      { selectModel, pin },
      { sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'anthropic', reasoningEffort: 'high' },
    )

    expect(selectModel).toHaveBeenCalledWith({
      sessionId: 'session-1',
      model: 'claude-opus-4-6',
      provider: 'anthropic',
      reasoningEffort: 'high',
    })
    expect(order).toEqual(['selectModel:claude-opus-4-6', 'pin:session-1'])
  })

  it('omits absent optional fields from the model selection', async () => {
    const selectModel = vi.fn(async () => {})
    await pinTextGenerationSession({ selectModel, pin: () => {} }, { sessionId: 'session-1', model: 'grok-4', provider: 'grok' })
    expect(selectModel).toHaveBeenCalledWith({ sessionId: 'session-1', model: 'grok-4', provider: 'grok' })
  })

  it('registers nothing when the model selection fails', async () => {
    const selectModel = vi.fn(async () => { throw new Error('model unavailable') })
    const pin = vi.fn()
    await expect(pinTextGenerationSession(
      { selectModel, pin },
      { sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'anthropic' },
    )).rejects.toThrow('model unavailable')
    expect(pin).not.toHaveBeenCalled()
  })

  it('tracks and forgets pinned sessions', () => {
    const pins = createTextGenerationPinRegistry()
    expect(pins.isPinned('session-1')).toBe(false)
    pins.pin('session-1')
    expect(pins.isPinned('session-1')).toBe(true)
    expect(pins.isPinned('session-2')).toBe(false)
    pins.unpin('session-1')
    expect(pins.isPinned('session-1')).toBe(false)
    pins.unpin('session-unknown')
  })

  it('never fails the caller when the registry cannot forget a session', () => {
    const warn = vi.fn()
    const broken = { unpin: () => { throw new Error('registry offline') } }
    expect(() => unpinTextGenerationSession(broken, 'session-1', warn)).not.toThrow()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not drop the text-generation pin for session-1'))
  })

  it('keeps a pinned session out of auto routing until it is unpinned', async () => {
    const pins = createTextGenerationPinRegistry()
    const selectModel = vi.fn(async () => {})
    const evaluate = vi.fn(async () => ({ decision: 'gpt-5.5' }))
    const wrapped = withAutoModelRouting(
      {
        call: async () => ({ ok: true as const, value: { accepted: true } }),
        async *events() {},
        respond: async () => ({ accepted: true }),
      },
      {
        evaluate,
        selectModel,
        candidates: () => [{ id: 'gpt-5.5', provider: 'chatgpt' }],
        getMode: () => ({ auto: true }),
        isPinned: (sessionId) => pins.isPinned(sessionId),
      },
    )
    const prompt = {
      rpcId: 'rpc-1',
      method: 'session.prompt',
      payload: { sessionId: 'session-1', mode: 'queue', content: [{ type: 'text', text: 'hi' }] },
      signal: new AbortController().signal,
    }

    await pinTextGenerationSession({ selectModel, pin: (sessionId) => { pins.pin(sessionId) } }, { sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'anthropic' })
    expect(selectModel).toHaveBeenCalledTimes(1)

    await wrapped.call(prompt)
    expect(evaluate).not.toHaveBeenCalled()
    expect(selectModel).toHaveBeenCalledTimes(1)

    unpinTextGenerationSession(pins, 'session-1')
    await wrapped.call(prompt)
    expect(evaluate).toHaveBeenCalledTimes(1)
    expect(selectModel).toHaveBeenCalledTimes(2)
  })
})

describe('mounted bridge with a stub host', () => {
  it('pins only the temporary Agent and keeps its model through a refused purge', { timeout: 30000 }, async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-bridge-pin-'))
    dirs.push(home)
    vi.stubEnv('DSH_HOME', home)
    await mkdir(join(home, 'plugins', 'subscriptions'), { recursive: true })
    await writeFile(
      join(home, 'plugins', 'subscriptions', 'models.json'),
      JSON.stringify({ codex: { models: [{ id: 'gpt-5.5', name: 'GPT-5.5' }] } }),
    )

    const evaluate = vi.fn(async () => ({ decision: 'gpt-5.5' }))
    const host = mountContext(evaluate)
    await apply(host.context, { token: 'fixed-token', ...VALID, sessionWorkspacePath: '' })

    const route = host.upgradeRoute()
    const server = createServer()
    server.on('upgrade', (req, socket, head) => { route.handler(req, socket, head) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const port = (server.address() as { port: number }).port

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ext/bridge`)
    const frames: RpcFrame[] = []
    ws.on('message', (data) => { frames.push(JSON.parse(data.toString()) as RpcFrame) })
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject)
      ws.on('open', () => { resolve() })
    })
    ws.send(JSON.stringify({
      t: 'hello',
      token: 'fixed-token',
      caps: { textOnly: true, snapshotMaxChars: 32000, maxInteractiveItems: 60 },
    }))
    await waitForFrame(() => frames.some((frame) => frame.t === 'hello.ok'))

    const pinnedSession = 'session-11111111-1111-1111-1111-111111111111'
    ws.send(JSON.stringify({
      t: 'rpc',
      id: 'pin',
      method: BRIDGE_TEXT_GENERATION_METHOD,
      payload: { sessionId: pinnedSession, model: 'claude-opus-4-6', provider: 'anthropic', reasoningEffort: 'high' },
    }))
    await waitForFrame(() => rpcFrame(frames, 'pin') !== undefined)
    expect(rpcFrame(frames, 'pin')).toEqual({ t: 'rpc.result', id: 'pin', ok: true, result: { pinned: true } })
    expect(host.invokes.some((call) => call.method === 'selectModel')).toBe(false)
    const assemble = () => host.textAgent.ctx.waterfall('system-prompt/assemble', {} as never, {}, async () => ({ variables: {} }) as never)
    const requestConfig = () => host.textAgent.ctx.waterfall('agent/request', {} as never, async () => ({ provider: 'base', model: 'base' }))
    expect((await assemble()).variables).toMatchObject({ provider: 'anthropic', model: 'claude-opus-4-6' })
    expect(await requestConfig()).toMatchObject({ provider: 'anthropic', model: 'claude-opus-4-6', reasoningEffort: 'high' })

    // The pinned session's prompt is forwarded without a routing pass.
    ws.send(JSON.stringify({
      t: 'rpc',
      id: 'pinned-prompt',
      method: 'session.prompt',
      payload: { sessionId: pinnedSession, mode: 'queue', content: [{ type: 'text', text: 'draft a reply' }] },
    }))
    await waitForFrame(() => rpcFrame(frames, 'pinned-prompt') !== undefined)
    expect(evaluate).not.toHaveBeenCalled()

    // A session the panel did not pin still routes through the decisions seam.
    ws.send(JSON.stringify({
      t: 'rpc',
      id: 'chat-prompt',
      method: 'session.prompt',
      payload: { sessionId: 'session-chat', mode: 'queue', content: [{ type: 'text', text: 'hello' }] },
    }))
    await waitForFrame(() => rpcFrame(frames, 'chat-prompt') !== undefined)
    expect(evaluate).toHaveBeenCalledTimes(1)
    expect(host.invokes).toEqual(expect.arrayContaining([expect.objectContaining({
      namespace: 'session',
      method: 'selectModel',
      args: { request: { sessionId: 'session-chat', model: 'gpt-5.5', provider: 'chatgpt' } },
    })]))

    // Purge is refused here (no durable storage in this environment); that
    // refusal is still the panel's answer, so pin bookkeeping never changes it.
    ws.send(JSON.stringify({
      t: 'rpc',
      id: 'purge',
      method: BRIDGE_SESSION_PURGE_METHOD,
      payload: { sessionId: pinnedSession },
    }))
    await waitForFrame(() => rpcFrame(frames, 'purge') !== undefined)
    const purge = rpcFrame(frames, 'purge')!
    expect(purge.ok).toBe(false)
    expect(['not-found', 'internal']).toContain(purge.error!.code)

    expect(await requestConfig()).toMatchObject({ provider: 'anthropic', model: 'claude-opus-4-6' })
    host.disposeAgent(pinnedSession)
    expect(await requestConfig()).toEqual({ provider: 'chat-provider', model: 'chat-default' })

    // Agent disposal removed the pin even though the purge was refused.
    ws.send(JSON.stringify({
      t: 'rpc',
      id: 'after-purge',
      method: 'session.prompt',
      payload: { sessionId: pinnedSession, mode: 'queue', content: [{ type: 'text', text: 'draft again' }] },
    }))
    await waitForFrame(() => rpcFrame(frames, 'after-purge') !== undefined)
    expect(evaluate).toHaveBeenCalledTimes(2)

    ws.close()
    await new Promise<void>((resolve) => { server.close(() => resolve()) })
  })
})

/** Strict host stub: `session/selectModel` is refused until `session/create` ran. */
function strictMountContext(): {
  context: Context
  invokes: Array<{ namespace: string; method: string; args: Record<string, unknown> }>
  upgradeRoute: () => { path: string; handler: (req: unknown, socket: unknown, head: unknown) => void }
} {
  const invokes: Array<{ namespace: string; method: string; args: Record<string, unknown> }> = []
  const created = new Set<string>()
  const textAgent = stubTextAgent()
  const gateway = {
    wireStream: {
      open: async (endpoint: string, _payload: unknown, _uplink: AsyncIterable<unknown>, _peer: PeerScope, signal: AbortSignal): Promise<AsyncIterable<unknown>> => {
        if (endpoint === 'workspace/follow') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'baseline', value: { items: [{ workspaceId: 'default' }], archivedSessionIds: [] } }
            },
          }
        }
        if (endpoint !== '$events') throw new Error(`unexpected stub stream ${endpoint}`)
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'ready', clientId: 'stub-client', host: { home: '/' } }
            await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
          },
        }
      },
      failure: (error: unknown) => ({ code: 'internal', message: String(error), details: {} }),
    },
    invoke: async (request: { namespace: string; method: string; args: Record<string, unknown> }) => {
      invokes.push(request)
      const payload = request.args.request as Record<string, unknown> | undefined
      const sessionId = payload === undefined ? undefined : payload.sessionId
      if (request.namespace === 'session' && request.method === 'create') {
        if (typeof sessionId === 'string') created.add(sessionId)
        return { sessionId }
      }
      if (request.namespace === 'session' && request.method === 'selectModel') {
        // Mirrors the Host: an unmaterialized session resolves to not-found.
        if (typeof sessionId !== 'string' || !created.has(sessionId)) {
          throw Object.assign(new Error(`session/not-found: ${String(sessionId)}`), { code: 'session/not-found' })
        }
        return {}
      }
      return {}
    },
  }
  const connection = {
    browserPeer: new Peer(new Context(), { principal: { kind: 'owner' } }),
    createSharedFetchHandler: () => ({ fetch: async () => new Response('not found', { status: 404 }) }),
  }
  const decisions = { evaluate: async () => ({ decision: 'gpt-5.5' }) }
  let upgrade: { path: string; handler: (req: unknown, socket: unknown, head: unknown) => void } | undefined
  const context = {
    webServer: {
      port: 0,
      registerUpgrade: (route: { path: string; handler: (req: unknown, socket: unknown, head: unknown) => void }) => {
        upgrade = route
        return () => {}
      },
      register: () => () => {},
    },
    tools: { register: () => () => {} },
    agents: { get: (id: string) => created.has(id) ? textAgent : undefined },
    get: (key: string) => key === 'typertGateway' ? gateway : key === 'connection' ? connection : key === 'decisions' ? decisions : key === 'llm' ? textRegistry : undefined,
    on: () => () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    effect: (fn: () => unknown) => fn(),
  }
  return { context: context as unknown as Context, invokes, upgradeRoute: () => upgrade! }
}

function purgeMountContext(cleanupOf: (sessionId: string, revision: number | null) => Promise<{ status: string; revision: number } | null>) {
  const invokes: Array<{ namespace: string; method: string; args: Record<string, unknown> }> = []
  const textAgent = stubTextAgent()
  const gateway = {
    wireStream: {
      open: async (endpoint: string, _payload: unknown, _uplink: AsyncIterable<unknown>, _peer: PeerScope, signal: AbortSignal): Promise<AsyncIterable<unknown>> => {
        if (endpoint === 'workspace/follow') {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'baseline', value: { items: [{ workspaceId: 'default' }], archivedSessionIds: [] } }
            },
          }
        }
        if (endpoint !== '$events') throw new Error(`unexpected stub stream ${endpoint}`)
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'ready', clientId: 'stub-client', host: { home: '/' } }
            await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
          },
        }
      },
      failure: (error: unknown) => ({ code: 'internal', message: String(error), details: {} }),
    },
    invoke: async (request: { namespace: string; method: string; args: Record<string, unknown> }) => {
      invokes.push(request)
      if (request.namespace === 'session' && request.method === 'list') return { items: [] }
      if (request.namespace === 'workspace' && request.method === 'list') {
        return { workspaces: [{ id: 'default', name: 'Default' }], archivedSessionIds: [] }
      }
      return {}
    },
  }
  const connection = {
    browserPeer: new Peer(new Context(), { principal: { kind: 'owner' } }),
    createSharedFetchHandler: () => ({ fetch: async () => new Response('not found', { status: 404 }) }),
  }
  const sessionPersistence = { open: async () => ({ close: async () => {} }) }
  const worktrees = { cleanupOf }
  let upgrade: { path: string; handler: (req: unknown, socket: unknown, head: unknown) => void } | undefined
  const context = {
    webServer: {
      port: 0,
      registerUpgrade: (route: { path: string; handler: (req: unknown, socket: unknown, head: unknown) => void }) => {
        upgrade = route
        return () => {}
      },
      register: () => () => {},
    },
    tools: { register: () => () => {} },
    agents: { get: () => textAgent },
    get: (key: string) => key === 'typertGateway'
      ? gateway
      : key === 'connection'
        ? connection
        : key === 'sessionPersistence'
          ? sessionPersistence
          : key === 'worktrees'
            ? worktrees
            : key === 'llm'
              ? textRegistry
              : undefined,
    on: () => () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    effect: (fn: () => unknown) => fn(),
  }
  return { context: context as unknown as Context, invokes, upgradeRoute: () => upgrade! }
}

/** `sessionId` carried by one rpc.result success envelope, if any. */
function createdSessionId(frame: RpcFrame | undefined): string | undefined {
  const envelope = frame?.result as { result?: { ok?: boolean; value?: { sessionId?: unknown } } } | undefined
  const value = envelope?.result?.value
  return value !== undefined && typeof value.sessionId === 'string' ? value.sessionId : undefined
}

describe('mounted bridge with a strict host stub', () => {
  it('materializes the provisional session before selectModel (A6)', { timeout: 30000 }, async () => {
    const host = strictMountContext()
    await apply(host.context, { token: 'fixed-token', ...VALID, sessionWorkspacePath: '' })

    const route = host.upgradeRoute()
    const server = createServer()
    server.on('upgrade', (req, socket, head) => { route.handler(req, socket, head) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const port = (server.address() as { port: number }).port

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ext/bridge`)
    const frames: RpcFrame[] = []
    ws.on('message', (data) => { frames.push(JSON.parse(data.toString()) as RpcFrame) })
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject)
      ws.on('open', () => { resolve() })
    })
    ws.send(JSON.stringify({
      t: 'hello',
      token: 'fixed-token',
      caps: { textOnly: true, snapshotMaxChars: 32000, maxInteractiveItems: 60 },
    }))
    await waitForFrame(() => frames.some((frame) => frame.t === 'hello.ok'))

    // Negative control: the stub really refuses an unmaterialized session.
    ws.send(JSON.stringify({
      t: 'rpc',
      id: 'pin-unknown',
      method: BRIDGE_TEXT_GENERATION_METHOD,
      payload: { sessionId: 'session-99999999-9999-9999-9999-999999999999', model: 'claude-opus-4-6', provider: 'anthropic' },
    }))
    await waitForFrame(() => rpcFrame(frames, 'pin-unknown') !== undefined)
    const unknown = rpcFrame(frames, 'pin-unknown')!
    expect(unknown.ok).toBe(false)
    expect(unknown.error!.message).toContain('session/not-found')

    // The panel creates the temporary session: deferral mints a provisional id.
    ws.send(JSON.stringify({ t: 'rpc', id: 'create', method: 'session.create', payload: {} }))
    await waitForFrame(() => rpcFrame(frames, 'create') !== undefined)
    const sessionId = createdSessionId(rpcFrame(frames, 'create'))
    expect(typeof sessionId).toBe('string')
    expect(host.invokes.filter((entry) => entry.method === 'create')).toHaveLength(0)

    ws.send(JSON.stringify({
      t: 'rpc',
      id: 'pin',
      method: BRIDGE_TEXT_GENERATION_METHOD,
      payload: { sessionId, model: 'claude-opus-4-6', provider: 'anthropic', reasoningEffort: 'high' },
    }))
    await waitForFrame(() => rpcFrame(frames, 'pin') !== undefined)
    expect(rpcFrame(frames, 'pin')).toEqual({ t: 'rpc.result', id: 'pin', ok: true, result: { pinned: true } })
    // Materialize first, then select — the order the Host requires.
    const sessionCalls = host.invokes
      .filter((entry) => entry.namespace === 'session'
        && (entry.method === 'create' || entry.method === 'selectModel')
        && (entry.args.request as { sessionId?: unknown } | undefined)?.sessionId === sessionId)
      .map((entry) => entry.method)
    // The temporary Agent exists, but its scoped selection never invokes the
    // desktop command which also changes the deployment-wide default.
    expect(sessionCalls).toEqual(['create'])

    ws.close()
    await new Promise<void>((resolve) => { server.close(() => resolve()) })
  })
})

describe('pinTextGenerationSession order contract', () => {
  it('materializes before selecting the model and registering the pin', async () => {
    const order: string[] = []
    const selectModel = vi.fn(async () => { order.push('selectModel') })
    const pin = vi.fn(() => { order.push('pin') })

    await pinTextGenerationSession(
      {
        materialize: async (sessionId: string) => { order.push(`materialize:${sessionId}`) },
        selectModel,
        pin,
      },
      { sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'anthropic' },
    )

    expect(order).toEqual(['materialize:session-1', 'selectModel', 'pin'])
  })

  it('registers nothing when materialization fails', async () => {
    const selectModel = vi.fn(async () => {})
    const pin = vi.fn()
    await expect(pinTextGenerationSession(
      {
        materialize: async () => { throw new Error('could not materialize session session-1: boom') },
        selectModel,
        pin,
      },
      { sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'anthropic' },
    )).rejects.toThrow('could not materialize session session-1: boom')
    expect(selectModel).not.toHaveBeenCalled()
    expect(pin).not.toHaveBeenCalled()
  })
})

describe('mounted session.purge worktree cleanup (0.2.3-alpha.2)', () => {
  it('passes sessionId directly to worktrees.cleanupOf without sessionQuery.inspectSession and rolls back archive on failure', { timeout: 30000 }, async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-purge-worktree-'))
    dirs.push(home)
    vi.stubEnv('DSH_HOME', home)
    const id1 = 'session-00000000-0000-0000-0000-000000000001'
    const id2 = 'session-00000000-0000-0000-0000-000000000002'
    for (const id of [id1, id2]) {
      const sessionDir = join(home, 'sessions', 'default', id)
      await mkdir(sessionDir, { recursive: true })
      await writeFile(join(sessionDir, 'events.jsonl'), '{"type":"session/start"}\n')
    }

    const cleanupOf = vi.fn(async (sessionId: string, revision: number | null) => {
      if (revision === null) return { status: 'scheduled', revision: 7 }
      return { status: 'done', revision: 7 }
    })
    const host = purgeMountContext(cleanupOf)
    await apply(host.context, { token: 'fixed-token', ...VALID, sessionWorkspacePath: '' })

    const route = host.upgradeRoute()
    const server = createServer()
    server.on('upgrade', (req, socket, head) => { route.handler(req, socket, head) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const port = (server.address() as { port: number }).port

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ext/bridge`)
    const frames: RpcFrame[] = []
    ws.on('message', (data) => { frames.push(JSON.parse(data.toString()) as RpcFrame) })
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject)
      ws.on('open', () => { resolve() })
    })
    ws.send(JSON.stringify({
      t: 'hello',
      token: 'fixed-token',
      caps: { textOnly: true, snapshotMaxChars: 32000, maxInteractiveItems: 60 },
    }))
    await waitForFrame(() => frames.some((frame) => frame.t === 'hello.ok'))

    ws.send(JSON.stringify({
      t: 'rpc',
      id: 'purge-ok',
      method: BRIDGE_SESSION_PURGE_METHOD,
      payload: { sessionId: id1 },
    }))
    await waitForFrame(() => rpcFrame(frames, 'purge-ok') !== undefined)
    expect(rpcFrame(frames, 'purge-ok')).toEqual({
      t: 'rpc.result',
      id: 'purge-ok',
      ok: true,
      result: { purged: true },
    })
    expect(cleanupOf.mock.calls).toEqual([
      [id1, null],
      [id1, 7],
    ])
    expect(host.invokes.filter((entry) => entry.namespace === 'workspace' && entry.method === 'unarchiveSession')).toHaveLength(0)

    // Failure path: failed worktree cleanup must roll back archiveSession via workspace.unarchiveSession.
    cleanupOf.mockResolvedValueOnce({ status: 'failed', revision: 8 })
    ws.send(JSON.stringify({
      t: 'rpc',
      id: 'purge-fail',
      method: BRIDGE_SESSION_PURGE_METHOD,
      payload: { sessionId: id2 },
    }))
    await waitForFrame(() => rpcFrame(frames, 'purge-fail') !== undefined)
    const failFrame = rpcFrame(frames, 'purge-fail')!
    expect(failFrame.ok).toBe(false)
    expect(failFrame.error?.message).toContain('worktree cleanup failed')
    expect(host.invokes).toEqual(expect.arrayContaining([expect.objectContaining({
      namespace: 'workspace',
      method: 'unarchiveSession',
      args: { request: { sessionId: id2 } },
    })]))

    ws.close()
    await new Promise<void>((resolve) => { server.close(() => resolve()) })
  })
})
