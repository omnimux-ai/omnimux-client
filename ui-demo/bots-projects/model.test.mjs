import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createDemo,
  selectNode,
  selectVariant,
  viewModel,
  chooseOpening,
  sendDraft,
  nextPart,
  newSession,
  createDefaultMainBot,
  createBot,
  assembleContentTeam,
  isMainBot,
  answerWork,
  sendNote,
  stopRoomBots,
  advanceGroupGoal,
  toggleGroupTodo,
  rememberItem,
  forgetItem,
  undoMemoryChange,
  undoTidyBatch,
  readOwnChat,
  getPrivacyBlocker,
  togglePrivacy,
  setBotEngine,
  refreshLocalAgents,
  addLocalProfile,
  removeLocalProfile,
  addCustomLocalAgent,
  removeCustomLocalAgent,
  deleteBot,
  releasePrivateArchive,
} from './model.js'
import { resolveLogicalSession, threadCurrentOfPart, logicalAddressOf } from './vendor/threads.js'
import { renderWorkbench } from './view.js'

const time = '10:00'

test('project draft survives a task decision, before/after navigation and reopening', () => {
  const state = createDemo()
  selectNode(state, 'checklist')
  state.drafts.checklist = '还要补一个夜景镜头'
  const originalProjectHistory = structuredClone(viewModel(state).messages)
  selectNode(state, 'review')
  chooseOpening(state, 'A', time)
  selectVariant(state, 'before')
  assert.equal(state.selectedId, 'checklist')
  assert.equal(viewModel(state).draft, '还要补一个夜景镜头')
  assert.deepEqual(viewModel(state).messages, originalProjectHistory)
  selectVariant(state, 'after')
  assert.equal(state.selectedId, 'review')
  const reopened = JSON.parse(JSON.stringify(state))
  assert.equal(viewModel(reopened).choice, 'A')
  selectNode(reopened, 'checklist')
  assert.equal(viewModel(reopened).draft, '还要补一个夜景镜头')
})

test('native part rollover keeps task history and sends the next reply only to its new session', () => {
  const state = createDemo()
  selectNode(state, 'review')
  const owner = state.threads.bots.editor
  const oldSession = resolveLogicalSession(state.threads, 'task:review')
  const originalHome = structuredClone(state.messages['home-01'])
  const oldMessages = structuredClone(state.messages[oldSession])
  state.drafts.review = '把全景留到片尾'
  assert.equal(nextPart(state, time), '')
  const current = resolveLogicalSession(state.threads, 'task:review')
  assert.notEqual(current, oldSession)
  assert.equal(threadCurrentOfPart(owner, oldSession), current)
  assert.equal(logicalAddressOf(state.threads, oldSession), 'task:review')
  assert.equal(sendDraft(state, time), '')
  assert.equal(state.messages[current][0].text, '把全景留到片尾')
  assert.deepEqual(state.messages[oldSession], oldMessages)
  assert.deepEqual(state.messages['home-01'], originalHome)
  assert.equal(viewModel(state).messages.length, oldMessages.length + 2)
})

test('duplicate decisions have one receipt and closed tasks preserve unsent drafts', () => {
  const state = createDemo()
  selectNode(state, 'review')
  assert.equal(chooseOpening(state, 'B', time), '')
  const settled = structuredClone(state)
  chooseOpening(state, 'B', time)
  chooseOpening(state, 'A', time)
  assert.deepEqual(state, settled)
  assert.equal(resolveLogicalSession(state.threads, 'task:review'), undefined)
  state.drafts.review = '已完成后尝试发消息'
  assert.ok(sendDraft(state, time))
  assert.equal(state.drafts.review, '已完成后尝试发消息')
  assert.deepEqual(state.messages, settled.messages)
})

test('a removed task refuses delivery even while the home session is available', () => {
  const state = createDemo()
  selectNode(state, 'review')
  state.drafts.review = '失效地址'
  state.threads.bots.editor.tasks = []
  const original = structuredClone(state.messages)
  assert.equal(resolveLogicalSession(state.threads, 'foreground:editor'), 'home-01')
  assert.ok(sendDraft(state, time))
  assert.ok(chooseOpening(state, 'A', time))
  assert.ok(nextPart(state, time))
  assert.deepEqual(state.messages, original)
  assert.equal(state.choice, null)
})

test('new sessions belong to the selected project and reuse its unsubmitted draft', () => {
  const state = createDemo()
  newSession(state, 'launch')
  const blank = state.selectedId
  state.drafts[blank] = '补充规格表'
  newSession(state, 'media')
  assert.notEqual(state.selectedId, blank)
  newSession(state, 'launch')
  assert.equal(state.selectedId, blank)
  assert.equal(viewModel(state).draft, '补充规格表')
  sendDraft(state, time)
  assert.equal(viewModel(state).selected.label, '补充规格表')
  newSession(state, 'launch')
  assert.notEqual(state.selectedId, blank)
  assert.equal(viewModel(state).draft, '')
})

test('empty onboarding auto-sets first Bot as Main Bot, refuses private first Bot, and assembles team', () => {
  const state = createDemo('light', 'empty')
  assert.equal(Object.keys(state.bots).length, 0)
  assert.ok(createBot(state, { name: '隐私测试', role: '测试', private: true }, time))
  assert.equal(createDefaultMainBot(state, time), '')
  assert.equal(isMainBot(state, 'editor'), true)
  assert.equal(state.bots.editor.private, false)
  assert.equal(assembleContentTeam(state, time), '')
  assert.equal(Object.keys(state.bots).length, 4)
  assert.ok(state.rooms['room-launch'])
})

test('1v1 ask_back resolution and zero-wake note delivery on next real wake', () => {
  const state = createDemo()
  assert.equal(sendNote(state, 'strategist', '记得核对 2700K 色温', time), '')
  const newNote = state.notes.find(n => n.to === 'strategist')
  assert.equal(newNote.acked, false)
  const beforeLen = state.messages['strat-01'].length
  selectNode(state, 'bot:strategist')
  state.drafts['bot:strategist'] = '开始细化第二条卖点'
  assert.equal(sendDraft(state, time), '')
  assert.equal(newNote.acked, true)
  assert.equal(state.messages['strat-01'].length, beforeLen + 3)

  assert.equal(answerWork(state, 'W2', '偏露营氛围叙事', time), '')
  assert.equal(state.works.find(w => w.id === 'W2').status, 'done')
})

test('group chat routes user @mentions, enforces zero-echo on Bot speech, and updates goals/todos', () => {
  const state = createDemo()
  const room = state.rooms['room-launch']
  assert.equal(room.ledger[1].zeroEcho, true)
  assert.equal(room.ledger[1].route.kind, 'visible')

  selectNode(state, 'room:room-launch')
  state.drafts['room:room-launch'] = '@视觉编辑 请导出第 2 幕线稿'
  assert.equal(sendDraft(state, time), '')
  const userEntry = room.ledger.at(-2)
  assert.equal(userEntry.route.kind, 'invite')
  assert.deepEqual(userEntry.route.to, ['visual'])
  const botEntry = room.ledger.at(-1)
  assert.equal(botEntry.route.kind, 'visible')

  stopRoomBots(state, 'room-launch', 'writer', time)
  assert.equal(room.busyBots.length, 0)
  advanceGroupGoal(state, 'room-launch', time)
  assert.equal(room.goal.stageIndex, 2)
  toggleGroupTodo(state, 'room-launch', 'td-2')
  assert.equal(room.todos.find(t => t.id === 'td-2').done, true)
})

test('memory supports single undo, tidy batch undo, secret guard, and cross-segment readOwnChat', () => {
  const state = createDemo()
  const sampleSecret = 'sk-' + '0000000000000000'
  assert.ok(rememberItem(state, 'team', 'team', '密钥', `token ${sampleSecret}`, time))
  const beforeCount = state.memories.team.length
  assert.equal(rememberItem(state, 'team', 'team', '色温', '统一采用 2700K 暖光', time), '')
  assert.equal(state.memories.team.length, beforeCount + 1)
  const journalId = state.memoryJournal[0].id
  undoMemoryChange(state, journalId)
  assert.equal(state.memories.team.length, beforeCount)

  const groupBefore = state.memories.groups['room-launch'].length
  undoTidyBatch(state, 'tidy-1')
  assert.equal(state.memories.groups['room-launch'].length, groupBefore + 1)

  const hits = readOwnChat(state, 'editor', '盲操')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].part, 1)
  assert.equal(hits[0].current, false)
})

test('privacy invariants, privateArchives retention on delete, double-confirm release, and local CLI rollover', () => {
  const state = createDemo()
  assert.ok(togglePrivacy(state, 'editor'))
  assert.ok(togglePrivacy(state, 'writer'))
  assert.ok(createBot(state, { name: '重名隔离', role: '审校', private: true, workDir: 'projects/lantern-launch' }, time))

  const privCountBefore = state.privateArchives.length
  assert.equal(deleteBot(state, 'legal', time), '')
  assert.equal(state.bots.legal, undefined)
  assert.equal(state.privateArchives.length, privCountBefore + 1)
  const archId = state.privateArchives[0].id
  assert.ok(releasePrivateArchive(state, archId, false))
  assert.equal(releasePrivateArchive(state, archId, true), '')
  assert.equal(state.privateArchives.length, privCountBefore)

  assert.equal(setBotEngine(state, 'visual', 'local-codex-cli'), '')
  assert.equal(state.bots.visual.model, 'local-codex-cli')
  assert.equal(state.threads.bots.visual.segments.length, 1)
  assert.equal(nextPart(state, time, 'visual'), '')
  assert.equal(state.threads.bots.visual.segments.length, 2)
})

test('rememberItem enforces 300-char limit, 14-day duplicate guard, and expanded secret filters', () => {
  const state = createDemo()
  const baseNow = 1_700_000_000_000

  assert.ok(rememberItem(state, 'team', 'team', '超长', '测'.repeat(301), time, baseNow))
  assert.equal(rememberItem(state, 'team', 'team', '边界', '测'.repeat(300), time, baseNow), '')

  assert.ok(rememberItem(state, 'team', 'team', '重复', state.memories.team[0].text, time, baseNow + 1000))
  assert.equal(rememberItem(state, 'team', 'team', '独特', '首屏 3 秒先点亮营灯', time, baseNow), '')
  assert.ok(rememberItem(state, 'team', 'team', '重复', '  首屏 3 秒先点亮营灯  ', time, baseNow + 13 * 24 * 60 * 60 * 1000))
  assert.equal(rememberItem(state, 'team', 'team', '过期后可写', '首屏 3 秒先点亮营灯', time, baseNow + 15 * 24 * 60 * 60 * 1000), '')

  const bearerToken = ['Bearer', 'sampleTokenValue12345'].join(' ')
  const awsKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('')
  const pemHeader = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ')
  assert.ok(rememberItem(state, 'team', 'team', '凭证1', `Authorization: ${bearerToken}`, time, baseNow))
  assert.ok(rememberItem(state, 'team', 'team', '凭证2', `aws=${awsKey}`, time, baseNow))
  assert.ok(rememberItem(state, 'team', 'team', '凭证3', pemHeader, time, baseNow))
})

test('path overlap resolves .. segments, checks room.extraDirs, and enforces bidirectional private isolation', () => {
  const state = createDemo()
  assert.ok(createBot(state, { name: '穿透隐私', role: '审校', private: true, workDir: 'private/other/../legal-review' }, time))
  assert.ok(createBot(state, { name: '群额外目录重叠', role: '审校', private: true, workDir: './projects/media-library/sub' }, time))

  assert.ok(createBot(state, { name: '越权普通Bot', role: '分析', private: false, workDir: 'private/legal-review' }, time))
  assert.ok(createBot(state, { name: '越权额外目录', role: '分析', private: false, workDir: 'projects/ok', extraDirs: ['private/other/../legacy-legal'] }, time))
  assert.equal(createBot(state, { name: '合规普通Bot', role: '分析', private: false, workDir: 'projects/analytics' }, time), '')
})

test('multi-Main Bot deletion, dynamic togglePrivacy fallback section, and room detail heading', () => {
  const state = createDemo()
  assert.equal(createBot(state, { id: 'co-main', name: '联合主编', role: '主编', isMain: true, workDir: 'projects/lantern-launch' }, time), '')
  assert.equal(isMainBot(state, 'co-main'), true)
  assert.equal(deleteBot(state, 'co-main', time), '')
  assert.equal(isMainBot(state, 'editor'), true)
  assert.ok(deleteBot(state, 'editor', time))

  state.sections = [{ id: 'ops-team', label: '运营团队', collapsed: false }, { id: 'private-team', label: '独立审校', collapsed: false }]
  assert.equal(togglePrivacy(state, 'legal'), '')
  assert.equal(state.bots.legal.private, false)
  assert.equal(state.bots.legal.sectionId, 'ops-team')

  selectNode(state, 'room:room-launch')
  const fakeRoot = { innerHTML: '' }
  renderWorkbench(fakeRoot, viewModel(state))
  assert.match(fakeRoot.innerHTML, /群聊详情/)
  assert.doesNotMatch(fakeRoot.innerHTML, /<h2>.*Bot 详情<\/h2>/)
})

test('demo createBot and togglePrivacy enforce strict private Bot blockers and inline inspector states', () => {
  const state = createDemo()
  assert.ok(createBot(state, { name: '非法主隐私', role: '法务', private: true, isMain: true, workDir: 'private/bad-main' }, time))
  assert.ok(createBot(state, { name: '非法多目录', role: '法务', private: true, extraDirs: ['projects/extra'], workDir: 'private/bad-extra' }, time))
  assert.ok(createBot(state, { name: '空目录隐私', role: '法务', private: true, workDir: '   ' }, time))

  // writer is in room-launch AND has extraDirs
  assert.match(getPrivacyBlocker(state, 'editor'), /Main Bot/)
  assert.match(getPrivacyBlocker(state, 'strategist'), /群聊成员/)
  assert.ok(togglePrivacy(state, 'writer'))
  state.rooms['room-launch'].members = state.rooms['room-launch'].members.filter(id => id !== 'writer')
  assert.match(getPrivacyBlocker(state, 'writer'), /额外可读目录/)
  assert.ok(togglePrivacy(state, 'writer'))

  // Clear writer extraDirs -> still blocked by workDir overlap with projects/lantern-launch
  state.bots.writer.extraDirs = []
  assert.match(getPrivacyBlocker(state, 'writer'), /重叠/)

  // Give writer dedicated dir -> blocker clears and inspector renders enabled toggle + team-settings button
  state.bots.writer.workDir = 'private/writer-only'
  assert.equal(getPrivacyBlocker(state, 'writer'), '')
  assert.equal(togglePrivacy(state, 'writer'), '')
  assert.equal(state.bots.writer.private, true)

  selectNode(state, 'bot:strategist')
  state.inspectorTab = 'settings'
  const fakeRoot = { innerHTML: '' }
  renderWorkbench(fakeRoot, viewModel(state))
  assert.match(fakeRoot.innerHTML, /data-action="toggle-privacy"[^>]*disabled/)
  assert.match(fakeRoot.innerHTML, /群聊成员不可设为隐私 Bot/)
  assert.match(fakeRoot.innerHTML, /data-action="open-modal" data-id="team-settings"/)
  assert.doesNotMatch(fakeRoot.innerHTML, /data-action="open-modal" data-id="release:/)
})

test('M6 demo profiles, custom ACP, engine rollover, private CLI disclosure, and team-settings tab render cleanly', () => {
  const state = createDemo()
  assert.equal(addLocalProfile(state, { baseRoute: 'local-codex-cli', name: 'Research' }, time), '')
  assert.ok(addLocalProfile(state, { baseRoute: 'local-codex-cli', name: 'Research' }, time))
  assert.equal(removeLocalProfile(state, 'local-codex-cli@research'), '')
  assert.ok(addLocalProfile(state, { baseRoute: 'local-codex-cli', name: 'Research' }, time))

  assert.ok(addCustomLocalAgent(state, { name: 'Bad', command: 'has space' }))
  assert.equal(addCustomLocalAgent(state, { name: 'Aider ACP', command: 'aider-acp', args: '--stdio' }), '')

  const legalBeforeSegs = state.threads.bots.legal.segments.length
  assert.equal(setBotEngine(state, 'legal', 'local-claude-code', time), '')
  assert.equal(state.threads.bots.legal.segments.length, legalBeforeSegs + 1)

  selectNode(state, 'bot:legal')
  state.inspectorTab = 'settings'
  const fakeRoot = { innerHTML: '' }
  renderWorkbench(fakeRoot, viewModel(state))
  assert.match(fakeRoot.innerHTML, /隐私 Bot 的内置文件与 Shell 隔离不覆盖本地 CLI 自带工具/)

  renderWorkbench(fakeRoot, viewModel(state, { modal: { type: 'team-settings' }, teamSettingsTab: 'localAgents' }))
  assert.match(fakeRoot.innerHTML, /已检测本地 CLI/)
  assert.match(fakeRoot.innerHTML, /隔离环境 Profile/)
  assert.match(fakeRoot.innerHTML, /Aider ACP/)
})
