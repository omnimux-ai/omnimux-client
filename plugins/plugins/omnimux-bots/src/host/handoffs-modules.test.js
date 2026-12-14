import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { detectSupersededRevisionWarning as deliveryRevisionWarning } from './delivery.js'
import * as handoffsModule from './handoffs.js'
import { createHandoffsReceipts, TEXT_KEPT } from './handoffs-receipts.js'
import { createHandoffsWork } from './handoffs-work.js'
import { createHandoffsDispatch } from './handoffs-dispatch.js'
import { createHandoffTools } from './handoffs-tools.js'

const EXPECTED_EXPORTS = ['createHandoffsService', 'detectSupersededRevisionWarning']

const EXPECTED_API_KEYS = [
  'answerText',
  'answerWork',
  'askBackWork',
  'cancelWork',
  'cancelWorkByUser',
  'close',
  'closedWorkOf',
  'createCall',
  'definitions',
  'ensureForegroundWorkForBot',
  'findDbWork',
  'forgetBotWork',
  'hasHeldWork',
  'holdWork',
  'keepResultFile',
  'needInputWorksFor',
  'openWorksBetween',
  'pausedWorksView',
  'pruneOrphanResultFiles',
  'readResultFile',
  'recordWorkProgress',
  'requests',
  'resolveWork',
  'resolveWorkForSession',
  'resumePausedWork',
  'spillLongMessage',
  'upstreamOf',
  'waitingView',
  'worksView',
]

test('handoffs.js preserves exact 2 exports, 29-key service API, 5 tools, and close() cleanup', () => {
  assert.deepEqual(Object.keys(handoffsModule).sort(), EXPECTED_EXPORTS)
  assert.equal(handoffsModule.detectSupersededRevisionWarning, deliveryRevisionWarning)

  const home = mkdtempSync(join(tmpdir(), 'omnimux-handoffs-api-'))
  const registeredNames = []
  let disposedTools = 0
  let offSettledCalls = 0
  try {
    const svc = handoffsModule.createHandoffsService(
      {
        tools: {
          register: (tool) => {
            registeredNames.push(tool.name)
            return () => { disposedTools += 1 }
          },
        },
      },
      {
        dshHome: home,
        scheduler: {
          coordDb: null,
          isReadOnly: () => false,
          addWorkSettledListener: () => () => { offSettledCalls += 1 },
        },
      },
    )
    assert.deepEqual(Object.keys(svc).sort(), EXPECTED_API_KEYS)
    assert.deepEqual(registeredNames, [
      'omnimux_bot_delegate',
      'omnimux_bot_ask_back',
      'omnimux_bot_answer_work',
      'omnimux_bot_cancel_work',
      'omnimux_bot_note',
    ])
    assert.equal(svc.definitions.length, 5)
    svc.close()
    svc.close()
    assert.equal(offSettledCalls, 1)
    assert.equal(disposedTools, 5)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('handoffs-receipts.js manages kept result files, spilled messages, and disposed short-circuit', async () => {
  const resultsDir = mkdtempSync(join(tmpdir(), 'omnimux-handoffs-receipts-'))
  let disposed = false
  try {
    const receipts = createHandoffsReceipts({
      ctx: {},
      resultsDir,
      coordDb: () => null,
      hasCoordDb: () => false,
      writes: () => true,
      isDisposed: () => disposed,
      warn: () => {},
    })

    const shortKept = receipts.keepResultFile('W1', 'short text')
    assert.equal(shortKept, undefined)

    const longBody = 'x'.repeat(TEXT_KEPT + 25)
    const fileName = receipts.keepResultFile('W2', longBody)
    assert.equal(fileName, 'W2.txt')
    assert.equal(receipts.readResultFile('W2.txt'), longBody)
    assert.equal(receipts.keptName('handoff-results/W2.txt'), 'W2.txt')

    const inlineSpill = await receipts.spillLongMessage('small note', 'note.txt')
    assert.deepEqual(inlineSpill, { text: 'small note', spilled: false, length: 10 })

    disposed = true
    assert.equal(await receipts.pruneOrphanResultFiles(), undefined)
  } finally {
    rmSync(resultsDir, { recursive: true, force: true })
  }
})

test('handoffs-work.js encapsulates heldAnswers and exposes clean view queries', () => {
  const workSvc = createHandoffsWork({
    ctx: {},
    ownerOf: () => undefined,
    botOf: () => undefined,
    roomOf: () => undefined,
    scheduler: { isReadOnly: () => false },
    getBotTasks: () => undefined,
    teamDirOf: () => '/tmp/team',
    onStateChanged: () => {},
    coordDb: () => null,
    hasCoordDb: () => false,
    writableCoordDb: () => false,
    requests: { cancelForBot: () => {} },
    nameOf: () => undefined,
    resultName: id => `${id}.txt`,
    keptName: f => f,
    readResultFile: () => undefined,
    readResultReceipt: () => undefined,
  })

  workSvc.holdWork('w-hold-1', { text: 'pending' })
  assert.equal(workSvc.hasHeldWork('w-hold-1'), true)
  workSvc.clearHeldAnswer('w-hold-1')
  assert.equal(workSvc.hasHeldWork('w-hold-1'), false)

  workSvc.holdWork('w-hold-2', { text: 'pending-2' })
  assert.equal(workSvc.hasHeldWork('w-hold-2'), true)
  workSvc.clearAllHeldAnswers()
  assert.equal(workSvc.hasHeldWork('w-hold-2'), false)
  assert.deepEqual(workSvc.waitingView(), {})
  assert.deepEqual(workSvc.pausedWorksView(), [])
  assert.deepEqual(workSvc.worksView(), [])
})

test('handoffs-dispatch.js and handoffs-tools.js enforce caller session identity and tool registration', () => {
  const activeAgent = { id: 'sess-active' }
  const dispatch = createHandoffsDispatch({
    ctx: { agents: { get: id => (id === 'sess-active' ? activeAgent : undefined) } },
    getState: () => ({ bots: {}, rooms: {} }),
    ownerOf: id => (id === 'sess-active' ? { blocked: false, bot: { id: 'main', name: 'Main' } } : { blocked: true }),
    scheduler: {},
    getBotTasks: () => undefined,
    getGroups: () => undefined,
    onStateChanged: () => {},
    warn: () => {},
    coordDb: () => null,
    hasCoordDb: () => false,
    nextWorkRef: () => 'W1',
    spillLongMessage: text => ({ text }),
    workspaceOf: () => '/tmp/main',
    ensureForegroundWorkForBot: () => 'fg-1',
    createCall: () => ({ workId: 'w-1', workRef: 'W1' }),
  })

  assert.equal(dispatch.resolveCaller(undefined), undefined)
  assert.equal(dispatch.resolveCaller({ id: 'sess-active' }), undefined)
  const valid = dispatch.resolveCaller(activeAgent)
  assert.equal(valid?.bot?.id, 'main')

  const registered = []
  const tools = createHandoffTools({
    ctx: { tools: { register: def => { registered.push(def.name); return () => {} } } },
    botOf: () => undefined,
    roster: { isMain: () => true },
    privacy: undefined,
    scheduler: {},
    getBotTasks: () => undefined,
    onStateChanged: () => {},
    warn: () => {},
    coordDb: () => null,
    hasCoordDb: () => false,
    requests: {},
    spillLongMessage: text => ({ text }),
    findDbWork: () => undefined,
    resolveWork: () => undefined,
    closedWorkOf: () => undefined,
    resolveWorkForSession: () => undefined,
    upstreamOf: () => undefined,
    askBackWork: () => {},
    answerWork: () => {},
    cancelWork: () => {},
    needInputWorksFor: () => [],
    openWorksBetween: () => [],
    resolveCaller: dispatch.resolveCaller,
    dispatchDelegation: async () => 'ok',
  })

  assert.equal(tools.definitions.length, 5)
  assert.deepEqual(registered, [
    'omnimux_bot_delegate',
    'omnimux_bot_ask_back',
    'omnimux_bot_answer_work',
    'omnimux_bot_cancel_work',
    'omnimux_bot_note',
  ])
})
