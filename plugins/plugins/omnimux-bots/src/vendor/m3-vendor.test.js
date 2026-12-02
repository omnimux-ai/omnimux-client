import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { openCoordinationDb } from './coordination-db.js'
import {
  BRIEF_MAX,
  DUTY_ACTIVE,
  DUTY_DRAFT,
  DUTY_PASSED,
  DUTY_PAUSED,
  DUTY_PAUSED_SYSTEM,
  EVENTS_MAX,
  GOAL_IDLE_NUDGES,
  GOAL_STAGE_REWORK_LIMIT,
  NUDGE_LINE,
  PAST_MAX,
  REASON_MAX,
  RESUME_LINE,
  TASK_LABEL,
  TEXT_MAX,
  TITLE_MAX,
  allPassed,
  archiveGoal,
  completeGoal,
  draftGoal,
  dutyOf,
  headOf,
  markTasks,
  noGoal,
  passGoal,
  pauseGoal,
  resumeGoal,
  reviseGoal,
  reworkGoal,
  startGoal,
  stopGoal,
  taskGoal,
  touchGoal,
  wrongState,
} from './goals-reducer.js'
import {
  REPLY_ELISION,
  compressedRelayPreview,
  parseReplies,
  presentedFileName,
  presentedFiles,
  relayRange,
  stackReplies,
  stripRelayPrefix,
} from './group-replies.js'
import {
  ALL_WORDS,
  USER_NAMES,
  mentionSpans,
  nameProblem,
  referenceSpans,
  speakerOf,
} from './mentions.js'
import {
  ROOM_MESSAGE_KINDS,
  addressedMembers,
  classifyBotGroupSpeech,
  explicitCallees,
  isCallRoute,
  isInviteRoute,
  isResultRoute,
  isVisibleRoute,
  newCallees,
  resolveUserInvite,
  roomCall,
  roomInvite,
  roomNote,
  roomRequest,
  roomResult,
  roomVisible,
  waitsOnMember,
} from './room-message.js'

const VENDOR_DIR = dirname(fileURLToPath(import.meta.url))

// --- mentions.js ---

test('mentionSpans matches longest names, spaces, case-insensitivity, and ALL_WORDS while skipping non-calls', () => {
  const bots = [
    { id: 'b1', name: 'K' },
    { id: 'b2', name: 'Kate' },
    { id: 'b3', name: '新 Bot' },
    { id: 'b4', name: '新 Bot 2' },
    { id: 'b5', name: 'Chief' },
  ]

  const multiWord = mentionSpans('请 @新 Bot 2 和 @新 Bot 以及 @Kate 和 @K你好 和 @chief. 处理一下', bots)
  assert.deepEqual(
    multiWord.map(span => ({ text: span.bot?.name, all: Boolean(span.all), start: span.start, end: span.end })),
    [
      { text: '新 Bot 2', all: false, start: 2, end: 10 },
      { text: '新 Bot', all: false, start: 13, end: 19 },
      { text: 'Kate', all: false, start: 23, end: 28 },
      { text: 'K', all: false, start: 31, end: 33 },
      { text: 'Chief', all: false, start: 38, end: 44 },
    ],
  )

  const allTokens = mentionSpans('@all @everyone @所有人 @全体', bots)
  assert.equal(allTokens.length, 4)
  assert.ok(allTokens.every(span => span.all === true))

  const skippedText = [
    'mail a@K.com',
    'https://medium.com/@Chief',
    '`@Chief`',
    '```\n@Chief\n```',
    '[@Chief](https://example.com)',
    '[read @Chief](https://example.com "docs")',
    "[read @Chief](https://example.com 'docs')",
    '@Chief.md',
    '@chief/notes.md',
    '@Chief\\a.txt',
    '尾句 @Chief...',
    '@K。',
  ].join(' ')
  const filtered = mentionSpans(skippedText, bots)
  assert.deepEqual(
    filtered.map(span => span.bot.name),
    ['Chief', 'K'],
  )
})

test('referenceSpans matches longest label once per label and mentionSpans skips only referenced occurrence', () => {
  const bots = [
    { id: 'b1', name: 'K' },
    { id: 'b2', name: 'K notes' },
  ]
  const text = 'See @K notes and @K then ask @K notes to reply'
  const refs = referenceSpans(text, ['K', 'K notes'])
  assert.deepEqual(
    refs.map(span => ({ label: span.label, start: span.start })),
    [
      { label: 'K notes', start: 4 },
      { label: 'K', start: 17 },
    ],
  )

  const mentions = mentionSpans(text, bots, { references: ['K', 'K notes'] })
  assert.deepEqual(
    mentions.map(span => ({ name: span.bot.name, start: span.start })),
    [{ name: 'K notes', start: 29 }],
  )
})

test('nameProblem and speakerOf enforce reserved words and user-name Bot disambiguation', () => {
  assert.deepEqual(ALL_WORDS, ['all', 'everyone', '所有人', '全体'])
  assert.deepEqual(USER_NAMES, ['user', 'you'])

  assert.equal(nameProblem('   '), 'A Bot needs a name')
  assert.match(nameProblem('bad@name'), /cannot contain @/)
  assert.match(nameProblem('bad`name'), /cannot contain @/)
  assert.match(nameProblem('line1\nline2'), /cannot contain @/)
  assert.match(nameProblem('EVERYONE'), /calls everyone/)
  assert.match(nameProblem('所有人'), /calls everyone/)
  assert.match(nameProblem(' USER '), /stands for the user/)
  assert.match(nameProblem('You'), /stands for the user/)
  assert.equal(nameProblem('Users'), undefined)
  assert.equal(nameProblem('新 Bot'), undefined)

  assert.equal(speakerOf({ who: 'User' }), 'User')
  assert.equal(speakerOf({ botId: 'b1', who: 'User' }), 'Bot "User"')
  assert.equal(speakerOf({ botId: 'b2', who: ' you ' }), 'Bot " you "')
  assert.equal(speakerOf({ botId: 'b3', who: 'Chief' }), 'Chief')
})

// --- room-message.js ---

test('room-message route constructors, predicates, and zero-echo addressee helpers', () => {
  assert.deepEqual(ROOM_MESSAGE_KINDS, ['visible', 'invite', 'call'])

  const visible = roomVisible()
  const note = roomNote()
  const invite = roomInvite(['b1', 'b1', 'b2', ''], { ordered: true, reason: 'user_everyone' })
  const callRoute = roomCall(['b2', 'b3'], { expectsResult: true, follows: 'c0', callId: 'c1', parentWorkId: 'w1' })
  const reqRoute = roomRequest(['b2'], { expectsResult: true, callId: 'c2' })
  const resRoute = roomResult('b1', 'c1')

  assert.equal(isVisibleRoute(undefined), true)
  assert.equal(isVisibleRoute(null), true)
  assert.equal(isVisibleRoute(visible), true)
  assert.equal(isVisibleRoute(note), true)
  assert.equal(isVisibleRoute(invite), false)
  assert.equal(isInviteRoute(invite), true)
  assert.equal(isCallRoute(callRoute), true)
  assert.equal(isCallRoute(reqRoute), true)
  assert.equal(isCallRoute(invite), false)
  assert.equal(isResultRoute(resRoute), true)
  assert.deepEqual(resRoute, { kind: 'result', to: ['b1'], callId: 'c1', batch: 'c1' })

  const members = [
    { id: 'b1', name: 'Admin' },
    { id: 'b2', name: 'Writer' },
    { id: 'b3', name: 'Reviewer' },
  ]
  assert.deepEqual(addressedMembers(visible, members, 'b1'), [])
  assert.deepEqual(addressedMembers(note, members, 'b1'), [])
  assert.deepEqual(addressedMembers({ kind: 'unknown', to: ['b2'] }, members, 'b1'), [])
  assert.deepEqual(
    addressedMembers(roomInvite(['b1', 'b2', 'b2', 'outsider']), members, 'b1').map(m => m.id),
    ['b2'],
  )

  assert.deepEqual(explicitCallees(visible, members, 'b1'), [])
  assert.deepEqual(explicitCallees(invite, members, 'b1'), [])
  assert.deepEqual(explicitCallees(resRoute, members, 'b2'), [])
  assert.deepEqual(explicitCallees(callRoute, members, 'b1').map(m => m.id), ['b2', 'b3'])

  assert.deepEqual(newCallees(visible, ['b2']), [])
  assert.deepEqual(newCallees(invite, ['b2']), [])
  assert.deepEqual(newCallees(resRoute, ['b1']), [])
  assert.deepEqual(newCallees(callRoute, [{ id: 'b2' }, 'b3', 'b1']).map(x => (typeof x === 'string' ? x : x.id)), ['b2', 'b3'])
  assert.deepEqual(newCallees(reqRoute, ['b2', 'b3']), ['b2'])
})

test('resolveUserInvite and classifyBotGroupSpeech cover all 3-way routing cases', () => {
  const members = [
    { id: 'b2', name: 'Writer' },
    { id: 'b1', name: 'Admin' },
    { id: 'b3', name: 'Reviewer' },
  ]

  assert.deepEqual(
    resolveUserInvite({ members, adminId: 'b1', mode: 'admin', mentions: { all: false, found: [members[2]] } }),
    { kind: 'invite', to: ['b3'], reason: 'user_mention' },
  )
  assert.deepEqual(
    resolveUserInvite({ members, adminId: 'b1', mode: 'admin', mentions: { all: false, found: [] } }),
    { kind: 'invite', to: ['b1'], reason: 'user_admin' },
  )
  assert.deepEqual(
    resolveUserInvite({ members, adminId: 'b1', mode: 'everyone', mentions: { all: false, found: [] } }),
    { kind: 'invite', to: ['b1', 'b2', 'b3'], ordered: true, reason: 'user_everyone' },
  )
  assert.deepEqual(
    resolveUserInvite({ members, adminId: 'b1', mode: 'admin', mentions: { all: true, found: [members[2]] } }),
    { kind: 'invite', to: ['b1', 'b2', 'b3'], reason: 'user_all' },
  )

  assert.deepEqual(classifyBotGroupSpeech({ resultRef: 'c1', activeCallId: 'c1', askedBy: 'b1' }), { kind: 'visible' })
  assert.deepEqual(classifyBotGroupSpeech({ activeCallId: 'c1', askedBy: 'b1' }), { kind: 'result', to: ['b1'], callId: 'c1', batch: 'c1' })
  assert.deepEqual(classifyBotGroupSpeech({ askedBy: 'b1' }), { kind: 'result', to: ['b1'] })
  assert.deepEqual(classifyBotGroupSpeech({}), { kind: 'visible' })
})

test('waitsOnMember detects direct, transitive, self, and cross-room cycles on real coordination-db and legacy fallback', (t) => {
  const db = openCoordinationDb({ path: ':memory:' })
  t.after(() => db.close())

  const wA = db.createWork({ workId: 'rw-a', botId: 'botA', kind: 'room_work', roomId: 'room-1', status: 'waiting', title: 'A' }).work
  const wB = db.createWork({ workId: 'rw-b', botId: 'botB', kind: 'room_work', roomId: 'room-1', status: 'waiting', title: 'B' }).work
  const wC = db.createWork({ workId: 'rw-c', botId: 'botC', kind: 'room_work', roomId: 'room-1', status: 'running', title: 'C' }).work
  const wOtherA = db.createWork({ workId: 'rw-2a', botId: 'botA', kind: 'room_work', roomId: 'room-2', status: 'running', title: 'A2' }).work
  const wOtherB = db.createWork({ workId: 'rw-2b', botId: 'botB', kind: 'room_work', roomId: 'room-2', status: 'running', title: 'B2' }).work

  db.createCall({
    callId: 'c-ab',
    parentWorkId: wA.workId,
    childWorkId: wB.workId,
    callerBotId: 'botA',
    calleeBotId: 'botB',
    roomId: 'room-1',
    visibleScope: 'room',
  })
  db.createCall({
    callId: 'c-bc',
    parentWorkId: wB.workId,
    childWorkId: wC.workId,
    callerBotId: 'botB',
    calleeBotId: 'botC',
    roomId: 'room-1',
    visibleScope: 'room',
  })

  // Self-cycle
  assert.equal(waitsOnMember(db, 'room-1', 'botA', 'botA'), true)
  // Direct reverse call (B -> A when A already waits on B)
  assert.equal(waitsOnMember(db, 'room-1', 'botB', 'botA'), true)
  // Transitive reverse call (C -> A when A -> B -> C)
  assert.equal(waitsOnMember(db, 'room-1', 'botC', 'botA'), true)
  // Forward non-cycle (A -> C)
  assert.equal(waitsOnMember(db, 'room-1', 'botA', 'botC'), false)
  // Cross-room isolation: room-2 has no wait edges between A and B
  assert.equal(
    waitsOnMember(db, 'room-2', 'botB', 'botA', { callerWorkId: wOtherB.workId }),
    false,
  )
  assert.equal(
    waitsOnMember(db, 'room-2', 'botA', 'botB', { callerWorkId: wOtherA.workId }),
    false,
  )

  // Legacy plain-object batches fallback
  const legacyBatches = {
    b1: { roomId: 'room-1', by: 'botA', pending: ['botB'] },
    b2: { roomId: 'room-1', by: 'botB', pending: ['botC'] },
    other: { roomId: 'room-2', by: 'botC', pending: ['botA'] },
  }
  assert.equal(waitsOnMember(legacyBatches, 'room-1', 'botC', 'botA'), true)
  assert.equal(waitsOnMember(legacyBatches, 'room-1', 'botA', 'botC'), false)
})

// --- group-replies.js ---

test('stripRelayPrefix, relayRange, compressedRelayPreview, and parseReplies handle clean, compressed, and pruned payloads', () => {
  assert.equal(stripRelayPrefix('  §38§  {"from":1}'), '{"from":1}')
  assert.equal(stripRelayPrefix('Error: boom'), 'Error: boom')

  assert.deepEqual(relayRange('§12§ {"from":10,"to":14,"anchor":"row-1"}'), { from: 10, to: 14, anchor: 'row-1' })
  assert.equal(relayRange('{"replies":[]}'), undefined)
  assert.equal(relayRange('Error: missing'), undefined)

  const compressed = '§9§ {"replies":[{"botId":"b1","text":"keep"},{"botId":"b2","__omitted__":true},{"botId":"b3","text":"head ...[+120 chars]... tail"}]}\n\n[save-token #a1b2 compressed: 2,400 -> 140 bytes]'
  assert.ok(compressedRelayPreview(compressed)?.startsWith('{"replies":'))
  assert.equal(compressedRelayPreview('{"replies":[]}'), undefined)
  assert.match('a ...[+10 chars]... b', REPLY_ELISION)

  const parsedCompressed = parseReplies(compressed)
  assert.equal(parsedCompressed.broken, true)
  assert.deepEqual(parsedCompressed.replies, [{ botId: 'b1', text: 'keep' }])

  const clean = parseReplies('§3§ {"replies":[{"botId":"b1","text":"done"}]}')
  assert.deepEqual(clean, { replies: [{ botId: 'b1', text: 'done' }], broken: false })

  const pruned = '§7§ {"replies":[{"botId":"b1","text":"first"}, {"botId":"b2","text":"brok[... tool result middle pruned ...]{"botId":"b3","text":"recovered"}]}'
  const parsedPruned = parseReplies(pruned)
  assert.equal(parsedPruned.broken, true)
  assert.deepEqual(parsedPruned.replies, [
    { botId: 'b1', text: 'first' },
    { botId: 'b3', text: 'recovered' },
  ])
})

test('stackReplies folds consecutive working rows, stacks matching turn messages, and deduplicates presentedFiles', () => {
  const rows = []
  for (let i = 0; i < 18; i += 1) {
    rows.push({ kind: 'working', botId: 'b1', time: 100 + i, duration: i })
  }
  rows.push({ kind: 'working', time: 200 })
  rows.push({ kind: 'working', time: 201 })
  rows.push({
    botId: 'b1',
    text: 'drafting',
    time: 300,
    duration: 5,
    presented: [{ path: '/tmp/a.md', description: 'v1', sessionId: 's1', seq: 1, index: 0 }],
    changes: { sessionId: 's1', turn: 1, files: ['a.md'] },
  })
  rows.push({
    botId: 'b1',
    text: 'polished',
    time: 310,
    duration: 15,
    presented: [
      { path: '/tmp/a.md', description: 'v2', sessionId: 's1', seq: 2, index: 1 },
      { path: 'C:\\work\\b.txt' },
      { path: '   ' },
    ],
    changes: { sessionId: 's1', turn: 1, files: ['a.md', 'b.txt'] },
    claims: ['all checked'],
  })
  rows.push({
    botId: 'b1',
    text: 'after claims',
    time: 320,
    duration: 2,
  })
  rows.push({
    botId: 'b2',
    text: 'turn 1',
    time: 400,
    changes: { sessionId: 's2', turn: 1 },
  })
  rows.push({
    botId: 'b2',
    text: 'turn 2',
    time: 410,
    changes: { sessionId: 's2', turn: 2 },
  })

  const stacked = stackReplies(rows)
  assert.equal(stacked.length, 7)
  // 18 consecutive working rows for b1 folded into 1 keeping first timestamp
  assert.equal(stacked[0].reply.kind, 'working')
  assert.equal(stacked[0].time, 100)
  // working without botId never folds
  assert.equal(stacked[1].time, 200)
  assert.equal(stacked[2].time, 201)
  // b1 messages in same (sessionId, turn) stacked and deduplicated presentedFiles
  assert.deepEqual(stacked[3].texts, ['drafting', 'polished'])
  assert.equal(stacked[3].time, 310)
  assert.equal(stacked[3].duration, 15)
  assert.deepEqual(stacked[3].claims, ['all checked'])
  assert.deepEqual(stacked[3].changes, { sessionId: 's1', turn: 1, files: ['a.md', 'b.txt'] })
  assert.deepEqual(stacked[3].files, [
    { path: '/tmp/a.md', description: 'v2', sessionId: 's1', seq: 2, index: 1 },
    { path: 'C:\\work\\b.txt' },
  ])
  // Claims broke stacking into a new bubble
  assert.deepEqual(stacked[4].texts, ['after claims'])
  // Different (sessionId, turn) did not stack
  assert.deepEqual(stacked[5].texts, ['turn 1'])
  assert.deepEqual(stacked[6].texts, ['turn 2'])

  assert.equal(presentedFileName('/a/b/report.md'), 'report.md')
  assert.equal(presentedFileName('C:\\dir\\sub\\out.txt'), 'out.txt')
  assert.equal(presentedFileName(''), 'file')
  assert.deepEqual(presentedFiles([{ path: '' }, { path: '/x.js', seq: 4 }]), [{ path: '/x.js', seq: 4 }])
})

// --- goals-reducer.js ---

test('goals-reducer exposes pure shims, de-branded prompts, surrogate-safe headOf, and zero tool registration coupling', () => {
  assert.equal(GOAL_IDLE_NUDGES, 2)
  assert.equal(GOAL_STAGE_REWORK_LIMIT, 4)
  assert.equal(TITLE_MAX, 80)
  assert.equal(BRIEF_MAX, 2000)
  assert.equal(TEXT_MAX, 2000)
  assert.equal(REASON_MAX, 300)
  assert.equal(EVENTS_MAX, 50)
  assert.equal(PAST_MAX, 5)
  assert.deepEqual(TASK_LABEL, { pending: 'not started', working: 'working', reported: 'reported', done: 'done' })

  assert.match(DUTY_ACTIVE, /omnimux_bot_group_goal pass/)
  assert.match(DUTY_PASSED, /omnimux_bot_group_goal complete/)
  assert.match(DUTY_PAUSED, /omnimux_bot_group_goal revise/)
  assert.match(DUTY_PAUSED_SYSTEM, /^OmniMux Bots automatically paused/)
  assert.match(DUTY_DRAFT, /omnimux_bot_group_goal start/)
  assert.match(NUDGE_LINE, /^Goal check from OmniMux Bots:/)
  assert.ok(RESUME_LINE.includes('resumed'))

  // headOf preserves UTF-16 surrogate pair boundary
  const emojiPair = 'ab🚀cd'
  assert.equal(headOf(emojiPair, 3), 'ab')
  assert.equal(headOf(emojiPair, 4), 'ab🚀')
  assert.equal(headOf(emojiPair, 10), emojiPair)

  // Verify pure module has no host/tool-registration coupling
  const src = readFileSync(join(VENDOR_DIR, 'goals-reducer.js'), 'utf8')
  const toolMacro = `${'define'}${'Tool'}`
  assert.equal(src.includes(toolMacro), false)
  assert.equal(/^\s*import\b.*@deepseek-ai\//m.test(src), false)
  assert.equal(/^\s*import\b.*\/tools\.js/m.test(src), false)
  assert.equal(src.includes('export function install'), false)
})

test('goals-reducer lifecycle: draft -> start -> task -> markTasks -> rework auto-pause -> resume -> revise -> pass -> complete -> archive', () => {
  const members = [
    { id: 'b1', name: 'Admin' },
    { id: 'b2', name: 'Writer' },
    { id: 'b3', name: 'Editor' },
  ]
  const memberOf = name => members.find(m => m.name === name)
  const memberNames = members.map(m => m.name)
  const room = { id: 'r1', name: 'Launch Room' }

  // Empty room errors
  assert.equal(passGoal(room, { evidence: 'ok' }, 'b1').error, noGoal(room))
  assert.equal(completeGoal(room, { evidence: 'ok', summary: 'done' }, 'b1').error, noGoal(room))

  // Draft & update draft
  const d1 = draftGoal(room, { brief: 'Draft brief\nline 2', by: 'user' }, 100)
  assert.equal(d1.goal.status, 'drafting')
  assert.equal(d1.reply.event, 'draft')
  assert.equal(dutyOf({ ...d1.goal, status: 'paused', pausedBy: 'user' }), DUTY_PAUSED)
  assert.equal(dutyOf({ ...d1.goal, status: 'paused', pausedBy: 'system' }), DUTY_PAUSED_SYSTEM)

  const d2 = draftGoal(room, { brief: 'Updated brief', title: 'Launch Plan', by: 'b1' }, 200)
  assert.equal(d2.goal.id, d1.goal.id)
  assert.equal(d2.goal.title, 'Launch Plan')

  // Reject start with non-member
  const badStart = startGoal(room, {
    objective: 'Ship release',
    acceptance: 'All checks green',
    stages: [{ title: 'Write', acceptance: 'Draft ready', tasks: [{ bot: 'Ghost', task: 'Write copy' }] }],
  }, 'b1', memberOf, memberNames, 300)
  assert.match(badStart.error, /Ghost is not a member/)

  // Start goal
  const started = startGoal(room, {
    objective: 'Ship release',
    acceptance: 'All checks green',
    constraints: ['No secrets', '   '],
    stages: [
      {
        title: 'Stage 1',
        acceptance: 'Draft approved',
        tasks: [
          { bot: 'Writer', task: 'Draft announcement' },
          { bot: 'Editor', task: 'Review tone' },
        ],
      },
      {
        title: 'Stage 2',
        acceptance: 'Published',
        tasks: [{ bot: 'Admin', task: 'Publish release' }],
      },
    ],
  }, 'b1', memberOf, memberNames, 400)
  assert.equal(started.goal.status, 'active')
  assert.equal(started.goal.current, 0)
  assert.equal(started.goal.stages[0].status, 'active')
  assert.equal(started.goal.stages[1].status, 'pending')
  assert.deepEqual(started.goal.constraints, ['No secrets'])
  assert.equal(dutyOf(started.goal), DUTY_ACTIVE)

  // Cannot draft while active
  assert.equal(draftGoal(room, { brief: 'another' }, 410).error, wrongState(room, started.goal, 'draft', 'new or drafting'))

  // taskGoal by task_id and by bot + note clearing + markTasks
  const t1 = started.goal.stages[0].tasks[0]
  const taskUpdated = taskGoal(room, { task_id: t1.id, bot: 'Writer', status: 'working', note: 'In progress' }, 'b1', memberOf, memberNames, 450)
  assert.equal(taskUpdated.error, undefined)
  assert.equal(t1.status, 'working')
  assert.equal(t1.note, 'In progress')

  const taskCleared = taskGoal(room, { bot: 'Writer', note: '' }, 'b1', memberOf, memberNames, 460)
  assert.equal(taskCleared.error, undefined)
  assert.equal(t1.note, undefined)

  const mismatchedBot = taskGoal(room, { task_id: t1.id, bot: 'Editor', status: 'done' }, 'b1', memberOf, memberNames, 470)
  assert.match(mismatchedBot.error, /does not belong to Editor/)

  assert.equal(markTasks(room, 'b2', 'working', 'reported', 'Ready for review', 480), true)
  assert.equal(t1.status, 'reported')
  assert.equal(t1.note, 'Ready for review')
  assert.equal(markTasks(room, 'b2', 'working', 'done', undefined, 490), false)

  // Rework up to GOAL_STAGE_REWORK_LIMIT (4) triggers system auto-pause
  for (let i = 1; i < GOAL_STAGE_REWORK_LIMIT; i += 1) {
    const rw = reworkGoal(room, { reason: `Rework ${i}`, bot: 'Writer' }, 'b1', memberOf, memberNames, 500 + i)
    assert.equal(rw.autoPaused, undefined)
    assert.equal(rw.goal.status, 'active')
    assert.equal(t1.status, 'pending')
  }
  const rw4 = reworkGoal(room, { reason: 'Rework 4' }, 'b1', memberOf, memberNames, 510)
  assert.equal(rw4.autoPaused, true)
  assert.equal(rw4.goal.status, 'paused')
  assert.equal(rw4.goal.pausedBy, 'system')
  assert.equal(rw4.goal.pauseCause, 'rework-limit')
  assert.equal(rw4.reply.event, 'pause')

  // Bot cannot resume system rework-limit pause; user can
  assert.match(resumeGoal(room, 'b1', 520).error, /must be resumed by the user/)
  const resumed = resumeGoal(room, 'user', 530)
  assert.equal(resumed.goal.status, 'active')
  assert.equal(resumed.goal.stages[0].reworksSinceResume, 0)

  // User pause blocks bot resume too
  pauseGoal(room, 'user', 540, 'Hold for check')
  assert.match(resumeGoal(room, 'b1', 550).error, /must be resumed by the user/)
  resumeGoal(room, 'user', 560)

  // Atomic reviseGoal validation leaves goal unchanged on error
  const revBefore = room.goal.revision
  const badRevise = reviseGoal(room, {
    reason: 'Change stage',
    stages: [{ title: 'Broken', acceptance: 'Check', tasks: [{ bot: 'Missing', task: 'Nope' }] }],
  }, 'b1', memberOf, memberNames, 570)
  assert.match(badRevise.error, /Missing is not a member/)
  assert.equal(room.goal.revision, revBefore)

  // Pass stage 1, then revise stage 2 preserving passed stage 1 & monotonic counter
  const passed1 = passGoal(room, { evidence: 'Stage 1 verified' }, 'b1', 600)
  assert.equal(passed1.goal.current, 1)
  assert.equal(passed1.goal.stages[0].status, 'passed')
  assert.equal(passed1.goal.stages[1].status, 'active')
  assert.equal(t1.status, 'done')

  const taskInStage2 = passed1.goal.stages[1].tasks[0]
  taskInStage2.status = 'working'
  const revised = reviseGoal(room, {
    reason: 'Keep stage 2 task and add final check',
    stages: [
      { title: 'Stage 2', acceptance: 'Published', tasks: [{ bot: 'Admin', task: 'Publish release' }] },
    ],
  }, 'user', memberOf, memberNames, 650)
  assert.equal(revised.error, undefined)
  assert.equal(revised.goal.stages.length, 2)
  assert.equal(revised.goal.stages[0].status, 'passed')
  assert.equal(revised.goal.stages[1].id, 's3')
  assert.equal(revised.goal.stages[1].tasks[0].id, 't4')
  assert.equal(revised.goal.stages[1].tasks[0].status, 'working')

  // Complete requires all stages passed
  assert.match(completeGoal(room, { evidence: 'e', summary: 's' }, 'b1', 660).error, /has not passed yet/)

  passGoal(room, { evidence: 'Stage 2 verified' }, 'b1', 700)
  assert.equal(passGoal(room, { evidence: 'extra' }, 'b1', 710).error, allPassed(room))
  assert.equal(dutyOf(room.goal), DUTY_PASSED)

  const completed = completeGoal(room, { evidence: 'All green', summary: 'Shipped v1' }, 'b1', 720)
  assert.equal(completed.goal.status, 'complete')

  // Starting a new goal archives completed goal; PAST_MAX & EVENTS_MAX caps hold
  for (let i = 0; i < 60; i += 1) {
    touchGoal(completed.goal, { kind: 'ping', by: 'b1' }, 800 + i)
  }
  assert.equal(completed.goal.events.length, EVENTS_MAX)

  for (let i = 0; i < PAST_MAX + 2; i += 1) {
    const d = draftGoal(room, { brief: `Goal ${i}` }, 900 + i)
    assert.equal(d.error, undefined)
    const stopped = stopGoal(room, `Stop ${i}`, 'user', 950 + i)
    assert.equal(stopped.goal.status, 'stopped')
  }
  assert.equal(room.pastGoals.length, PAST_MAX)
  archiveGoal(room)
  assert.equal(room.goal, undefined)
})
