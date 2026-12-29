import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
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
  const fakePem = ['-----BEGIN PRIVATE', ' KEY-----\nMII\n-----END PRIVATE', ' KEY-----'].join('')
  const redacted = redactToolErrorText(
    `https://alice:pw@example.invalid token=abc123 Basic dXNlcjpwYXNz ${fakeGhp} ${fakeGoogleKey} data:image/png;base64,${'A'.repeat(120)} ${fakePem}`,
  )
  assert.equal(redacted.includes('alice:pw'), false)
  assert.equal(redacted.includes('abc123'), false)
  assert.equal(redacted.includes('dXNlcjpwYXNz'), false)
  assert.equal(redacted.includes('ghp_1234567890'), false)
  assert.equal(redacted.includes('AIzaSyA123456789012345'), false)
  assert.equal(redacted.includes('A'.repeat(20)), false)
  assert.ok(redacted.includes('[REDACTED_PEM]'))
  assert.ok(redacted.includes('[120 chars]'))

  assert.equal(resolveToolPlugin('clip_edit'), 'omnimux-clip')
  assert.equal(resolveToolPlugin('omnimux_bot_list'), 'omnimux-bots')
  assert.equal(resolveToolPlugin('display_file'), 'omnimux-viewer')
  assert.equal(resolveToolPlugin('custom_unknown_tool'), 'other')
  assert.deepEqual(summarizeToolArgs({ authorization: 'secret', ok: true }), { authorization: '[REDACTED]', ok: true })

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
  const files = (await readdir(dir)).sort()
  assert.equal(files.length, 2)
  assert.ok(files.includes(toolErrorLogFileName(toolErrorLogDay(day2), 1)), files.join(','))

  // Refuse symlink target on append
  const symDir = join(root, 'sym-logs')
  await mkdir(symDir, { recursive: true })
  const outsideFile = join(root, 'outside.txt')
  await writeFile(outsideFile, 'untouched', 'utf8')
  const symTarget = join(symDir, toolErrorLogFileName(toolErrorLogDay(day2), 0))
  await symlink(outsideFile, symTarget)
  const wrote = await appendToolErrorLog({ tool: 'clip_edit', message: 'blocked' }, { dir: symDir, now: () => day2 })
  assert.equal(wrote, false)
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

  // Add one malformed line to verify resilient CLI scanning.
  const logDir = toolErrorLogDir(home)
  const filePath = join(logDir, toolErrorLogFileName(toolErrorLogDay(), 0))
  await writeFile(filePath, (await readFile(filePath, 'utf8')) + '{bad-json\n', 'utf8')

  const { stdout: jsonOut } = await execFileAsync(process.execPath, [CLI_PATH, '--home', home, '--tool', 'video_depth', '--json'])
  const parsed = JSON.parse(jsonOut)
  assert.equal(parsed.total, 1)
  assert.equal(parsed.skippedMalformedLines, 1)
  assert.equal(parsed.topBuckets[0].tool, 'video_depth')
  assert.equal(parsed.topBuckets[0].errorCode, 'video-invalid-input')
  assert.equal(parsed.topSessions[0].sessionId, 'sess-e2e-1')
  assert.equal(parsed.recent[0].argsSummary.api_key, '[REDACTED]')
  assert.equal(jsonOut.includes('sk-neverlogthis99999'), false)

  const { stdout: textOut } = await execFileAsync(process.execPath, [CLI_PATH, '--home', home, '--all'])
  assert.ok(textOut.includes('video_depth'))
  assert.ok(textOut.includes('sess-e2e-1'))
  assert.equal(textOut.includes('\u00b7'), false)
})
