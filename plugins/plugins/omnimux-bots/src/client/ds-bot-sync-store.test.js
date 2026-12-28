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
import { createBotClient } from './store.js'

const events = { subscribe: () => () => {} }
const snapshot = { revision: 1, bots: {}, rooms: {}, mainBotIds: [], sections: [], privateArchives: [], prefs: {} }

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
    external: ['react', 'react/jsx-runtime', 'dsh-ui-kit', 'dsh-ui-kit/button', 'dsh-ui-kit/controls', 'dsh-ui-kit/native-file-picker', '@deepseek-ai/dsh-client-ui-primitives'],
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
      || id === 'dsh-ui-kit/button'
      || id === 'dsh-ui-kit/controls'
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
