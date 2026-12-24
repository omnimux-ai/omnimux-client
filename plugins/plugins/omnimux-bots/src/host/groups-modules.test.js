import test from 'node:test'
import assert from 'node:assert/strict'

import * as groups from './groups.js'
import * as groupHelpers from './groups-helpers.js'
import { createGroupTools } from './groups-tools.js'

const EXPECTED_GROUPS_EXPORTS = [
  'MAX_GROUP_MEMBERS',
  'MAX_NOTICE_CHARS',
  'MAX_ROOM_NAME_CHARS',
  'MIN_GROUP_MEMBERS',
  'ROOM_LOG_CACHE_MAX',
  'ROOM_WORK_GRACE_MS',
  'createGroupsService',
  'groupBook',
  'pickRoom',
]

const EXPECTED_SERVICE_KEYS = [
  'activeInRoom',
  'adoptRoomWorks',
  'appendRoomRow',
  'callInGroup',
  'close',
  'createGroup',
  'deleteGroup',
  'discardRelayContexts',
  'ensureMemberSession',
  'ensureRoomSession',
  'hasActiveRoomCalls',
  'hasActiveRoomTurns',
  'isSpeakingInRoom',
  'listActiveRoomSpeakers',
  'logRoomRow',
  'onBotDeleted',
  'pickRoom',
  'postUserMessage',
  'readRelayCoverage',
  'readRelayReceipt',
  'readRoomHistory',
  'recheckRoomWork',
  'resolveGroupSession',
  'roomBySessionId',
  'roomRowsView',
  'roomSessionForMemberSession',
  'stopOtherRoomWork',
  'stopRoomMember',
  'stopRoomWork',
  'tools',
  'triggerGoalTurn',
  'updateGroup',
  'wakeGroupParent',
]

test('groups.js preserves exact 9-export surface, helper identity, and 32-key service API', () => {
  assert.deepEqual(Object.keys(groups).sort(), EXPECTED_GROUPS_EXPORTS)
  assert.strictEqual(groups.pickRoom, groupHelpers.pickRoom)
  assert.strictEqual(groups.groupBook, groupHelpers.groupBook)
  assert.strictEqual(groups.MIN_GROUP_MEMBERS, groupHelpers.MIN_GROUP_MEMBERS)
  assert.strictEqual(groups.MAX_GROUP_MEMBERS, groupHelpers.MAX_GROUP_MEMBERS)

  const service = groups.createGroupsService({}, {
    getState: () => ({ bots: {}, rooms: {} }),
  })
  assert.deepEqual(Object.keys(service).sort(), EXPECTED_SERVICE_KEYS)
  assert.equal(service.tools.length, 5)
  assert.doesNotThrow(() => service.close())
})

test('groups-helpers provides pure validators, normalization, room picking, and member prompt builder', () => {
  assert.equal(groupHelpers.trimString('  hi  '), 'hi')
  assert.deepEqual(groupHelpers.parseBotText('[PASS]'), { text: '', passed: true })
  assert.equal(groupHelpers.parseBotText('ready').passed, false)
  assert.equal(groupHelpers.isUnsupportedMediaError({ code: 'UNSUPPORTED_CONTENT' }), true)
  assert.equal(groupHelpers.errorTextOf(new Error('boom')), 'boom')

  const files = groupHelpers.normalizeRoomFiles([{ type: 'image', name: 'snap.png', size: 128 }])
  assert.deepEqual(files, [{ kind: 'image', name: 'snap.png', size: 128 }])

  const stateObj = {
    bots: {
      main: { id: 'main', name: 'Coordinator', workDir: '/work/main' },
      worker: { id: 'worker', name: 'Researcher' },
      secret: { id: 'secret', name: 'Vault', private: true },
    },
    mainBotIds: ['main'],
    rooms: {
      'r-1': {
        id: 'r-1',
        name: 'Design Room',
        members: ['main', 'worker'],
        admin: 'main',
        mode: 'admin',
        sessionId: 'sess-room-1',
        sessions: { main: 'sess-main-room' },
        notice: 'Stay focused',
      },
    },
  }

  assert.equal(groupHelpers.pickRoom('design room', stateObj)?.id, 'r-1')
  assert.equal(groupHelpers.resolveMemberBot(stateObj, 'researcher')?.id, 'worker')
  assert.equal(groupHelpers.autoRoomName(['main', 'worker'], stateObj), 'Coordinator, Researcher')
  assert.throws(() => groupHelpers.validateRoomName('Design Room', stateObj), /already exists/)
  assert.equal(groupHelpers.validateReplyMode('everyone'), 'everyone')
  assert.equal(groupHelpers.validateNotice('  hello  '), 'hello')

  const validators = groupHelpers.createGroupValidators({
    ctx: {},
    getState: () => stateObj,
    getTeamDir: () => '/team',
  })

  assert.deepEqual(validators.validateMembers(['Coordinator', 'worker'], stateObj), ['main', 'worker'])
  assert.throws(() => validators.validateMembers(['main', 'secret'], stateObj), /Private Bot/)
  assert.equal(validators.validatePermission('default', { actor: 'user' }), 'default')
  assert.deepEqual(validators.resolveRoomTargetLocation({ members: ['worker'] }, stateObj), { cwd: '/work/main' })
  assert.equal(validators.roomBySessionId('sess-room-1')?.id, 'r-1')
  assert.equal(validators.roomSessionForMemberSession('sess-main-room'), 'sess-room-1')

  const prompt = validators.buildMemberPrompt(stateObj.rooms['r-1'], stateObj.bots.worker, {
    triggerText: 'Summarize wave 1',
    senderLabel: 'Coordinator',
  })
  assert.match(prompt.text, /<group_notice>\nStay focused\n<\/group_notice>/)
  assert.match(prompt.text, /Summarize wave 1/)
})

test('groups-tools wires 5 single-source group tools with role gating and confirm guards', async () => {
  const registered = new Map()
  const stateObj = {
    bots: {
      main: { id: 'main', name: 'Coordinator' },
      member: { id: 'member', name: 'Builder' },
    },
    rooms: {
      'r-1': { id: 'r-1', name: 'Core', members: ['main', 'member'], admin: 'main' },
    },
  }
  const fakeAgents = new Map([
    ['sess-main', { id: 'sess-main' }],
    ['sess-member', { id: 'sess-member' }],
    ['sess-outsider', { id: 'sess-outsider' }],
  ])
  const deleted = []
  const historyQueries = []

  const { tools, disposers } = createGroupTools({
    ctx: {
      agents: fakeAgents,
      tools: {
        register(def, opts) {
          registered.set(def.name, { def, when: opts?.when })
          return () => registered.delete(def.name)
        },
      },
    },
    getState: () => stateObj,
    ownerOf: sid => {
      if (sid === 'sess-main') return { bot: stateObj.bots.main, groupMember: true, room: stateObj.rooms['r-1'] }
      if (sid === 'sess-member') return { bot: stateObj.bots.member, groupMember: true, room: stateObj.rooms['r-1'] }
      return undefined
    },
    isMain: id => id === 'main',
    isSpeakingInRoom: () => false,
    hasActiveRoomTurns: () => false,
    hasActiveRoomCalls: () => false,
    deleteGroup: async roomId => {
      deleted.push(roomId)
      return { id: roomId }
    },
    readRoomHistory: (roomId, opts) => {
      historyQueries.push({ roomId, query: opts.query })
      return { rows: [], hasMoreBefore: false }
    },
  })

  assert.equal(tools.length, 5)
  assert.equal(disposers.length, 5)
  assert.equal(registered.get('omnimux_bot_group_create').when({ agent: fakeAgents.get('sess-main') }), true)
  assert.equal(registered.get('omnimux_bot_group_create').when({ agent: fakeAgents.get('sess-member') }), false)
  assert.equal(registered.get('omnimux_bot_group_read').when({ agent: fakeAgents.get('sess-member') }), true)
  assert.equal(registered.get('omnimux_bot_group_read').when({ agent: fakeAgents.get('sess-outsider') }), false)

  const unconfirmed = JSON.parse(await registered.get('omnimux_bot_group_delete').def.execute(
    { group: 'Core', confirm: false },
    { agent: fakeAgents.get('sess-main') },
  ))
  assert.equal(unconfirmed.error, 'confirmation-required')
  assert.equal(deleted.length, 0)

  const readOut = JSON.parse(await registered.get('omnimux_bot_group_read').def.execute(
    { group: 'Core', query: 'plan' },
    { agent: fakeAgents.get('sess-member') },
  ))
  assert.deepEqual(readOut, { rows: [], hasMoreBefore: false })
  assert.deepEqual(historyQueries, [{ roomId: 'r-1', query: 'plan' }])

  for (const off of disposers) off()
  assert.equal(registered.size, 0)
})

test('resolveGroupSession and roomSessionForMemberSession map own sessions, archived parts, member sessions, and segments while keeping roomBySessionId strict', () => {
  const stateObj = {
    bots: {
      a: { id: 'a', name: 'Alpha', sessionId: 'bot-a-chat' },
      b: { id: 'b', name: 'Beta', sessionId: 'bot-b-chat' },
    },
    rooms: {
      'r-1': {
        id: 'r-1',
        name: 'Crew',
        members: ['a', 'b'],
        sessionId: 'room-1-p2',
        parts: [{ sessionId: 'room-1-old', endedAt: 10 }],
        sessions: { a: 'gs-a', b: 'gs-b' },
        segments: { a: [{ sessionId: 'gs-a-old', endedAt: 20 }] },
      },
    },
  }

  const validators = groupHelpers.createGroupValidators({
    ctx: {},
    getState: () => stateObj,
  })

  // roomBySessionId stays strict to the current relay session (for roomRelay pre-step guard).
  assert.equal(validators.roomBySessionId('room-1-p2')?.id, 'r-1')
  assert.equal(validators.roomBySessionId('room-1-old'), undefined)
  assert.equal(validators.roomBySessionId('gs-a'), undefined)

  // roomSessionForMemberSession resolves own session, archived parts, member sessions, and segments.
  assert.equal(validators.roomSessionForMemberSession('room-1-p2'), 'room-1-p2')
  assert.equal(validators.roomSessionForMemberSession('room-1-old'), 'room-1-p2')
  assert.equal(validators.roomSessionForMemberSession('gs-a'), 'room-1-p2')
  assert.equal(validators.roomSessionForMemberSession('gs-a-old'), 'room-1-p2')
  assert.equal(validators.roomSessionForMemberSession('bot-a-chat'), undefined)

  // resolveGroupSession maps every room-owned session and archived part/segment accurately.
  assert.deepEqual(validators.resolveGroupSession('room-1-p2'), {
    sessionId: 'room-1-p2',
    botId: null,
    roomId: 'r-1',
    roomName: 'Crew',
    roomSessionId: 'room-1-p2',
  })
  assert.deepEqual(validators.resolveGroupSession('room-1-old'), {
    sessionId: 'room-1-old',
    botId: null,
    roomId: 'r-1',
    roomName: 'Crew',
    roomSessionId: 'room-1-p2',
  })
  assert.deepEqual(validators.resolveGroupSession('gs-a'), {
    sessionId: 'gs-a',
    botId: 'a',
    roomId: 'r-1',
    roomName: 'Crew',
    roomSessionId: 'room-1-p2',
  })
  assert.deepEqual(validators.resolveGroupSession('gs-a-old'), {
    sessionId: 'gs-a-old',
    botId: 'a',
    roomId: 'r-1',
    roomName: 'Crew',
    roomSessionId: 'room-1-p2',
  })
  assert.deepEqual(validators.resolveGroupSession('r-1'), {
    sessionId: 'r-1',
    botId: null,
    roomId: 'r-1',
    roomName: 'Crew',
    roomSessionId: 'room-1-p2',
  })
  assert.equal(validators.resolveGroupSession('bot-a-chat'), undefined)
  assert.equal(validators.resolveGroupSession('nope'), undefined)
})

test('buildMemberPrompt incremental WeakMap cache slices trailing rows before next openingPost across appends and fallback arrays', () => {
  const history = []
  for (let seq = 1; seq <= 80; seq += 1) {
    history.push({
      seq,
      from: seq === 10 || seq === 60 ? 'user' : 'a',
      fromName: seq === 10 || seq === 60 ? 'User' : 'Alpha',
      text: `msg-${seq}`,
      ...(seq === 10 || seq === 60 ? { openingPost: true } : {}),
    })
  }
  const stateObj = {
    bots: {
      a: { id: 'a', name: 'Alpha' },
      b: { id: 'b', name: 'Beta' },
    },
    rooms: {
      'r-hist': {
        id: 'r-hist',
        name: 'History',
        members: ['a', 'b'],
        seen: { b: 10 },
        seq: 80,
        log: history,
      },
    },
  }
  const validators = groupHelpers.createGroupValidators({
    ctx: {},
    getState: () => stateObj,
    ledger: { records: () => history },
  })

  // Bounded by next openingPost (seq 60) and trailing 30 rows before it (30..59).
  const first = validators.buildMemberPrompt(stateObj.rooms['r-hist'], stateObj.bots.b, {
    triggerText: 'respond',
    throughSeq: 10,
  })
  assert.equal(first.latestSeq, 59)
  assert.match(first.text, /\[#30 Alpha\]: msg-30/)
  assert.match(first.text, /\[#59 Alpha\]: msg-59/)
  assert.doesNotMatch(first.text, /\[#60 /)

  // Append more rows after seq 80 and query without throughSeq -> incremental cache resumes.
  history.push({ seq: 81, from: 'a', fromName: 'Alpha', text: 'msg-81' })
  stateObj.rooms['r-hist'].seen.b = 78
  const second = validators.buildMemberPrompt(stateObj.rooms['r-hist'], stateObj.bots.b, {
    triggerText: 'latest',
  })
  assert.equal(second.latestSeq, 81)
  assert.match(second.text, /\[#79 Alpha\]: msg-79/)
  assert.match(second.text, /\[#81 Alpha\]: msg-81/)
  assert.doesNotMatch(second.text, /\[#78 /)

  // Non-monotonic fallback still works cleanly.
  const unsorted = [
    { seq: 5, from: 'a', fromName: 'Alpha', text: 'five' },
    { seq: 3, from: 'a', fromName: 'Alpha', text: 'three' },
    { seq: 8, from: 'user', fromName: 'User', text: 'eight', openingPost: true },
  ]
  const fallbackValidators = groupHelpers.createGroupValidators({
    ctx: {},
    getState: () => stateObj,
    ledger: { records: () => unsorted },
  })
  stateObj.rooms['r-hist'].seen.b = 2
  const fallback = fallbackValidators.buildMemberPrompt(stateObj.rooms['r-hist'], stateObj.bots.b, {
    triggerText: 'check',
    throughSeq: 2,
  })
  assert.match(fallback.text, /\[#5 Alpha\]: five/)
  assert.match(fallback.text, /\[#3 Alpha\]: three/)
  assert.doesNotMatch(fallback.text, /\[#8 /)
})
