import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import * as memoryEntries from '../vendor/memory-entries.js'
import { writtenIn } from '../vendor/memory-copy.js'
import { redactSecretsForLog } from '../vendor/secret-mask.js'
import {
  DSH_AGENTS_FILE_MAX_BYTES,
  clipAgentsMarkdown,
  hashAgentsFile,
  readAgentsContext,
  readAgentsFileStatus,
  resolveBotAgentsContext,
  resolveBotAgentsFolder,
} from './agents-context.js'
import * as memoryModule from './memory.js'
import * as memoryHelpers from './memory-helpers.js'
import { createMemoryLlm } from './memory-llm.js'
import { createMemoryTools } from './memory-tools.js'
import { createMemoryPanel } from './memory-panel.js'

const EXPECTED_EXPORTS = [
  'MEMORY_LIMITS',
  'addLink',
  'cleanEntry',
  'cleanTopic',
  'formatEntry',
  'insertEntry',
  'install',
  'looksSecret',
  'matchEntries',
  'parseAsk',
  'parseMemory',
  'parseReview',
  'removeLink',
  'reviewEntries',
  'splitMeta',
  'writtenIn',
]

const EXPECTED_API_KEYS = [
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

test('memory.js preserves exact 16 exports, disabledMemoryApi(), and install(rt) 30-key API contract', async () => {
  assert.deepEqual(Object.keys(memoryModule).sort(), EXPECTED_EXPORTS)
  assert.equal(memoryModule.MEMORY_LIMITS, memoryEntries.MEMORY_LIMITS)
  assert.equal(memoryModule.addLink, memoryEntries.addLink)
  assert.equal(memoryModule.writtenIn, writtenIn)

  const disabled = memoryModule.install({ config: { memory: false } })
  assert.equal(disabled.memoryEnabled, false)
  assert.deepEqual(disabled.definitions, [])
  await assert.rejects(() => disabled.memoryEndpoint('memory-view'), /turned off/i)

  const home = mkdtempSync(join(tmpdir(), 'omnimux-memory-api-'))
  let toolDisposeCount = 0
  try {
    const rt = {
      home,
      config: {},
      state: { bots: {}, rooms: {}, prefs: {} },
      ctx: {
        get: () => undefined,
        on: () => () => {},
        tools: {
          register: () => () => { toolDisposeCount += 1 },
        },
      },
      botOf: () => undefined,
      roomOf: () => undefined,
      warn: () => {},
    }
    const api = memoryModule.install(rt)
    assert.deepEqual(Object.keys(api).sort(), EXPECTED_API_KEYS)
    assert.equal(api.memoryEnabled, true)
    assert.equal(api.definitions.length, 3)
    await api.flush()
    api.close()
    assert.equal(toolDisposeCount, 3)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('memory-helpers.js pure tokenizers, validators, ranking, and clipping helpers behave deterministically', () => {
  assert.deepEqual([...memoryHelpers.tokenizeQueryWords('Check Auth Token')], ['check', 'auth', 'token'])
  assert.equal(memoryHelpers.isFlatMarkdownFile('prefs.md'), true)
  assert.equal(memoryHelpers.isFlatMarkdownFile('nested/prefs.md'), false)
  assert.deepEqual(memoryHelpers.parseTopicInput('Build Rules'), { topic: 'build-rules' })
  assert.equal(typeof memoryHelpers.parseTopicInput('"bad"').error, 'string')

  assert.throws(
    () => memoryHelpers.validateMemoryConfigPatch({ autoRecall: 'yes' }),
    /boolean/i,
  )
  assert.doesNotThrow(() => memoryHelpers.validateMemoryConfigPatch({ autoRecall: true, limits: { entry: 500 } }))

  const clipped = memoryHelpers.clipSummaryLines(
    [{ topic: 'tools', entries: [{ text: 'First short item' }, { text: 'Second longer item exceeds limit' }] }],
    26,
    '2026-12-14',
  )
  assert.deepEqual(clipped, ['- [[tools]] First short item'])
})

test('memory-llm.js resolves model precedence cleanly and aborts active controllers safely', async () => {
  const llm = createMemoryLlm({
    rt: {
      state: { prefs: { language: 'zh-CN' } },
      desiredModel: async () => 'openai/gpt-5',
      defaultModel: async () => 'openai/fallback',
      warn: () => {},
    },
    ctx: {},
    noteWindow: () => {},
    windowTokenCap: () => 20_000,
    isClosed: () => false,
  })

  assert.equal(await llm.resolveModelForBot({ id: 'b1' }), 'openai/gpt-5')
  assert.equal(llm.currentLanguage(), 'Chinese (简体中文)')
  assert.equal(await llm.estimatePanelCharBudget({ id: 'b2' }), 40_000)
  assert.equal(await llm.estimatePanelCharBudget(undefined), 4_000)
  llm.abortActiveControllers()
})

test('memory-tools.js and memory-panel.js register the 3 memory tools and route panel endpoints', async () => {
  const registered = []
  const storeStub = {
    ownScope: id => ({ kind: 'own', botId: id }),
    groupScope: id => ({ kind: 'group', roomId: id }),
    dirOf: () => '/tmp',
    scopeKey: () => 'own:b1',
    parseScopeKey: () => ({ kind: 'own', botId: 'b1' }),
    keeperOf: () => undefined,
    mainLimit: () => 4000,
    writeDenied: () => undefined,
    writable: () => true,
    loadScope: () => [],
    searchEntries: () => [],
    allEntries: () => [],
    queued: async fn => fn(),
    settled: async fn => fn(),
    recoverPending: async () => {},
    publish: () => {},
    writeStep: () => {},
    removeStep: () => {},
    writeText: async () => {},
    journalPathsOf: () => [],
    readAllJournalRows: () => [],
    reverseJournalChunks: async function* () {},
    secretEntry: () => false,
    entryProblem: () => undefined,
    makeRoom: () => {},
    roomInTopic: () => {},
    insertWithRoom: () => {},
    movedRowMeta: () => ({}),
    addEntry: async () => {},
    addEntryNow: async () => {},
    replaceEntry: async () => {},
    removeEntry: async () => {},
    removeEntryNow: async () => {},
    findOne: () => undefined,
    actorMeta: () => ({}),
  }

  const tools = createMemoryTools({
    rt: { botOf: () => undefined, roomOf: () => undefined },
    ctx: { tools: { register: def => { registered.push(def.name); return () => {} } } },
    store: storeStub,
    scopeDisplayLabel: () => 'your memory',
    tagOfScope: () => 'yours',
    today: () => '2026-12-14',
  })

  assert.equal(tools.definitions.length, 3)
  assert.deepEqual(registered, ['omnimux_bot_remember', 'omnimux_bot_forget', 'omnimux_bot_recall'])
  tools.disposeTools()

  const panel = createMemoryPanel({
    rt: { load: async () => {}, state: { prefs: { memoryAutoRecall: true, memoryLimits: {} } }, botOf: () => undefined, roomOf: () => undefined },
    store: storeStub,
    summariesDir: '/tmp/mem-summaries',
    scopeDisplayLabel: () => 'your memory',
    today: () => '2026-12-14',
    currentLanguage: () => 'en',
    botShot: async () => '',
    estimatePanelCharBudget: async () => 4000,
    tidySvc: { undoTidy: async () => {}, tidyNow: async () => {}, busy: () => false, status: () => ({}) },
    isClosed: () => false,
  })

  const cfgRes = await panel.memoryEndpoint('memory-config', { memoryAutoRecall: true })
  assert.equal(cfgRes.ok, true)
  panel.clearPanelSummary('b1')
  await panel.waitActiveSummaries()
  await assert.rejects(() => panel.memoryEndpoint('unknown-op'), /Unknown endpoint/i)
})

test('agents-context.js bounds reads, scrubs secrets before clipping, enforces O_NOFOLLOW/private-path containment, and recall is concurrency-safe', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-agents-ctx-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const workDir = join(dir, 'work')
  const outsideDir = join(dir, 'outside')
  const dataRoot = join(dir, 'data')
  mkdirSync(workDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
  mkdirSync(dataRoot, { recursive: true })

  assert.equal(DSH_AGENTS_FILE_MAX_BYTES, 1_048_576)
  assert.match(clipAgentsMarkdown('a'.repeat(50), 20), /\[\.\.\.\]$/)

  const agentsPath = join(workDir, 'AGENTS.md')
  const token = ['sk', 'proj', '1234567890abcdef1234567890abcdef1234567890'].join('-')
  writeFileSync(agentsPath, `# Repo rules\nToken: ${token}\n`, 'utf8')
  const readRes = await readAgentsFileStatus(workDir, { scrub: s => redactSecretsForLog(s) })
  assert.equal(readRes.status, 'ok')
  assert.equal(readRes.text.includes('sk-proj-'), false, 'secrets must be scrubbed before returning AGENTS.md')
  assert.match(readRes.text, /# Repo rules/)

  // Escaping symlink is rejected
  const escapedTarget = join(outsideDir, 'secret.md')
  writeFileSync(escapedTarget, '# Outside\n', 'utf8')
  const symlinkPath = join(workDir, 'sub', 'AGENTS.md')
  mkdirSync(join(workDir, 'sub'), { recursive: true })
  symlinkSync(escapedTarget, symlinkPath)
  const escapedRes = await readAgentsFileStatus(join(workDir, 'sub'))
  assert.equal(escapedRes.status, 'blocked')

  // Private path guard rejects resolving into another Bot's private folder
  const privateBlocked = await resolveBotAgentsContext(
    {
      inData: () => false,
      isPrivatePathBlocked: () => true,
    },
    { id: 'bot-a', workDir },
  )
  assert.equal(privateBlocked, undefined)

  const okCtx = await resolveBotAgentsContext(
    { inData: () => false, isPrivatePathBlocked: () => false },
    { id: 'bot-a', workDir },
  )
  assert.equal(typeof okCtx?.text, 'string')
  assert.equal(typeof await hashAgentsFile(workDir), 'string')

  // 1-arg clipAgentsMarkdown defaults to 12,000 chars and does not return ''
  assert.equal(clipAgentsMarkdown('hello'), 'hello')
  assert.ok(clipAgentsMarkdown('x'.repeat(13_000)).length <= 12_000)

  // Non-git subfolder containment: must NOT climb to ancestor AGENTS.md without a .git boundary
  const nonGitParent = join(dir, 'non-git-parent')
  const nonGitSub = join(nonGitParent, 'nested', 'sub')
  mkdirSync(nonGitSub, { recursive: true })
  writeFileSync(join(nonGitParent, 'AGENTS.md'), '# Ancestor should not leak\n', 'utf8')
  const nonGitFolder = await resolveBotAgentsFolder(
    { inData: () => false, isPrivatePathBlocked: () => false },
    { id: 'bot-a', workDir: nonGitSub },
  )
  const nonGitCtx = await resolveBotAgentsContext(
    { inData: () => false, isPrivatePathBlocked: () => false },
    { id: 'bot-a', workDir: nonGitSub },
  )
  assert.equal(nonGitFolder, undefined)
  assert.equal(nonGitCtx, undefined)

  // Once a .git root exists at nonGitParent, nested sub discovers nonGitParent/AGENTS.md
  mkdirSync(join(nonGitParent, '.git'), { recursive: true })
  const gitCtx = await resolveBotAgentsContext(
    { inData: () => false, isPrivatePathBlocked: () => false },
    { id: 'bot-a', workDir: nonGitSub },
  )
  assert.match(gitCtx?.text ?? '', /Ancestor should not leak/)

  // memory-tools omnimux_bot_recall declares isConcurrencySafe() === true
  const registeredTools = []
  const mTools = createMemoryTools({
    rt: { botOf: () => undefined, roomOf: () => undefined },
    ctx: { tools: { register: def => { registeredTools.push(def); return () => {} } } },
    store: { scopeOf: () => undefined, writable: () => {}, queued: fn => fn(), recoverPending: async () => {}, publish: async () => {}, loadScope: () => [], searchEntries: () => [], writeText: async () => {}, journalPathsOf: () => [], readAllJournalRows: () => [], reverseJournalChunks: async function* () {}, secretEntry: () => false, entryProblem: () => undefined, makeRoom: () => {}, roomInTopic: () => {}, insertWithRoom: () => {}, movedRowMeta: () => ({}), addEntry: async () => {}, addEntryNow: async () => {}, replaceEntry: async () => {}, removeEntry: async () => {}, removeEntryNow: async () => {}, findOne: () => undefined, actorMeta: () => ({}) },
    scopeDisplayLabel: () => 'your memory',
    tagOfScope: () => 'yours',
    today: () => '2026-12-14',
  })
  const recallDef = registeredTools.find(d => d.name === 'omnimux_bot_recall')
  assert.equal(recallDef?.isConcurrencySafe?.({}), true)
  mTools.disposeTools()
})
