import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDemo, selectNode, selectVariant, viewModel, chooseOpening, sendDraft, nextPart, newSession } from './model.js'
import { resolveLogicalSession, threadCurrentOfPart, logicalAddressOf } from './vendor/threads.js'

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
