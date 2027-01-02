import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { LlmRuntime } from '@deepseek-ai/dsh-llm'
import { AcpCliAdapter } from './acp-cli.js'
import { KNOWN_AGENTS } from './cli-registry.js'

const require = createRequire(import.meta.url)
const llmRequire = createRequire(require.resolve('@deepseek-ai/dsh-llm/package.json'))
const { Context } = llmRequire('@deepseek-ai/cordis')

const DEFAULT_MODEL = 'fixture/default'
const SELECTED_MODEL = 'fixture/target'

async function serveRuntimeFixture() {
  const { createInterface } = await import('node:readline')
  const [defaultModel, targetModel, sessionId] = process.argv.slice(1)
  const input = createInterface({ input: process.stdin })
  let model = defaultModel
  let mode = 'agent'
  let sessionPromptCount = 0

  function send(frame) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
  }

  function configOptions() {
    return [
      {
        id: 'mode',
        category: 'mode',
        type: 'select',
        currentValue: mode,
        options: [{ value: 'agent', name: 'Agent' }, { value: 'plan', name: 'Plan' }],
      },
      {
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: model,
        options: [{ value: defaultModel, name: 'Default' }, { value: targetModel, name: 'Target' }],
      },
    ]
  }

  for await (const line of input) {
    if (!line.trim()) continue
    const frame = JSON.parse(line)
    if (frame.method === 'initialize') {
      send({ id: frame.id, result: { protocolVersion: 1, agentCapabilities: { session: { resume: {} } } } })
    } else if (frame.method === 'session/new') {
      send({ id: frame.id, result: { sessionId, configOptions: configOptions() } })
    } else if (frame.method === 'session/set_config_option') {
      if (frame.params?.configId === 'mode') mode = frame.params.value
      if (frame.params?.configId === 'model') model = frame.params.value
      send({ id: frame.id, result: { configOptions: configOptions() } })
    } else if (frame.method === 'session/prompt') {
      sessionPromptCount += 1
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: JSON.stringify({ sessionId, sessionPromptCount }) },
          },
        },
      })
      send({ id: frame.id, result: { stopReason: 'end_turn' } })
    } else if (frame.method === 'session/close') {
      send({ id: frame.id, result: {} })
    } else if (frame.id !== undefined) {
      send({ id: frame.id, error: { code: -32601, message: 'Unsupported' } })
    }
  }
}

async function collect(iterable) {
  let text = ''
  let finish = null
  for await (const chunk of iterable) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'finish') finish = chunk.reason
  }
  return { text, finish }
}

async function waitExited(child, timeoutMs = 2000) {
  const start = Date.now()
  while (child.exitCode === null && child.signalCode === null && Date.now() - start < timeoutMs) {
    await delay(20)
  }
  return child.exitCode !== null || child.signalCode !== null
}

test('category 6: real @deepseek-ai/dsh-llm LlmRuntime preserves context.contextWindow and isolates compaction calls', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-cat6-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const antigravity = KNOWN_AGENTS.find((agent) => agent.id === 'antigravity')
  const script = `(${serveRuntimeFixture.toString()})()`
  const recorded = { spawnCount: 0, children: [] }
  const adapter = new AcpCliAdapter({
    spec: { name: antigravity.name, ...antigravity.acp },
    stateDir,
    listModels: async () => [{ id: DEFAULT_MODEL, name: 'Default' }, { id: SELECTED_MODEL, name: 'Target' }],
    resolveCommand: async () => ({ bin: process.execPath, env: { PATH: process.env.PATH || '' } }),
    spawnProcess: (_bin, _args, options) => {
      recorded.spawnCount += 1
      const child = spawn(process.execPath, ['-e', script, DEFAULT_MODEL, SELECTED_MODEL, `runtime-sess-${recorded.spawnCount}`], options)
      recorded.children.push(child)
      return child
    },
  })
  t.after(() => adapter.dispose())

  const ctx = new Context()
  const fiber = ctx.plugin(LlmRuntime)
  await fiber
  t.after(async () => {
    await fiber.dispose()
  })
  ctx.llm.registerAdapter([antigravity.acp.providerId], adapter)

  const info = await ctx.llm.resolveModelInfo(antigravity.acp.providerId, SELECTED_MODEL)
  assert.deepEqual(info.context, { contextWindow: antigravity.acp.defaultContextWindow })

  const turn1 = await collect(ctx.llm.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'dsh-live-compaction',
    messages: [{ id: 'u1', role: 'user', content: [{ type: 'text', text: 'Main turn 1' }] }],
  }))
  assert.deepEqual(turn1.finish, { kind: 'stop' })
  const mainReport1 = JSON.parse(turn1.text)
  assert.equal(recorded.spawnCount, 1)

  const compaction = await collect(ctx.llm.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'dsh-live-compaction',
    purpose: 'compaction',
    maxTokens: 2048,
    messages: [
      { id: 'cu1', role: 'user', content: [{ type: 'text', text: 'Old context' }] },
      { id: 'ca1', role: 'assistant', source: { kind: 'model', provider: antigravity.acp.providerId, model: SELECTED_MODEL }, content: [{ type: 'text', text: 'Old reply' }] },
      { id: 'cu2', role: 'user', content: [{ type: 'text', text: 'Summarize' }] },
    ],
  }))
  assert.deepEqual(compaction.finish, { kind: 'stop' })
  assert.equal(recorded.spawnCount, 2)
  assert.equal(await waitExited(recorded.children[1]), true)

  const turn2 = await collect(ctx.llm.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'dsh-live-compaction',
    messages: [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: 'Main turn 1' }] },
      { id: 'a1', role: 'assistant', source: { kind: 'model', provider: antigravity.acp.providerId, model: SELECTED_MODEL }, content: [{ type: 'text', text: turn1.text }] },
      { id: 'u2', role: 'user', content: [{ type: 'text', text: 'Main turn 2' }] },
    ],
  }))
  const mainReport2 = JSON.parse(turn2.text)
  assert.equal(recorded.spawnCount, 2)
  assert.equal(mainReport2.sessionId, mainReport1.sessionId)
  assert.equal(mainReport2.sessionPromptCount, 2)

  const overflow = await collect(ctx.llm.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'dsh-live-compaction',
    purpose: 'compaction',
    maxTokens: 2048,
    messages: [{ id: 'ov1', role: 'user', content: [{ type: 'text', text: 'Z'.repeat(190 * 1024) }] }],
  }))
  assert.equal(overflow.finish?.kind, 'error')
  assert.equal(overflow.finish?.failure?.code, 'CONTEXT_WINDOW_EXCEEDED')
})
