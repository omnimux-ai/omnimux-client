import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore from '@deepseek-ai/dsh-session-store'
import fc from 'fast-check'
import { openCoordinationDb } from '../vendor/coordination-db.js'
import { createChatIndexService } from './chat-index.js'
import { createContextRuntime } from './context-runtime.js'
import { BOTS_SOURCE_KIND, textOf } from './delivery.js'
import { createHandoffTools } from './handoffs-tools.js'
import { validateMemoryPrefsPatch } from './index-m4-bridge.js'
import { install as installMemory } from './memory.js'
import { validateMemoryConfigPatch } from './memory-helpers.js'
import { createPartsCompaction } from './parts-compaction.js'
import { createPartsStorage } from './parts-storage.js'
import { invitationId, registerInvitations, roomPostKey } from './room-posts.js'
import {
  collapseRepeatedLines,
  compactPrettyJson,
  installToolResultNormalizer,
  normalizeToolResultContent,
  stripAnsiAndProgress,
} from './tool-result-normalize.js'

const EXPECTED_MEMORY_API_KEYS = [
  'archiveBotMemory',
  'archiveGroupMemory',
  'botShot',
  'close',
  'definitions',
  'flush',
  'freshMemoryView',
  'memoryAdd',
  'memoryAsk',
  'memoryEdit',
  'memoryEnabled',
  'memoryEndpoint',
  'memoryForget',
  'memoryHistory',
  'memoryLayer',
  'memoryMove',
  'memoryNews',
  'memoryPin',
  'memoryRestore',
  'memoryReviews',
  'memoryTidyRun',
  'memoryTidyUndo',
  'memoryView',
  'migratePrivateJournal',
  'pruneMemorySnapshots',
  'recoverMemory',
  'renewMemory',
  'setMemoryConfig',
  'tidyMemoryNow',
  'tidyMemoryTick',
]

test('PR #4521 property: compactPrettyJson preserves JSON semantics and exact numeric/escape tokens', () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          id: fc.integer({ min: 1, max: 1_000_000 }),
          label: fc.string({ maxLength: 32 }),
          note: fc.constantFrom('a  b\nc', 'quote "here"', 'slash \\ path', 'colon: { [ ] }'),
          flag: fc.boolean(),
        }),
        { minLength: 4, maxLength: 10 },
      ),
      (rows) => {
        const raw = JSON.stringify({ rows, nested: { big: 'ok', space: 'keep   spaces' } }, null, 4)
        const compact = compactPrettyJson(raw)
        if (compact !== null) {
          assert.ok(compact.length <= raw.length * 0.9)
          assert.deepEqual(JSON.parse(compact), JSON.parse(raw))
        }
      },
    ),
    { numRuns: 100 },
  )

  const rawExact = `{
      "bigInt": 900719925474099312345,
      "decimal": 1.230000,
      "esc": "\\u0041\\u0042  keep spaces",
      "dup": "first",
      "dup": "second",
      "p0": "a",
      "p1": "b",
      "p2": "c",
      "p3": "d",
      "p4": "e",
      "p5": "f",
      "p6": "g",
      "p7": "h",
      "p8": "i",
      "p9": "j",
      "p10": "k",
      "p11": "l"
  }`
  const compactExact = compactPrettyJson(rawExact)
  assert.ok(compactExact !== null)
  assert.ok(compactExact.includes('900719925474099312345'))
  assert.ok(compactExact.includes('1.230000'))
  assert.ok(compactExact.includes('"\\u0041\\u0042  keep spaces"'))
  assert.ok(compactExact.includes('"dup":"first","dup":"second"'))
  assert.deepEqual(JSON.parse(compactExact), JSON.parse(rawExact))
})

test('PR #4521: normalization strips ANSI/progress/repeats and skips exact-text, errors, tiny gains, local/non-Bot, and value decisions', async () => {
  const progress = '\x1b[32mDownload: 10% [>   ]\rDownload: 50% [==> ]\rDownload: 100% [====]\x1b[0m'
  assert.equal(stripAnsiAndProgress(progress), 'Download: 100% [====]')

  const tqdm = 'Weights: 10MB [00:01<00:09, 10MB/s]\rWeights: 50MB [00:05<00:05, 10MB/s]\rWeights: 100MB [00:10<00:00, 10MB/s]'
  assert.equal(stripAnsiAndProgress(tqdm), 'Weights: 100MB [00:10<00:00, 10MB/s]')

  const repeated = ['ok', 'same line', 'same line', 'same line', 'same line', 'same line', 'same line', 'done'].join('\n')
  assert.equal(collapseRepeatedLines(repeated), 'ok\nsame line\n[... repeated 5 more times ...]\ndone')
  const blanks = ['a', '', '', '', '', '', '', '', 'b'].join('\n')
  assert.equal(collapseRepeatedLines(blanks), 'a\n\n[... 6 more blank lines ...]\nb')

  const bigJson = JSON.stringify({ items: Array.from({ length: 20 }, (_, i) => ({ id: i, text: `line-${i}` })) }, null, 4)
  assert.equal(normalizeToolResultContent('omnimux_bot_read_own_chat', [{ type: 'text', text: bigJson }]), null)
  assert.equal(normalizeToolResultContent('omnimux_bot_group_read', [{ type: 'text', text: bigJson }]), null)
  assert.equal(normalizeToolResultContent('read', [{ type: 'text', text: bigJson }]), null)

  assert.equal(normalizeToolResultContent('custom_api', [{ type: 'text', text: bigJson }], { isError: true }), null)
  const compactedBlocks = normalizeToolResultContent('custom_api', [{ type: 'text', text: bigJson }])
  assert.ok(compactedBlocks !== null)
  assert.deepEqual(JSON.parse(compactedBlocks[0].text), JSON.parse(bigJson))
  assert.ok(compactedBlocks[0].text.length < bigJson.length)

  const shellRepeats = Array.from({ length: 12 }, () => 'Compiling module foo bar baz').join('\n')
  const shellNorm = normalizeToolResultContent('bash', [{ type: 'text', text: shellRepeats }])
  assert.ok(shellNorm !== null)
  assert.match(shellNorm[0].text, /\[\.\.\. repeated 11 more times \.\.\.\]/)
  assert.equal(normalizeToolResultContent('bash', [{ type: 'text', text: 'a\n\n\n\n\n\nb' }]), null)

  let postHook
  const disposeNorm = installToolResultNormalizer({
    ctx: { on: (evt, fn) => { if (evt === 'tools/post-execute') postHook = fn; return () => {} } },
    isBotSession: sid => sid === 'bot-cloud' || sid === 'bot-local',
    contextRuntime: { isLocal: s => s === 'bot-local' || s?.id === 'bot-local' },
  })
  assert.ok(typeof postHook === 'function')
  const baseRes = { content: [{ type: 'text', text: bigJson }], isError: false }
  const dBot = await postHook({ name: 'custom_api', agent: { session: { id: 'bot-cloud' } } }, baseRes, async () => ({ kind: 'accept', content: baseRes.content }))
  assert.ok(dBot.content[0].text.length < bigJson.length)
  const dVal = await postHook({ name: 'custom_api', agent: { session: { id: 'bot-cloud' } } }, baseRes, async () => ({ kind: 'accept', value: { raw: 1 }, content: baseRes.content }))
  assert.equal(dVal.content[0].text, bigJson)
  const dLocal = await postHook({ name: 'custom_api', agent: { session: { id: 'bot-local' } } }, baseRes, async () => ({ kind: 'accept', content: baseRes.content }))
  assert.equal(dLocal.content[0].text, bigJson)
  const dNonBot = await postHook({ name: 'custom_api', agent: { session: { id: 'project-1' } } }, baseRes, async () => ({ kind: 'accept', content: baseRes.content }))
  assert.equal(dNonBot.content[0].text, bigJson)
  disposeNorm()
})

test('PR #4525 & #4756: auxiliaryModel validation, cross-provider sanitization, privacy fail-closed, 30-key API, askSteward, and outputCap', async t => {
  const isLocalAgentRoute = p => p === 'local-codex-cli' || p === 'local-custom'

  assert.deepEqual(validateMemoryPrefsPatch({ autoRecall: true, auxiliaryModel: ' openai/gpt-4.1-mini ' }, { isLocalAgentRoute }), {
    autoRecall: true,
    auxiliaryModel: 'openai/gpt-4.1-mini',
    nextLimits: undefined,
  })
  assert.deepEqual(validateMemoryPrefsPatch({ auxiliaryModel: '' }, { isLocalAgentRoute }), {
    autoRecall: undefined,
    auxiliaryModel: null,
    nextLimits: undefined,
  })
  assert.deepEqual(validateMemoryPrefsPatch({ auxiliaryModel: null }, { isLocalAgentRoute }), {
    autoRecall: undefined,
    auxiliaryModel: null,
    nextLimits: undefined,
  })
  assert.equal(Object.hasOwn(validateMemoryPrefsPatch({ autoRecall: false }, { isLocalAgentRoute }), 'auxiliaryModel'), false)
  for (const bad of ['local-codex-cli/default', 'local-custom/x', 'no-slash', 123, {}]) {
    assert.throws(() => validateMemoryPrefsPatch({ auxiliaryModel: bad }, { isLocalAgentRoute }), { code: 'invalid' })
    assert.throws(() => validateMemoryConfigPatch({ auxiliaryModel: bad }, { isLocalAgentRoute }), { code: 'invalid' })
  }

  const home = mkdtempSync(join(tmpdir(), 'omx-batch2-aux-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const warnings = []
  const llmCalls = []
  let auxMode = 'ok'

  const state = {
    bots: {
      'b-pub': {
        id: 'b-pub',
        name: 'Pub',
        role: 'ROLE_SECRET_MARKER',
        instructions: 'INSTR_SECRET_MARKER',
        model: 'anthropic/claude-sonnet-4',
        private: false,
      },
      'b-priv': { id: 'b-priv', name: 'Priv', model: 'anthropic/claude-sonnet-4', private: true },
    },
    rooms: {
      'r-pub': { id: 'r-pub', name: 'PubRoom', members: ['b-pub'], sessions: { 'b-pub': 's-rp' }, segments: {}, log: [] },
      'r-mix': { id: 'r-mix', name: 'MixRoom', members: ['b-pub', 'b-priv'], sessions: {}, segments: {}, log: [] },
      'r-arch': { id: 'r-arch', name: 'ArchRoom', members: ['b-pub'], sessions: {}, segments: {}, log: [{ botId: 'b-arch' }] },
      'r-former-priv': { id: 'r-former-priv', name: 'FormerPrivRoom', members: ['b-pub'], sessions: {}, segments: {}, log: [{ botId: 'b-priv' }] },
    },
    privateArchives: [{ id: 'b-arch', sessionIds: ['s-arch'] }],
    prefs: { auxiliaryModel: 'openai/gpt-4.1-mini' },
  }

  const rt = {
    home,
    config: {},
    state,
    ctx: {
      get: name => (name === 'omnimuxBotLlmBridge'
        ? {
            resolveModelInfo: async () => ({ context: { contextWindow: 128_000 }, defaultMaxTokens: 4_096 }),
            completeAuxiliary: async req => {
              const userText = typeof req.prompt === 'string'
                ? req.prompt
                : (req.messages ?? []).map(m => (m.content ?? []).map(c => c.text ?? '').join('')).join('\n')
              llmCalls.push({ provider: req.provider, model: req.model, purpose: req.purpose, userText })
              if (req.model === 'gpt-4.1-mini') {
                if (auxMode === 'throw') throw new Error('aux down')
                if (auxMode === 'bad') return { text: 'NOT_VALID_JSON' }
                return { text: req.purpose === 'compaction' ? '{"action":"compact"}' : '{"changes":[]}' }
              }
              return { text: req.purpose === 'compaction' ? '{"action":"switch"}' : '{"changes":[]}' }
            },
          }
        : undefined),
      on: () => () => {},
      tools: { register: () => () => {} },
    },
    load: async () => {},
    save: async () => {},
    readOnly: () => undefined,
    warn: (fmt, ...args) => warnings.push([fmt, ...args]),
    botOf: id => state.bots[id],
    roomOf: id => state.rooms[id],
    isPrivate: id => state.bots[id]?.private === true,
    isMain: id => id === 'b-pub',
    isLocalAgentRoute,
    isLocalAgentSession: () => false,
    desiredModel: async bot => bot?.model,
    defaultModel: async () => 'anthropic/claude-sonnet-4',
    chatOf: id => `chat-${id}`,
    sessionOfRoom: room => `room-${room.id}`,
    selfOf: sid => (sid === 's-pub' ? 'b-pub' : sid === 's-priv' ? 'b-priv' : undefined),
    groupOwners: { get: sid => (sid === 's-rmix' ? { botId: 'b-pub', roomId: 'r-mix' } : sid === 's-rpub' ? { botId: 'b-pub', roomId: 'r-pub' } : undefined) },
    llmBridge: () => rt.ctx.get('omnimuxBotLlmBridge'),
    emitMemoryChanged: () => {},
    contextRuntime: { isLocal: () => false, linesForSession: async () => ({ hard: 100_000, usable: 120_000 }) },
  }

  const mem = installMemory(rt)
  t.after(() => mem.close())
  assert.deepEqual(Object.keys(mem).sort(), EXPECTED_MEMORY_API_KEYS)

  for (let i = 0; i < 6; i += 1) {
    await mem.memoryAdd({ botId: 'b-pub', scope: 'own', text: `Team preference item ${i} stays relevant` })
  }
  const pubDir = join(home, 'memory', 'bots', 'b-pub')
  mkdirSync(pubDir, { recursive: true })
  writeFileSync(join(pubDir, 'tidied.json'), JSON.stringify({ day: '2020-01-01', time: '2020-01-01T00:00:00.000Z' }))

  // Cross-provider auxiliaryModel in memory-tidy strips role/instructions and does NOT falsely mark profile audited
  llmCalls.length = 0
  await mem.tidyMemoryNow('bot:b-pub')
  assert.equal(llmCalls[0]?.model, 'gpt-4.1-mini')
  assert.ok(llmCalls[0]?.userText.length > 0)
  assert.equal(llmCalls[0]?.userText.includes('ROLE_SECRET_MARKER'), false)
  assert.equal(llmCalls[0]?.userText.includes('INSTR_SECRET_MARKER'), false)
  const tidiedAfterCross = JSON.parse(readFileSync(join(pubDir, 'tidied.json'), 'utf8'))
  assert.notEqual(tidiedAfterCross.profileAudited, true)
  assert.equal(tidiedAfterCross.profileHash, undefined)

  // When profileAuditPending is true (forbidCrossProvider), cross-provider auxiliaryModel is skipped cleanly
  llmCalls.length = 0
  writeFileSync(join(pubDir, 'tidied.json'), JSON.stringify({ day: '2020-01-01', time: '2020-01-01T00:00:00.000Z', profileAuditPending: true }))
  await mem.tidyMemoryNow('bot:b-pub')
  assert.equal(llmCalls[0]?.model, 'claude-sonnet-4')
  assert.equal(llmCalls.some(c => c.model === 'gpt-4.1-mini'), false)
  assert.equal(llmCalls[0]?.userText.includes('ROLE_SECRET_MARKER'), true)
  assert.equal(llmCalls[0]?.userText.includes('INSTR_SECRET_MARKER'), true)

  // Unparseable auxiliary reply warns and falls back to Bot model
  llmCalls.length = 0
  warnings.length = 0
  auxMode = 'bad'
  writeFileSync(join(pubDir, 'tidied.json'), JSON.stringify({ day: '2020-01-02', time: '2020-01-02T00:00:00.000Z' }))
  await mem.tidyMemoryNow('bot:b-pub')
  assert.deepEqual(llmCalls.map(c => c.model), ['gpt-4.1-mini', 'claude-sonnet-4'])
  assert.ok(warnings.some(w => String(w[0]).includes('unparseable')))

  // Private Bot and former currently-private member room fail closed in memory-tidy
  auxMode = 'ok'
  for (let i = 0; i < 6; i += 1) {
    await mem.memoryAdd({ botId: 'b-priv', scope: 'own', text: `Private item ${i} never crosses providers` })
  }
  llmCalls.length = 0
  await mem.tidyMemoryNow('bot:b-priv')
  assert.equal(llmCalls.some(c => c.model === 'gpt-4.1-mini'), false)

  for (let i = 0; i < 6; i += 1) {
    await mem.memoryAdd({ roomId: 'r-former-priv', scope: 'group', text: `Group item ${i} had private member` })
  }
  const formerDir = join(home, 'memory', 'groups', 'r-former-priv')
  mkdirSync(formerDir, { recursive: true })
  writeFileSync(join(formerDir, 'tidied.json'), JSON.stringify({ day: '2020-01-01', time: '2020-01-01T00:00:00.000Z' }))
  llmCalls.length = 0
  await mem.tidyMemoryNow('group:r-former-priv')
  assert.equal(llmCalls.some(c => c.model === 'gpt-4.1-mini'), false)

  // Same-provider auxiliaryModel preserves full role/instructions and marks profileHash audited
  state.prefs.auxiliaryModel = 'anthropic/claude-haiku-4'
  llmCalls.length = 0
  writeFileSync(join(pubDir, 'tidied.json'), JSON.stringify({ day: '2020-01-03', time: '2020-01-03T00:00:00.000Z' }))
  await mem.tidyMemoryNow('bot:b-pub')
  assert.equal(llmCalls[0]?.model, 'claude-haiku-4')
  assert.equal(llmCalls[0]?.userText.includes('ROLE_SECRET_MARKER'), true)
  assert.equal(llmCalls[0]?.userText.includes('INSTR_SECRET_MARKER'), true)
  state.prefs.auxiliaryModel = 'openai/gpt-4.1-mini'

  // parts-compaction askSteward routing, purpose: 'compaction', fallback, and fail-closed privacy guard
  const comp = createPartsCompaction({
    rt,
    ctx: rt.ctx,
    config: {},
    contextRuntime: rt.contextRuntime,
    clock: { now: () => Date.now() },
    RECENT_TOKENS_CAP: 1024,
    RECENT_LINE_CAP: 1024,
    TRAIL_TOKENS_CAP: 512,
    NOTE_RETRY_TOKENS: 1024,
    NOTE_TIMEOUT_MS: 5_000,
    STEWARD_TOKENS_CAP: 1024,
    STEWARD_TIMEOUT_MS: 10_000,
    STEWARD_LINES_CAP: 10,
    measureSessionTokens: () => ({ totalTokens: 100 }),
    tokensOf: () => 100,
    isLocalSession: () => false,
    workingSizeOf: () => 100,
    locateSessionOwner: sid => (
      sid === 's-rmix' ? { botId: 'b-pub', roomId: 'r-mix' }
        : sid === 's-rpub' ? { botId: 'b-pub', roomId: 'r-pub' }
          : sid === 's-rarch' ? { botId: 'b-pub', roomId: 'r-arch' }
            : sid === 's-rformer' ? { botId: 'b-pub', roomId: 'r-former-priv' }
              : undefined
    ),
    partsOf: () => [],
    partsOfThread: () => [],
    partLines: async function* () { yield { who: 'user', text: 'hello' } },
    recentToolActivity: async () => [],
  })

  const makeAgent = id => ({ id, session: { id, requestHeader: () => ({ config: { provider: 'anthropic', model: 'claude-sonnet-4' } }), deriveMessages: () => [] } })

  llmCalls.length = 0
  assert.equal(await comp.askSteward(makeAgent('s-pub')), 'compact')
  assert.deepEqual(llmCalls.map(c => `${c.model}:${c.purpose}`), ['gpt-4.1-mini:compaction'])

  llmCalls.length = 0
  auxMode = 'throw'
  assert.equal(await comp.askSteward(makeAgent('s-pub')), 'switch')
  assert.deepEqual(llmCalls.map(c => c.model), ['gpt-4.1-mini', 'claude-sonnet-4'])

  // Private Bot, mixed-privacy room, archived-private-member room, former currently-private member room, and unknown owner fail closed
  auxMode = 'ok'
  for (const sid of ['s-priv', 's-rmix', 's-rarch', 's-rformer', 's-unknown']) {
    llmCalls.length = 0
    assert.equal(await comp.askSteward(makeAgent(sid)), 'switch', `session ${sid} must fail closed`)
    assert.deepEqual(llmCalls.map(c => c.model), ['claude-sonnet-4'])
  }

  llmCalls.length = 0
  assert.equal(await comp.askSteward(makeAgent('s-rpub')), 'compact')
  assert.deepEqual(llmCalls.map(c => c.model), ['gpt-4.1-mini'])

  // context-runtime outputCap interaction (PR #4756)
  const ctxRuntime = createContextRuntime({
    get: name => (name === 'omnimuxBotLlmBridge'
      ? { resolveModelInfo: async () => ({ context: { contextWindow: 200_000 }, defaultMaxTokens: 32_000 }) }
      : undefined),
  })
  const route = { provider: 'acme', model: 'm-cap' }
  ctxRuntime.learnWindowCeiling(route, {
    status: 400,
    message: 'input length and max_tokens exceed context limit: 150000 + 32000 > 200000',
    lastInputTokens: 150_000,
    currentHard: 180_000,
    currentWindowSource: 'model-declared',
  })
  const withSmallerCap = await ctxRuntime.resolveWindow({ route }, { outputCap: 8_192 })
  assert.equal(withSmallerCap.inputCeiling, undefined)
})

test('PR #4639: omnimux_bot_delegate requires deliver_to in Bot DMs and omits it in group chats', async () => {
  const bots = {
    'b-a': { id: 'b-a', name: 'Alpha', private: false },
    'b-b': { id: 'b-b', name: 'Beta', private: false },
  }
  const dispatched = []
  const recordedRequests = []
  let activeCaller = { sessionId: 's-dm', owner: { bot: bots['b-a'] }, bot: bots['b-a'] }
  const registered = new Map()

  createHandoffTools({
    ctx: { tools: { register: def => { registered.set(def.name, def); return () => {} } } },
    botOf: id => bots[id],
    roster: { resolveBotRef: ref => Object.values(bots).find(b => b.id === ref || b.name === ref) },
    privacy: { isOutboundApproved: () => true },
    scheduler: { liveTurnInfo: () => undefined },
    getBotTasks: () => undefined,
    onStateChanged: () => {},
    warn: () => {},
    coordDb: {},
    hasCoordDb: () => true,
    requests: {
      requestIdentity: spec => {
        recordedRequests.push(spec)
        return spec
      },
      knownRequest: async () => undefined,
      admitRequest: async (_req, send) => ({ status: 'admitted', receipt: await send() }),
    },
    spillLongMessage: x => x,
    findDbWork: () => undefined,
    resolveWork: () => undefined,
    closedWorkOf: () => undefined,
    resolveWorkForSession: () => ({ workId: 'fg-1', kind: 'foreground', privacyScoped: false }),
    upstreamOf: () => new Set(),
    askBackWork: async () => '',
    answerWork: async () => '',
    cancelWork: async () => '',
    needInputWorksFor: () => [],
    openWorksBetween: () => [],
    resolveCaller: () => activeCaller,
    dispatchDelegation: async args => {
      dispatched.push(args)
      return `ok:${args.toUser ? 'user' : 'me'}`
    },
  })

  const delegate = registered.get('omnimux_bot_delegate')
  assert.ok(delegate)

  await assert.rejects(() => delegate.execute({ to: 'Beta', goal: 'Check' }, { agent: {} }), { code: 'invalid' })
  await assert.rejects(() => delegate.execute({ to: 'Beta', goal: 'Check', deliver_to: 'both' }, { agent: {} }), { code: 'INVALID_ARGS' })

  assert.equal(await delegate.execute({ to: 'Beta', goal: 'Check', deliver_to: 'me', request_id: 'dm-me' }, { agent: {} }), 'ok:me')
  assert.equal(dispatched.at(-1).toUser, false)
  assert.equal(dispatched.at(-1).parentWorkId, 'fg-1')
  assert.equal(recordedRequests.at(-1).payload.deliver_to, 'me')

  assert.equal(await delegate.execute({ to: 'Beta', goal: 'Reply user', deliver_to: 'user', request_id: 'dm-user' }, { agent: {} }), 'ok:user')
  assert.equal(dispatched.at(-1).toUser, true)
  assert.equal(dispatched.at(-1).parentWorkId, undefined)
  assert.equal(recordedRequests.at(-1).payload.deliver_to, 'user')

  activeCaller = { sessionId: 's-room', owner: { bot: bots['b-a'], room: { id: 'room-1' } }, bot: bots['b-a'] }
  assert.equal(await delegate.execute({ to: 'Beta', goal: 'Group check', request_id: 'grp-1' }, { agent: {} }), 'ok:me')
  assert.equal(dispatched.at(-1).toUser, false)
  assert.equal(dispatched.at(-1).roomId, 'room-1')
  assert.equal(Object.hasOwn(recordedRequests.at(-1).payload, 'deliver_to'), false)
  assert.equal(Object.hasOwn(recordedRequests.at(-1).payload, 'when'), false)
})

async function probeStewardHistory(t, {
  history = 'ordinary-delegation',
  room,
  auxiliaryProvider = 'aux-test',
  invalidAuxiliaryReply = false,
} = {}) {
  const home = mkdtempSync(join(tmpdir(), 'omx-steward-history-'))
  const native = new Context()
  const workPath = join(home, 'coordination.sqlite')
  let workDb = openCoordinationDb({ path: workPath })
  let data
  let leave
  let chatIndex
  t.after(async () => {
    await chatIndex?.close()
    leave?.()
    await data?.close()
    await native.fiber.dispose()
    workDb.close()
    rmSync(home, { recursive: true, force: true })
  })
  await native.plugin(PersistedSessionDataService)
  await native.plugin(SessionStore)

  const sid = 'recipient-session'
  const recipient = { id: 'recipient', private: false }
  const sender = { id: 'sender', private: history === 'private-delegation' }
  const postKey = roomPostKey('test-room', { requestId: 'post', fromBotId: sender.id, fromSessionId: 'sender-session' })
  const workId = history === 'invitation' ? invitationId(postKey, recipient.id) : 'settled-work'
  const privateMember = { id: 'private-member', private: true }
  const bots = new Map([[recipient.id, recipient], [sender.id, sender], [privateMember.id, privateMember]])
  const rooms = new Map()
  if (room !== undefined) {
    const members = room === 'private' ? [recipient.id, privateMember.id] : [recipient.id, sender.id]
    rooms.set('test-room', { id: 'test-room', members, sessions: { recipient: sid }, segments: {}, log: [] })
  }

  if (history === 'invitation') {
    registerInvitations(workDb, rooms.get('test-room'), {
      openingPost: true, postKey, seq: 1, intent: 'request', from: sender.id, route: { to: [recipient.id] },
    })
    workDb.settleWork({ workId, outcome: 'done', force: true })
    workDb.close()
    workDb = openCoordinationDb({ path: workPath })
    const stored = workDb.getWork(workId)
    assert.equal(stored.status, 'done')
    assert.equal(stored.sessionId, sid)
    assert.equal(stored.privacyScoped, false)
    assert.equal(stored.meta.postKey, postKey)
  } else if (history === 'note') {
    workDb.ensureForegroundWork({ workId, botId: recipient.id, sessionId: sid })
  } else if (history !== 'user' && history !== 'missing-work' && history !== 'unknown-origin') {
    const privateWork = history === 'private-delegation' || history === 'private-upstream-delegation'
    workDb.createWork({
      workId,
      botId: recipient.id,
      ...(room === undefined ? { kind: 'task', originKind: 'bot', logicalAddress: 'foreground:recipient' }
        : { kind: 'room_work', originKind: 'group', roomId: 'test-room' }),
      sessionId: history === 'wrong-session' ? 'other-session' : sid,
      privacyScoped: privateWork,
      meta: { callerBotId: sender.id, ...(room === undefined ? { deliverTo: 'user' } : {}) },
    })
    workDb.settleWork({ workId, outcome: 'done', force: true })
    workDb.close()
    workDb = openCoordinationDb({ path: workPath })
    const stored = workDb.getWork(workId)
    assert.equal(stored.status, 'done')
    assert.equal(stored.privacyScoped, privateWork)
    assert.equal(stored.sessionId, history === 'wrong-session' ? 'other-session' : sid)
  }

  data = await native.sessionData.create(sid, { cwd: home })
  const session = native.sessions.prepare(data, { mode: 'create' })
  leave = native.sessions.enter(session)
  native.sessions.announce(session)
  const config = { provider: 'session-test', model: 'original' }
  const requestText = 'Synthetic request for a report'
  const replyText = 'Synthetic reply with the report'
  const userSource = history === 'user' ? { kind: 'user' } : history === 'note' ? {
    kind: BOTS_SOURCE_KIND, form: 'relay', role: 'note', silent: true, coordWorkId: workId, coordNoteSeq: 1,
    senderSessionId: sender.id,
  } : {
    kind: BOTS_SOURCE_KIND,
    form: 'relay',
    role: room === undefined ? 'request' : 'room',
    exchangeId: 'recorded-exchange',
    ...(room === undefined ? { senderSessionId: sender.id } : { roomId: 'test-room', botId: recipient.id }),
    ...(history === 'unknown-origin' ? {} : { coordWorkId: workId }),
    ...(history === 'batch' ? { coordDeliveredSeqs: [1, 2] } : {}),
    ...(history === 'answer' ? { role: 'answer', work: workId, coordDeliveredSeqs: [2] } : {}),
    ...(history === 'invitation' ? { userOriginated: true } : {}),
  }
  session.append('turn/start', { turn: 1 })
  session.append('user/message', {
    id: 'recorded-input', role: 'user', source: userSource, content: [{ type: 'text', text: requestText }],
  }, { surfaceOp: 'append' })
  session.append('user/message', {
    id: 'working-context', role: 'user', source: { kind: 'runtime-context' },
    content: [{ type: 'text', text: 'Synthetic working directory' }],
  }, { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('request/header', { reason: 'initial', header: { config } })
  session.append('assistant/message', {
    stream: [], turn: 1, step: 1,
    message: { id: 'recorded-output', role: 'assistant', source: { kind: 'model', ...config }, content: [{ type: 'text', text: replyText }] },
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await data.flush()

  const requests = []
  const bridge = {
    resolveModelInfo: async () => ({ defaultMaxTokens: 4096 }),
    async completeAuxiliary(request) {
      requests.push(request)
      if (request.model === 'original') return { text: '{"action":"switch"}' }
      return { text: invalidAuxiliaryReply ? 'unparseable' : '{"action":"compact"}' }
    },
  }
  const ctx = {
    get: name => name === 'omnimuxBotLlmBridge' ? bridge : undefined,
    sessionController: {
      async events({ address, throughSeq, beforeSeq, maxMessages }, signal) {
        assert.deepEqual(address, { kind: 'session', sessionId: sid })
        signal.throwIfAborted()
        const events = session.snapshotEvents().filter(event =>
          (throughSeq === undefined || event.seq <= throughSeq) && (beforeSeq === undefined || event.seq < beforeSeq))
        return { records: events.slice(-maxMessages).map(event => ({ event })), hasMore: events.length > maxMessages }
      },
    },
  }
  chatIndex = createChatIndexService(ctx, { dshHome: home })
  const rt = {
    ctx,
    state: { prefs: { auxiliaryModel: `${auxiliaryProvider}/helper` }, privateArchives: [] },
    botOf: id => bots.get(id),
    roomOf: id => rooms.get(id),
    selfOf: id => id === sid ? recipient.id : undefined,
    groupOwners: rooms.size === 0 ? new Map() : new Map([[sid, { botId: recipient.id, roomId: 'test-room' }]]),
    existingCoordDb: () => workDb,
    eventsBackwards: chatIndex.eventsBackwards,
  }
  const contextRuntime = createContextRuntime(ctx)
  const storage = createPartsStorage({ rt, ctx, home, contextRuntime })
  const { askSteward } = createPartsCompaction({
    ...storage, rt, ctx, config: {}, contextRuntime,
    STEWARD_TOKENS_CAP: 1024, STEWARD_LINES_CAP: 10, STEWARD_TIMEOUT_MS: 10_000,
  })
  const decision = await askSteward({ id: sid, session })
  const calls = requests.map(({ provider, model, purpose, sessionId, messages }) => {
    assert.equal(purpose, 'compaction')
    assert.equal(sessionId, sid)
    const prompt = messages.map(message => textOf(message.content)).join('\n')
    assert.ok(prompt.includes(requestText) && prompt.includes(replyText), 'Both closed-turn messages reach the selected model')
    assert.equal(prompt.includes('Synthetic working directory'), false)
    return `${provider}/${model}`
  })
  return { calls, decision }
}

test('steward stays on the session model after a private delegation ends in a regular Bot chat', async t => {
  assert.deepEqual(await probeStewardHistory(t, { history: 'private-delegation' }), {
    calls: ['session-test/original'], decision: 'switch',
  })
})

test('a recipient work cannot prove the origin of a relay note', async t => {
  assert.deepEqual(await probeStewardHistory(t, { history: 'note' }), {
    calls: ['session-test/original'], decision: 'switch',
  })
})

test('a recipient work cannot prove the origin of a relay batch', async t => {
  assert.deepEqual(await probeStewardHistory(t, { history: 'batch' }), {
    calls: ['session-test/original'], decision: 'switch',
  })
})

test('an answer to an ordinary work does not identify the work that supplied it', async t => {
  assert.deepEqual(await probeStewardHistory(t, { history: 'answer' }), {
    calls: ['session-test/original'], decision: 'switch',
  })
})

test('steward stays on the session model when a regular sender passes on privacy-scoped work', async t => {
  assert.deepEqual(await probeStewardHistory(t, { history: 'private-upstream-delegation' }), {
    calls: ['session-test/original'], decision: 'switch',
  })
})

test('steward stays on the session model when a historical delegation work record is missing', async t => {
  assert.deepEqual(await probeStewardHistory(t, { history: 'missing-work' }), {
    calls: ['session-test/original'], decision: 'switch',
  })
})

test('steward stays on the session model when a historical delegation belongs to another session', async t => {
  assert.deepEqual(await probeStewardHistory(t, { history: 'wrong-session' }), {
    calls: ['session-test/original'], decision: 'switch',
  })
})

test('steward stays on the session model when a historical delegation has no recorded work identity', async t => {
  assert.deepEqual(await probeStewardHistory(t, { history: 'unknown-origin' }), {
    calls: ['session-test/original'], decision: 'switch',
  })
})

test('steward uses the configured auxiliary model for ordinary input and verified ordinary delegation', async t => {
  assert.deepEqual(await probeStewardHistory(t, { history: 'user' }), { calls: ['aux-test/helper'], decision: 'compact' })
  assert.deepEqual(await probeStewardHistory(t), { calls: ['aux-test/helper'], decision: 'compact' })
})

test('a group invitation and its attached transcript cannot prove each sender work', async t => {
  assert.deepEqual(await probeStewardHistory(t, { room: 'ordinary', history: 'invitation' }), {
    calls: ['session-test/original'], decision: 'switch',
  })
  assert.deepEqual(await probeStewardHistory(t, { room: 'ordinary' }), { calls: ['session-test/original'], decision: 'switch' })
})

test('steward uses the auxiliary model for verified user input in ordinary groups only', async t => {
  assert.deepEqual(await probeStewardHistory(t, { room: 'ordinary', history: 'user' }), { calls: ['aux-test/helper'], decision: 'compact' })
  assert.deepEqual(await probeStewardHistory(t, { room: 'private', history: 'user' }), { calls: ['session-test/original'], decision: 'switch' })
  assert.deepEqual(await probeStewardHistory(t, { room: 'private' }), { calls: ['session-test/original'], decision: 'switch' })
})

test('steward keeps same-provider auxiliary selection for private history and falls back on invalid auxiliary output for ordinary history', async t => {
  assert.deepEqual(await probeStewardHistory(t, { history: 'private-delegation', auxiliaryProvider: 'session-test' }), {
    calls: ['session-test/helper'], decision: 'compact',
  })
  assert.deepEqual(await probeStewardHistory(t, { invalidAuxiliaryReply: true }), {
    calls: ['aux-test/helper', 'session-test/original'], decision: 'switch',
  })
})
