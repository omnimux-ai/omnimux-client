import assert from 'node:assert/strict'
import { test } from 'node:test'
import { confirmTopicAdoption } from './topic-confirmation.js'
import { ProductsError } from './errors.js'

const TOOL = 'products_topics'
const productId = 'prd_example'
const batchId = 'batch_launch'
const defaultTopics = [
  { id: 'topic_1', batchId, position: 1, title: '让作品自己登场', revision: 0, adopted: false },
  { id: 'topic_2', batchId, position: 2, title: '手一遮镜头，女主角就换装', revision: 0, adopted: false },
  { id: 'topic_3', batchId, position: 3, title: '把旧素材做成手翻书', revision: 0, adopted: false },
]
const defaultAnswer = [
  '### 1. **让作品自己登场**',
  '先呈现成片，再拆解拍法。',
  '### 2. **手一遮镜头，女主角就换装**',
  '展示同一个动作的两种造型。',
  '### 3. **把旧素材做成手翻书**',
].join('\n')

function textContent(text) {
  return [{ type: 'text', text }]
}

function userMessage(text, source = { kind: 'user', rpcId: 'owner-request' }, id = 'message-confirm') {
  return { role: 'user', id, source, content: textContent(text) }
}

function fixture({
  text = '就用第 2 条',
  promptSource,
  finish = 'completed',
  answer = defaultAnswer,
  topicList = defaultTopics,
  receiptTopics = defaultTopics,
  receiptProduct = productId,
  receive = true,
  interrupted = false,
  trialAnswer,
  trialGenerate = false,
  otherBatch = false,
  interveningEvents = 0,
  failedRetry = false,
  additionalMessage,
  inherited = false,
  origin,
  time = 12000,
  beforeRead,
} = {}) {
  const prompt = userMessage(text, promptSource)
  const events = []
  const push = (type, data) => {
    const event = { seq: events.length, time, type, data }
    events.push(event)
    return event.seq
  }
  const start = turn => push('turn/start', { turn })
  const end = (turn, kind) => push('turn/end', { turn, reason: { kind } })
  const generate = (turn, callId) => push('tool/call', {
    name: TOOL, turn, step: 1, callId, arguments: JSON.stringify({ action: 'generate', productId }),
  })
  const assistant = (turn, text, stopped = false) => push('assistant/message', {
    turn, step: 2, interrupted: stopped ? true : undefined,
    message: { role: 'assistant', source: { kind: 'model' }, content: textContent(text) },
  })

  start(1)
  generate(1, 'initial-call')
  if (receive) {
    push('tool/result', {
      turn: 1, step: 1,
      message: {
        role: 'tool', source: { kind: 'tool', callId: 'initial-call' }, toolCallId: 'initial-call', isError: false,
        content: textContent(JSON.stringify({ ok: true, productId: receiptProduct, batchId, topics: receiptTopics })),
      },
    })
  }
  if (failedRetry) {
    generate(1, 'rejected-call')
    push('tool/result', { turn: 1, message: {
      role: 'tool', source: { kind: 'tool' }, toolCallId: 'rejected-call', isError: true,
      content: textContent('conflict'),
    } })
  }
  assistant(1, answer, interrupted)
  end(1, finish)

  let nextTurn = 2
  for (let index = 0; index < interveningEvents; index++) push('session/metadata', {})
  if (otherBatch) {
    start(nextTurn)
    generate(nextTurn, 'other-call')
    const other = otherBatch === 'retry' ? defaultTopics : defaultTopics.map(row => ({
      ...row, title: otherBatch === 'duplicate-title' ? row.title : '再次拍摄' + row.position, id: 'other_' + row.id,
    }))
    push('tool/result', { turn: nextTurn, message: {
      role: 'tool', source: { kind: 'tool' }, toolCallId: 'other-call',
      content: textContent(JSON.stringify({ ok: true, productId, batchId: otherBatch === 'retry' ? batchId : 'other', topics: other })),
    } })
    assistant(nextTurn, other.map(row => row.position + '. ' + row.title).join('\n'))
    end(nextTurn, 'completed')
    nextTurn += 1
  }
  if (trialAnswer !== undefined || trialGenerate) {
    start(nextTurn)
    push('user/message', userMessage('先按第 3 条写一版', { kind: 'user', rpcId: 'trial-rpc' }, 'message-trial'))
    if (trialGenerate) generate(nextTurn, 'trial-generated')
    assistant(nextTurn, trialAnswer ?? '')
    end(nextTurn, 'completed')
    nextTurn += 1
  }
  const turnStart = start(nextTurn)
  push('user/message', prompt)
  if (additionalMessage) push('user/message', additionalMessage)
  push('tool/call', {
    name: TOOL, turn: nextTurn, step: 1, callId: 'adopt-call', arguments: JSON.stringify({ action: 'adopt' }),
  })

  const read = []
  let currentTurnStart = turnStart
  const session = {
    id: 'session-research',
    header: { origin },
    inheritedEventCount: inherited ? turnStart : 0,
    seq: events.length,
    async readEvents(from, to) {
      read.push([from, to])
      if (beforeRead) beforeRead(() => { currentTurnStart = null })
      return events.slice(from, to)
    },
  }
  const ctx = { get: name => name === 'agents' ? { turnBoundaryOf: () => ({ openTurnStartSeq: currentTurnStart, lastTurn: nextTurn }) } : undefined }
  const exec = { agent: { id: session.id, session }, callId: 'adopt-call', signal: new AbortController().signal }
  const args = { productId, topics: topicList, topicId: 'topic_2', adopted: true }
  const confirm = extra => confirmTopicAdoption({ ...args, ctx, exec, ...extra })
  return { events, read, confirm }
}

async function rejectsConfirmation(action) {
  await assert.rejects(action, { name: 'ProductsError', code: 'topic-confirmation-required' })
}

test('binds a direct user selection to the saved choice and preserves its stable event identity', async () => {
  const f = fixture()
  const result = { topicId: 'topic_2', adopted: true, expectedRevision: 0, requestId: 'message-confirm' }
  assert.deepEqual(await f.confirm(), result)
  assert.deepEqual(await f.confirm(), result)
  assert.equal(f.read[0][1], f.events.length)
})

test('after a trial draft, the same conversation can still select a numbered option', async () => {
  const f = fixture({ trialAnswer: '先给你第 3 条的试写稿\n\n她捏住书页，拇指一松。' })
  assert.equal((await f.confirm()).topicId, 'topic_2')
})

test('allows explicitly named titles, Chinese numbers and direct undo wording', async () => {
  for (const text of ['就用《手一遮镜头，女主角就换装》', '确认采纳第 二 条。', '那就用第 ２ 条吧！', 'Go with option 2']) {
    assert.equal((await fixture({ text }).confirm()).topicId, 'topic_2')
  }
  const topicList = defaultTopics.map(topic => topic.position === 2 ? { ...topic, adopted: true, revision: 1 } : topic)
  const f = fixture({ text: '撤销采纳第 2 条', topicList })
  assert.deepEqual(await f.confirm({ adopted: false, expectedRevision: 1 }), {
    topicId: 'topic_2', adopted: false, expectedRevision: 1, requestId: 'message-confirm',
  })
  await rejectsConfirmation(f.confirm())
})

test('declines trial wording, quotes, negations, alternatives, questions and mismatched ids', async () => {
  const notDecisions = [
    '先按第 2 条写一版', '第 2 条不错', '不要用第 2 条', '用第 2 条还是第 1 条',
    '用第 2 条吗？', '“就用第 2 条”', '如果她说就用第 2 条', '就用第 8 条',
  ]
  for (const text of notDecisions) await rejectsConfirmation(fixture({ text }).confirm())
  await rejectsConfirmation(fixture().confirm({ topicId: 'topic_3' }))
  await rejectsConfirmation(fixture().confirm({ productId: 'prd_other' }))
})

test('only a single actual owner prompt in the active conversation can confirm', async () => {
  for (const promptSource of [
    { kind: 'retry', rpcId: 'retry-rpc' },
    { kind: 'tool', callId: 'pretend-rpc' },
    { kind: 'user' },
    { kind: 'user', rpcId: 'api:external' },
    { kind: 'user', rpcId: 'handoff-rpc', handoff: true },
    { kind: 'user', rpcId: 'shared-rpc', principal: { kind: 'share-viewer' } },
  ]) await rejectsConfirmation(fixture({ promptSource }).confirm())
  const additionalMessage = userMessage('等等，再比较一下', { kind: 'user', rpcId: 'steering' }, 'message-steering')
  await rejectsConfirmation(fixture({ additionalMessage }).confirm())
  for (const origin of ['subagent', 'side']) await rejectsConfirmation(fixture({ origin }).confirm())
  await rejectsConfirmation(fixture().confirm({ exec: {} }))
})

test('rejects receipts that were hidden, interrupted, mismatched, fork inherited or from another product', async () => {
  const missingPresentation = [
    { receive: false },
    { interrupted: true },
    { finish: 'aborted' },
    { answer: '已经生成三个选题' },
    { answer: defaultAnswer.replace('### 2.', '### 3.') },
    { answer: '```md\n' + defaultAnswer + '\n```' },
    { receiptTopics: [defaultTopics[1], defaultTopics[0], defaultTopics[2]] },
    { receiptProduct: 'prd_other' },
    { inherited: true },
  ]
  for (const options of missingPresentation) await rejectsConfirmation(fixture(options).confirm())
})

test('declines earlier ordinals after a newer generation or an intervening numbered list', async () => {
  await rejectsConfirmation(fixture({ trialGenerate: true }).confirm())
  await rejectsConfirmation(fixture({ trialAnswer: '1. 试写开头\n2. 另一版开头' }).confirm())
})

test('protects newer decisions and lets the same command retry idempotently', async () => {
  const f = fixture({ topicList: defaultTopics.map(topic => topic.position === 2
    ? { ...topic, adopted: false, revision: 2, decisionAt: 12001 } : topic) })
  await assert.rejects(f.confirm({ expectedRevision: 0 }), error =>
    error instanceof ProductsError && error.code === 'topic-decision-conflict')

  const alreadyApplied = fixture({ topicList: defaultTopics.map(topic => topic.position === 2
    ? { ...topic, adopted: true, revision: 1, decisionAt: 12001 } : topic) })
  assert.deepEqual(await alreadyApplied.confirm({ expectedRevision: 0 }), {
    topicId: 'topic_2', adopted: true, expectedRevision: 0, requestId: 'message-confirm',
  })
})

test('rejects a turn that closed while the host log was being read', async () => {
  await rejectsConfirmation(fixture({ beforeRead: close => close() }).confirm())
})

test('reused numbers require clarification but an exact earlier title resolves the intended batch', async () => {
  await rejectsConfirmation(fixture({ otherBatch: true }).confirm())
  const named = fixture({ otherBatch: true, text: '就用《手一遮镜头，女主角就换装》' })
  assert.equal((await named.confirm()).topicId, 'topic_2')
})

test('a re-displayed save retry preserves a unique choice but a namesake in a separate batch does not', async () => {
  const text = '就用《手一遮镜头，女主角就换装》'
  const retry = fixture({ otherBatch: 'retry', text })
  assert.equal((await retry.confirm()).topicId, 'topic_2')
  await rejectsConfirmation(fixture({ otherBatch: 'duplicate-title', text }).confirm())
  const replaced = defaultTopics.map(row => ({ ...row, id: 'replaced_' + row.id }))
  await rejectsConfirmation(fixture({ otherBatch: 'retry', text, receiptTopics: replaced }).confirm())
  await rejectsConfirmation(fixture({ otherBatch: 'retry', text, receiptProduct: 'prd_other' }).confirm())
})

test('older choices stay available without assigning a reused number to the latest batch after many events', async () => {
  const long = { otherBatch: true, interveningEvents: 2200 }
  await rejectsConfirmation(fixture(long).confirm())
  const named = fixture({ ...long, text: 'Adopt 《手一遮镜头，女主角就换装》' })
  assert.equal((await named.confirm()).topicId, 'topic_2')
  assert.ok(named.read.length > 4)
  assert.ok(named.read.slice(1).every(([start, end]) => end - start <= 512))
})

test('a later failed tool call in the same turn cannot erase the successfully presented options', async () => {
  const shown = fixture({ failedRetry: true, text: '就用《手一遮镜头，女主角就换装》' })
  assert.equal((await shown.confirm()).topicId, 'topic_2')
})
