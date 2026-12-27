import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { markdownPreviewText, sliceSafeText } from '../preview-text.js'
import { openCoordinationDb } from '../vendor/coordination-db.js'
import { cleanPreviewText } from './index-snapshot.js'
import { parseBotText } from './groups-helpers.js'
import { mountBotPrompts, renderBotIdentity, resolveGroupPeerNames } from './prompt.js'
import { SYSTEM_USER_ACTOR, TEAM_SCOPE, createMemoryStore } from './memory-store.js'
import { installTidy } from './memory-tidy.js'
import { createHandoffsWork } from './handoffs-work.js'
import { createBotTaskTools } from './bot-tasks-tools.js'
import { createBotTaskEvents } from './bot-tasks-events.js'
import { mountBotTeamTools } from './tools.js'
import { createSideChatFailureAlerter } from './side-chat-failure-alert.js'
import { createGroupTasksService } from './group-tasks.js'

test('W5-2: markdownPreviewText and cleanPreviewText strip tables, fence tags, comments, and quotes while keeping code, dunders, and Emoji whole', () => {
  // Table-first reply stays readable without pipe/delimiter noise
  assert.equal(
    cleanPreviewText('| 模块 | 状态 |\n| --- | --- |\n| 侧栏 | 已完成 |'),
    '模块 状态 侧栏 已完成',
  )
  // Fenced code drops language tag and delimiters while keeping code text
  assert.equal(
    cleanPreviewText('```typescript\nconst ready = true\n```'),
    'const ready = true',
  )
  // Single-line triple-backtick inline code stays visible
  assert.equal(
    cleanPreviewText('运行 ```npm test``` 通过'),
    '运行 npm test 通过',
  )
  // Long multi-line HTML comment (>120 chars) is omitted completely
  const longComment = `<!-- ${'internal '.repeat(25)}\nsecond line -->`
  assert.equal(
    cleanPreviewText(`${longComment}\n> ## 检查 __init__.py 与 *Done.*`),
    '检查 __init__.py 与 Done.',
  )
  // Preserve dunder paths, multiplication, glob, backslash-escaped stars, and snake_case
  assert.equal(
    markdownPreviewText('__tests__/a.test.js 与 5 * 3 与 cache/* 与 snake_case 与 C:\\logs\\*app.*'),
    '__tests__/a.test.js 与 5 * 3 与 cache/* 与 snake_case 与 C:\\logs\\*app.*',
  )
  // Inline code preserves markdown marks literally
  assert.equal(
    markdownPreviewText('调用 `__init__` 和 `*raw*` 后 *完成！*'),
    '调用 __init__ 和 *raw* 后 完成！',
  )
  // Capitalized/multi-word/CJK double-underscore bold strips while lowercase dunders stay intact
  assert.equal(
    markdownPreviewText('__Important__ vs __init__.py vs __proto__'),
    'Important vs __init__.py vs __proto__',
  )
  // Quoted list and heading marks are stripped after quote marker
  assert.equal(markdownPreviewText('> - [x] 已验证'), '已验证')
  assert.equal(markdownPreviewText('>> ### 结论'), '结论')
  // Sentinels collapse to empty string
  assert.equal(cleanPreviewText('[PASS]'), '')
  assert.equal(cleanPreviewText('<!-- comment only -->'), '')
  // Surrogate-safe truncation on Emoji boundary
  assert.equal(sliceSafeText('ab😀cd', 3), 'ab')
  const longEmoji = `${'a'.repeat(76)}😀tail`
  const preview = cleanPreviewText(longEmoji)
  assert.equal(preview, preview.toWellFormed())
  assert.ok(!preview.endsWith('\ufffd'))
  assert.ok(preview.endsWith('...'))
})

test('W5-2: host truncation helpers keep trailing Emoji surrogate pairs intact', async (t) => {
  // side-chat-failure-alert boundedReason (600 code units)
  const sent = []
  const alerter = createSideChatFailureAlerter(
    {},
    {
      getState: () => ({ bots: { b1: { id: 'b1', sessionId: 's-home', tasks: [{ id: 't1', status: 'failed' }] } }, sideChatAlerts: {} }),
      commitState: async () => {},
      botOf: () => ({ id: 'b1', sessionId: 's-home', tasks: [{ id: 't1', status: 'failed' }] }),
      ownerOf: () => ({ bot: { id: 'b1' } }),
      isSessionRunning: () => false,
      deliverPrompt: async (_ctx, req) => { sent.push(req.text) },
    },
  )
  const reason600 = `${'x'.repeat(599)}😀end`
  await alerter.alertUnrecoveredFailure({
    botId: 'b1',
    sessionId: 's-task',
    taskId: 't1',
    failureKind: 'failed',
    failureId: 'f1',
    reason: reason600,
  })
  assert.equal(sent.length, 1)
  assert.equal(sent[0], sent[0].toWellFormed())
  assert.ok(!sent[0].includes('\ufffd'))

  // omnimux_bot_list instruction snippet (100 code units)
  const longInstr = `${'i'.repeat(99)}😀more`
  const registered = new Map()
  const ctx = {
    agents: { get: () => undefined },
    tools: { register(def) { registered.set(def.name, def); return () => {} } },
  }
  const owner = { bot: { id: 'b1', name: 'Alpha', sessionId: 's1', instructions: longInstr }, foreground: true }
  const teamTools = mountBotTeamTools(ctx, {
    getState: () => ({ bots: { b1: owner.bot }, rooms: {}, sections: [] }),
    ownerOf: () => owner,
    roster: { isMain: () => true, resolveBotRef: () => owner.bot },
    runningJobs: () => [],
  })
  t.after(() => teamTools.close())
  const listText = await registered.get('omnimux_bot_list').execute({}, { agent: { id: 's1' } })
  assert.equal(listText, listText.toWellFormed())
  assert.ok(!listText.includes('\ufffd'))

  // group-tasks oneLine truncation on goal (200 code units)
  const room = { id: 'r1', name: 'Room', members: ['b1'], tasks: {}, todos: [] }
  let gtState = { bots: { b1: { id: 'b1', name: 'Alpha' } }, rooms: { r1: room } }
  const gtRegistered = new Map()
  const gtCtx = {
    tools: { register(def) { gtRegistered.set(def.name, def); return () => {} } },
  }
  const gt = createGroupTasksService(gtCtx, {
    getState: () => gtState,
    commitState: async (next) => { gtState = next },
    ownerOf: () => ({ bot: { id: 'b1', name: 'Alpha' }, room: gtState.rooms.r1, groupMember: true }),
    botOf: id => gtState.bots[id],
  })
  t.after(() => gt.close?.())
  const longGoal = `${'t'.repeat(199)}😀z`
  const taskRes = await gtRegistered.get('omnimux_bot_group_task').execute({ action: 'open', goal: longGoal }, { agent: { id: 's1' } })
  assert.equal(taskRes, taskRes.toWellFormed())
  const savedTask = Object.values(gtState.rooms.r1.tasks)[0]
  assert.equal(savedTask.goal, savedTask.goal.toWellFormed())
  assert.ok(!savedTask.goal.includes('\ufffd'))
})

test('W5-3: parseBotText strips trailing [PASS] outside code while preserving [PASS] inside fenced, indented, quote, and inline code', () => {
  assert.deepEqual(parseBotText('[PASS]'), { text: '', passed: true })
  assert.deepEqual(parseBotText('**[PASS]**'), { text: '', passed: true })
  assert.deepEqual(parseBotText('已完成核对。\n\n[PASS]'), { text: '已完成核对。', passed: false })
  assert.deepEqual(parseBotText('进度如上\n**[PASS]**.'), { text: '进度如上', passed: false })
  // Fenced code blocks
  assert.deepEqual(
    parseBotText('示例：\n```\n[PASS]\n```'),
    { text: '示例：\n```\n[PASS]\n```', passed: false },
  )
  // Tilde fence inside blockquote
  assert.deepEqual(
    parseBotText('> ~~~\n> [PASS]\n> ~~~'),
    { text: '> ~~~\n> [PASS]\n> ~~~', passed: false },
  )
  // Indented code block after blank line
  assert.deepEqual(
    parseBotText('说明：\n\n    [PASS]'),
    { text: '说明：\n\n    [PASS]', passed: false },
  )
  // Indented code block inside list item
  assert.deepEqual(
    parseBotText('- 项\n\n      [PASS]'),
    { text: '- 项\n\n      [PASS]', passed: false },
  )
  // Inline code span
  assert.deepEqual(
    parseBotText('返回值 `[PASS]`'),
    { text: '返回值 `[PASS]`', passed: false },
  )
  // Real [PASS] after a fenced code block IS stripped
  assert.deepEqual(
    parseBotText('```\ncode\n```\n[PASS]'),
    { text: '```\ncode\n```', passed: false },
  )
  // Trailing emphasis closer belonging to earlier prose must NOT be stripped (including asymmetric *[PASS]**)
  assert.deepEqual(
    parseBotText('说明 *开始\n[PASS]*'),
    { text: '说明 *开始\n[PASS]*', passed: false },
  )
  assert.deepEqual(
    parseBotText('hello *open\n*[PASS]**'),
    { text: 'hello *open\n*[PASS]**', passed: false },
  )
  // Unclosed nested blockquote fence still protects trailing bare [PASS]
  assert.deepEqual(
    parseBotText('> > ```\n[PASS]'),
    { text: '> > ```\n[PASS]', passed: false },
  )
})

test('W5-3: prompt includes shared git stash guidance, live group peers with [admin], and background task full-path instruction', () => {
  const registered = []
  const ctx = {
    agents: { get: () => undefined },
    systemPrompt: {
      section(def) {
        registered.push(def)
        return () => {}
      },
    },
  }
  const bots = {
    b1: { id: 'b1', name: 'Alice', role: '统筹', instructions: 'Lead' },
    b2: { id: 'b2', name: 'Bob', role: '研发', instructions: 'Build' },
    b3: { id: 'b3', name: 'Carol', role: '测试', instructions: 'Test' },
  }
  const room = { id: 'r1', name: 'Release', admin: 'b1', members: ['b1', 'b2', 'b3', 'gone-bot'] }
  const owners = new Map([
    ['s-group', { bot: bots.b2, groupMember: true, room }],
    ['s-task', { bot: bots.b2, task: { id: 't1', title: 'Audit' }, foreground: false }],
  ])
  const handle = mountBotPrompts(ctx, {
    ownerOf: id => owners.get(id),
    isMain: id => id === 'b1',
    botOf: id => bots[id],
  })
  t_noop()
  const teamRules = registered.find(s => s.name === 'omnimux-bot-team-rules').text({ agent: { id: 's-group' } })
  assert.match(teamRules, /git stash is shared across all worktrees/)

  const groupIdText = registered.find(s => s.name === 'omnimux-bot-identity').text({ agent: { id: 's-group' } })
  assert.match(groupIdText, /Other active members in this group: Alice \[admin\], Carol\./)
  assert.ok(!groupIdText.includes('gone-bot'))
  const peerLine = groupIdText.split('\n').find(l => l.startsWith('Other active members in this group:'))
  assert.ok(peerLine && !peerLine.includes('Bob'))

  const emptyRoomText = renderBotIdentity(
    { bot: bots.b1, groupMember: true, room: { ...room, members: ['b1'] } },
    { peerNames: resolveGroupPeerNames({ bot: bots.b1, groupMember: true, room: { ...room, members: ['b1'] } }, id => bots[id]) },
  )
  assert.match(emptyRoomText, /No other active members are currently in this group\./)

  const taskText = registered.find(s => s.name === 'omnimux-bot-identity').text({ agent: { id: 's-task' } })
  assert.match(taskText, /full path/i)
  handle.close()
})

function t_noop() {}

test('W5-4: readdGuarded releases facts after tidy-undo (even with earlier tidy), journal restore, or user add while keeping non-undone removals blocked', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'omx-w5-mem-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const botDir = join(root, 'bots', 'b1')
  mkdirSync(botDir, { recursive: true })
  const store = createMemoryStore(
    {
      config: {},
      state: { bots: { b1: { id: 'b1', name: 'Alpha' } }, rooms: {}, prefs: {} },
      botOf: id => (id === 'b1' ? { id: 'b1', name: 'Alpha' } : undefined),
      roomOf: () => undefined,
      isMain: () => true,
      isPrivate: () => false,
      readOnly: () => undefined,
      warn: () => {},
    },
    { root, today: () => '2026-12-27' },
  )
  const scope = store.ownScope('b1')
  const now = Date.now()
  const ts = offsetMs => new Date(now + offsetMs).toISOString()

  // Scenario A: two tidy batches retired the same fact; undoing the newer batch releases it.
  writeFileSync(join(botDir, 'retired.jsonl'), [
    JSON.stringify({ batch: 'tidy-1', time: ts(-60_000), why: 'retired', line: '- Prefers dark theme [id: a111; added: 2026-12-01]' }),
    JSON.stringify({ batch: 'tidy-2', time: ts(-30_000), why: 'retired', line: '- Prefers dark theme [id: a111; added: 2026-12-01]' }),
    JSON.stringify({ batch: 'tidy-3', time: ts(-20_000), why: 'retired', line: '- Uses vim keybindings [id: b222; added: 2026-12-01]' }),
    JSON.stringify({ batch: 'tidy-4', time: ts(-10_000), why: 'retired', line: '- Keeps concise PR titles [id: c333; added: 2026-12-01]' }),
  ].join('\n') + '\n')

  writeFileSync(store.mainJournalPath, [
    JSON.stringify({ id: 'j1', op: 'tidy-undo', scope: 'bot:b1', batch: 'tidy-2', time: ts(-5_000), actor: 'user' }),
    JSON.stringify({ id: 'j2', op: 'remove', scope: 'bot:b1', before: '- Likes morning standups [id: d444]', time: ts(-40_000), actor: 'b1' }),
    JSON.stringify({ id: 'j3', op: 'add', scope: 'bot:b1', after: '- Likes morning standups [id: d444]', restored: 'j2', time: ts(-4_000), actor: 'user' }),
    JSON.stringify({ id: 'j4', op: 'remove', scope: 'bot:b1', before: '- Avoids verbose logs [id: e555]', time: ts(-35_000), actor: 'b1' }),
    JSON.stringify({ id: 'j5', op: 'add', scope: 'bot:b1', after: '- Avoids verbose logs [id: e555]', time: ts(-3_000), actor: 'user' }),
    JSON.stringify({ id: 'j6', op: 'remove', scope: 'bot:b1', before: '- Blocks legacy endpoints [id: f666]', time: ts(-25_000), actor: 'b1' }),
    // Newer drop after earlier undo re-blocks the fact.
    JSON.stringify({ id: 'j7', op: 'tidy-undo', scope: 'bot:b1', batch: 'tidy-4', time: ts(-8_000), actor: 'user' }),
    JSON.stringify({ id: 'j8', op: 'remove', scope: 'bot:b1', before: '- Keeps concise PR titles [id: c333]', time: ts(-1_000), actor: 'b1' }),
  ].join('\n') + '\n')

  assert.equal(store.readdGuarded(scope, 'Prefers dark theme'), undefined)
  assert.equal(store.readdGuarded(scope, 'Likes morning standups'), undefined)
  assert.equal(store.readdGuarded(scope, 'Avoids verbose logs'), undefined)
  assert.equal(store.readdGuarded(scope, 'Uses vim keybindings'), 'Uses vim keybindings')
  assert.equal(store.readdGuarded(scope, 'Blocks legacy endpoints'), 'Blocks legacy endpoints')
  assert.equal(store.readdGuarded(scope, 'Keeps concise PR titles'), 'Keeps concise PR titles')

  // Numeric-conflict exemption remains active for non-undone retirement.
  assert.equal(store.readdGuarded(scope, 'Timeout is 5000ms'), undefined)
  const rawJournal = readFileSync(store.mainJournalPath, 'utf8')
  assert.ok(rawJournal.includes('tidy-undo'))
})

test('W5-4: real undoTidy truncates retired.jsonl yet still releases an earlier tidy batch for the same fact', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'omx-w5-tidy-undo-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const botDir = join(root, 'bots', 'b1')
  const tidyDir = join(botDir, 'tidy')
  mkdirSync(tidyDir, { recursive: true })
  const rt = {
    config: {},
    state: { bots: { b1: { id: 'b1', name: 'Alpha' } }, rooms: {}, prefs: {} },
    botOf: id => (id === 'b1' ? { id: 'b1', name: 'Alpha' } : undefined),
    roomOf: () => undefined,
    isMain: () => true,
    isPrivate: () => false,
    readOnly: () => undefined,
    warn: () => {},
  }
  const store = createMemoryStore(rt, { root, today: () => '2026-12-27' })
  const scope = store.ownScope('b1')
  const now = Date.now()
  const ts = offsetMs => new Date(now + offsetMs).toISOString()
  const line1 = `${JSON.stringify({ batch: 'tidy-1', time: ts(-60_000), why: 'retired', line: '- Ships small PRs [id: g777; added: 2026-12-01]' })}\n`
  const line2 = `${JSON.stringify({ batch: 'tidy-2', time: ts(-30_000), why: 'retired', line: '- Ships small PRs [id: g777; added: 2026-12-01]' })}\n`
  const offset = Buffer.byteLength(line1, 'utf8')
  const tailHash = createHash('sha256').update(line2, 'utf8').digest('hex')
  writeFileSync(join(botDir, 'retired.jsonl'), `${line1}${line2}`, 'utf8')
  writeFileSync(join(botDir, 'MEMORY.md'), '# Memory\n', 'utf8')
  writeFileSync(join(botDir, 'tidied.json'), JSON.stringify({
    batch: 'tidy-2',
    batchTime: ts(-30_000),
    time: ts(-30_000),
    day: '2026-12-27',
    merged: 0,
    moved: 0,
    retired: 1,
    items: [],
  }), 'utf8')
  writeFileSync(join(tidyDir, 'tidy-2.json'), JSON.stringify({
    batch: 'tidy-2',
    scope: 'bot:b1',
    files: [{ file: 'MEMORY.md', before: '# Memory\n- Ships small PRs [id: g777; added: 2026-12-01]\n', after: '# Memory\n' }],
    retiredOffset: offset,
    retiredLines: 1,
    retiredHash: tailHash,
  }), 'utf8')

  const tidySvc = installTidy(rt, {
    TEAM: TEAM_SCOPE,
    ownScope: store.ownScope,
    groupScope: store.groupScope,
    keeperOf: store.keeperOf,
    scopeKey: store.scopeKey,
    dirOf: store.dirOf,
    today: () => '2026-12-27',
    queued: store.queued,
    recoverPending: store.recoverPending,
    writable: store.writable,
    settled: store.settled,
    loadScope: store.loadScope,
    searchEntries: store.searchEntries,
    publish: store.publish,
    writeStep: store.writeStep,
    removeStep: store.removeStep,
    appendStep: store.appendStep,
    truncateStep: store.truncateStep,
    writeText: store.writeText,
    botShot: async () => '',
    languageNow: () => 'en',
    allEntries: files => files.flatMap(f => f.entries.map(e => ({ ...e, file: f }))),
    entryProblem: () => undefined,
    USER: SYSTEM_USER_ACTOR,
    changedSince: store.changedSince,
    noteWindow: () => {},
    windowUsable: () => undefined,
    readdGuarded: store.readdGuarded,
  })
  // Before undo, the fact is blocked by retired.jsonl.
  assert.equal(store.readdGuarded(scope, 'Ships small PRs'), 'Ships small PRs')

  await tidySvc.undoTidy(scope, 'tidy-2')

  // retired.jsonl was truncated back to tidy-1 only.
  const retiredAfter = readFileSync(join(botDir, 'retired.jsonl'), 'utf8')
  assert.equal(retiredAfter, line1)
  // Yet the persisted restoredLines in tidy-undo journal row still releases tidy-1.
  assert.equal(store.readdGuarded(scope, 'Ships small PRs'), undefined)

  // Legacy retiredBefore non-prefix mismatch must fail with conflict rather than over-releasing.
  const legacyBatch = 'tidy-legacy'
  writeFileSync(join(botDir, 'MEMORY.md'), '# Memory\n', 'utf8')
  writeFileSync(join(botDir, 'retired.jsonl'), `${JSON.stringify({ batch: 'other', time: ts(-5_000), why: 'retired', line: '- Keep guard [id: h888]' })}\n`, 'utf8')
  writeFileSync(join(botDir, 'tidied.json'), JSON.stringify({
    batch: legacyBatch,
    batchTime: ts(-1_000),
    time: ts(-1_000),
    day: '2026-12-27',
    merged: 0,
    moved: 0,
    retired: 1,
    items: [],
  }), 'utf8')
  writeFileSync(join(tidyDir, `${legacyBatch}.json`), JSON.stringify({
    batch: legacyBatch,
    scope: 'bot:b1',
    files: [{ file: 'MEMORY.md', before: '# Memory\n', after: '# Memory\n' }],
    retiredBefore: `${JSON.stringify({ batch: 't1', time: ts(-9_000), why: 'retired', line: '- Fact A [id: i999]' })}\n`,
  }), 'utf8')
  await assert.rejects(() => tidySvc.undoTidy(scope, legacyBatch), err => err?.code === 'conflict')
  assert.equal(store.readdGuarded(scope, 'Keep guard'), 'Keep guard')
})

test('W5-5: answerWork rejects blank answers, quotes original question safely, and views expose turnStartedAt & background jobs', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-w5-handoff-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = openCoordinationDb({ path: join(dir, 'coord.sqlite') })
  t.after(() => db.close())

  const bots = {
    caller: { id: 'caller', name: 'Caller', sessionId: 's-caller', appliedModel: 'm-a' },
    worker: { id: 'worker', name: 'Worker', sessionId: 's-worker', appliedModel: 'm-b', tasks: [] },
  }
  const liveTurnSince = Date.now() - 125_000
  const handoffs = createHandoffsWork({
    ctx: {},
    ownerOf: () => undefined,
    botOf: id => bots[id],
    roomOf: () => undefined,
    scheduler: {
      liveTurnEntry: sid => (sid === 's-worker' ? { since: liveTurnSince } : undefined),
      activeToolOfSession: () => undefined,
    },
    getBotTasks: () => undefined,
    teamDirOf: () => dir,
    onStateChanged: () => {},
    coordDb: () => db,
    hasCoordDb: () => true,
    writableCoordDb: () => true,
    requests: {},
    nameOf: id => bots[id]?.name,
    resultName: id => `${id}.txt`,
    keptName: id => id,
    readResultFile: () => undefined,
    readResultReceipt: () => undefined,
  })

  handoffs.ensureForegroundWorkForBot('caller')
  const created = handoffs.createCall({
    callerBotId: 'caller',
    calleeBotId: 'worker',
    title: 'Check build',
    sessionId: 's-worker',
    initialMessage: { kind: 'request', bodyPreview: 'Run check', payload: { text: 'Run check' } },
  })
  const claimed1 = db.claimReady({ workId: created.workId, owner: 'test-sched' })
  assert.ok(claimed1)

  const asked = handoffs.askBackWork(created.workId, 'Which branch should I compare against?')
  assert.equal(asked.status, 'asked')

  // Blank / whitespace-only answer must NOT close the ask wait.
  const blankRes = handoffs.answerWork(created.workId, '   \n\t  ', { senderBotId: 'caller', senderAddress: 'fg:caller' })
  assert.equal(blankRes.error, 'empty_answer')
  assert.equal(db.listWaits({ workId: created.workId, kind: 'ask', status: 'open', limit: 1 }).length, 1)

  // Valid answer quotes the original question and closes the ask wait.
  const okRes = handoffs.answerWork(created.workId, 'Use origin/main.', { senderBotId: 'caller', senderAddress: 'fg:caller' })
  assert.equal(okRes.status, 'answered')
  const inbox = db.listInbox(created.workId, { limit: 10 })
  const answerMsg = inbox.find(m => m.kind === 'answer')
  assert.equal(answerMsg.payload.answeredQuestion, 'Which branch should I compare against?')
  assert.match(answerMsg.payload.renderedText, /The question:/)
  assert.match(answerMsg.payload.renderedText, /Which branch should I compare against\?/)
  assert.match(answerMsg.payload.renderedText, /The answer:\nUse origin\/main\./)

  // worksView exposes turnStartedAt from liveTurnEntry when work is running.
  const claimed2 = db.claimReady({ workId: created.workId, owner: 'test-sched' })
  assert.ok(claimed2 || db.getWork(created.workId)?.status === 'running')
  const works = handoffs.worksView()
  const wView = works.find(w => w.workId === created.workId)
  assert.equal(wView?.turnStartedAt, liveTurnSince)

  // tasksView exposes turnStartedAt and runningJobCount.
  bots.worker.tasks = [{ id: 'task-1', botId: 'worker', sessionId: 's-worker', title: 'Build', status: 'running', startedAt: liveTurnSince - 600_000 }]
  const taskEvents = createBotTaskEvents({
    ctx: { on: () => () => {}, agents: { get: () => undefined } },
    getState: () => ({ bots }),
    commitState: async () => {},
    isUnavailable: () => false,
    ownerOf: () => undefined,
    botOf: id => bots[id],
    scheduler: {
      liveTurnEntry: sid => (sid === 's-worker' ? { since: liveTurnSince } : undefined),
      activeToolOfSession: () => undefined,
    },
    approvals: {},
    warn: () => {},
    runtime: { disposed: false },
    settling: new Set(),
    stopPendingSessions: new Set(),
    delivering: new Map(),
    handoffing: new Set(),
    pendingAutoHandoffMsgs: new Map(),
    claimedAutoHandoffMsgs: new Map(),
    pendingStripAutoHandoffMsgs: new Map(),
    strippedEmptyTurnSessions: new Set(),
    turnEndDepth: new Map(),
    activeTurnEndPromises: new Map(),
    deferredSettledBySession: new Map(),
    steeringInterrupts: new Map(),
    pendingReconciles: new Map(),
    replacedIds: new Set(),
    skipInterceptIds: new Set(),
    addSessionMsgId: () => {},
    deleteSessionMsgId: () => {},
    runWithStateLock: fn => fn(),
    coordDb: () => db,
    hasCoordDb: () => true,
    writableCoordDb: () => true,
    readReportFile: () => undefined,
    findTaskGlobal: () => undefined,
    findTaskScoped: () => undefined,
    taskBySession: () => undefined,
    taskWorkIdOf: tk => `task:${tk.id}`,
    runningJobs: sid => (sid === 's-worker' ? [{ id: 'job-1', status: 'running' }, { id: 'job-2', status: 'running' }] : []),
    settleTask: async () => {},
    findPeerWorkOnSession: () => undefined,
    markStrippedEmptySession: () => {},
    moveForegroundToBackground: async () => {},
    mustIsolateHiddenWork: () => false,
    sendAdmissions: { has: () => false },
    noteReissuedPrompt: () => {},
    collectReissuedSourceIds: () => [],
  })
  const tViews = taskEvents.tasksView('worker')
  assert.equal(tViews[0].turnStartedAt, liveTurnSince)
  assert.equal(tViews[0].runningJobCount, 2)

  // omnimux_bot_list reports running (background job) when agent is idle with active shell job.
  const listReg = new Map()
  const callerAgent = { id: 's-caller', status: 'idle' }
  const workerAgent = { id: 's-worker', status: 'idle' }
  const teamTools = mountBotTeamTools(
    {
      agents: { get: id => (id === 's-caller' ? callerAgent : id === 's-worker' ? workerAgent : undefined) },
      tools: { register(def) { listReg.set(def.name, def); return () => {} } },
    },
    {
      getState: () => ({ bots: { caller: bots.caller, worker: bots.worker }, rooms: {}, sections: [] }),
      ownerOf: sid => (sid === 's-caller' ? { bot: bots.caller, foreground: true } : undefined),
      roster: { isMain: () => true, resolveBotRef: ref => bots[ref] },
      runningJobs: sid => (sid === 's-worker' ? [{ id: 'job-1', status: 'running' }] : []),
    },
  )
  t.after(() => teamTools.close())
  const botsOut = await listReg.get('omnimux_bot_list').execute({}, { agent: callerAgent })
  assert.match(botsOut, /Worker \(.*status: running \(background job\)/)

  // omnimux_bot_task_list appends background job count for active tasks.
  const taskReg = new Map()
  const taskTools = createBotTaskTools({
    ctx: { tools: { register(def) { taskReg.set(def.name, def); return () => {} } } },
    botOf: id => bots[id],
    startCallMemo: new Map(),
    followUpToolRequests: new Map(),
    coordDb: () => db,
    hasCoordDb: () => true,
    findTaskScoped: () => undefined,
    taskWorkIdOf: tk => `task:${tk.id}`,
    isTaskCaller: () => false,
    callerScopeOf: () => ({ bot: bots.worker, roomId: undefined }),
    startTask: async () => ({}),
    isOrdinaryDelegation: () => false,
    deliverToTask: async () => ({}),
    pendingNativeStop: new Map(),
    stopTask: async () => ({}),
    readTaskReportContent: async () => ({}),
    runningJobs: sid => (sid === 's-worker' ? [{ id: 'job-1' }, { id: 'job-2' }] : []),
  })
  t.after(() => { for (const d of taskTools.disposers) d?.() })
  const taskListOut = await taskReg.get('omnimux_bot_task_list').execute({}, { agent: { id: 's-worker' } })
  assert.match(taskListOut, /task-1 \| Build \| running \| started .* \| background jobs: 2/)
})
