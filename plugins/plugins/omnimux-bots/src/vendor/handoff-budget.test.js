import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_ATTACHMENT_ALLOWANCE_BYTES,
  DEFAULT_BYTES_PER_TOKEN,
  computeHandoffBudget,
  countMessageAttachments,
  fitHandoffHistory,
  measureMessagesBytes,
  truncateUtf8Bytes,
  utf8Bytes,
} from './handoff-budget.js'

function hasBrokenSurrogates(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = str.charCodeAt(i + 1)
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return true
      i += 1
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true
    }
  }
  return false
}

test('computeHandoffBudget enforces 50% small-window reserve cap, attachment allowance, ceiling, and zero clamp', () => {
  const exact = computeHandoffBudget({
    targetWindowBytes: 120_000,
    nativeUsedBytes: 12_000,
    currentTurnBytes: 8_000,
    attachmentAllowanceBytes: 4_096,
    workReserveBytes: 30_000,
  })
  assert.equal(exact.availableBytes, 120_000 - 12_000 - 8_000 - 4_096 - 30_000)

  const tinyWindow = computeHandoffBudget({
    targetWindowTokens: 3_000,
    nativeUsedTokens: 400,
    currentTurnBytes: 512,
  })
  const expectedWindowBytes = Math.floor(3_000 * DEFAULT_BYTES_PER_TOKEN)
  assert.equal(tinyWindow.targetWindowBytes, expectedWindowBytes)
  assert.equal(tinyWindow.workReserveBytes, Math.floor(expectedWindowBytes * 0.5))
  assert.ok(tinyWindow.availableBytes > 0)

  const withAttachments = computeHandoffBudget({
    targetWindowBytes: 90_000,
    nativeUsedBytes: 1_000,
    currentTurnBytes: 2_000,
    attachmentCount: 3,
    workReserveBytes: 20_000,
  })
  assert.equal(withAttachments.attachmentAllowanceBytes, 3 * DEFAULT_ATTACHMENT_ALLOWANCE_BYTES)
  assert.equal(
    withAttachments.availableBytes,
    90_000 - 1_000 - 2_000 - 3 * DEFAULT_ATTACHMENT_ALLOWANCE_BYTES - 20_000,
  )

  const clampedZero = computeHandoffBudget({
    targetWindowTokens: 512,
    nativeUsedBytes: 2_000,
    currentTurnBytes: 32_000,
    attachmentCount: 4,
  })
  assert.equal(clampedZero.availableBytes, 0)

  const capped = computeHandoffBudget({
    targetWindowTokens: 500_000,
    maxHistoryBytes: 48_000,
  })
  assert.equal(capped.availableBytes, 48_000)
})

test('countMessageAttachments and measureMessagesBytes tally blocks and UTF-8 bytes accurately', () => {
  const messages = [
    'raw-string-消息',
    {
      role: 'user',
      content: [
        { type: 'text', text: '文本🚀' },
        { type: 'image', url: 'x' },
        { type: 'file', name: 'a.txt' },
        { type: 'audio', id: '1' },
        { type: 'document', id: '2' },
      ],
    },
  ]
  assert.equal(countMessageAttachments(messages), 4)
  assert.equal(
    measureMessagesBytes(messages),
    Buffer.byteLength('raw-string-消息', 'utf8') + Buffer.byteLength('文本🚀', 'utf8'),
  )
})

test('truncateUtf8Bytes preserves UTF-8 code points and surrogate pairs across all byte boundaries', () => {
  const mixed = 'A中B文🚀C🎉D𠜎EéF'
  for (let limit = 0; limit <= utf8Bytes(mixed) + 4; limit += 1) {
    const out = truncateUtf8Bytes(mixed, limit)
    assert.ok(utf8Bytes(out) <= limit, `limit=${limit} exceeded with ${utf8Bytes(out)}`)
    assert.equal(hasBrokenSurrogates(out), false, `broken surrogate at limit=${limit}`)
    assert.equal(out.includes('\uFFFD'), false, `replacement char at limit=${limit}`)
  }

  assert.equal(truncateUtf8Bytes(mixed, utf8Bytes(mixed)), mixed)
  assert.equal(truncateUtf8Bytes(mixed, Infinity), mixed)
  assert.equal(truncateUtf8Bytes('🚀🎉', 0), '')
  assert.equal(truncateUtf8Bytes('🚀🎉', 7, '…'), '🚀…')
  assert.equal(truncateUtf8Bytes('🚀🎉', 6, '…'), '…')
  assert.equal(truncateUtf8Bytes('🚀🎉', 2, '…'), '')
})

test('fitHandoffHistory trims earlier -> tools -> oldest recent -> remaining recent while preserving currentTurn', () => {
  const currentTurn = 'User: 保留当前轮次🚀'
  const earlier = ['[part 1 #1] alpha', '[part 1 #2] beta']
  const tools = ['- read(a.js) -> ok', '- edit(b.js) -> ok']
  const recent = ['User: r1', 'Bot: r2', 'User: r3']

  const full = fitHandoffHistory({ currentTurn, earlier, tools, recent, availableBytes: 8192 })
  assert.deepEqual(full.currentTurn, [currentTurn])
  assert.deepEqual(full.earlier, earlier)
  assert.deepEqual(full.tools, tools)
  assert.deepEqual(full.recent, recent)
  assert.equal(full.truncatedEntries, 0)

  const noEarlierBudget = utf8Bytes(tools.join('\n')) + 1 + utf8Bytes(recent.join('\n'))
  const step1 = fitHandoffHistory({ currentTurn, earlier, tools, recent, availableBytes: noEarlierBudget })
  assert.deepEqual(step1.earlier, [])
  assert.equal(step1.droppedEarlier, 2)
  assert.deepEqual(step1.tools, tools)
  assert.deepEqual(step1.recent, recent)

  const onlyRecentBudget = utf8Bytes(recent.join('\n'))
  const step2 = fitHandoffHistory({ currentTurn, earlier, tools, recent, availableBytes: onlyRecentBudget })
  assert.deepEqual(step2.earlier, [])
  assert.deepEqual(step2.tools, [])
  assert.equal(step2.droppedTools, 2)
  assert.deepEqual(step2.recent, recent)

  const singleRecentBudget = utf8Bytes(recent[2])
  const step3 = fitHandoffHistory({ currentTurn, earlier, tools, recent, availableBytes: singleRecentBudget })
  assert.deepEqual(step3.recent, [recent[2]])
  assert.equal(step3.droppedRecent, 2)

  const step4 = fitHandoffHistory({
    currentTurn,
    recent: ['User: 中文长记录🚀🎉需要按边界截断'],
    availableBytes: 22,
  })
  assert.equal(step4.recent.length, 1)
  assert.ok(utf8Bytes(step4.recent[0]) <= 22)
  assert.equal(hasBrokenSurrogates(step4.recent[0]), false)
  assert.equal(step4.truncatedEntries, 1)
  assert.deepEqual(step4.currentTurn, [currentTurn])

  const zero = fitHandoffHistory({ currentTurn, earlier, tools, recent, availableBytes: 0 })
  assert.deepEqual(zero.earlier, [])
  assert.deepEqual(zero.tools, [])
  assert.deepEqual(zero.recent, [])
  assert.equal(zero.usedBytes, 0)
  assert.deepEqual(zero.currentTurn, [currentTurn])

  const droppedAfterEntryCap = fitHandoffHistory({
    currentTurn,
    earlier: ['E'.repeat(80)],
    tools: ['T'.repeat(80)],
    recent: ['R'.repeat(80), 'tail'],
    maxEntryBytes: 16,
    availableBytes: 8,
  })
  assert.deepEqual(droppedAfterEntryCap.earlier, [])
  assert.deepEqual(droppedAfterEntryCap.tools, [])
  assert.deepEqual(droppedAfterEntryCap.recent, ['tail'])
  assert.equal(droppedAfterEntryCap.truncatedEntries, 0)
})
