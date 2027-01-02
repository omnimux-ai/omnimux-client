import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { apply } from '../host/apply.js'
import {
  TOOL_ERROR_LOG_MAX_LINE_BYTES,
  appendToolErrorLog,
  flushToolErrorLog,
  formatToolErrorSummary,
  mountToolErrorLog,
  parseToolErrorSince,
  redactToolErrorText,
  resetToolErrorLogState,
  resolveToolPlugin,
  serializeToolErrorEntry,
  summarizeToolArgs,
  summarizeToolErrorLogs,
  toolErrorLogDay,
  toolErrorLogDir,
  toolErrorLogFileName,
} from './tool-error-log.js'

const execFileAsync = promisify(execFile)
const CLI_PATH = fileURLToPath(new URL('../../scripts/tool-errors.mjs', import.meta.url))

async function makeTempDir(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'omx-tool-err-')))
  t.after(async () => {
    resetToolErrorLogState()
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

test('success calls write zero log files while thrown and envelope failures are recorded with redacted args', async (t) => {
  resetToolErrorLogState()
  const home = await makeTempDir(t)
  const dir = toolErrorLogDir(home)
  const handlers = new Map()
  const ctx = {
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
    effect(fn) { return fn },
  }
  const fixedNow = new Date('2026-12-29T10:00:00.000Z')
  const mounted = mountToolErrorLog(ctx, { dir, now: () => fixedNow })

  const agent = { id: 'omni-agent', name: 'omni-agent', session: { id: 'sess-alpha' } }

  // Normal successes must not create the log directory or files.
  for (const okResult of [
    { isError: false, content: [{ type: 'text', text: '{"ok":true,"errors":[]}' }] },
    { isError: false, content: [{ type: 'text', text: '{"ok":true,"error":null}' }] },
    { isError: false, content: [{ type: 'text', text: '{"ok":true,"applied":false}' }] },
  ]) {
    const exec = { token: Symbol('ok'), name: 'products_search', agent, arguments: { q: 'shoes' } }
    await handlers.get('tools/execute')(exec, async () => okResult)
    handlers.get('tools/result')(exec, okResult)
  }
  await flushToolErrorLog()
  const emptySummary = await summarizeToolErrorLogs({ dir, now: fixedNow })
  assert.equal(emptySummary.exists, false)
  assert.equal(emptySummary.total, 0)

  // Thrown failure with credentials in both error message and args.
  const fakeApiKey = ['sk', 'supersecretvalue12345'].join('-')
  const fakeShortSk = ['sk', 'abcdefgh123456'].join('-')
  const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'sigvalue123456'].join('.')
  const thrownExec = {
    token: Symbol('err1'),
    name: 'clip_look_media',
    agent,
    arguments: {
      ref: '@inspiration/insp_1.mp4',
      apiKey: fakeApiKey,
      password: 'my-password',
      nested: { a: 1, b: 2 },
    },
  }
  const thrownResult = {
    isError: true,
    error: {
      message: `Bearer ${fakeJwt} failed with ${fakeShortSk}`,
      info: { name: 'ClipDomainError', code: 'path-denied' },
    },
  }
  await handlers.get('tools/execute')(thrownExec, async () => thrownResult)
  handlers.get('tools/result')(thrownExec, thrownResult)

  // Non-throwing structured failure envelope.
  const envExec = {
    token: Symbol('err2'),
    name: 'social_publish_manage',
    agent: { id: 'omni-agent', name: 'omni-agent', session: { id: 'sess-beta' } },
    arguments: { action: 'publish_now', token: 'tok_abc', cookie: 'c=1' },
  }
  const envResult = {
    isError: false,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'confirmation-required', message: 'Set confirm=true' }) }],
  }
  await handlers.get('tools/execute')(envExec, async () => envResult)
  handlers.get('tools/result')(envExec, envResult)

  await flushToolErrorLog()
  mounted.dispose()
  mounted.dispose()

  const filePath = join(dir, toolErrorLogFileName(toolErrorLogDay(fixedNow), 0))
  const raw = await readFile(filePath, 'utf8')
  assert.equal(raw.includes('sk-supersecretvalue12345'), false)
  assert.equal(raw.includes('sk-abcdefgh123456'), false)
  assert.equal(raw.includes('my-password'), false)
  assert.equal(raw.includes('tok_abc'), false)
  assert.equal(raw.includes('sigvalue123456'), false)

  const summary = await summarizeToolErrorLogs({ dir, now: fixedNow })
  assert.equal(summary.exists, true)
  assert.equal(summary.total, 2)
  assert.equal(summary.thrownCount, 1)
  assert.equal(summary.envelopeCount, 1)
  assert.equal(summary.distinctSessions, 2)
  assert.equal(summary.distinctTools, 2)
  const clipRow = summary.recent.find((r) => r.tool === 'clip_look_media')
  assert.equal(clipRow.plugin, 'omnimux-clip')
  assert.equal(clipRow.errorCode, 'path-denied')
  assert.equal(clipRow.argsSummary.apiKey, '[REDACTED]')
  assert.equal(clipRow.argsSummary.password, '[REDACTED]')
  assert.equal(clipRow.argsSummary.nested, '{keys:[a,b]}')

  const formatted = formatToolErrorSummary(summary)
  assert.equal(formatted.includes('\u00b7'), false)
  assert.ok(formatted.includes('omnimux-clip / clip_look_media / path-denied'))
  assert.ok(formatted.includes('social_publish_manage'))
})

test('redacts secrets, data URIs, PEM blocks, enforces 4 KiB line cap, rotates, prunes, and refuses symlinks', async (t) => {
  resetToolErrorLogState()
  const root = await makeTempDir(t)
  const dir = join(root, 'logs')

  const fakeGhp = ['ghp', '1234567890'].join('_')
  const fakeGoogleKey = ['AIza', 'SyA123456789012345'].join('')
  const fakeSkLive = ['sk', 'live', '1234567890abcdef'].join('_')
  const fakePem = ['-----BEGIN PRIVATE', ' KEY-----\nMII\n-----END PRIVATE', ' KEY-----'].join('')
  const jsonApiKeyVal = ['mySuper', 'Secret98765'].join('')
  const jsonPassVal = ['myPass', 'word98765'].join('')
  const jsonTokVal = ['myTok', 'en98765'].join('')
  const rawTruncVal = ['myRawJson', 'Secret98765'].join('')
  const accessTokVal = ['myAccess', 'Secret98765'].join('')
  const clientSecVal = ['myClient', 'Secret98765'].join('')
  const openaiEnvVal = ['plain', 'secret98765'].join('')
  const hyphenVal = ['myHyphen', 'Secret98765'].join('')
  const xApiVal = ['myXApiKey', 'Secret98765'].join('')
  const cookieVal = ['myCookie', 'Secret98765'].join('')
  const quotedPassVal = 'my secret pass 123'
  const redacted = redactToolErrorText([
    `https://alice:pw@example.invalid token=abc123 Basic dXNlcjpwYXNz ${fakeGhp} ${fakeGoogleKey} ${fakeSkLive}`,
    `data:image/png;base64,${'A'.repeat(120)} data:image/svg+xml;charset=utf-8;base64,${'B'.repeat(80)}`,
    `{"apiKey":"${jsonApiKeyVal}","password":"${jsonPassVal}","token":"${jsonTokVal}"}`,
    `https://example.invalid/api?access_token=${accessTokVal}&keep=1`,
    `client_secret=${clientSecVal} OPENAI_API_KEY=${openaiEnvVal}`,
    `api-key: ${hyphenVal} x-api-key: ${xApiVal}`,
    `password="${quotedPassVal}" Cookie: sessionid=${cookieVal}`,
    fakePem,
  ].join('\n'))
  assert.equal(redacted.includes('alice:pw'), false)
  assert.equal(redacted.includes('abc123'), false)
  assert.equal(redacted.includes('dXNlcjpwYXNz'), false)
  assert.equal(redacted.includes('ghp_1234567890'), false)
  assert.equal(redacted.includes('AIzaSyA123456789012345'), false)
  assert.equal(redacted.includes(fakeSkLive), false)
  assert.equal(redacted.includes('A'.repeat(20)), false)
  assert.equal(redacted.includes('B'.repeat(20)), false)
  assert.equal(redacted.includes(jsonApiKeyVal), false)
  assert.equal(redacted.includes(jsonPassVal), false)
  assert.equal(redacted.includes(jsonTokVal), false)
  assert.equal(redacted.includes(accessTokVal), false)
  assert.equal(redacted.includes(clientSecVal), false)
  assert.equal(redacted.includes(openaiEnvVal), false)
  assert.equal(redacted.includes(hyphenVal), false)
  assert.equal(redacted.includes(xApiVal), false)
  assert.equal(redacted.includes(quotedPassVal), false)
  assert.equal(redacted.includes(cookieVal), false)
  assert.ok(redacted.includes('&keep=1'))
  assert.ok(redacted.includes('[REDACTED_PEM]'))
  assert.ok(redacted.includes('[120 chars]'))
  assert.ok(redacted.includes('[80 chars]'))

  // Truncated raw JSON argument summary must still redact the unclosed quoted value.
  const rawSummary = summarizeToolArgs(`{"api_key":"${rawTruncVal}`)
  assert.equal(rawSummary._raw.includes(rawTruncVal), false)

  // Non-sensitive keys containing "sign" as a substring must stay intact.
  assert.deepEqual(
    summarizeToolArgs({ authorization: 'secret', ok: true, design: 'minimal', assignee: 'alice', signal: 'stop', signature: 'sigval' }),
    { assignee: 'alice', authorization: '[REDACTED]', design: 'minimal', ok: true, signal: 'stop', signature: '[REDACTED]' },
  )

  // Linear-time behavior on large non-matching payloads (no ReDoS).
  const startMs = Date.now()
  redactToolErrorText('a'.repeat(50000))
  redactToolErrorText(`data:${'a;'.repeat(20000)}tail`)
  assert.ok(Date.now() - startMs < 500)

  assert.equal(resolveToolPlugin('clip_edit'), 'omnimux-clip')
  assert.equal(resolveToolPlugin('omnimux_bot_list'), 'omnimux-bots')
  assert.equal(resolveToolPlugin('display_file'), 'omnimux-viewer')
  assert.equal(resolveToolPlugin('custom_unknown_tool'), 'other')

  const huge = serializeToolErrorEntry({
    tool: 'video_process',
    sessionId: 's'.repeat(128),
    agent: 'a'.repeat(64),
    errorName: 'E'.repeat(64),
    message: `a${'\u0007'.repeat(1500)}b`,
    arguments: { prompt: '中'.repeat(500) },
  }, new Date('2026-12-29T10:00:00.000Z'))
  assert.ok(Buffer.byteLength(huge, 'utf8') <= TOOL_ERROR_LOG_MAX_LINE_BYTES)
  assert.equal(JSON.parse(huge).truncated, true)

  // Rotation and retention cap (maxFiles = 2)
  const day1 = new Date('2026-12-28T10:00:00.000Z')
  const day2 = new Date('2026-12-29T10:00:00.000Z')
  await appendToolErrorLog({ tool: 'clip_edit', message: 'm1'.repeat(60) }, { dir, now: () => day1, maxFileBytes: 220, maxFiles: 2 })
  await appendToolErrorLog({ tool: 'clip_edit', message: 'm2'.repeat(60) }, { dir, now: () => day2, maxFileBytes: 220, maxFiles: 2 })
  await appendToolErrorLog({ tool: 'clip_edit', message: 'm3'.repeat(60) }, { dir, now: () => day2, maxFileBytes: 220, maxFiles: 2 })
  await flushToolErrorLog()
  // Verify POSIX permissions on created directory (0o700) and file (0o600).
  const files = (await readdir(dir)).sort()
  assert.equal(files.length, 2)
  assert.ok(files.includes(toolErrorLogFileName(toolErrorLogDay(day2), 1)), files.join(','))
  if (process.platform !== 'win32') {
    const dirMode = (await lstat(dir)).mode & 0o777
    const fileMode = (await lstat(join(dir, toolErrorLogFileName(toolErrorLogDay(day2), 1)))).mode & 0o777
    assert.equal(dirMode, 0o700)
    assert.equal(fileMode, 0o600)
  }

  // Mid-day resume after state reset picks up highest existing seq (-1) instead of overwriting -0.
  resetToolErrorLogState()
  const resumeOk = await appendToolErrorLog({ tool: 'clip_edit', message: 'resumed' }, { dir, now: () => day2, maxFileBytes: 4096, maxFiles: 4 })
  assert.equal(resumeOk, true)
  const seq1Content = await readFile(join(dir, toolErrorLogFileName(toolErrorLogDay(day2), 1)), 'utf8')
  assert.ok(seq1Content.includes('resumed'))

  // Never throw synchronously from appendToolErrorLog on malformed inputs or invalid dates.
  const nullProtoEntry = Object.create(null)
  nullProtoEntry.tool = 'clip_edit'
  nullProtoEntry.message = Object.create(null)
  assert.equal(await appendToolErrorLog(nullProtoEntry, { dir, now: () => day2 }), false)
  assert.equal(await appendToolErrorLog({ tool: 'clip_edit', message: 'bad-date' }, { dir, now: () => new Date('invalid') }), false)
  const throwingEntry = { get tool() { throw new Error('boom') } }
  assert.equal(await appendToolErrorLog(throwingEntry, { dir, now: () => day2 }), false)

  // Refuse symlink target on append.
  const symDir = join(root, 'sym-logs')
  await mkdir(symDir, { recursive: true })
  const outsideFile = join(root, 'outside.txt')
  await writeFile(outsideFile, 'untouched', 'utf8')
  const symTarget = join(symDir, toolErrorLogFileName(toolErrorLogDay(day2), 0))
  await symlink(outsideFile, symTarget)
  const wrote = await appendToolErrorLog({ tool: 'clip_edit', message: 'blocked' }, { dir: symDir, now: () => day2 })
  assert.equal(wrote, false)
  assert.equal(await readFile(outsideFile, 'utf8'), 'untouched')

  // Refuse symlinked log directory on both append and summarize.
  const realDir = join(root, 'real-dir')
  await mkdir(realDir, { recursive: true })
  const symDirLink = join(root, 'sym-dir-link')
  await symlink(realDir, symDirLink)
  assert.equal(await appendToolErrorLog({ tool: 'clip_edit', message: 'blocked-dir' }, { dir: symDirLink, now: () => day2 }), false)
  await assert.rejects(() => summarizeToolErrorLogs({ dir: symDirLink, now: day2 }), /Refusing symlink/)

  // Failed rotation into a symlinked -1 file must not wedge state.seq at 1.
  resetToolErrorLogState()
  const rotDir = join(root, 'rot-wedge')
  await mkdir(rotDir, { recursive: true })
  const day0Path = join(rotDir, toolErrorLogFileName(toolErrorLogDay(day2), 0))
  const day1Path = join(rotDir, toolErrorLogFileName(toolErrorLogDay(day2), 1))
  assert.equal(await appendToolErrorLog({ tool: 'clip_edit', message: 'seed' }, { dir: rotDir, now: () => day2, maxFileBytes: 4096, maxFiles: 4 }), true)
  const day0Size = (await lstat(day0Path)).size
  await symlink(outsideFile, day1Path)
  assert.equal(await appendToolErrorLog({ tool: 'clip_edit', message: 'z'.repeat(80) }, { dir: rotDir, now: () => day2, maxFileBytes: day0Size + 10, maxFiles: 4 }), false)
  assert.equal(await appendToolErrorLog({ tool: 'clip_edit', message: 'tiny' }, { dir: rotDir, now: () => day2, maxFileBytes: 4096, maxFiles: 4 }), true)
  assert.equal(await readFile(outsideFile, 'utf8'), 'untouched')

  // Pruning must skip symlinks instead of unlinking or deleting their targets.
  resetToolErrorLogState()
  const pruneDir = join(root, 'prune-sym')
  await mkdir(pruneDir, { recursive: true })
  const oldSym = join(pruneDir, toolErrorLogFileName('2026-12-01', 0))
  await symlink(outsideFile, oldSym)
  await appendToolErrorLog({ tool: 'clip_edit', message: 'fresh' }, { dir: pruneDir, now: () => day2, maxFileBytes: 4096, maxFiles: 1 })
  assert.equal((await lstat(oldSym)).isSymbolicLink(), true)
  assert.equal(await readFile(outsideFile, 'utf8'), 'untouched')
})

test('apply(ctx) mounts tool-error log end-to-end and CLI summarizes JSON and text cleanly', async (t) => {
  resetToolErrorLogState()
  const prevHome = process.env.DSH_HOME
  const home = await makeTempDir(t)
  process.env.DSH_HOME = home
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  })

  /** @type {Map<string, Function[]>} */
  const listeners = new Map()
  const ctx = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    tools: { register() {} },
    provide() {},
    get() { return undefined },
    inject() {},
    effect(fn) { return fn },
    on(event, fn) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return () => {}
    },
  }
  apply(ctx, {})

  const fakeE2eKey = ['sk', 'neverlogthis99999'].join('-')
  const exec = {
    token: Symbol('e2e'),
    name: 'video_depth',
    agent: { id: 'omni-agent', name: 'omni-agent', session: { id: 'sess-e2e-1' } },
    arguments: { video: '@inspiration/insp_9.mp4', max_edge: -1, api_key: fakeE2eKey },
  }
  const result = {
    isError: true,
    error: { message: 'max_edge must be positive', info: { name: 'VideoError', code: 'video-invalid-input' } },
  }
  for (const fn of listeners.get('tools/execute') ?? []) {
    await fn(exec, async () => result)
  }
  for (const fn of listeners.get('tools/result') ?? []) {
    fn(exec, result)
  }
  await flushToolErrorLog()

  // Add one malformed JSON line and one schema-invalid line (non-string ts/message) to verify resilient scanning.
  const logDir = toolErrorLogDir(home)
  const filePath = join(logDir, toolErrorLogFileName(toolErrorLogDay(), 0))
  const existing = await readFile(filePath, 'utf8')
  const badSchema = JSON.stringify({ ts: 12345, plugin: 'x', tool: 'y', kind: 'thrown', message: 456 })
  const nonStrMsg = JSON.stringify({ ts: new Date().toISOString(), plugin: 'x', tool: 'z', kind: 'thrown', message: 789, sessionId: 's1\ninjected' })
  await writeFile(filePath, `${existing}{bad-json\n${badSchema}\n${nonStrMsg}\n`, 'utf8')

  const { stdout: jsonOut } = await execFileAsync(process.execPath, [CLI_PATH, '--home', home, '--tool', 'video_depth', '--json'])
  const parsed = JSON.parse(jsonOut)
  assert.equal(parsed.total, 1)
  assert.equal(parsed.skippedMalformedLines, 2)
  assert.equal(parsed.topBuckets[0].tool, 'video_depth')
  assert.equal(parsed.topBuckets[0].errorCode, 'video-invalid-input')
  assert.equal(parsed.topSessions[0].sessionId, 'sess-e2e-1')
  assert.equal(parsed.recent[0].argsSummary.api_key, '[REDACTED]')
  assert.equal(jsonOut.includes('sk-neverlogthis99999'), false)

  const { stdout: textOut } = await execFileAsync(process.execPath, [CLI_PATH, '--home', home, '--all'])
  assert.ok(textOut.includes('video_depth'))
  assert.ok(textOut.includes('sess-e2e-1'))
  assert.ok(textOut.includes('s1 injected'))
  assert.equal(textOut.includes('s1\ninjected'), false)
  assert.equal(textOut.includes('\u00b7'), false)

  // Library hours=0 must NOT silently widen to all-time.
  const zeroHourSummary = await summarizeToolErrorLogs({ dir: logDir, hours: 0, now: Date.now() + 3600 * 1000 })
  assert.equal(zeroHourSummary.total, 0)

  // CLI rejects invalid/missing flag values cleanly.
  for (const badArgs of [['--hours', '0'], ['--hours', ''], ['--since', 'not-a-time'], ['--since', '0m'], ['--since', '1h', '--all'], ['--since', '1h', '--hours', '2'], ['--plugin'], ['--dir']]) {
    await assert.rejects(
      () => execFileAsync(process.execPath, [CLI_PATH, ...badArgs]),
      (err) => err && err.code === 1,
    )
  }
})

test('parseToolErrorSince and summarizeToolErrorLogs support ISO-8601, relative durations, Date, epoch ms, and reject conflicts', async (t) => {
  const dir = await makeTempDir(t)
  const nowMs = Date.parse('2026-12-30T10:00:00.000Z')
  assert.equal(parseToolErrorSince('2026-12-30T09:00:00Z', nowMs), Date.parse('2026-12-30T09:00:00.000Z'))
  assert.equal(parseToolErrorSince('2026-12-30', nowMs), Date.parse('2026-12-30T00:00:00.000Z'))
  assert.equal(parseToolErrorSince('30m', nowMs), nowMs - 30 * 60 * 1000)
  assert.equal(parseToolErrorSince('2h', nowMs), nowMs - 2 * 3600 * 1000)
  assert.equal(parseToolErrorSince('7d', nowMs), nowMs - 7 * 24 * 3600 * 1000)
  assert.equal(parseToolErrorSince(new Date(nowMs - 5000), nowMs), nowMs - 5000)
  assert.equal(parseToolErrorSince(nowMs - 1000, nowMs), nowMs - 1000)
  assert.throws(() => parseToolErrorSince('invalid', nowMs))
  assert.throws(() => parseToolErrorSince('0h', nowMs))
  assert.throws(() => parseToolErrorSince(-1, nowMs))
  assert.throws(() => parseToolErrorSince(1e16, nowMs))
  assert.throws(() => parseToolErrorSince('99999999999d', nowMs))
  assert.throws(() => parseToolErrorSince('100000000d', nowMs))
  assert.throws(() => parseToolErrorSince('2026-02-31', nowMs))
  assert.throws(() => parseToolErrorSince('2026-02-31T10:00:00Z', nowMs))
  assert.throws(() => parseToolErrorSince('2026-12-30T09:00:00', nowMs))
  assert.throws(() => parseToolErrorSince(new Date('invalid'), nowMs))

  const rows = [
    { ts: '2026-12-30T08:59:59.999Z', plugin: 'omnimux', tool: 'old_tool', kind: 'thrown', message: 'too old' },
    { ts: '2026-12-30T09:00:00.000Z', plugin: 'omnimux', tool: 'boundary_tool', kind: 'thrown', message: 'exact boundary' },
    { ts: '2026-12-30T09:45:00.000Z', plugin: 'omnimux', tool: 'recent_tool', kind: 'thrown', message: 'after boundary' },
  ]
  const filePath = join(dir, toolErrorLogFileName('2026-12-30', 0))
  await writeFile(filePath, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8')

  const exactIso = await summarizeToolErrorLogs({ dir, since: '2026-12-30T09:00:00.000Z', now: nowMs })
  assert.equal(exactIso.total, 2)
  assert.equal(exactIso.windowHours, null)
  assert.equal(exactIso.since, '2026-12-30T09:00:00.000Z')
  assert.deepEqual(exactIso.recent.map((r) => r.tool), ['recent_tool', 'boundary_tool'])
  assert.ok(formatToolErrorSummary(exactIso).includes('since 2026-12-30T09:00:00.000Z'))

  const rel30m = await summarizeToolErrorLogs({ dir, since: '30m', now: nowMs })
  assert.equal(rel30m.total, 1)
  assert.equal(rel30m.recent[0].tool, 'recent_tool')

  await assert.rejects(() => summarizeToolErrorLogs({ dir, since: '1h', all: true }), /cannot be combined/)
  await assert.rejects(() => summarizeToolErrorLogs({ dir, since: '1h', hours: 2 }), /cannot be combined/)

  const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, '--dir', dir, '--since', '2026-12-30T09:00:00.000Z', '--json'])
  const parsed = JSON.parse(stdout)
  assert.equal(parsed.total, 2)
  assert.equal(parsed.since, '2026-12-30T09:00:00.000Z')
  assert.equal(parsed.windowHours, null)
})

test('clip_diagnostics reports with ok:false write zero error-log entries while real failures still log', async (t) => {
  resetToolErrorLogState()
  const home = await makeTempDir(t)
  const dir = toolErrorLogDir(home)
  const handlers = new Map()
  const ctx = {
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
    effect(fn) { return fn },
  }
  const fixedNow = new Date('2026-12-29T10:00:00.000Z')
  const mounted = mountToolErrorLog(ctx, { dir, now: () => fixedNow })
  const agent = { id: 'omni-agent', name: 'omni-agent', session: { id: 'sess-diag-1' } }

  const basicReport = {
    projectId: 'clip_demo_01',
    revision: 2,
    ok: false,
    issueCount: 1,
    issues: [{ code: 'timeline_gap', message: 'No visible video covers this interval.', fromSec: 1, toSec: 3 }],
  }
  const relinkReport = {
    projectId: 'clip_demo_01',
    revision: 3,
    ok: false,
    issueCount: 1,
    issues: [{ code: 'media_missing', message: 'Media source is unavailable.', mediaId: 'media_demo_01', reason: 'cache_miss_recoverable', recoverable: true }],
    relinkSummary: {
      missingMediaCount: 1,
      recoverableCount: 1,
      driftedCount: 0,
      ambiguousCount: 0,
      unlinkedCount: 0,
      unimportedUpstreamCount: 1,
    },
    unimportedUpstreams: [{ sourceNodeId: 'node_demo', outputIndex: 0, name: 'clip.mp4', materialType: 'video', durationSec: 5 }],
  }

  for (const payload of [basicReport, relinkReport]) {
    const exec = { token: Symbol('diag'), name: 'clip_diagnostics', agent, arguments: { projectId: 'clip_demo_01' } }
    const result = { isError: false, content: [{ type: 'text', text: JSON.stringify(payload) }] }
    await handlers.get('tools/execute')(exec, async () => result)
    handlers.get('tools/result')(exec, result)
  }
  await flushToolErrorLog()
  const emptySummary = await summarizeToolErrorLogs({ dir, now: fixedNow })
  assert.equal(emptySummary.exists, false)
  assert.equal(emptySummary.total, 0)

  const envExec = { token: Symbol('env'), name: 'clip_diagnostics', agent, arguments: { projectId: 'clip_demo_01' } }
  const envResult = {
    isError: false,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, issueCount: 1, issues: [{ code: 'x' }], error: 'bad-request' }) }],
  }
  await handlers.get('tools/execute')(envExec, async () => envResult)
  handlers.get('tools/result')(envExec, envResult)

  const thrownExec = { token: Symbol('thrown'), name: 'clip_diagnostics', agent, arguments: { projectId: 'clip_demo_01' } }
  const thrownResult = {
    isError: true,
    error: { message: 'Project not found', info: { name: 'ClipDomainError', code: 'not-found' } },
  }
  await handlers.get('tools/execute')(thrownExec, async () => thrownResult)
  handlers.get('tools/result')(thrownExec, thrownResult)

  await flushToolErrorLog()
  mounted.dispose()

  const summary = await summarizeToolErrorLogs({ dir, now: fixedNow })
  assert.equal(summary.exists, true)
  assert.equal(summary.total, 2)
  assert.equal(summary.thrownCount, 1)
  assert.equal(summary.envelopeCount, 1)
})
