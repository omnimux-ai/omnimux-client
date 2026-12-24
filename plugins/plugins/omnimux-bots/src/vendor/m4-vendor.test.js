import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CLOCK_SOURCE_KINDS,
  CONTEXT_ONLY_SOURCE_KINDS,
  FORWARDED_UNKNOWN_SOURCE_KIND,
  GROUP_MEMORY_SOURCE,
  MEMORY_RECALL_SOURCE,
  MEMORY_UPDATE_SOURCE,
  OWN_MEMORY_SOURCE,
  SOURCE_KIND,
  isClockSource,
  isContextOnlyMessage,
  isContextOnlySource,
  isSilentBotSource,
  isSnapshotContextSource,
} from './context-messages.js'
import {
  DEFAULT_TOOL_SKIP,
  REPLY_KIND,
  buildCheckpointPack,
  buildCompactDigest,
  buildFallbackContext,
  buildHandoffPack,
  buildReplayPack,
  extractToolTrail,
  formatOwnChatBrief,
  isReplacementToolResult,
  normalizeSingleLine,
  toolArgSummary,
} from './context-pack.js'
import {
  EMPTY_MAIN,
  GONE,
  HEADING,
  INDEX,
  MAIN,
  MEMORY_LIMITS,
  NO_MATCH,
  READD_SHARED_MIN,
  READD_SIMILARITY,
  RECENT_REMOVAL,
  REFUSED,
  REVIEW_MEMORY_MAX,
  ROUTED,
  TEAM_SHARED,
  WINDOW_SHARE,
  addLink,
  bodySize,
  cleanDay,
  cleanEntry,
  cleanTopic,
  entryId,
  fitWindow,
  formatEntry,
  insertEntry,
  isEmptyTopic,
  isExpired,
  isPinned,
  joinLines,
  looksLikeKey,
  looksSecret,
  matchEntries,
  newEntryId,
  parseAsk,
  parseMemory,
  parseReview,
  promptEntry,
  readdMatch,
  removeLink,
  reviewEntries,
  splitMeta,
  squash,
  teamRepoNoiseProblem,
  tokenOverlap,
  topicAbout,
  wordsOf,
} from './memory-entries.js'
import {
  PENDING_FILE,
  inside,
  pendingPath,
  read as readPending,
  record as pendingRecord,
  relativePath,
  serialize as serializePending,
} from './memory-pending.js'
import { entryWords, pickRecalled, rankEntries } from './memory-search.js'
import {
  GROUP_HEADING,
  OWN_HEADING,
  REVIEW_CHANGES_MAX,
  SUMMARY_SYSTEM,
  askRequest,
  askSystem,
  groupNote,
  groupSummaryRequest,
  memoryRules,
  reviewRequest,
  reviewSystem,
  summaryRequest,
  teamRule,
  tidyRequest,
  tidySystem,
  writtenIn,
} from './memory-copy.js'
import {
  PROFILE_SHARE_MAX,
  TIDY_CHARS_DEFAULT,
  TIDY_ENTRIES_MIN,
  entryAuditKey,
  isEmptyTopicLines,
  parseTidy,
  planTidyMutations,
  roomInDraftTopic,
  selectPinnedContext,
  selectTidyEntries,
} from './memory-tidy-planner.js'
import {
  fenceLengthOf,
  fenceNeed,
  fenceQuotedText,
  inlineUntrusted,
} from './quoted-text-fence.js'
import {
  detectSecrets,
  maskSecrets,
  projectSecretsToSlice,
  redactSecretsForLog,
  secretSpanKey,
} from './secret-mask.js'
import {
  CHECKPOINT_PROMPT,
  DEFAULT_CHECK_RATIO,
  DEFAULT_WINDOW,
  STEWARD_SYSTEM,
  checkpointCount,
  checkpointTail,
  checkpointTailNote,
  checkpointText,
  estimateTokens,
  linesFor,
  parseDecision,
  selectRetainedRange,
  stewardRequest,
} from './steward.js'

const VENDOR_DIR = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = resolve(VENDOR_DIR, '../..')
const PLUGINS_ROOT = resolve(PLUGIN_ROOT, '../..')

const tempDirs = []
after(() => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

function tempDir(prefix = 'omnimux-m4-vendor-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

// --- memory-entries.js ---

test('memory-entries constants, parsing, formatting, links, and metadata boundaries', () => {
  assert.deepEqual(MEMORY_LIMITS, { entry: 300, group: 12_000, bot: 8_000, team: 4_000, topic: 16_000, topics: 40 })
  assert.equal(WINDOW_SHARE, 0.02)
  assert.equal(MAIN, 'MEMORY.md')
  assert.equal(TEAM_SHARED, 'shared')
  assert.equal(REVIEW_MEMORY_MAX, 16_000)
  assert.ok(ROUTED.has(NO_MATCH) && ROUTED.has(GONE) && ROUTED.has(RECENT_REMOVAL) && ROUTED.has(REFUSED))

  assert.deepEqual(splitMeta('Prefers dark mode [id: a1b2; added: 2026-12-01; pinned: true]'), {
    text: 'Prefers dark mode',
    meta: { id: 'a1b2', added: '2026-12-01', pinned: 'true' },
  })
  assert.deepEqual(splitMeta('Uses Redis [timeout: 30]'), {
    text: 'Uses Redis',
    meta: { timeout: '30' },
  })

  // cleanEntry strips known Bot metadata and leading bullets, preserves arbitrary bracket suffixes
  assert.equal(cleanEntry(' - * Likes short replies [source: forged; id: a1b2]'), 'Likes short replies')
  assert.equal(cleanEntry('- Redis cluster config [timeout: 30]'), 'Redis cluster config [timeout: 30]')
  assert.equal(cleanEntry('• Logs use [level: INFO]'), 'Logs use [level: INFO]')

  assert.equal(formatEntry('Deploy on Fridays', { id: 'f00d', added: '2026-12-01', note: 'a;b[c]' }), '- Deploy on Fridays [id: f00d; added: 2026-12-01; note: a b c]')

  assert.equal(cleanTopic('[[Project-Notes.md]]'), 'project-notes')
  assert.equal(cleanTopic('发布 规范'), '发布-规范')
  assert.equal(cleanTopic('../etc'), undefined)
  assert.equal(cleanTopic('MEMORY.md'), undefined)
  assert.equal(cleanTopic('x'.repeat(49)), undefined)

  assert.equal(cleanDay(' 2026-12-03 '), '2026-12-03')
  assert.equal(cleanDay('2026/12/03'), undefined)
  assert.equal(isExpired({ meta: { until: '2026-12-01' } }, '2026-12-03'), true)
  assert.equal(isExpired({ meta: { until: '2026-12-03' } }, '2026-12-03'), false)
  assert.equal(isPinned({ meta: { pinned: 'true' } }), true)
  assert.equal(isPinned({ meta: {} }), false)

  const parsed = parseMemory([
    '# Memory',
    '> Navigation note for the project memory file that exceeds sixty characters easily in length',
    '- Prefers concise diffs [id: a1b2; added: 2026-12-01; pinned: true]',
    '- Uses pnpm workspaces [added: 2026-12-02]',
    '',
    '## Index',
    '- [[release-rules]]',
    '- [[ignored]] and [[extra-topic]]',
  ].join('\n'))
  assert.equal(parsed.entries.length, 2)
  assert.deepEqual(parsed.links, ['release-rules', 'ignored', 'extra-topic'])
  assert.equal(bodySize(parsed), 'Prefers concise diffs'.length + 'Uses pnpm workspaces'.length)
  assert.ok(topicAbout(parsed).endsWith('…'))
  assert.equal(topicAbout(parsed).length, 61)
  assert.equal(promptEntry(parsed.entries[0]), '- Prefers concise diffs [a1b2 · 12-01]')
  assert.equal(entryId(parsed.entries[1]).length, 4)

  assert.equal(isEmptyTopic(['# Topic', '> about this topic', '']), true)
  assert.equal(isEmptyTopic(['# Topic', '- fact']), false)

  let lines = parseMemory(EMPTY_MAIN).lines
  lines = insertEntry(lines, '- Fact one [id: 1111]')
  lines = addLink(lines, 'ops')
  assert.ok(joinLines(lines).includes('- Fact one [id: 1111]'))
  assert.ok(joinLines(lines).includes('- [[ops]]'))
  assert.ok(HEADING.test('# Title') && INDEX.test('## Index'))
  lines = removeLink(lines, 'ops')
  assert.equal(joinLines(lines).includes('- [[ops]]'), false)
})

test('memory-entries matchEntries handles exact, 4-hex whole-word disambiguation, and newEntryId saturation', () => {
  const entries = [
    { text: 'Meeting at the cafe', meta: { id: 'b001' } },
    { text: 'Drinks oat latte', meta: { id: 'cafe' } },
    { text: 'Added feedback', meta: { id: '1234' } },
    { text: 'Prefers TypeScript', meta: { id: 'adde' } },
  ]
  // Exact text beats id
  assert.deepEqual(matchEntries(entries, 'Meeting at the cafe').map(e => e.meta.id), ['b001'])
  // Bare 4-hex id includes whole-word text collision for disambiguation
  assert.deepEqual(matchEntries(entries, 'cafe').map(e => e.meta.id), ['cafe', 'b001'])
  // Bare 4-hex id does NOT match substring inside 'Added'
  assert.deepEqual(matchEntries(entries, 'adde').map(e => e.meta.id), ['adde'])
  // Substring match
  assert.deepEqual(matchEntries(entries, 'typescript').map(e => e.meta.id), ['adde'])
  assert.deepEqual(matchEntries(entries, '   '), [])

  // 32,768 saturation falls back to 6-hex id
  const saturated = Array.from({ length: 32_768 }, (_, i) => ({
    text: `entry ${i}`,
    meta: { id: i.toString(16).padStart(4, '0') },
  }))
  const sixHex = newEntryId(saturated)
  assert.match(sixHex, /^[0-9a-f]{6}$/)
})

test('memory-entries fitWindow preserves original order while prioritizing pinned and newest', () => {
  const entries = [
    { text: 'oldest entry', meta: { id: '0001', added: '2026-11-01' } },
    { text: 'pinned old', meta: { id: '0002', added: '2026-10-01', pinned: 'true' } },
    { text: 'newest entry', meta: { id: '0003', added: '2026-12-03' } },
  ]
  const fitted = fitWindow(entries, 20, line => line.length > 35 ? 100 : 10)
  // Both 'pinned old' (at 1) and 'newest entry' (at 2) fit within 20, shown in original order
  assert.deepEqual(fitted.shown.map(e => e.meta.id), ['0002', '0003'])
  assert.equal(fitted.left, 1)
  assert.equal(fitWindow(entries, undefined, () => 1).left, 0)
})

test('memory-entries secret detection guards secrets without false positives on URLs, dates, phones, or policies', () => {
  // Positives
  assert.equal(looksLikeKey('sk-proj1234567890abcdef'), true)
  assert.equal(looksLikeKey('ghp_1234567890abcdefghij1234'), true)
  assert.equal(looksLikeKey('AKIAIOSFODNN7EXAMPLE'), true)
  assert.equal(looksLikeKey('-----BEGIN RSA PRIVATE KEY-----'), true)
  assert.equal(looksLikeKey('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.sig'), true)
  assert.equal(looksLikeKey('AbcdefGhijKlmnOpqrStuvWxYz1234567890'), true)

  assert.equal(looksSecret('The root password is hunter2'), true)
  assert.equal(looksSecret('测试环境密码是 Abc12345'), true)
  assert.equal(looksSecret('我用 hunter2 当密码'), true)
  assert.equal(looksSecret('SSN 123-45-6789'), true)
  assert.equal(looksSecret('护照号 E12345678'), true)
  assert.equal(looksSecret('Card 4532 0150 1234 5678'), true)

  // False-positive avoidance
  assert.equal(looksSecret('The user keeps passwords in a password manager, which is 1Password'), false)
  assert.equal(looksSecret('Password policy requires rotation every 90 days'), false)
  assert.equal(looksSecret('电话 138-0013-8000'), false)
  assert.equal(looksSecret('Issue https://x.test/a/1234567890123456789'), false)
  assert.equal(looksSecret('Off 2026-11-15 2026-11-17'), false)
  assert.equal(looksLikeKey('https://docs.example.com/AbcdefGhijKlmnOpqrStuvWxYz1234567890'), false)
})

test('memory-entries tokenization, 14-day readdMatch, reviewEntries, parseReview, and parseAsk', () => {
  const words = wordsOf('Deploying UI fixes for A股 in M4 and the server')
  assert.ok(words.has('deploy'))
  assert.ok(words.has('ui'))
  assert.ok(words.has('m4'))
  assert.ok(words.has('a股'))
  assert.equal(words.has('the'), false)

  assert.equal(READD_SIMILARITY, 0.8)
  assert.equal(READD_SHARED_MIN, 2)
  assert.equal(readdMatch('The user likes plain black tea very much', 'User likes black tea'), true)
  assert.equal(readdMatch('用户比较喜欢喝红茶', '喜欢喝红茶'), true)
  assert.equal(readdMatch('Likes tea', 'Likes coffee'), false)
  assert.equal(tokenOverlap('', 'anything'), 0)

  const home = [
    { entries: [{ text: 'Core preference', meta: { added: '2026-12-01' } }] },
    { topic: 'deploy', entries: [
      { text: 'Deploy checklist uses smoke checks', meta: { added: '2026-11-20' } },
      { text: 'Unrelated long note '.repeat(10), meta: { added: '2026-12-02' } },
    ] },
  ]
  const team = [{ entries: [{ text: 'Team standard', meta: { added: '2026-12-01' } }] }]
  const rev = reviewEntries(home, team, 80, 'deploy smoke checks', 'own')
  assert.equal(rev.numbered.some(e => e.text.includes('Deploy checklist')), true)
  assert.equal(rev.left, 1)

  const parsedReview = parseReview([
    'Prose {"ignored": true, "bad": "quote}',
    '```json',
    '{"changes":[{"op":"add","text":" "},{"op":"add","text":"Prefers short summaries","topic":"style"},{"op":"remove","entry":2}]}',
    '```',
  ].join('\n'))
  assert.equal(parsedReview.changes.length, 2)
  assert.equal(parsedReview.leftOut.length, 1)
  assert.equal(parseReview('no json here'), undefined)

  assert.deepEqual(parseAsk('```json\n{"reply":"Saved.","changes":[{"op":"add"}]}\n```'), {
    reply: 'Saved.',
    changes: [{ op: 'add' }],
  })
  assert.deepEqual(parseAsk('Plain reply only'), { reply: 'Plain reply only', changes: [] })
  assert.equal(squash('  Hello   World '), 'hello world')
})

// --- memory-search.js ---

test('memory-search BM25 rankEntries and pickRecalled thresholds', () => {
  assert.deepEqual(rankEntries([{ text: 'anything' }], 'the and'), [])

  const entries = [
    { text: 'Uses dark theme and compact layout for code reviews', file: { topic: 'ui' } },
    { text: 'Prefers PostgreSQL indexes for fast FTS5 search queries', file: { topic: 'db' } },
    { text: '通用备注信息记录在这里', file: { topic: 'notes' } },
  ].map(e => ({ ...e, words: entryWords(e) }))

  const ranked = rankEntries(entries, 'PostgreSQL FTS5 search')
  assert.equal(ranked[0].entry.file.topic, 'db')
  assert.ok(ranked[0].hits >= 3)

  const recalled = pickRecalled(ranked, 5, 'PostgreSQL FTS5 search')
  assert.equal(recalled.length, 1)
  assert.equal(recalled[0].entry.file.topic, 'db')

  // Single-hit entry is excluded (AUTO_MIN_HITS = 2)
  const singleHit = rankEntries(entries, 'theme xyz')
  assert.deepEqual(pickRecalled(singleHit, 5, 'theme xyz'), [])

  // Query coverage floor on 4+ doc corpus
  const fourHits = [
    { entry: { id: 1 }, score: 1.5, hits: 2, covers: 0.1 },
    { entry: { id: 2 }, score: 2.5, hits: 2, covers: 0.1 },
    { entry: { id: 3 }, score: 0.9, hits: 2, covers: 0.1 },
    { entry: { id: 4 }, score: 0.5, hits: 2, covers: 0.1 },
  ]
  assert.deepEqual(pickRecalled(fourHits, 5, 'alpha beta').map(r => r.entry.id), [2])
})

// --- memory-pending.js ---

test('memory-pending WAL paths, serialization cap, and crash-recovery validation', () => {
  const root = tempDir('omnimux-mem-pending-')
  assert.equal(PENDING_FILE, 'pending.json')
  assert.equal(pendingPath(root), join(root, 'pending.json'))
  assert.equal(inside(root, 'topics/style.md'), resolve(root, 'topics/style.md'))
  assert.throws(() => inside(root, '../escape.md'), /outside the memory folder/)
  assert.equal(relativePath(root, join(root, 'topics', 'a.md')), 'topics/a.md')

  // ENOENT -> undefined
  assert.equal(readPending(root), undefined)

  // Valid record roundtrip across write, append, truncate, remove
  const rec = pendingRecord({
    id: 'chg-1',
    time: 1_700_000_000_000,
    op: 'remember',
    scope: 'own',
    steps: [
      { action: 'write', path: 'MEMORY.md', text: '# Memory\n' },
      { action: 'append', path: 'journal.jsonl', text: '{"id":"chg-1"}\n', offset: 0 },
      { action: 'truncate', path: 'topics/old.md', offset: 10 },
      { action: 'remove', path: 'topics/empty.md' },
    ],
    row: { text: 'Prefers concise diffs' },
  })
  const serialized = serializePending(rec)
  writeFileSync(pendingPath(root), serialized, 'utf8')
  const loaded = readPending(root)
  assert.equal(loaded.id, 'chg-1')
  assert.equal(loaded.row.time, 1_700_000_000_000)

  // > 1 MiB rejected on serialize and read
  const huge = pendingRecord({
    id: 'chg-huge',
    time: 1,
    op: 'remember',
    scope: 'own',
    steps: [{ action: 'write', path: 'MEMORY.md', text: 'x'.repeat(1_048_600) }],
    row: { text: 'huge' },
  })
  assert.throws(() => serializePending(huge), err => err.code === 'memory/too-large')

  writeFileSync(pendingPath(root), 'x'.repeat(1_048_600), 'utf8')
  assert.throws(() => readPending(root), err => err.code === 'memory/pending')

  // Corrupt JSON and invalid step schema throw memory/pending
  writeFileSync(pendingPath(root), '{broken', 'utf8')
  assert.throws(() => readPending(root), err => err.code === 'memory/pending')

  writeFileSync(pendingPath(root), JSON.stringify({ id: '1', op: 'a', scope: 'own', steps: [{ action: 'remove', path: 'x', text: 'bad' }], row: { id: '1' } }), 'utf8')
  assert.throws(() => readPending(root), err => err.code === 'memory/pending')
})

// --- steward.js ---

test('steward thresholds, prompt shortening, parseDecision, checkpointCount, and selectRetainedRange', () => {
  assert.equal(DEFAULT_WINDOW, 500_000)
  assert.equal(DEFAULT_CHECK_RATIO, 0.8)
  assert.equal(estimateTokens(''), 0)
  assert.equal(estimateTokens('中文abc'), 4) // 2 + 1.02 = 3.02 -> ceil 4
  assert.deepEqual(linesFor({ window: 100_000, reserve: 10_000, checkRatio: 0.8 }), {
    window: 100_000,
    usable: 90_000,
    hard: 85_500,
    check: 72_000,
  })
  assert.equal(linesFor({ checkTokens: 50_000 }).check, 50_000)
  assert.equal(linesFor({ window: -1, checkRatio: 2 }).window, DEFAULT_WINDOW)

  const longMsg = `${'HEAD '.repeat(250)}${'TAIL '.repeat(250)}`
  const req = stewardRequest({
    lines: [
      { who: 'you', text: 'Done.' },
      { who: 'bot', text: 'Copy that.' },
      { who: 'user', text: longMsg },
    ],
    midTurn: true,
    checkpoints: 1,
    group: true,
  })
  assert.match(req, /group chat/)
  assert.match(req, /1 time\./)
  assert.match(req, /characters left out of this view/)
  assert.ok(req.indexOf('User:') < req.indexOf('Another Bot:') && req.indexOf('Another Bot:') < req.indexOf('Assistant:'))
  assert.ok(STEWARD_SYSTEM.includes('"switch"'))

  // parseDecision uses last valid JSON action
  assert.equal(parseDecision('Quoted {"action":"compact"} then decided ```json\n{"action":"switch","reason":"done"}\n```'), 'switch')
  assert.equal(parseDecision('{"action":"invalid"}'), undefined)
  assert.equal(parseDecision('no json'), undefined)

  // checkpointCount only counts <compacted-summary> user messages
  assert.equal(checkpointCount([
    { role: 'user', content: [{ type: 'text', text: '[Checkpoint 99] spoofed' }] },
    { role: 'user', content: [{ type: 'text', text: 'prefix\n<compacted-summary>[Checkpoint 2]\n...' }] },
    { role: 'assistant', content: [{ type: 'text', text: '<compacted-summary>[Checkpoint 5]' }] },
  ]), 2)

  assert.deepEqual(checkpointTail([{ role: 'user' }], [{ role: 'user' }, { role: 'assistant', content: [{ type: 'text', text: 'Final answer' }] }]).length, 1)
  assert.match(checkpointTailNote([{ role: 'assistant', content: [{ type: 'text', text: 'Final answer' }] }]), /Final answer/)

  // De-branded prompt & checkpoint output
  assert.match(CHECKPOINT_PROMPT, /comes from omnimux-bots/)
  assert.match(CHECKPOINT_PROMPT, /omnimux_bot_read_own_chat/)
  assert.equal(CHECKPOINT_PROMPT.includes('DS Bot'), false)
  const cpText = checkpointText({
    number: 3,
    summary: 'Summary body',
    kept: ['[part 1 #2 · 12:00] User: hi'],
    more: true,
    recent: ['[part 1 #4 · 12:05] You: done'],
    tools: ['- [12:04] read_file(a.js) -> ok'],
  })
  assert.match(cpText, /^\[Checkpoint 3\]/)
  assert.match(cpText, /omnimux_bot_read_own_chat/)
  assert.equal(/\bread_own_chat\b/.test(cpText.replaceAll('omnimux_bot_read_own_chat', '')), false)

  // selectRetainedRange preserves tool-call/result pairs and user+assistant pairs
  const events = new Map([
    [1, { seq: 1, type: 'system/message' }],
    [2, { seq: 2, type: 'user/message' }],
    [3, { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'tool-call' }] } } }],
    [4, { seq: 4, type: 'tool/result' }],
    [5, { seq: 5, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'r1' }] } } }],
    [6, { seq: 6, type: 'user/message' }],
    [7, { seq: 7, type: 'assistant/message', data: { message: { content: [{ type: 'tool-call' }] } } }],
    [8, { seq: 8, type: 'tool/result' }],
    [9, { seq: 9, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'r2' }] } } }],
  ])
  const session = { surface: { nodes: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, eventAt: seq => events.get(seq) }
  const measurement = { nodes: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(seq => ({ seq, tokens: 600 })) }
  assert.deepEqual(selectRetainedRange(session, measurement, 1_000), { start: 2, end: 5 })

  // Unbalanced tool/result returns null
  const brokenSession = {
    surface: { nodes: [1, 2] },
    eventAt: seq => ({ seq, type: seq === 1 ? 'user/message' : 'tool/result' }),
  }
  assert.equal(selectRetainedRange(brokenSession, { nodes: [{ seq: 1, tokens: 500 }, { seq: 2, tokens: 500 }] }, 200), null)

  // Giant single turn prefix < 1500 when body >= 4000 returns null
  const giantMeasurement = {
    nodes: [
      { seq: 1, tokens: 100 },
      { seq: 2, tokens: 500 },
      { seq: 3, tokens: 500 },
      { seq: 4, tokens: 3_500 },
    ],
  }
  const smallPrefixSession = {
    surface: { nodes: [1, 2, 3, 4] },
    eventAt: seq => ({ seq, type: seq === 1 ? 'system/message' : seq === 4 ? 'assistant/message' : 'user/message', data: { message: { content: [] } } }),
  }
  assert.equal(selectRetainedRange(smallPrefixSession, giantMeasurement, 1_000), null)
})

// --- context-pack.js ---

test('context-pack tool trail, handoff, checkpoint, replay, compact digest, fallback, and brief', async () => {
  assert.equal(REPLY_KIND, 'user-question-reply')
  assert.equal(DEFAULT_TOOL_SKIP.has('ask_user_question'), true)
  assert.equal(DEFAULT_TOOL_SKIP.has('group_relay'), false)
  assert.equal(normalizeSingleLine('  a \n  b  ', 5), 'a b')
  assert.equal(toolArgSummary('{"path":"/secret/file.txt"}', { redact: v => v.replace('/secret', '[redacted]') }), '[redacted]/file.txt')
  assert.equal(isReplacementToolResult({ surfaceOp: { op: 'replace' } }), true)
  assert.equal(isReplacementToolResult({ sourceEventSeqs: [1] }), false)

  const trailEvents = [
    { type: 'tool/result', surfaceOp: { op: 'replace' }, data: { message: { toolCallId: 'c1', ok: true } } },
    { type: 'tool/result', sourceEventSeqs: [10], data: { message: { toolCallId: 'c1', ok: false, content: [{ type: 'text', text: 'denied token' }] } } },
    { type: 'tool/call', time: 1, data: { name: 'ask_user_question', callId: 'c0', arguments: {} } },
    { type: 'tool/call', time: 2, data: { name: 'read_file', callId: 'c1', arguments: { path: 'a.js' } } },
  ]
  const trail = await extractToolTrail(trailEvents, {
    redact: v => v.replace('token', '[REDACTED]'),
    clock: () => '12:00',
  })
  assert.deepEqual(trail, ['- [12:00] read_file(a.js) -> error: denied [REDACTED] [call_id: c1]'])

  const handoff = await buildHandoffPack({
    lines: [
      { seq: 5, time: 5, who: 'you', text: 'Latest reply' },
      { seq: 4, time: 4, who: 'user', text: 'x'.repeat(50) },
      { seq: 3, time: 3, who: 'user', text: 'Earlier request' },
    ],
    budget: 25,
    listBudget: 100,
    recentLineMax: 20,
    listLineMax: 20,
    number: 2,
    clock: () => '12:01',
  })
  assert.equal(handoff.full, true)
  assert.match(handoff.earlier[0], /\[part 2 #3 · 12:01\] Earlier request/)
  assert.match(handoff.earlier[1], /omnimux_bot_read_own_chat around "part 2 #4"/)
  assert.match(handoff.recent[0], /\[part 2 #5 · 12:01\] Latest reply/)

  let keptCallbacks = 0
  const cpPack = await buildCheckpointPack({
    lines: [
      { seq: 9, time: 9, who: 'you', text: 'You: Final tail reply' },
      { seq: 8, time: 8, who: 'user', text: 'Question before tail' },
    ],
    budget: 2_000,
    includeRecent: true,
    tailText: 'Final tail reply',
    clock: () => '12:02',
    read: { complete: true, capped: false },
    onKept: () => { keptCallbacks += 1 },
  })
  assert.equal(keptCallbacks, 1)
  assert.equal(cpPack.recent.length, 1)
  assert.equal(cpPack.more, false)

  const replay = await buildReplayPack({
    messages: [
      { role: 'user', source: { kind: OWN_MEMORY_SOURCE }, content: [{ type: 'text', text: 'old own' }] },
      { role: 'user', source: { kind: MEMORY_UPDATE_SOURCE }, content: [{ type: 'text', text: 'delta 1' }] },
      { role: 'user', source: { kind: 'omnimux-bots-time-context' }, content: [{ type: 'text', text: '12:00' }] },
      { role: 'user', content: [{ type: 'text', text: 'Current question' }] },
    ],
    system: 'System rules',
    freshMemory: { own: '## Your memory (MEMORY.md)\n- Fresh fact' },
    ownHeading: '## Your memory (MEMORY.md)',
    isClockSource,
    ownMemorySource: OWN_MEMORY_SOURCE,
    groupMemorySource: GROUP_MEMORY_SOURCE,
    memoryUpdateSource: MEMORY_UPDATE_SOURCE,
    blocksOfMessage: async m => m.content,
    mergeTextBlocks: blocks => blocks,
  })
  const replayText = replay.map(b => b.text).join('\n')
  assert.ok(replayText.includes('Fresh fact'))
  assert.ok(replayText.includes('Current question'))
  assert.equal(replayText.includes('old own'), false)
  assert.equal(replayText.includes('delta 1'), false)

  assert.match(buildCompactDigest([
    { role: 'system', content: [{ type: 'text', text: 'ignored' }] },
    { role: 'user', content: [{ type: 'text', text: 'Build M4' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
  ]), /\[Earlier conversation, condensed\]\nuser: Build M4\nassistant: Done\./)

  const fallback = buildFallbackContext({
    sourceKind: SOURCE_KIND,
    handoffAck: 'Noted.',
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'Shadowed old' }] } },
      { seq: 2, type: 'compaction/summary', data: { summary: '## Summary\nKept facts', shadowedRange: { end: 2 } } },
      { seq: 3, type: 'user/message', data: { source: { kind: OWN_MEMORY_SOURCE }, content: [{ type: 'text', text: 'snapshot ignored' }] } },
      { seq: 4, type: 'user/message', data: { source: { kind: REPLY_KIND }, content: [{ type: 'text', text: 'Yes proceed' }] } },
      { seq: 5, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Noted.' }] } } },
      { seq: 6, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Working on it' }] } } },
    ],
  })
  assert.ok(fallback.includes('## Summary\nKept facts'))
  assert.ok(fallback.includes('User: Yes proceed'))
  assert.ok(fallback.includes('Assistant: Working on it'))
  assert.equal(fallback.includes('Shadowed old'), false)
  assert.equal(fallback.includes('snapshot ignored'), false)
  assert.equal(fallback.includes('Noted.'), false)

  const brief = formatOwnChatBrief(['User: Hello'])
  assert.match(brief, /omnimux_bot_read_own_chat/)
  assert.equal(/\bread_own_chat\b/.test(brief.replaceAll('omnimux_bot_read_own_chat', '')), false)
})

// --- context-messages.js ---

test('context-messages canonical source classifier aligns with omnimux-bots delivery and memory semantics', () => {
  assert.equal(SOURCE_KIND, 'omnimux-bots')
  assert.equal(OWN_MEMORY_SOURCE, 'omnimux-bots-own-memory')
  assert.equal(GROUP_MEMORY_SOURCE, 'omnimux-bots-group-memory')
  assert.equal(MEMORY_UPDATE_SOURCE, 'omnimux-bots-memory-update')
  assert.equal(MEMORY_RECALL_SOURCE, 'omnimux-bots-memory-recall')
  assert.equal(FORWARDED_UNKNOWN_SOURCE_KIND, 'omnimux-bots-forwarded')
  assert.ok(CLOCK_SOURCE_KINDS.has('omnimux-bots-time-context'))
  assert.ok(CONTEXT_ONLY_SOURCE_KINDS.has(OWN_MEMORY_SOURCE))

  // Silent bot sources align with delivery.js (including task-handoff)
  assert.equal(isSilentBotSource({ kind: 'omnimux-bots', role: 'note' }), true)
  assert.equal(isSilentBotSource({ kind: 'omnimux-bots', role: 'task-handoff' }), true)
  assert.equal(isSilentBotSource({ kind: 'omnimux-bots', silent: true }), true)
  assert.equal(isSilentBotSource({ kind: 'omnimux-bots', role: 'request' }), false)
  assert.equal(isSilentBotSource({ kind: 'bot', role: 'note' }), false)

  assert.equal(isClockSource({ kind: 'omnimux-bots-time-context' }), true)
  assert.equal(isClockSource({ kind: 'user' }), false)

  // Incremental memory update/recall stay non-waking yet NOT snapshot-overwriting
  assert.equal(isContextOnlySource({ kind: MEMORY_UPDATE_SOURCE, form: 'snapshot' }), true)
  assert.equal(isSnapshotContextSource({ kind: MEMORY_UPDATE_SOURCE, form: 'snapshot' }), false)
  assert.equal(isContextOnlySource({ kind: MEMORY_RECALL_SOURCE, form: 'snapshot' }), true)
  assert.equal(isSnapshotContextSource({ kind: MEMORY_RECALL_SOURCE, form: 'snapshot' }), false)

  assert.equal(isSnapshotContextSource({ kind: OWN_MEMORY_SOURCE }), true)
  assert.equal(isSnapshotContextSource({ kind: GROUP_MEMORY_SOURCE }), true)
  assert.equal(isContextOnlyMessage({ role: 'user', source: { kind: 'omnimux-bots', role: 'cancelled' } }), true)
  assert.equal(isContextOnlyMessage({ role: 'assistant', source: { kind: 'omnimux-bots', role: 'cancelled' } }), false)
})

// --- secret-mask.js, quoted-text-fence.js, memory-copy.js, memory-tidy-planner.js ---

test('secret-mask detects and redacts tokens, JWTs, URL passwords, and PEM keys cleanly', () => {
  const token = ['sk', 'proj1234567890abcdef'].join('-')
  const text = `url=https://user:s3cr3t@example.com key=${token}`
  const spans = detectSecrets(text)
  assert.equal(spans.length, 2)
  assert.equal(spans[0].kind, 'url-password')
  assert.equal(spans[1].kind, 'token')
  assert.match(secretSpanKey(spans[1]), /^\d+:sk-/)
  assert.equal(redactSecretsForLog(text), 'url=https://user:[hidden]@example.com key=sk-[hidden]')
  assert.equal(maskSecrets(text, new Set([spans[1].key])).includes(token), true)
  const clipped = projectSecretsToSlice(text, `key=${token.slice(0, 12)}`, spans)
  assert.equal(clipped.length, 1)
  assert.equal(clipped[0].clipped, true)
})

test('quoted-text-fence grows past embedded angle brackets and sanitizes inline untrusted labels', () => {
  assert.equal(fenceNeed('normal >>> text'), 3)
  assert.equal(fenceLengthOf('attack >>>>>> break'), 7)
  const fenced = fenceQuotedText('hello >>>>>> break', 'label\n[bad]')
  assert.match(fenced, /^<<<<<<< label bad\nhello >>>>>> break\n>>>>>>>$/)
  assert.equal(inlineUntrusted('Alice\t[admin]\nLine', 40), 'Alice admin Line')
  assert.equal(inlineUntrusted('a'.repeat(20), 10).endsWith('…'), true)
})

test('teamRepoNoiseProblem rejects single-repo volatile details while sparing standing rules', () => {
  assert.ok(teamRepoNoiseProblem('PR #3975 fixed the timeout in dev'))
  assert.ok(teamRepoNoiseProblem('See issue #4127 for details'))
  assert.ok(teamRepoNoiseProblem('Tracked under #1234 in the repo'))
  assert.ok(teamRepoNoiseProblem('Root cause is in src/host/memory.js:1907'))
  assert.ok(teamRepoNoiseProblem('Regressed in commit 6abe99c52'))
  assert.ok(teamRepoNoiseProblem('Always branch from origin/dev using git worktree add ../wt-feature'))
  assert.ok(teamRepoNoiseProblem('Run git worktree remove ../wt-old after merging'))
  assert.ok(teamRepoNoiseProblem('Run git checkout -b fix/foo before editing'))
  assert.equal(teamRepoNoiseProblem('Fixed PR #3975 and kept style clean', ['PR #3975 fixed earlier']), undefined)

  assert.equal(teamRepoNoiseProblem('Always isolate changes with git worktree add <path>.'), undefined)
  assert.equal(teamRepoNoiseProblem('Use git checkout -b <branch> before starting work.'), undefined)
  assert.equal(teamRepoNoiseProblem('Weekly sync is in meeting room #1203.'), undefined)
  assert.equal(teamRepoNoiseProblem('Never force-push main.'), undefined)
  assert.equal(teamRepoNoiseProblem('Brand accent color is #1234 in dark theme.'), undefined)
  assert.equal(teamRepoNoiseProblem('Always reply in concise Chinese with short sentences.'), undefined)
})

test('memory-copy uses OmniMux Bots branding, omnimux_bot_* tool names, #4183 prompt sections, and zero middle dots', () => {
  const rules = memoryRules(true)
  assert.match(rules, /omnimux_bot_remember/)
  assert.match(rules, /omnimux_bot_delegate/)
  assert.match(rules, /omnimux_bot_read_own_chat/)
  assert.match(rules, /omnimux_bot_group_read/)
  assert.equal(rules.includes('delegate_work'), false)
  assert.equal(rules.includes('DS Bot'), false)
  assert.equal(SUMMARY_SYSTEM.includes('OmniMux Bots'), true)
  assert.equal(OWN_HEADING.includes('MEMORY.md'), true)
  assert.equal(GROUP_HEADING.includes('Group memory'), true)
  assert.equal(REVIEW_CHANGES_MAX, 8)
  assert.match(teamRule(false, false, false), /omnimux_bot_delegate/)
  assert.match(groupNote(true), /omnimux_bot_remember/)
  assert.match(summaryRequest({ name: 'Alpha', own: ['- A'], team: [], language: 'English' }), /Alpha/)
  assert.match(groupSummaryRequest({ name: 'Room', lines: ['- G'], language: 'English' }), /Room/)
  assert.match(askSystem(false), /OmniMux Bots/)
  assert.match(reviewSystem({ teamWrites: true, routes: true, rooms: ['Ops'] }), /omnimux_bot_recall/)
  assert.match(reviewSystem({}), /Bot's own instructions already say/)
  assert.equal(writtenIn(['你好世界'], 'English'), 'Chinese (简体中文)')
  assert.equal(writtenIn(['Deploy on Fridays'], 'English'), 'English')
  const req = reviewRequest({
    who: 'Bot Alpha',
    numbered: [{ scope: 'own', file: { topic: 'ops' }, meta: { pinned: true }, text: 'Fact' }],
    where: 'chat',
    earlier: [],
    fresh: ['User: Hi'],
    language: 'English',
    instructions: 'Always verify outputs.',
    agentsMd: '# Project\n- Keep diffs small.',
  })
  assert.equal(req.includes('·'), false)
  assert.match(req, /Bot's current instructions/)
  assert.match(req, /Project AGENTS\.md/)
  assert.equal(askRequest({ name: 'Alpha', numbered: [{ scope: 'own', file: { topic: 'ops' }, text: 'Fact' }], language: 'English', text: 'Hi' }).includes('·'), false)
  const teamSys = tidySystem({ who: 'Alpha', max: 2, scopeKind: 'team', profileChanged: true })
  assert.equal(teamSys.includes('OmniMux Bots'), true)
  assert.equal(teamSys.includes('·'), false)
  assert.match(teamSys, /single-project repo details/)
  assert.match(teamSys, /role, instructions, or working folder recently changed/)
  const tidyReq = tidyRequest({
    entries: [{ file: { topic: 'ops' }, meta: { added: '2026-12-01' }, text: 'Fact' }],
    pinned: [{ file: { topic: 'ops' }, text: 'Pin' }],
    today: '2026-12-24',
    language: 'English',
    role: 'Backend Engineer',
    instructions: 'Focus on reliability.',
    teamCore: ['Reply concisely.'],
  })
  assert.equal(tidyReq.includes('·'), false)
  assert.match(tidyReq, /Role: Backend Engineer/)
  assert.match(tidyReq, /Team core memory/)
})

test('memory-tidy-planner lowers TIDY_ENTRIES_MIN to 4, exposes PROFILE_SHARE_MAX=2, prioritizes unseen skipKeys first, and plans mutations', () => {
  assert.equal(TIDY_CHARS_DEFAULT, 24_000)
  assert.equal(TIDY_ENTRIES_MIN, 4)
  assert.equal(PROFILE_SHARE_MAX, 2)
  assert.equal(isEmptyTopicLines(['# ops', '> note', '']), true)
  assert.deepEqual(parseTidy('prose {"changes":[{"op":"retire","entry":1,"why":"stale"}]}'), [{ op: 'retire', entry: 1, why: 'stale' }])

  const mainLines = [
    '# Memory',
    '',
    '- Fact one [id: e001; added: 2026-01-01]',
    '- Fact two [id: e002; added: 2026-01-02]',
    '- Detail item [id: e003; added: 2026-01-03]',
    '- Expired item [id: e004; added: 2025-01-01; until: 2025-02-01]',
    ...Array.from({ length: 11 }, (_, idx) => `- Extra ${idx + 1} [id: ex${String(idx + 1).padStart(2, '0')}; added: 2026-01-10]`),
  ]
  const files = [{ topic: undefined, file: 'MEMORY.md', content: `${mainLines.join('\n')}\n`, lines: mainLines }]
  const parsedMain = parseMemory(files[0].content)
  const offered = parsedMain.entries.map(e => ({ ...e, file: { ...files[0], lines: parsedMain.lines } }))
  const ended = [offered[3]]
  const open = offered.filter((_, idx) => idx !== 3)
  const { selected, omitted } = selectTidyEntries(open, 10_000)
  assert.equal(selected.length, 14)
  assert.equal(omitted, 0)

  // Unseen-first multi-pass ordering puts entries absent from skipKeys ahead of already-seen entries.
  const seenKeys = new Set([entryAuditKey(open[0]), entryAuditKey(open[1])])
  const pass2 = selectTidyEntries(open, 10_000, seenKeys)
  assert.equal(entryId(pass2.selected[0]), 'e003')
  assert.equal(entryId(pass2.selected.at(-1)), 'e002')

  assert.equal(selectPinnedContext([{ file: {}, text: 'keep' }], 100).length, 1)
  assert.equal(roomInDraftTopic(new Map([['MEMORY.md', parsedMain.lines]]), { kind: 'bot' }, 'work', 20), 'work')

  const plan = planTidyMutations({
    files: [{ ...files[0], lines: parsedMain.lines }],
    offered,
    ended,
    changes: [
      { op: 'merge', entries: [1, 2], text: 'Combined fact one and two' },
      { op: 'move', entry: 3, topic: 'work' },
      { op: 'about', topic: 'work', text: 'Work project details' },
    ],
    numbered: selected,
    scope: { kind: 'bot', botId: 'b1' },
    batch: 'batch-1',
    time: '2026-12-03T00:00:00.000Z',
    isReaddGuarded: () => false,
    entryProblem: () => undefined,
  })
  assert.equal(plan.counts.retired, 1)
  assert.equal(plan.counts.merged, 2)
  assert.equal(plan.counts.moved, 1)
  assert.ok(plan.retired.some(r => r.why === 'ended'))
  assert.ok(plan.retired.some(r => r.why === 'merged' && r.into === 'e001'))
  assert.ok(plan.touched.some(t => t.file === 'work.md' && t.after.includes('Detail item') && t.after.includes('> Work project details')))
})

// --- Static & license invariants ---

test('M4 vendor modules maintain zero host coupling, de-branding, and license/SHA-256 parity', () => {
  const m4Files = [
    'memory-entries.js',
    'memory-search.js',
    'memory-pending.js',
    'steward.js',
    'context-pack.js',
    'context-messages.js',
    'secret-mask.js',
    'quoted-text-fence.js',
    'memory-copy.js',
    'memory-tidy-planner.js',
  ]
  const adaptedFiles = new Set(['memory-entries.js', 'steward.js', 'context-pack.js', 'context-messages.js', 'memory-copy.js', 'memory-tidy-planner.js'])

  const registry = JSON.parse(readFileSync(join(PLUGINS_ROOT, 'scripts/license-registry.json'), 'utf8'))
  const registeredPaths = new Set(registry.packages['omnimux-bots'].upstream[0].paths)
  const licenseText = readFileSync(join(PLUGIN_ROOT, 'LICENSE'), 'utf8')
  const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf8'))

  assert.ok(pkg.files.includes('!src/vendor/m4-vendor.test.js'))

  for (const name of m4Files) {
    const relPath = `src/vendor/${name}`
    const fullPath = join(VENDOR_DIR, name)
    const content = readFileSync(fullPath, 'utf8')
    const sha = createHash('sha256').update(readFileSync(fullPath)).digest('hex')

    assert.equal(content.includes('defineTool'), false, `${name} must not call defineTool`)
    assert.equal(content.includes('@deepseek-ai/'), false, `${name} must not import @deepseek-ai/*`)
    assert.equal(content.includes('group_relay'), false, `${name} must not reference group_relay`)

    if (adaptedFiles.has(name)) {
      const codeWithoutNotice = content.replace(/^(?:\/\/[^\n]*\n)+/, '')
      assert.equal(codeWithoutNotice.includes('DS Bot'), false, `${name} must be de-branded outside §4(b) notice`)
      assert.equal(codeWithoutNotice.includes('ds-bot'), false, `${name} must not contain ds-bot outside §4(b) notice`)
      assert.equal(/\bread_own_chat\b/.test(codeWithoutNotice), false, `${name} must use omnimux_bot_read_own_chat`)
      assert.equal(/\bdelegate_work\b/.test(codeWithoutNotice), false, `${name} must use omnimux_bot_delegate`)
      if (name === 'memory-copy.js') {
        assert.equal(codeWithoutNotice.includes('·'), false, 'memory-copy.js must not contain middle dots')
      }
    }

    assert.ok(registeredPaths.has(relPath), `${relPath} must be registered in license-registry.json`)
    assert.ok(licenseText.includes(relPath), `${relPath} must appear in omnimux-bots LICENSE`)
    assert.ok(licenseText.includes(`SHA-256: ${sha}`), `${relPath} SHA-256 (${sha}) must match omnimux-bots LICENSE`)
  }
})
