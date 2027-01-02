import assert from 'node:assert/strict'
import test from 'node:test'
import { CONTEXT_WINDOW_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import {
  buildPromptForPlan,
  deduplicateSnapshots,
  HANDOFF_MAX_CHARS,
  normalizeConversation,
  planAcpTurn,
  sha256Hex,
  utf8Bytes,
} from './acp-prompt-budget.js'

const ANTIGRAVITY_SPEC = {
  name: 'Antigravity CLI',
  sessionMode: 'stateful-delta',
  maxPromptBytes: 180 * 1024,
  systemPromptMeta: 'antigravity',
}

function skillCatalog(count, tag) {
  const lines = [
    '<system-reminder>',
    `Available skill catalog (${tag}) replaces all earlier lists:`,
    '<available_skills>',
  ]
  for (let i = 1; i <= count; i += 1) {
    lines.push(`- \`skill-${String(i).padStart(3, '0')}\`: Detailed synthetic description ${tag} item ${i} ${'说明'.repeat(16)}`)
  }
  lines.push('</available_skills>', '</system-reminder>')
  return lines.join('\n')
}

function msg(role, text, source) {
  return { role, content: [{ type: 'text', text }], ...(source ? { source } : {}) }
}

test('deduplicateSnapshots retains only latest skill-catalog and runtime snapshot', () => {
  const { records } = normalizeConversation({
    messages: [
      msg('user', 'Start'),
      msg('user', skillCatalog(229, 'rev1')),
      msg('user', 'Snapshot 1', { kind: 'runtime-context', form: 'snapshot', sections: [] }),
      msg('assistant', 'Ack'),
      msg('user', skillCatalog(197, 'rev2')),
      msg('user', 'Snapshot 2', { kind: 'runtime-context', form: 'snapshot', sections: [] }),
      msg('user', skillCatalog(183, 'rev3')),
      msg('user', 'Final question'),
    ],
  }, 'Fixture')
  const deduped = deduplicateSnapshots(records)
  const catalogs = deduped.filter((item) => item.category === 'skill-catalog')
  const snapshots = deduped.filter((item) => item.category === 'snapshot')
  assert.equal(catalogs.length, 1)
  assert.ok(catalogs[0].text.includes('rev3'))
  assert.equal(snapshots.length, 1)
  assert.equal(snapshots[0].text, 'Snapshot 2')
})

test('planAcpTurn produces delta without depending on future DSH message IDs and skips unchanged catalogs', () => {
  const catRev1 = skillCatalog(20, 'rev1')
  const catRev2 = skillCatalog(18, 'rev2')
  const turn1 = planAcpTurn({
    state: null,
    spec: ANTIGRAVITY_SPEC,
    options: {
      sessionId: 'dsh-1',
      system: 'System rules',
      messages: [
        { id: 'u1', ...msg('user', catRev1) },
        { id: 'u2', ...msg('user', 'Turn 1 question') },
      ],
    },
  })
  assert.equal(turn1.mode, 'handoff')
  assert.equal(turn1.reason, 'initial')

  const assistantReply = 'Turn 1 answer'
  const state = {
    cliSessionId: 'cli-1',
    systemPromptHash: sha256Hex('System rules'),
    deliveredKeys: [...turn1.allKeys, `assistant:${sha256Hex(assistantReply)}`],
    lastSentSnapshots: { 'skill-catalog': sha256Hex(catRev1) },
  }

  // Simulate DSH assigning a brand-new id to the assistant reply and repeating unchanged catalog.
  const turn2 = planAcpTurn({
    state,
    spec: ANTIGRAVITY_SPEC,
    options: {
      sessionId: 'dsh-1',
      system: 'System rules',
      messages: [
        { id: 'u1-reloaded', ...msg('user', catRev1) },
        { id: 'u2-reloaded', ...msg('user', 'Turn 1 question') },
        { id: 'a1-generated-by-dsh', ...msg('assistant', assistantReply) },
        { id: 'c1-dup', ...msg('user', catRev1) },
        { id: 'u3', ...msg('user', 'Turn 2 question') },
      ],
    },
  })
  assert.equal(turn2.mode, 'delta')
  assert.deepEqual(turn2.deltaRecords.map((r) => r.text), ['Turn 2 question'])

  // Updated catalog is included once along with the new user turn.
  const turn2Updated = planAcpTurn({
    state,
    spec: ANTIGRAVITY_SPEC,
    options: {
      sessionId: 'dsh-1',
      system: 'System rules',
      messages: [
        msg('user', catRev1),
        msg('user', 'Turn 1 question'),
        msg('assistant', assistantReply),
        msg('user', catRev2),
        msg('user', 'Turn 2 with new skills'),
      ],
    },
  })
  assert.equal(turn2Updated.mode, 'delta')
  assert.equal(turn2Updated.deltaRecords.length, 2)
  assert.ok(turn2Updated.deltaRecords[0].text.includes('rev2'))
  assert.equal(turn2Updated.deltaRecords[1].text, 'Turn 2 with new skills')
})

test('planAcpTurn detects external turns, history divergence, and system changes', () => {
  const baseState = {
    cliSessionId: 'cli-1',
    systemPromptHash: sha256Hex('sys-v1'),
    deliveredKeys: [`user:${sha256Hex('hi')}`, `assistant:${sha256Hex('hello')}`],
    lastSentSnapshots: {},
  }
  const external = planAcpTurn({
    state: baseState,
    spec: ANTIGRAVITY_SPEC,
    options: {
      sessionId: 'dsh-1',
      system: 'sys-v1',
      messages: [
        msg('user', 'hi'),
        msg('assistant', 'hello'),
        msg('user', 'ask cloud'),
        { role: 'assistant', content: [{ type: 'text', text: 'cloud reply' }, { type: 'tool-call', id: 'tc1', name: 'canvas_read', arguments: '{}' }] },
        { role: 'tool', content: [{ type: 'text', text: 'tool output data' }] },
        msg('user', 'back to local'),
      ],
    },
  })
  assert.equal(external.mode, 'handoff')
  assert.equal(external.reason, 'external-turn')
  assert.ok(external.records.some((r) => r.text.includes('[Tool call: canvas_read]')))
  assert.ok(external.records.some((r) => r.text.includes('[Tool result]: tool output data')))

  const diverged = planAcpTurn({
    state: baseState,
    spec: ANTIGRAVITY_SPEC,
    options: {
      sessionId: 'dsh-1',
      system: 'sys-v1',
      messages: [msg('user', 'rewound message')],
    },
  })
  assert.equal(diverged.mode, 'handoff')
  assert.equal(diverged.reason, 'history-diverged')

  const sysChanged = planAcpTurn({
    state: baseState,
    spec: ANTIGRAVITY_SPEC,
    options: {
      sessionId: 'dsh-1',
      system: 'sys-v2',
      messages: [msg('user', 'hi'), msg('assistant', 'hello'), msg('user', 'next')],
    },
  })
  assert.equal(sysChanged.mode, 'handoff')
  assert.equal(sysChanged.reason, 'system-changed')
})

test('validateControlOptions allows maxTokens only for compaction purpose and rejects image content', () => {
  assert.throws(
    () => planAcpTurn({
      state: null,
      spec: ANTIGRAVITY_SPEC,
      options: { maxTokens: 57, messages: [msg('user', 'hi')] },
    }),
    { code: 'UNSUPPORTED_OPTION' },
  )
  const compactionPlan = planAcpTurn({
    state: null,
    spec: ANTIGRAVITY_SPEC,
    options: { purpose: 'compaction', sessionId: 'dsh-1', maxTokens: 2048, messages: [msg('user', 'summarize')] },
  })
  assert.equal(compactionPlan.mode, 'ephemeral')

  assert.throws(
    () => planAcpTurn({
      state: null,
      spec: ANTIGRAVITY_SPEC,
      options: { messages: [{ role: 'user', content: [{ type: 'image', attachment: {} }] }] },
    }),
    { code: 'UNSUPPORTED_CONTENT' },
  )
})

test('buildPromptForPlan caps handoff history, shrinks oversized catalogs, preserves trailing prompt, and rejects irreducible overflow', () => {
  const sentinel = 'FINAL_USER_SENTINEL_KEEP_ME'
  const manyTurns = []
  for (let i = 0; i < 40; i += 1) {
    manyTurns.push(msg('user', `Turn ${i}: ` + 'A'.repeat(2_000)))
    manyTurns.push(msg('assistant', `Reply ${i}: ` + 'B'.repeat(2_000)))
  }
  manyTurns.push(msg('user', skillCatalog(1200, 'huge')))
  manyTurns.push(msg('user', `Answer this ${sentinel}`))

  const plan = planAcpTurn({
    state: { cliSessionId: 'old', systemPromptHash: 'x', deliveredKeys: ['user:old'], lastSentSnapshots: {} },
    spec: ANTIGRAVITY_SPEC,
    options: { sessionId: 'dsh-1', system: 'System meta prompt', messages: manyTurns },
  })
  const built = buildPromptForPlan({ plan, spec: ANTIGRAVITY_SPEC })
  assert.ok(built.promptBytes <= ANTIGRAVITY_SPEC.maxPromptBytes, `got ${built.promptBytes}`)
  assert.ok(built.promptText.includes(sentinel))
  assert.ok(built.promptText.includes('earlier conversation messages omitted'))
  assert.ok(built.promptBytes <= HANDOFF_MAX_CHARS * 4 + 16_000)
  assert.equal(built.sessionNewMeta?.antigravity?.systemPrompt?.append, 'System meta prompt')

  // Irreducible single user message exceeding budget must fail explicitly.
  const hugeUserPlan = planAcpTurn({
    state: null,
    spec: ANTIGRAVITY_SPEC,
    options: { sessionId: 'dsh-1', messages: [msg('user', 'X'.repeat(190 * 1024))] },
  })
  assert.throws(
    () => buildPromptForPlan({ plan: hugeUserPlan, spec: ANTIGRAVITY_SPEC }),
    { code: CONTEXT_WINDOW_EXCEEDED_CODE },
  )

  // Oversized compaction prompt must NOT silently drop history; it must fail with CONTEXT_WINDOW_EXCEEDED.
  const hugeCompactionPlan = planAcpTurn({
    state: null,
    spec: ANTIGRAVITY_SPEC,
    options: { purpose: 'compaction', sessionId: 'dsh-1', maxTokens: 1024, messages: [msg('user', 'C'.repeat(190 * 1024))] },
  })
  assert.throws(
    () => buildPromptForPlan({ plan: hugeCompactionPlan, spec: ANTIGRAVITY_SPEC, purpose: 'compaction' }),
    { code: CONTEXT_WINDOW_EXCEEDED_CODE },
  )
  assert.ok(utf8Bytes('中文') === 6)
})
