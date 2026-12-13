import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BotError,
  INITIAL_STATE,
  botDomain,
  indexSessions,
  migrateStateV1ToV2,
  parseInput,
} from './state.js'

test('botDomain v2 accepts v1 persisted snapshots via compatibleVersions: [1]', () => {
  assert.equal(botDomain.version, 2)
  assert.deepEqual(botDomain.compatibleVersions, [1])

  const v1State = {
    revision: 4,
    bots: {
      'bot-1': {
        id: 'bot-1',
        name: 'Researcher',
        workspaceId: 'ws-1',
        sessionId: 'sess-1',
        tasks: [],
        segments: [],
      },
      'bot-2': {
        id: 'bot-2',
        name: 'Editor',
        workspaceId: 'ws-1',
        sessionId: 'sess-2',
        tasks: [],
        segments: [],
      },
    },
    operations: {},
  }

  const parsed = botDomain.global.schema.parse(v1State)
  assert.equal(parsed.revision, 4)

  const migrated = migrateStateV1ToV2(parsed, {
    resolveWorkspacePath: id => (id === 'ws-1' ? '/work/team' : undefined),
  })
  assert.deepEqual(migrated.mainBotIds, ['bot-1'])
  assert.deepEqual(migrated.sections, [])
  assert.deepEqual(migrated.rooms, {})
  assert.deepEqual(migrated.privateArchives, [])
  assert.deepEqual(migrated.localAgents, {})
  assert.deepEqual(migrated.prefs, {})
  assert.deepEqual(migrated.sessionModelSelections, {})
  assert.equal(migrated.bots['bot-1'].workDir, '/work/team')
})

test('migrateStateV1ToV2 skips private Bots when auto-promoting mainBotIds', () => {
  const v1WithPrivate = {
    revision: 1,
    bots: {
      'bot-priv': {
        id: 'bot-priv',
        name: 'Secret',
        sessionId: 'sess-p',
        private: true,
        tasks: [],
        segments: [],
      },
      'bot-pub': {
        id: 'bot-pub',
        name: 'Public',
        sessionId: 'sess-pub',
        tasks: [],
        segments: [],
      },
    },
    operations: {},
  }
  const migrated = migrateStateV1ToV2(v1WithPrivate)
  assert.deepEqual(migrated.mainBotIds, ['bot-pub'])
})

test('indexSessions indexes foreground, retiredTaskSessions, room sessions/segments, and detects conflicts', () => {
  const state = {
    ...INITIAL_STATE,
    bots: {
      'bot-a': {
        id: 'bot-a',
        name: 'Alpha',
        sessionId: 'fg-a',
        segments: [{ sessionId: 'fg-a-old', endedAt: 10 }],
        tasks: [{ id: 'task-1', title: 'T1', sessionId: 't-1', status: 'waiting_work', segments: [] }],
        retiredTaskSessions: ['retired-task-1'],
      },
    },
    rooms: {
      'room-1': {
        id: 'room-1',
        name: 'Editorial',
        sessionId: 'room-relay-1',
        parts: [{ sessionId: 'room-relay-old', endedAt: 20 }],
        sessions: { 'bot-a': 'room-member-a' },
        segments: { 'bot-a': [{ sessionId: 'room-member-a-old', endedAt: 30 }] },
      },
    },
  }
  const owned = indexSessions(state)
  assert.equal(owned.get('fg-a')?.foreground, true)
  assert.equal(owned.get('fg-a-old')?.blocked, true)
  assert.equal(owned.get('t-1')?.blocked, false)
  assert.equal(owned.get('retired-task-1')?.blocked, true)
  assert.equal(owned.get('room-relay-1')?.relay, true)
  assert.equal(owned.get('room-relay-old')?.blocked, true)
  assert.equal(owned.get('room-member-a')?.groupMember, true)
  assert.equal(owned.get('room-member-a')?.blocked, false)
  assert.equal(owned.get('room-member-a-old')?.blocked, true)

  const duplicateState = structuredClone(state)
  duplicateState.bots['bot-a'].retiredTaskSessions.push('fg-a')
  assert.throws(() => indexSessions(duplicateState), BotError)
})

test('parseInput validates v1 and v2 actions and rejects unknown fields', () => {
  assert.throws(() => parseInput({ action: 'createBot', requestId: 'r1', name: 'A', workspaceId: 'w1', cwd: '/bad' }), { code: 'invalid' })
  const v2Create = parseInput({
    action: 'createBot',
    requestId: 'r2',
    name: 'Writer',
    workDir: '/tmp/writer',
    role: '文案',
    instructions: 'Write cleanly',
    extraDirs: ['/tmp/shared'],
  })
  assert.equal(v2Create.action, 'createBot')
  assert.equal(v2Create.workDir, '/tmp/writer')
})

test('migrateStateV1ToV2 handles mainBotIds: null without throwing TypeError', () => {
  const migrated = migrateStateV1ToV2({
    revision: 2,
    bots: {
      'bot-1': { id: 'bot-1', name: 'Chief', sessionId: 'sess-1', tasks: [], segments: [] },
    },
    operations: {},
    mainBotIds: null,
  })
  assert.deepEqual(migrated.mainBotIds, ['bot-1'])
})

test('BotError preserves structured details and schema accepts finishTask.force + Wave 1 alert maps', () => {
  const err = new BotError('busy', 'Task blocked', { details: { kind: 'close_guard', openCalls: [{ callId: 'c1' }] } })
  assert.equal(err.code, 'busy')
  assert.deepEqual(err.details, { kind: 'close_guard', openCalls: [{ callId: 'c1' }] })

  const parsedInput = parseInput({
    action: 'finishTask',
    requestId: 'finish-1',
    botId: 'bot-1',
    taskId: 'task-1',
    expectedSessionId: 'sess-1',
    force: true,
  })
  assert.equal(parsedInput.force, true)

  const parsedState = botDomain.global.schema.parse({
    ...INITIAL_STATE,
    sideChatAlerts: { sidechatfail_abc: 1700000000 },
    stallNotified: { 'w_1:r0:k1': 1700000100 },
  })
  assert.deepEqual(parsedState.sideChatAlerts, { sidechatfail_abc: 1700000000 })
  assert.deepEqual(parsedState.stallNotified, { 'w_1:r0:k1': 1700000100 })
})
