import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createContextRuntime } from './context-runtime.js'
import { BOTS_SOURCE_KIND, HANDOFF_ACK } from './delivery.js'
import { install as installParts } from './parts.js'

test('M4 parts compaction hook disables auto/manual DSH compaction, routes summarize to writeCheckpoint, and restores cleanly on close', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-parts-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))

  const originalIfNeeded = async target => ({ original: true, sid: target.session.id })
  const originalNow = async target => ({ manual: true, sid: target.session.id })
  const originalSummarize = async () => ({ summary: [{ type: 'text', text: 'orig' }] })
  const sharedEngine = {
    compactIfNeeded: originalIfNeeded,
    compactNow: originalNow,
    compactRegion: async () => ({ ok: true }),
    summarize: originalSummarize,
  }

  const auxCalls = []
  const zeroHandlers = []
  const renewed = []
  const listeners = new Map()
  const prunerCalls = []

  const bridge = {
    async resolveModelInfo() {
      return { context: { contextWindow: 80_000 }, defaultMaxTokens: 4096, reasoning: { efforts: [{ id: 'off' }] } }
    },
    async completeAuxiliary(opts) {
      auxCalls.push(opts)
      return {
        text: '## Goals\nFinish parity.\n\n## Progress\nStep 1 done.\n\n## Next step\nVerify tests.',
        blocks: [{ type: 'text', text: 'Checkpoint summary text' }],
        finish: { kind: 'stop' },
        usage: { outputTokens: 42 },
      }
    },
    registerZeroLlmInterceptor(predicate, fixedReply) {
      zeroHandlers.push({ predicate, fixedReply })
      return () => {}
    },
  }

  const botSession = {
    id: 'bot-s1',
    seq: 4,
    header: { id: 'bot-s1', cwd: rootDir },
    requestHeader: () => ({ config: { provider: 'mock', model: 'm1', maxTokens: 4096 } }),
    deriveMessages: () => [
      { role: 'user', content: [{ type: 'text', text: 'Check repo' }], source: { kind: 'user' } },
      { role: 'assistant', content: [{ type: 'tool-call', name: 'read_file', arguments: { path: 'a.js' } }, { type: 'text', text: 'Checking' }] },
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'file contents' }] },
    ],
    eventAt: seq => (seq === 1 ? { type: 'turn/start', seq: 1 } : { type: 'assistant/message', seq }),
    surface: { nodes: [2, 3] },
    append() { return { seq: 4 } },
  }
  const projectSession = {
    id: 'proj-s1',
    seq: 1,
    header: { id: 'proj-s1', cwd: rootDir },
    deriveMessages: () => [],
  }
  const botAgent = { id: 'bot-s1', sessionId: 'bot-s1', status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: botSession, async runMaintenance(fn) { return fn(new AbortController().signal) } }
  const projectAgent = { id: 'proj-s1', sessionId: 'proj-s1', status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: projectSession }

  const ctx = {
    get: name => (
      name === 'compaction' ? sharedEngine
        : name === 'omnimuxBotLlmBridge' ? bridge
          : name === 'toolResultPruner' ? { pruneSession(sess) { prunerCalls.push(sess.id); return { pruned: [{ seq: 2 }] } } }
            : name === 'agents' ? { turnBoundaryOf: () => ({ openTurnStartSeq: 1 }) }
              : name === 'tokenMeter' ? { measure: () => ({ totalTokens: 20_000, nodes: [] }), estimateMessage: m => Math.ceil(JSON.stringify(m).length / 4) }
                : undefined
    ),
    logger: { info() {}, warn() {} },
    sessions: { async flush() { return true } },
    workspaceRegistry: { async archiveSession() {}, async unarchiveSession() {} },
    on(event, fn) {
      const set = listeners.get(event) ?? new Set()
      listeners.set(event, set)
      set.add(fn)
      return () => set.delete(fn)
    },
  }

  const state = { bots: { b1: { id: 'b1', name: 'Alpha', sessionId: 'bot-s1', segments: [], tasks: [], createdAt: 1000 } }, rooms: {}, switching: {}, contextParts: {} }
  const createdSessions = []
  const deliveries = []
  const rt = {
    ctx,
    config: {},
    home: rootDir,
    state,
    readOnly: () => undefined,
    load: async () => {},
    save: async () => {},
    warn() {},
    botOf: id => state.bots[id],
    roomOf: id => state.rooms[id],
    selfOf: sid => (sid === 'bot-s1' || sid === 'bot-s2' ? 'b1' : undefined),
    isBotSession: sid => sid === 'bot-s1' || sid === 'bot-s2',
    chatOf: () => 'bot-s1',
    workDirOf: () => rootDir,
    createSession: async (title) => { createdSessions.push(title); return 'bot-s2' },
    chatOwners: new Map([['bot-s1', 'b1']]),
    groupOwners: new Map(),
    roomOwners: new Map(),
    taskOwners: new Map(),
    pastOwners: new Map(),
    eventsBackwards: async function* (sid) {
      if (sid === 'bot-s1') {
        yield { seq: 3, time: 3000, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Done reading a.js' }] } } }
        yield { seq: 1, time: 1000, type: 'user/message', data: { content: [{ type: 'text', text: 'Inspect a.js' }], source: { kind: 'user' } } }
      }
    },
    renewMemory: sid => renewed.push(sid),
  }

  // Intercept deliverPrompt via ctx.sessionController
  ctx.sessionController = {
    resolveAgent: async sid => ({ agent: sid === 'bot-s2' ? { id: 'bot-s2', sessionId: 'bot-s2', status: 'idle', inbox: { nextTurn: [], nextStep: [] } } : botAgent }),
    prompt: async req => { deliveries.push(req); return { accepted: true } },
  }

  rt.contextRuntime = createContextRuntime(ctx, { getState: () => state, botOf: id => state.bots[id] })
  const parts = installParts(rt)

  // Lazy adoption on agent/created
  for (const fn of listeners.get('agent/created') ?? []) fn({ agent: botAgent })

  // Non-Bot project session compaction remains untouched; Bot session auto-compaction returns null & manual /compact rejects
  assert.deepEqual(await sharedEngine.compactIfNeeded(projectAgent, 'auto'), { original: true, sid: 'proj-s1' })
  assert.equal(await sharedEngine.compactIfNeeded(botAgent, 'auto'), null)
  await assert.rejects(() => sharedEngine.compactNow(botAgent), /makes room on its own/)

  // Summarize routes through writeCheckpoint -> completeAuxiliary with serialized tool blocks
  const ck = await sharedEngine.summarize({ messages: botSession.deriveMessages() }, botAgent, new AbortController().signal)
  assert.match(ck.summary[0].text, /\[Checkpoint 1\]/)
  assert.equal(auxCalls.length, 1)
  assert.equal(auxCalls[0].purpose, 'compaction')
  assert.equal(auxCalls[0].tools, undefined)

  // Prune tool results runs cleanly through toolResultPruner
  const pruned = await parts.pruneToolResults(botAgent, { inTurn: false })
  assert.equal(pruned.pruned, 1)
  assert.deepEqual(prunerCalls, ['bot-s1'])

  // Condense bumps context epoch + calls renewMemory
  const condensed = await parts.condense(botAgent, { check: 30_000, hard: 60_000, usable: 70_000 }, { inTurn: false })
  assert.equal(condensed, true)
  assert.ok(renewed.includes('bot-s1'))
  assert.equal(rt.contextRuntime.epochOf('bot-s1'), 1)

  // Zero-LLM HANDOFF_ACK predicate matches bare handoff and skips normal user/resume messages without mutating options
  assert.equal(zeroHandlers.length, 1)
  const bareOpts = Object.freeze({
    sessionId: 'bot-s2',
    messages: Object.freeze([
      Object.freeze({ role: 'user', content: [{ type: 'text', text: '[Handoff]...' }], source: Object.freeze({ kind: BOTS_SOURCE_KIND, handoff: true }) }),
    ]),
  })
  const resumeOpts = Object.freeze({
    sessionId: 'bot-s2',
    messages: Object.freeze([
      Object.freeze({ role: 'user', content: [{ type: 'text', text: '[Handoff]...' }], source: Object.freeze({ kind: BOTS_SOURCE_KIND, handoff: true, resume: true }) }),
    ]),
  })
  assert.equal(zeroHandlers[0].predicate(bareOpts), true)
  assert.equal(zeroHandlers[0].predicate(resumeOpts), false)
  assert.equal(zeroHandlers[0].fixedReply, HANDOFF_ACK)

  // startSwitch creates replacement session, persists segment-notes/<safe>.md, updates segments & delivers [Handoff]
  const switched = await parts.startSwitch(botAgent, { hard: true })
  assert.equal(switched, true)
  assert.equal(state.bots.b1.sessionId, 'bot-s2')
  assert.equal(state.bots.b1.segments.length, 1)
  assert.equal(state.bots.b1.segments[0].hasNote, true)
  assert.equal(existsSync(join(rootDir, 'segment-notes', 'bot-s1.md')), true)
  assert.match(readFileSync(join(rootDir, 'segment-notes', 'bot-s1.md'), 'utf8'), /Finish parity\./)
  assert.ok(deliveries.some(d => d.sessionId === 'bot-s2' && (d.text ?? d.content?.[0]?.text ?? '').includes('[Handoff]')))

  // close() restores original compaction methods cleanly!
  parts.close()
  assert.equal(sharedEngine.compactIfNeeded, originalIfNeeded)
  assert.equal(sharedEngine.compactNow, originalNow)
  assert.equal(sharedEngine.summarize, originalSummarize)
})
