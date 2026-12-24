import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import * as partsModule from './parts.js'
import * as partsHelpers from './parts-helpers.js'
import { createPartsStorage } from './parts-storage.js'
import { createPartsCompaction } from './parts-compaction.js'
import { createPartsSwitch } from './parts-switch.js'

const EXPECTED_EXPORTS = [
  'canonicalHeadings',
  'cardText',
  'createClock',
  'historyEntry',
  'install',
  'normalizeNoteHeadings',
  'readReply',
  'replyText',
]

const EXPECTED_API_KEYS = [
  'adoptCompaction',
  'askSteward',
  'checkContext',
  'clock',
  'close',
  'condense',
  'condenseRange',
  'decide',
  'deleteSegmentNotes',
  'finishEngineSwitchHandoff',
  'forgetBotParts',
  'forgetGroupParts',
  'forgetSessionParts',
  'handoffLines',
  'handoffPackage',
  'heldBack',
  'historyEntry',
  'isSwitchingPart',
  'noteText',
  'partLines',
  'partsOf',
  'partsOfThread',
  'pruneToolResults',
  'readSegmentNote',
  'sessionTokens',
  'startSwitch',
  'summaryThrough',
  'writeCheckpoint',
  'writeSegmentNote',
]

test('parts.js preserves exact 8 exports, install(rt) 29-key API contract, and close() disposal', () => {
  assert.deepEqual(Object.keys(partsModule).sort(), EXPECTED_EXPORTS)
  assert.equal(partsModule.createClock, partsHelpers.createClock)
  assert.equal(partsModule.cardText, partsHelpers.cardText)
  assert.equal(partsModule.readReply, partsHelpers.readReply)
  assert.equal(partsModule.replyText, partsHelpers.replyText)
  assert.equal(partsModule.historyEntry, partsHelpers.historyEntry)
  assert.equal(partsModule.canonicalHeadings, partsHelpers.canonicalHeadings)
  assert.equal(partsModule.normalizeNoteHeadings, partsHelpers.normalizeNoteHeadings)

  const home = mkdtempSync(join(tmpdir(), 'omnimux-parts-api-'))
  let disposedCount = 0
  try {
    const rt = {
      home,
      config: { timeZone: 'UTC' },
      state: { bots: {}, rooms: {} },
      ctx: {
        get: () => undefined,
        on: () => () => { disposedCount += 1 },
      },
      warn: () => {},
    }
    const api = partsModule.install(rt)
    assert.deepEqual(Object.keys(api).sort(), EXPECTED_API_KEYS)
    assert.equal(rt.startSwitch, api.startSwitch)
    assert.equal(api.isSwitchingPart('missing-session'), false)
    assert.equal(disposedCount, 0)
    api.close()
    assert.equal(disposedCount, 6)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('parts-helpers.js pure formatters, note heading validators, and aux serializers work cleanly', () => {
  const fmt = partsHelpers.createClock('UTC')
  assert.equal(fmt(0), '1970-01-01 00:00')
  assert.equal(fmt('not-a-date'), '')

  assert.equal(
    partsHelpers.cardText(JSON.stringify({
      question: 'Ship batch?',
      detail: 'all checks green',
      options: [{ label: 'Yes' }, { label: 'Hold' }],
    })),
    '[Question card] Ship batch? (all checks green)\nOptions: Yes / Hold',
  )

  const rawNote = [
    '```markdown',
    '## Goals',
    'Deliver Batch 6.14 cleanly.',
    '## Progress',
    'All four modules extracted.',
    '## Next step',
    'Run full test suite and gates.',
    '```',
  ].join('\n')
  const normalized = partsHelpers.normalizeNoteHeadings(rawNote)
  assert.deepEqual(partsHelpers.findMissingRequiredSections(normalized), [])
  assert.equal(
    partsHelpers.canonicalHeadings('## G\nDeliver\n\n## P\nHalfway', ['Goals', 'Progress']),
    '## Goals\nDeliver\n\n## Progress\nHalfway',
  )

  const aux = partsHelpers.serializeMessagesForAux([
    { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    { role: 'assistant', content: [{ type: 'tool-call', name: 'read', arguments: { path: 'a.js' } }] },
  ])
  assert.equal(aux.length, 2)
  assert.equal(partsHelpers.isOverflowFailure({ code: 'CONTEXT_WINDOW_EXCEEDED' }), true)
})

test('parts-storage.js isolates segment notes, handoff package rendering, and thread lookup', async () => {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-parts-storage-'))
  try {
    const rt = {
      state: {
        bots: {
          helper: {
            id: 'helper',
            name: 'Helper',
            sessionId: 'sess-current',
            segments: [{ sessionId: 'sess-prev', part: 1, endedAt: 100 }],
          },
        },
        rooms: {},
      },
      selfOf: sid => (sid === 'sess-current' || sid === 'sess-prev' ? 'helper' : undefined),
      chatOf: id => (id === 'helper' ? 'sess-current' : undefined),
      roomOf: () => undefined,
      botOf: id => (id === 'helper' ? rt.state.bots.helper : undefined),
      warn: () => {},
    }
    const storage = createPartsStorage({
      rt,
      ctx: { get: () => undefined },
      home,
      clock: partsHelpers.createClock('UTC'),
      contextRuntime: { isLocal: () => false, measure: () => ({ workingTokens: 12 }) },
      RECENT_LINE_CAP: 4000,
      LIST_TOKENS_CAP: 4096,
      LIST_LINE_CAP: 400,
      TRAIL_CALLS_CAP: 18,
      TRAIL_TOKENS_CAP: 1500,
    })

    const wrote = await storage.writeSegmentNote('sess-prev', '## Goals\nKeep moving')
    assert.equal(wrote, true)
    assert.equal(storage.readSegmentNote({ sessionId: 'sess-prev' }), '## Goals\nKeep moving')
    assert.equal(storage.noteText({ sessionId: 'sess-prev' }, { forSelf: true }), '## Goals\nKeep moving')
    assert.deepEqual(storage.partsOfThread('helper', 'sess-current').map(p => p.sessionId), ['sess-prev', 'sess-current'])

    await storage.deleteSegmentNotes(['sess-prev'])
    assert.equal(storage.readSegmentNote({ sessionId: 'sess-prev' }), undefined)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('parts-compaction.js and parts-switch.js encapsulate internal state and enforce readOnly guard', async () => {
  const compaction = createPartsCompaction({
    rt: { state: { questions: {}, views: {} }, selfOf: () => 'helper', roomOf: () => undefined, warn: () => {} },
    ctx: { get: () => undefined },
    config: {},
    contextRuntime: { bumpEpoch: () => {}, setPartBase: () => {}, isLocal: () => false, measure: () => ({ workingTokens: 0 }) },
    clock: partsHelpers.createClock('UTC'),
    RECENT_TOKENS_CAP: 16384,
    RECENT_LINE_CAP: 4000,
    TRAIL_TOKENS_CAP: 1500,
    NOTE_RETRY_TOKENS: 16384,
    NOTE_TIMEOUT_MS: 600000,
    STEWARD_TOKENS_CAP: 4096,
    STEWARD_TIMEOUT_MS: 120000,
    STEWARD_LINES_CAP: 40,
    measureSessionTokens: () => ({ totalTokens: 100 }),
    tokensOf: () => 100,
    isLocalSession: () => false,
    workingSizeOf: () => 0,
    locateSessionOwner: () => undefined,
    partsOf: () => [],
    partsOfThread: () => [],
    partLines: () => ({ lines: [] }),
    recentToolActivity: async () => [],
  })

  assert.equal(compaction.detectActiveWork({ id: 'sess-1' }).liveActivity, false)
  compaction.clearMidTurnCondensed('sess-1')
  compaction.forgetCompactionSession('sess-1')
  compaction.restoreCompaction()

  const switcher = createPartsSwitch({
    rt: { state: { switching: { old: { next: 'new' } } }, warn: () => {} },
    ctx: { get: () => undefined },
    isReadOnly: () => true,
    RECENT_TOKENS_CAP: 16384,
    NOTE_RETRY_TOKENS: 16384,
    NOTE_TIMEOUT_MS: 600000,
    writeSegmentNote: async () => true,
    measureSessionTokens: () => ({ totalTokens: 100 }),
    tokensOf: () => 100,
    isLocalSession: () => false,
    workingSizeOf: () => 0,
    locateSessionOwner: () => undefined,
    partsOf: () => [],
    partsOfThread: () => [],
    resolveRawNote: () => undefined,
    handoffPackage: () => '',
    handoffLines: async () => ({ recent: [], earlier: [], tools: [], unlisted: 0, complete: true }),
    resolveAuxPlan: async () => ({ effort: 'off', limit: 16384 }),
    invokeBridgeAux: async () => ({ text: '', finish: 'stop' }),
    resolveLinesForSession: async () => undefined,
    detectActiveWork: () => ({ liveActivity: false }),
    decide: async () => 'switch',
    condense: async () => false,
    clearMidTurnCondensed: () => {},
  })

  assert.equal(switcher.isSwitchingPart('sess-1'), false)
  assert.equal(await switcher.startSwitch({ id: 'sess-1' }), false)
  assert.equal(await switcher.heldBack(), undefined)
  switcher.forgetSwitchSession('sess-1')
})
