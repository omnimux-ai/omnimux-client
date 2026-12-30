import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { READ_ONLY_BOUNDARY_HEADING } from '../templates.js'
import { BOTS_SOURCE_KIND } from './delivery.js'
import { createFirstRunTracker, isCleanFirstRunTurnEnd, isKickoffOrInternalUserMessage } from './first-run.js'
import { handleRosterWrite } from './http/rosterRoutes.js'
import { mountBotPrompts } from './prompt.js'
import { createRosterService } from './roster.js'
import { createRuntimeConfig } from './runtime-config.js'
import { INITIAL_STATE, parseInput } from './state.js'

function makeHostFixture(t, { deliverImpl } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'omx-first-run-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const teamDir = join(root, 'team')
  const dshHome = join(root, 'dsh')
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(dshHome, { recursive: true })

  let state = structuredClone(INITIAL_STATE)
  let seq = 0
  const delivered = []
  const agents = new Map()
  const warnings = []

  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => ({ id }) },
    workspaceRegistry: {
      ...workspaceRegistryFixture({ 'ws-team': teamDir }),
      archiveSession: async () => {},
    },
    sessionController: {
      rename: async () => {},
      cancel: async () => {},
      selectModel: async sel => ({ selected: sel }),
    },
  }

  const runtimeConfig = createRuntimeConfig(ctx, { getState: () => state })
  const roster = createRosterService(ctx, {
    getState: () => state,
    commitState: async (next) => { state = structuredClone(next) },
    runtimeConfig,
    getTeamDir: () => teamDir,
    getDataRoots: () => [dshHome],
    provisionSession: async (_ctx, req) => {
      agents.set(req.sessionId, { id: req.sessionId, cancel() {}, whenIdle: async () => {} })
      return () => undefined
    },
    deliverMessage: async (msg) => {
      delivered.push(msg)
      if (deliverImpl) return deliverImpl(msg, delivered.length)
    },
    mintId: prefix => `${prefix}-${++seq}`,
    warn: (...args) => warnings.push(args),
  })

  return { ctx, roster, delivered, warnings, getState: () => state }
}

test('createBot without firstRun or templateId preserves legacy delivery contract', async t => {
  const f = makeHostFixture(t)
  const bare = await f.roster.createBot({ name: 'BareBot', workspaceId: 'ws-team' })
  assert.equal(bare.firstRun, undefined)
  assert.equal(bare.firstRunKickoff, undefined)
  assert.equal(bare.templateId, undefined)
  assert.equal(f.delivered.length, 0)

  const briefed = await f.roster.createBot({ name: 'BriefedBot', workspaceId: 'ws-team', brief: 'Handle docs' })
  assert.equal(briefed.firstRun, undefined)
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0].source, undefined)
  assert.match(f.delivered[0].text, /Handle docs/)
})

test('template creation applies defaults, boundary section, firstRun kickoff, and rejects unknown templateId', async t => {
  const f = makeHostFixture(t)
  await assert.rejects(
    () => f.roster.createBot({ name: 'BadTpl', workspaceId: 'ws-team', templateId: 'no-such-template' }),
    { code: 'invalid' },
  )
  assert.equal(f.delivered.length, 0)

  const bot = await f.roster.createBot({
    name: '爆款脚本编导',
    workspaceId: 'ws-team',
    templateId: 'viral-script-editor',
    firstRun: true,
    readOnlyStart: true,
  })
  assert.equal(bot.templateId, 'viral-script-editor')
  assert.equal(bot.role, '脚本编导')
  assert.equal(bot.color, 'orange')
  assert.equal(bot.avatar.shape, 'g1:flame.headphones.none.focus')
  assert.ok(bot.instructions.includes(READ_ONLY_BOUNDARY_HEADING))
  assert.equal(bot.firstRun, true)
  assert.equal(bot.firstRunKickoff.status, 'sent')
  assert.equal(f.delivered.length, 1)
  assert.deepEqual(f.delivered[0].source, { kind: BOTS_SOURCE_KIND, role: 'kickoff', botId: bot.id })
})

test('failed kickoff keeps created Bot intact and retryKickoff recovers to sent', async t => {
  let attempt = 0
  const f = makeHostFixture(t, {
    deliverImpl: async () => {
      attempt += 1
      if (attempt === 1) throw new Error('gateway timeout')
    },
  })

  const bot = await f.roster.createBot({
    name: '情报官',
    workspaceId: 'ws-team',
    templateId: 'competitor-radar',
    firstRun: true,
  })
  assert.equal(bot.firstRun, true)
  assert.equal(bot.firstRunKickoff.status, 'failed')
  assert.match(bot.firstRunKickoff.error, /gateway timeout/)

  const retried = await f.roster.retryKickoff(bot.id, { requestId: 'req-retry-1' })
  assert.equal(retried.firstRun, true)
  assert.equal(retried.firstRunKickoff.status, 'sent')
  assert.equal(f.delivered.length, 2)
  assert.equal(f.delivered[1].source.role, 'kickoff')
})

test('mountBotPrompts registers first-run rules via systemPrompt.context only for active foreground Bots', () => {
  const registeredSections = []
  const registeredContexts = []
  const ownerMap = new Map()

  const ctx = {
    agents: { get: () => undefined },
    systemPrompt: {
      section(def) { registeredSections.push(def); return () => {} },
      context(def) { registeredContexts.push(def); return () => {} },
    },
  }
  const prompts = mountBotPrompts(ctx, {
    ownerOf: sid => ownerMap.get(sid),
    isMain: () => false,
  })

  assert.equal(registeredSections.some(s => s.name === 'omnimux-bot-first-run'), false)
  const firstRunCtx = registeredContexts.find(c => c.name === 'omnimux-bot-first-run')
  assert.ok(firstRunCtx)
  assert.equal(firstRunCtx.order, 10310)
  assert.equal(firstRunCtx.interpolate, false)

  const teamRulesSec = registeredSections.find(s => s.name === 'omnimux-bot-team-rules')
  const identitySec = registeredSections.find(s => s.name === 'omnimux-bot-identity')

  const fgFirstRun = { bot: { id: 'b1', name: 'A', firstRun: true }, foreground: true, blocked: false }
  const fgDone = { bot: { id: 'b1', name: 'A', firstRun: false }, foreground: true, blocked: false }
  const groupMember = { bot: { id: 'b1', name: 'A', firstRun: true }, foreground: false, groupMember: true, room: { id: 'r1', name: 'G' } }
  const bgTask = { bot: { id: 'b1', name: 'A', firstRun: true }, foreground: false, task: { id: 't1', title: 'T' } }

  ownerMap.set('s-fg-1', fgFirstRun)
  ownerMap.set('s-fg-0', fgDone)
  ownerMap.set('s-grp', groupMember)
  ownerMap.set('s-task', bgTask)

  // Static prefixes stay byte-identical across firstRun true vs false
  assert.equal(teamRulesSec.text({ session: { id: 's-fg-1' } }), teamRulesSec.text({ session: { id: 's-fg-0' } }))
  assert.equal(identitySec.text({ session: { id: 's-fg-1' } }), identitySec.text({ session: { id: 's-fg-0' } }))

  // Dynamic context injects strictly in foreground first-run
  assert.match(firstRunCtx.text({ session: { id: 's-fg-1' } }), /First-run guidance/)
  assert.equal(firstRunCtx.text({ session: { id: 's-fg-0' } }), '')
  assert.equal(firstRunCtx.text({ session: { id: 's-grp' } }), '')
  assert.equal(firstRunCtx.text({ session: { id: 's-task' } }), '')

  prompts.close()
})

test('createFirstRunTracker keeps firstRun on kickoff or failed turns and clears on first clean user turn', async () => {
  const completed = []
  const bot = { id: 'bot-1', firstRun: true, firstRunKickoff: { status: 'sent', requestId: 'kickoff:bot-1:req1', updatedAt: 1 } }
  const owner = { bot, foreground: true, blocked: false }
  const tracker = createFirstRunTracker({
    ownerOf: sid => (sid === 's-1' ? owner : undefined),
    onCompleteFirstRun: async (botId) => {
      completed.push(botId)
      bot.firstRun = false
    },
  })

  // Synthetic kickoff message turn must NOT exit firstRun
  assert.equal(isKickoffOrInternalUserMessage({ source: { kind: BOTS_SOURCE_KIND, role: 'kickoff' } }, bot), true)
  assert.equal(isKickoffOrInternalUserMessage({ source: { kind: 'user', idempotencyKey: 'kickoff:bot-1:req1' } }, bot), true)
  tracker.recordSessionEvent({ id: 's-1' }, { type: 'turn/start', data: { turn: 1 } })
  tracker.recordSessionEvent({ id: 's-1' }, { type: 'user/message', data: { source: { kind: BOTS_SOURCE_KIND, role: 'kickoff' } } })
  tracker.recordSessionEvent({ id: 's-1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(completed, [])
  assert.equal(bot.firstRun, true)

  // User turn ending in error or cancelled must NOT exit firstRun
  assert.equal(isCleanFirstRunTurnEnd({ type: 'turn/end', data: { reason: { kind: 'error' } } }), false)
  assert.equal(isCleanFirstRunTurnEnd({ type: 'turn/end', data: { cancelled: true } }), false)
  tracker.recordSessionEvent({ id: 's-1' }, { type: 'turn/start', data: { turn: 2 } })
  tracker.recordSessionEvent({ id: 's-1' }, { type: 'user/message', data: { source: { kind: 'user' } } })
  tracker.recordSessionEvent({ id: 's-1' }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error' } } })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(completed, [])

  // First clean user turn exits firstRun
  tracker.recordSessionEvent({ id: 's-1' }, { type: 'turn/start', data: { turn: 3 } })
  tracker.recordSessionEvent({ id: 's-1' }, { type: 'user/message', data: { source: { kind: 'user' } } })
  tracker.recordSessionEvent({ id: 's-1' }, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(completed, ['bot-1'])
  assert.equal(bot.firstRun, false)

  tracker.dispose()
})

test('HTTP kickoff-retry route parses into retryKickoff action and validates schema', async () => {
  const seen = []
  await handleRosterWrite({
    method: 'POST',
    cleanSubpath: 'bots/bot-42/kickoff-retry',
    body: {},
    requestId: 'req-http-1',
    run: async (payload) => {
      seen.push(parseInput(payload))
      return { ok: true }
    },
  })
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0], { action: 'retryKickoff', botId: 'bot-42', requestId: 'req-http-1' })
})

test('first-run tracker ignores all internal BOTS_SOURCE_KIND messages and turn/error followed by turn/end', async () => {
  const completed = []
  const bot = { id: 'bot-2', firstRun: true, firstRunKickoff: { status: 'sent', requestId: 'kickoff:bot-2:1', updatedAt: 1 } }
  const owner = { bot, foreground: true, blocked: false }
  const tracker = createFirstRunTracker({
    ownerOf: sid => (sid === 's-2' ? owner : undefined),
    onCompleteFirstRun: async (botId) => {
      completed.push(botId)
      bot.firstRun = false
    },
  })

  // Other internal BOTS_SOURCE_KIND messages (approval-reject / report / nested message.source)
  assert.equal(isKickoffOrInternalUserMessage({ source: { kind: BOTS_SOURCE_KIND, role: 'approval-reject' } }, bot), true)
  assert.equal(isKickoffOrInternalUserMessage({ message: { source: { kind: BOTS_SOURCE_KIND, role: 'report' } } }, bot), true)
  tracker.recordSessionEvent({ id: 's-2' }, { type: 'turn/start', data: { turn: 1 } })
  tracker.recordSessionEvent({ id: 's-2' }, { type: 'user/message', data: { source: { kind: BOTS_SOURCE_KIND, role: 'report' } } })
  tracker.recordSessionEvent({ id: 's-2' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(completed, [])

  // turn/error followed by a clean-looking turn/end must keep firstRun: true even with fallback snapshot events
  const session = {
    id: 's-2',
    snapshotEvents: () => [
      { type: 'turn/start', data: { turn: 2 } },
      { type: 'user/message', data: { source: { kind: 'user' } } },
    ],
  }
  tracker.recordSessionEvent(session, { type: 'turn/start', data: { turn: 2 } })
  tracker.recordSessionEvent(session, { type: 'user/message', data: { source: { kind: 'user' } } })
  tracker.recordSessionEvent(session, { type: 'turn/error', data: { turn: 2 } })
  tracker.recordSessionEvent(session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(completed, [])
  assert.equal(bot.firstRun, true)

  tracker.dispose()
})

test('retryKickoff is a no-op when sent, and templateId with explicit firstRun:false keeps brief on legacy path', async t => {
  const f = makeHostFixture(t)
  const sentBot = await f.roster.createBot({
    name: '已就绪助手',
    workspaceId: 'ws-team',
    templateId: 'daily-brief-assistant',
    firstRun: true,
  })
  assert.equal(sentBot.firstRunKickoff.status, 'sent')
  assert.equal(f.delivered.length, 1)

  const noop = await f.roster.retryKickoff(sentBot.id, { requestId: 'req-dup' })
  assert.equal(noop.firstRunKickoff.requestId, sentBot.firstRunKickoff.requestId)
  assert.equal(f.delivered.length, 1)

  const briefBot = await f.roster.createBot({
    name: '简报启动助手',
    workspaceId: 'ws-team',
    templateId: 'repo-code-reviewer',
    firstRun: false,
    brief: 'Check PR auth diff',
  })
  assert.equal(briefBot.firstRun, undefined)
  assert.equal(f.delivered.length, 2)
  assert.equal(f.delivered[1].source, undefined)
  assert.match(f.delivered[1].text, /Check PR auth diff/)
})

test('first-run tracker allows only user/retry sources and ignores DSH 0.4.0-rc.1 system-reminder user/message events', async () => {
  const completed = []
  const kickoffReqId = 'kickoff:bot-dsh-v4:req1'
  const bot = {
    id: 'bot-dsh-v4',
    firstRun: true,
    firstRunKickoff: { status: 'sent', requestId: kickoffReqId, updatedAt: 1 },
  }
  const owner = { bot, foreground: true, blocked: false }
  const tracker = createFirstRunTracker({
    ownerOf: sid => (sid === 's-dsh-v4' ? owner : undefined),
    onCompleteFirstRun: async (botId) => {
      completed.push(botId)
      bot.firstRun = false
    },
  })

  // Turn 1 mirrors the real DSH 0.4.0-rc.1 kickoff event sequence captured in Dev.
  tracker.recordSessionEvent({ id: 's-dsh-v4' }, { type: 'turn/start', data: { turn: 1 } })
  for (const data of [
    { source: { kind: 'omnimux-bots-own-memory', form: 'snapshot' } },
    { source: { kind: BOTS_SOURCE_KIND, role: 'kickoff', idempotencyKey: kickoffReqId, rpcId: kickoffReqId } },
    { source: { kind: 'agent-instructions', form: 'instructions' } },
    { source: { kind: 'runtime-context', form: 'snapshot' } },
    { source: { kind: 'skill-catalog', form: 'snapshot' } },
    { content: [{ type: 'text', text: '<system-reminder>missing source</system-reminder>' }] },
    { source: { kind: 'user', idempotencyKey: kickoffReqId } },
  ]) {
    tracker.recordSessionEvent({ id: 's-dsh-v4' }, { type: 'user/message', data })
  }
  tracker.recordSessionEvent({ id: 's-dsh-v4' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(completed, [])
  assert.equal(bot.firstRun, true)

  // Turn 2: real owner message (`user` or `retry` source) clears firstRun on clean completion.
  tracker.recordSessionEvent({ id: 's-dsh-v4' }, { type: 'turn/start', data: { turn: 2 } })
  tracker.recordSessionEvent({ id: 's-dsh-v4' }, { type: 'user/message', data: { source: { kind: 'user' } } })
  tracker.recordSessionEvent({ id: 's-dsh-v4' }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(completed, ['bot-dsh-v4'])
  assert.equal(bot.firstRun, false)

  // Also confirm source.kind === 'retry' counts as an owner message on a fresh Bot.
  const retryCompleted = []
  const retryBot = { id: 'bot-retry', firstRun: true, firstRunKickoff: { status: 'sent', requestId: 'kickoff:bot-retry:1', updatedAt: 1 } }
  const retryTracker = createFirstRunTracker({
    ownerOf: sid => (sid === 's-retry' ? { bot: retryBot, foreground: true, blocked: false } : undefined),
    onCompleteFirstRun: async (botId) => {
      retryCompleted.push(botId)
      retryBot.firstRun = false
    },
  })
  retryTracker.recordSessionEvent({ id: 's-retry' }, { type: 'turn/start', data: { turn: 1 } })
  retryTracker.recordSessionEvent({ id: 's-retry' }, { type: 'user/message', data: { source: { kind: 'retry' } } })
  retryTracker.recordSessionEvent({ id: 's-retry' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(retryCompleted, ['bot-retry'])
  assert.equal(retryBot.firstRun, false)

  tracker.dispose()
  retryTracker.dispose()
})
