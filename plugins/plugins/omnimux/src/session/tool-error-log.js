/**
 * Centralized local rolling NDJSON tool-error log for Hub (`omnimux`).
 *
 * Official DSH persists full transcripts per session, and `omnimux-analytics`
 * reports code-only aggregate metrics without arguments or error text. This
 * module gives operators one bounded, redacted, local-only sink under
 * `$DSH_HOME/omnimux/tool-error-logs/` so failures across every session can be
 * triaged with `corepack pnpm tool:errors`.
 *
 * Design invariants:
 * - Async-only filesystem I/O (`node:fs/promises`); Host main thread never blocks.
 * - Zero disk I/O on successful calls (`!inspectToolResultFailure(result).isError`).
 * - Best-effort writes never reject or affect tool dispatch; failures are kept
 *   in {@link lastToolErrorLogFailure} for diagnostics and tests.
 * - Credential-shaped strings, base64 data URIs, and sensitive argument keys
 *   are redacted before serialization; lines are capped at 4096 bytes.
 * - Directories are created `0o700`, files open with `O_NOFOLLOW` at `0o600`,
 *   and retention pruning verifies non-symlink entries via `lstat` before unlink.
 */

import { constants as fsConstants } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { hubHomeDir } from '../host/paths.js'
import { resolveManagedToolDomain } from '../tools/domains.js'
import { inspectToolResultFailure } from './task-anchor.js'

export const TOOL_ERROR_LOG_MAX_LINE_BYTES = 4096
export const TOOL_ERROR_LOG_MAX_FILE_BYTES = 5 * 1024 * 1024
export const TOOL_ERROR_LOG_MAX_FILES = 14
export const TOOL_ERROR_LOG_FILE_RE = /^tool-errors-(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.ndjson$/

const START_MARKER_CAP = 10000
const MAX_MESSAGE_CHARS = 1024
const MAX_ARG_KEYS = 16
const MAX_ARG_STRING_CHARS = 80
const MAX_ARGS_SUMMARY_BYTES = 512
const MAX_NESTED_KEYS = 8
const MAX_ARRAY_PREVIEW = 3
const MACHINE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/

const SENSITIVE_ARG_KEY_RE = /pass(?:word|phrase)?|secret|token|api[-_]?key|auth(?:orization)?|cookie|credential|private[-_]?key|bearer|\bork\b|session[-_]?key|access[-_]?key|refresh|signature|(?<![a-z])sign(?![a-z])/i

/**
 * Longest-prefix map aligned with `omnimux-analytics/src/config.js`.
 */
const DEFAULT_PLUGIN_MAP = Object.freeze({
  analytics_: 'omnimux-analytics',
  assets_: 'omnimux-assets',
  browser_: 'omnimux-browser',
  canvas_: 'omnimux-workflow',
  clip_: 'omnimux-clip',
  connector_: 'omnimux-market',
  display_file: 'omnimux-viewer',
  influencer_: 'omnimux-influencer',
  inspiration_: 'omnimux-inspiration',
  omnimux_: 'omnimux',
  omnimux_bot_: 'omnimux-bots',
  plaza_: 'omnimux-market',
  plugin_: 'omnimux-market',
  products_: 'omnimux-products',
  skillhub: 'omnimux-market',
  social_: 'omnimux-social',
  tiktok_selection_: 'omnimux-tiktok-selection',
  video_: 'omnimux-video',
  workbench_: 'omnimux',
  workflow_: 'omnimux-workflow',
})

const SORTED_PLUGIN_PREFIXES = Object.freeze(
  Object.entries(DEFAULT_PLUGIN_MAP).sort(([a], [b]) => b.length - a.length),
)

function maskMatchedSecret(match, prefix) {
  const val = match.slice(prefix.length)
  if (val.startsWith('"')) return `${prefix}"***${val.endsWith('"') && val.length > 1 ? '"' : ''}`
  if (val.startsWith("'")) return `${prefix}'***${val.endsWith("'") && val.length > 1 ? "'" : ''}`
  return `${prefix}***`
}

const CREDENTIAL_PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[REDACTED_PEM]'],
  [/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g, '[REDACTED_PEM]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]'],
  [/(data:[^\s,;]+(?:;[^\s,;]+)*;base64,)([A-Za-z0-9+/=_-]+)/gi, (_m, prefix, body) => `${prefix}[${body.length} chars]`],
  [/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1***:***@'],
  [/(_authToken=)[^\s&]+/gi, '$1***'],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***'],
  [/(Basic\s+)[A-Za-z0-9+/=]+/gi, '$1***'],
  [/\bnpm_[A-Za-z0-9]{8,}\b/g, 'npm_***'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{8,}\b/g, 'gh_***'],
  [/\bgithub_pat_[A-Za-z0-9_]{8,}\b/g, 'github_pat_***'],
  [/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, 'xox-***'],
  [/\bAIza[0-9A-Za-z_-]{16,}\b/g, 'AIza***'],
  [/\b((?:sk|pk)[-_](?:(?:live|test|proj)[-_])?)[A-Za-z0-9_-]{8,}\b/g, '$1***'],
  [/((?:set-)?cookie["']?\s*[:=]\s*)(?:"[^"\r\n]*(?:"|$)|'[^'\r\n]*(?:'|$)|[^\r\n"',}\]]+)/gi, maskMatchedSecret],
  [/((?:token|api[-_]?key|access[-_]?key|session[-_]?key|private[-_]?key|passw(?:or)?d|secret|authorization)["']?\s*[=:]\s*)(?:"[^"\r\n]*(?:"|$)|'[^'\r\n]*(?:'|$)|[^\s"'&,;}\]]+)/gi, maskMatchedSecret],
]

const TEXT_FIELDS = Object.freeze([
  'sessionId',
  'agent',
  'plugin',
  'domain',
  'tool',
  'kind',
  'errorName',
  'errorCode',
  'message',
])

let lastToolErrorLogError = null
let writeChain = Promise.resolve()
/** @type {Map<string, { day: string, seq: number }>} */
const dirRotationState = new Map()

export function toolErrorLogDir(homeDir) {
  const base = typeof homeDir === 'string' && homeDir.trim() ? homeDir.trim() : hubHomeDir()
  return join(base, 'omnimux', 'tool-error-logs')
}

export function toolErrorLogDay(now = new Date()) {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function toolErrorLogFileName(day, seq = 0) {
  return seq > 0 ? `tool-errors-${day}-${seq}.ndjson` : `tool-errors-${day}.ndjson`
}

export function lastToolErrorLogFailure() {
  return lastToolErrorLogError
}

export function resolveToolPlugin(toolName) {
  const name = typeof toolName === 'string' ? toolName.trim() : ''
  if (!name) return 'other'
  for (const [prefix, plugin] of SORTED_PLUGIN_PREFIXES) {
    if (name === prefix || name.startsWith(prefix)) return plugin
  }
  return 'other'
}

export function redactToolErrorText(raw) {
  let value = String(raw ?? '')
  for (const [pattern, replacement] of CREDENTIAL_PATTERNS) {
    value = value.replace(pattern, replacement)
  }
  return value
}

function truncateText(text, limit) {
  const value = String(text ?? '')
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}…`
}

function normalizeText(raw, limit = MAX_MESSAGE_CHARS) {
  if (raw === undefined || raw === null) return undefined
  const cleaned = redactToolErrorText(raw).replace(/\r\n/g, '\n').trim()
  if (!cleaned) return undefined
  return truncateText(cleaned, limit)
}

function pickMachineCode(raw) {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return MACHINE_CODE_RE.test(trimmed) ? trimmed : undefined
}

function summarizeScalar(value) {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'string') return truncateText(redactToolErrorText(value), MAX_ARG_STRING_CHARS)
  return undefined
}

function summarizeArgValue(key, value) {
  if (SENSITIVE_ARG_KEY_RE.test(key)) return '[REDACTED]'
  const scalar = summarizeScalar(value)
  if (scalar !== undefined) return scalar
  if (Array.isArray(value)) {
    if (value.length <= MAX_ARRAY_PREVIEW) {
      const preview = value.map((item) => summarizeScalar(item))
      if (preview.every((item) => item !== undefined && (typeof item !== 'string' || item.length <= 40))) {
        return preview
      }
    }
    return `[array(len=${value.length})]`
  }
  if (value && typeof value === 'object') {
    const nestedKeys = Object.keys(value).sort().slice(0, MAX_NESTED_KEYS)
    const suffix = Object.keys(value).length > MAX_NESTED_KEYS ? ',…' : ''
    return `{keys:[${nestedKeys.join(',')}${suffix}]}`
  }
  return undefined
}

export function summarizeToolArgs(rawArgs) {
  if (rawArgs === undefined || rawArgs === null) return undefined
  let parsed = rawArgs
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim()
    if (!trimmed) return undefined
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return { _raw: truncateText(redactToolErrorText(trimmed), MAX_ARG_STRING_CHARS) }
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const keys = Object.keys(parsed).sort()
  if (keys.length === 0) return undefined

  /** @type {Record<string, unknown>} */
  const summary = {}
  const kept = keys.slice(0, MAX_ARG_KEYS)
  for (const key of kept) {
    const item = summarizeArgValue(key, parsed[key])
    if (item !== undefined) summary[key] = item
  }
  if (keys.length > MAX_ARG_KEYS) {
    summary._extraKeys = keys.length - MAX_ARG_KEYS
  }
  if (Object.keys(summary).length === 0) return undefined
  if (Buffer.byteLength(JSON.stringify(summary), 'utf8') > MAX_ARGS_SUMMARY_BYTES) {
    return { _keys: kept }
  }
  return summary
}

function shrinkRecord(record, limit) {
  for (const field of TEXT_FIELDS) {
    if (field === 'tool' || field === 'plugin' || field === 'kind') continue
    if (typeof record[field] !== 'string') continue
    if (limit === 0) {
      delete record[field]
    } else {
      record[field] = truncateText(record[field], limit)
    }
  }
}

export function serializeToolErrorEntry(entry, now = new Date()) {
  if (!entry || typeof entry !== 'object') return null
  const tool = normalizeText(entry.tool, 128)
  if (!tool) return null

  const kind = entry.kind === 'envelope' ? 'envelope' : 'thrown'
  const plugin = normalizeText(entry.plugin || resolveToolPlugin(tool), 64) || 'other'
  const domain = normalizeText(entry.domain ?? resolveManagedToolDomain(tool), 64)
  const record = {
    ts: now instanceof Date ? now.toISOString() : new Date(now).toISOString(),
    plugin,
    ...(domain ? { domain } : {}),
    tool,
    kind,
  }

  const sessionId = normalizeText(entry.sessionId, 128)
  if (sessionId) record.sessionId = sessionId
  const agent = normalizeText(entry.agent, 64)
  if (agent) record.agent = agent
  const errorName = normalizeText(entry.errorName, 64)
  if (errorName) record.errorName = errorName
  const errorCode = pickMachineCode(entry.errorCode)
  if (errorCode) record.errorCode = errorCode
  const message = normalizeText(entry.message, MAX_MESSAGE_CHARS)
  if (message) record.message = message
  if (typeof entry.durationMs === 'number' && Number.isFinite(entry.durationMs) && entry.durationMs >= 0) {
    record.durationMs = Math.round(entry.durationMs)
  }
  if (entry.subCall === true) record.subCall = true
  const argsSummary = summarizeToolArgs(entry.argsSummary ?? entry.arguments)
  if (argsSummary) record.argsSummary = argsSummary

  let line = JSON.stringify(record)
  if (Buffer.byteLength(line, 'utf8') <= TOOL_ERROR_LOG_MAX_LINE_BYTES) return line

  record.truncated = true
  if (record.message) record.message = truncateText(record.message, 512)
  line = JSON.stringify(record)
  if (Buffer.byteLength(line, 'utf8') <= TOOL_ERROR_LOG_MAX_LINE_BYTES) return line

  delete record.argsSummary
  for (const limit of [256, 128, 64, 32, 0]) {
    shrinkRecord(record, limit)
    line = JSON.stringify(record)
    if (Buffer.byteLength(line, 'utf8') <= TOOL_ERROR_LOG_MAX_LINE_BYTES) return line
  }
  return JSON.stringify({ ts: record.ts, plugin: record.plugin, tool: record.tool, kind: record.kind, truncated: true })
}

async function listLogFiles(dir) {
  let names
  try {
    names = await readdir(dir)
  } catch (err) {
    if (err?.code === 'ENOENT') return []
    throw err
  }
  const files = []
  for (const name of names) {
    const match = TOOL_ERROR_LOG_FILE_RE.exec(name)
    if (!match) continue
    files.push({
      name,
      path: join(dir, name),
      day: match[1],
      seq: match[2] ? Number.parseInt(match[2], 10) : 0,
    })
  }
  files.sort((a, b) => (a.day === b.day ? a.seq - b.seq : a.day.localeCompare(b.day)))
  return files
}

function resolveNow(nowOpt) {
  const raw = typeof nowOpt === 'function' ? nowOpt() : (nowOpt instanceof Date ? nowOpt : new Date())
  const date = raw instanceof Date ? raw : new Date(raw)
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError('invalid tool-error-log timestamp')
  }
  return date
}

async function assertNotSymlinkDir(dir, { allowMissing = false } = {}) {
  let st
  try {
    st = await lstat(dir)
  } catch (err) {
    if (allowMissing && err?.code === 'ENOENT') return null
    throw err
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`Refusing symlink or non-directory tool-error log dir: ${dir}`)
  }
  return st
}

async function assertTargetFileSafe(filePath) {
  let st
  try {
    st = await lstat(filePath)
  } catch (err) {
    if (err?.code === 'ENOENT') return null
    throw err
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Refusing symlink or non-file tool-error log target: ${filePath}`)
  }
  return st.size
}

async function pruneOldLogFiles(dir, maxFiles) {
  if (!Number.isFinite(maxFiles) || maxFiles < 1) return
  const files = await listLogFiles(dir)
  const excess = files.length - maxFiles
  if (excess <= 0) return
  for (const item of files.slice(0, excess)) {
    try {
      const st = await lstat(item.path)
      if (st.isSymbolicLink() || !st.isFile()) continue
      await unlink(item.path)
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        lastToolErrorLogError = err instanceof Error ? err : new Error(String(err))
      }
    }
  }
}

async function writeFullBuffer(handle, buffer) {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset)
    if (!bytesWritten) {
      throw new Error('short write while appending tool error log')
    }
    offset += bytesWritten
  }
}

async function writeLine(line, options, now) {
  const dir = resolve(options.dir || toolErrorLogDir(options.homeDir))
  const day = toolErrorLogDay(now)
  const maxFileBytes = typeof options.maxFileBytes === 'number' && options.maxFileBytes > 0
    ? options.maxFileBytes
    : TOOL_ERROR_LOG_MAX_FILE_BYTES
  const maxFiles = typeof options.maxFiles === 'number' && options.maxFiles >= 1
    ? Math.floor(options.maxFiles)
    : TOOL_ERROR_LOG_MAX_FILES

  await assertNotSymlinkDir(dir, { allowMissing: true })
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await assertNotSymlinkDir(dir)

  let state = dirRotationState.get(dir)
  let needsPrune = false
  if (!state || state.day !== day) {
    const existing = await listLogFiles(dir)
    const todayFiles = existing.filter((f) => f.day === day)
    const highestSeq = todayFiles.length > 0 ? todayFiles[todayFiles.length - 1].seq : 0
    state = { day, seq: highestSeq }
    dirRotationState.set(dir, state)
    needsPrune = true
  }

  let target = join(dir, toolErrorLogFileName(day, state.seq))
  const size = await assertTargetFileSafe(target)
  const payload = Buffer.from(`${line}\n`, 'utf8')
  let pendingSeq = null
  if (size !== null && size > 0 && size + payload.length > maxFileBytes) {
    const nextSeq = state.seq + 1
    const nextTarget = join(dir, toolErrorLogFileName(day, nextSeq))
    await assertTargetFileSafe(nextTarget)
    target = nextTarget
    pendingSeq = nextSeq
    needsPrune = true
  }

  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | (fsConstants.O_NOFOLLOW ?? 0)
  const handle = await open(target, flags, 0o600)
  if (pendingSeq !== null) {
    state.seq = pendingSeq
  }
  try {
    await writeFullBuffer(handle, payload)
  } finally {
    await handle.close()
  }

  if (needsPrune) {
    await pruneOldLogFiles(dir, maxFiles)
  }
}

export function appendToolErrorLog(entry, options = {}) {
  let now
  let line
  try {
    now = resolveNow(options.now)
    line = serializeToolErrorEntry(entry, now)
  } catch (err) {
    lastToolErrorLogError = err instanceof Error ? err : new Error(String(err))
    return Promise.resolve(false)
  }
  if (!line) return Promise.resolve(false)

  const run = writeChain.then(async () => {
    try {
      await writeLine(line, options, now)
      lastToolErrorLogError = null
      return true
    } catch (err) {
      lastToolErrorLogError = err instanceof Error ? err : new Error(String(err))
      return false
    }
  })

  writeChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

export function flushToolErrorLog() {
  return writeChain
}

export function resetToolErrorLogState() {
  writeChain = Promise.resolve()
  dirRotationState.clear()
  lastToolErrorLogError = null
}

function resolveSessionId(exec) {
  const id = exec?.agent?.session?.id ?? exec?.agent?.session?.header?.id ?? exec?.sessionId
  return typeof id === 'string' && id.trim() ? id.trim() : undefined
}

function extractFirstTextBlock(result) {
  if (!Array.isArray(result?.content)) return ''
  for (const block of result.content) {
    const text = typeof block === 'string' ? block : (block?.type === 'text' ? block.text : '')
    if (typeof text === 'string' && text.trim()) return text.trim()
  }
  return ''
}

/**
 * Mount centralized tool-error NDJSON logging onto a Cordis Hub context.
 */
export function mountToolErrorLog(ctx, options = {}) {
  const disposers = []
  /** @type {Map<symbol | object, number>} */
  const startedAt = new Map()

  if (typeof ctx?.on === 'function') {
    const offExecute = ctx.on('tools/execute', async (exec, next) => {
      if (startedAt.size >= START_MARKER_CAP) startedAt.clear()
      if (exec?.token !== undefined) startedAt.set(exec.token, Date.now())
      return next()
    })
    if (typeof offExecute === 'function') disposers.push(offExecute)

    const offResult = ctx.on('tools/result', (exec, result) => {
      const started = exec?.token !== undefined ? startedAt.get(exec.token) : undefined
      if (exec?.token !== undefined) startedAt.delete(exec.token)

      const failure = inspectToolResultFailure(result, ctx?.logger)
      if (!failure.isError) return

      const kind = result?.isError ? 'thrown' : 'envelope'
      const errorName = result?.error?.info?.name || result?.error?.name
      const errorCode = result?.error?.info?.code || result?.error?.code || failure.errorCode
      const message = result?.error?.message
        || result?.error?.info?.message
        || failure.errorHint
        || extractFirstTextBlock(result)

      void appendToolErrorLog({
        sessionId: resolveSessionId(exec),
        agent: exec?.agent?.name ?? exec?.agent?.id,
        plugin: resolveToolPlugin(exec?.name),
        domain: resolveManagedToolDomain(exec?.name),
        tool: exec?.name,
        kind,
        errorName,
        errorCode,
        message,
        durationMs: started !== undefined ? Date.now() - started : undefined,
        subCall: Boolean(exec?.parent),
        arguments: exec?.arguments,
      }, options)
    })
    if (typeof offResult === 'function') disposers.push(offResult)
  }

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    startedAt.clear()
    for (const off of disposers.splice(0).reverse()) {
      try {
        off()
      } catch (err) {
        ctx?.logger?.debug?.('omnimux: tool-error-log dispose failed', { error: err?.message ?? String(err) })
      }
    }
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'omnimux: tool error log')
  }
  return Object.freeze({ dispose })
}

function matchesFilter(value, needle) {
  if (!needle) return true
  return String(value ?? '').toLowerCase().includes(String(needle).toLowerCase())
}

const RELATIVE_SINCE_RE = /^(\d+(?:\.\d+)?)\s*(s|m|h|d)$/i
const ISO_SINCE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2}))?$/i
const MAX_EPOCH_MS = 8.64e15
const DURATION_UNIT_MS = Object.freeze({
  s: 1000,
  m: 60 * 1000,
  h: 3600 * 1000,
  d: 24 * 3600 * 1000,
})

function assertValidEpochMs(ms, label) {
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_EPOCH_MS) {
    throw new Error(`--since ${label} is out of valid timestamp range (0..${MAX_EPOCH_MS})`)
  }
  return ms
}

function isValidCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const probe = new Date(Date.UTC(year, month - 1, day))
  return (
    probe.getUTCFullYear() === year
    && probe.getUTCMonth() === month - 1
    && probe.getUTCDate() === day
  )
}

/**
 * Parse a `--since` boundary into epoch milliseconds.
 * Accepts UTC/offset ISO-8601 timestamps (or date-only `YYYY-MM-DD` as UTC midnight),
 * relative durations (`30m`, `2h`, `7d`, `90s`), `Date` instances, or epoch ms.
 * @param {string | number | Date} raw
 * @param {number} [nowMs]
 * @returns {number}
 */
export function parseToolErrorSince(raw, nowMs = Date.now()) {
  if (raw instanceof Date) {
    return assertValidEpochMs(raw.getTime(), 'Date')
  }
  if (typeof raw === 'number') {
    return assertValidEpochMs(raw, 'epoch ms')
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    const rel = RELATIVE_SINCE_RE.exec(trimmed)
    if (rel) {
      const amount = Number(rel[1])
      const unitMs = DURATION_UNIT_MS[rel[2].toLowerCase()]
      if (!Number.isFinite(amount) || amount <= 0 || !unitMs) {
        throw new Error('--since relative duration must be positive (e.g. 30m, 2h, 7d)')
      }
      return assertValidEpochMs(nowMs - amount * unitMs, 'relative duration')
    }
    const iso = ISO_SINCE_RE.exec(trimmed)
    if (iso) {
      const year = Number(iso[1])
      const month = Number(iso[2])
      const day = Number(iso[3])
      if (!isValidCalendarDate(year, month, day)) {
        throw new Error(`--since calendar date does not exist: ${trimmed}`)
      }
      if (iso[4] !== undefined) {
        const hour = Number(iso[4])
        const minute = Number(iso[5])
        const second = iso[6] !== undefined ? Number(iso[6]) : 0
        if (hour > 23 || minute > 59 || second > 59) {
          throw new Error(`--since time-of-day is out of range: ${trimmed}`)
        }
      }
      const normalized = trimmed.includes(' ') ? trimmed.replace(' ', 'T') : trimmed
      const parsed = Date.parse(normalized)
      if (Number.isFinite(parsed)) return assertValidEpochMs(parsed, 'ISO-8601 timestamp')
    }
  }
  throw new Error('--since must be an ISO-8601 UTC/offset timestamp (e.g. 2026-12-30T09:00:00Z or 2026-12-30), epoch ms, Date, or relative duration (30m / 2h / 7d)')
}

export async function summarizeToolErrorLogs(options = {}) {
  const dir = resolve(options.dir || toolErrorLogDir(options.homeDir))
  const hours = typeof options.hours === 'number' && Number.isFinite(options.hours) ? options.hours : 24
  const all = options.all === true
  if (options.since !== undefined && all) {
    throw new Error('--since cannot be combined with --all')
  }
  if (options.since !== undefined && options.hours !== undefined) {
    throw new Error('--since cannot be combined with --hours')
  }
  const limit = typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit >= 0
    ? Math.floor(options.limit)
    : 20
  const top = typeof options.top === 'number' && Number.isFinite(options.top) && options.top >= 0
    ? Math.floor(options.top)
    : 15
  const nowMs = options.now instanceof Date ? options.now.getTime() : (typeof options.now === 'number' ? options.now : Date.now())
  const sinceMs = options.since !== undefined ? parseToolErrorSince(options.since, nowMs) : null
  const sinceIso = sinceMs !== null ? new Date(sinceMs).toISOString() : null
  const cutoffMs = all ? null : (sinceMs !== null ? sinceMs : (hours > 0 ? nowMs - hours * 3600 * 1000 : nowMs))

  const empty = {
    exists: false,
    dir,
    windowHours: (all || sinceIso) ? null : hours,
    ...(sinceIso ? { since: sinceIso } : {}),
    filesScanned: 0,
    skippedMalformedLines: 0,
    total: 0,
    thrownCount: 0,
    envelopeCount: 0,
    distinctSessions: 0,
    distinctTools: 0,
    topBuckets: [],
    topSessions: [],
    recent: [],
  }

  const dirStat = await assertNotSymlinkDir(dir, { allowMissing: true })
  if (!dirStat) return empty

  const files = await listLogFiles(dir)
  let filesScanned = 0
  let skippedMalformedLines = 0
  const matched = []

  for (const file of files) {
    let st
    try {
      st = await lstat(file.path)
    } catch {
      continue
    }
    if (st.isSymbolicLink() || !st.isFile()) continue
    filesScanned += 1
    let raw
    try {
      raw = await readFile(file.path, 'utf8')
    } catch (err) {
      if (err?.code === 'ENOENT') continue
      throw err
    }
    const lines = raw.split(/\r?\n/)
    for (const line of lines) {
      if (!line.trim()) continue
      let rec
      try {
        rec = JSON.parse(line)
      } catch {
        skippedMalformedLines += 1
        continue
      }
      if (!rec || typeof rec !== 'object' || typeof rec.tool !== 'string') {
        skippedMalformedLines += 1
        continue
      }
      if (rec.ts !== undefined && typeof rec.ts !== 'string') {
        skippedMalformedLines += 1
        continue
      }
      if (cutoffMs !== null) {
        const tsMs = Date.parse(rec.ts)
        if (!Number.isFinite(tsMs) || tsMs < cutoffMs) continue
      }
      if (options.plugin && !matchesFilter(rec.plugin, options.plugin)) continue
      if (options.tool && !matchesFilter(rec.tool, options.tool)) continue
      if (options.code && !matchesFilter(rec.errorCode, options.code)) continue
      if (options.session && !matchesFilter(rec.sessionId, options.session)) continue
      matched.push(rec)
    }
  }

  matched.sort((a, b) => String(b.ts ?? '').localeCompare(String(a.ts ?? '')))

  let thrownCount = 0
  let envelopeCount = 0
  const sessions = new Set()
  const tools = new Set()
  /** @type {Map<string, { plugin: string, domain?: string, tool: string, errorCode: string, count: number, sessions: Set<string>, lastSeen: string, sampleMessage: string }>} */
  const bucketMap = new Map()
  /** @type {Map<string, { sessionId: string, count: number, tools: Set<string>, lastSeen: string }>} */
  const sessionMap = new Map()

  for (const rec of matched) {
    if (rec.kind === 'envelope') envelopeCount += 1
    else thrownCount += 1
    const sid = rec.sessionId || 'unknown'
    sessions.add(sid)
    tools.add(rec.tool)

    const recTs = typeof rec.ts === 'string' ? rec.ts : ''
    const recMessage = rec.message !== undefined && rec.message !== null ? String(rec.message) : ''
    const code = rec.errorCode || 'unknown'
    const bucketKey = `${rec.plugin || 'other'}\0${rec.tool}\0${code}`
    let bucket = bucketMap.get(bucketKey)
    if (!bucket) {
      bucket = {
        plugin: rec.plugin || 'other',
        ...(rec.domain ? { domain: rec.domain } : {}),
        tool: rec.tool,
        errorCode: code,
        count: 0,
        sessions: new Set(),
        lastSeen: recTs,
        sampleMessage: recMessage,
      }
      bucketMap.set(bucketKey, bucket)
    }
    bucket.count += 1
    bucket.sessions.add(sid)
    if (recTs > bucket.lastSeen) {
      bucket.lastSeen = recTs
      if (recMessage) bucket.sampleMessage = recMessage
    }

    let sRec = sessionMap.get(sid)
    if (!sRec) {
      sRec = { sessionId: sid, count: 0, tools: new Set(), lastSeen: recTs }
      sessionMap.set(sid, sRec)
    }
    sRec.count += 1
    sRec.tools.add(rec.tool)
    if (recTs > sRec.lastSeen) sRec.lastSeen = recTs
  }

  const topBuckets = [...bucketMap.values()]
    .sort((a, b) => (b.count - a.count) || b.lastSeen.localeCompare(a.lastSeen))
    .slice(0, top)
    .map((b) => ({
      plugin: b.plugin,
      ...(b.domain ? { domain: b.domain } : {}),
      tool: b.tool,
      errorCode: b.errorCode,
      count: b.count,
      sessionCount: b.sessions.size,
      lastSeen: b.lastSeen,
      sampleMessage: b.sampleMessage,
    }))

  const topSessions = [...sessionMap.values()]
    .sort((a, b) => (b.count - a.count) || b.lastSeen.localeCompare(a.lastSeen))
    .slice(0, top)
    .map((s) => ({
      sessionId: s.sessionId,
      count: s.count,
      tools: [...s.tools].sort(),
      lastSeen: s.lastSeen,
    }))

  return {
    exists: true,
    dir,
    windowHours: (all || sinceIso) ? null : hours,
    ...(sinceIso ? { since: sinceIso } : {}),
    filesScanned,
    skippedMalformedLines,
    total: matched.length,
    thrownCount,
    envelopeCount,
    distinctSessions: sessions.size,
    distinctTools: tools.size,
    topBuckets,
    topSessions,
    recent: matched.slice(0, limit),
  }
}

function singleLine(raw) {
  return String(raw ?? '').replace(/[\r\n]+/g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}

export function formatToolErrorSummary(summary) {
  const lines = []
  const windowLabel = summary.since
    ? `since ${summary.since}`
    : (summary.windowHours === null ? 'all time' : `last ${summary.windowHours}h`)
  lines.push(`Tool Error Summary (${windowLabel})`)
  lines.push(`Log dir: ${summary.dir}`)
  if (!summary.exists) {
    lines.push('No tool-error log directory found yet (no tool failures recorded).')
    return lines.join('\n')
  }
  lines.push(
    `Total: ${summary.total} (thrown: ${summary.thrownCount}, envelope: ${summary.envelopeCount}) | Sessions: ${summary.distinctSessions} | Tools: ${summary.distinctTools} | Files: ${summary.filesScanned}`,
  )
  if (summary.skippedMalformedLines > 0) {
    lines.push(`Skipped malformed lines: ${summary.skippedMalformedLines}`)
  }
  if (summary.total === 0) {
    lines.push('No matching tool failures found.')
    return lines.join('\n')
  }

  if (summary.topBuckets.length > 0) {
    lines.push('')
    lines.push('Top errors (plugin / tool / errorCode):')
    for (const row of summary.topBuckets) {
      const sampleText = row.sampleMessage !== undefined && row.sampleMessage !== null ? singleLine(row.sampleMessage) : ''
      const sample = sampleText ? ` - ${truncateText(sampleText, 100)}` : ''
      lines.push(`  [${row.count}x, ${row.sessionCount} sess] ${singleLine(row.plugin)} / ${singleLine(row.tool)} / ${singleLine(row.errorCode)}${sample}`)
    }
  }

  if (summary.topSessions.length > 0) {
    lines.push('')
    lines.push('Top affected sessions:')
    for (const row of summary.topSessions) {
      const toolsLabel = Array.isArray(row.tools) ? row.tools.map((tool) => singleLine(tool)).join(', ') : ''
      lines.push(`  [${row.count}x] ${singleLine(row.sessionId)} (${toolsLabel}) last=${singleLine(row.lastSeen)}`)
    }
  }

  if (summary.recent.length > 0) {
    lines.push('')
    lines.push(`Recent failures (${summary.recent.length}):`)
    for (const rec of summary.recent) {
      const code = rec.errorCode ? ` [${singleLine(rec.errorCode)}]` : ''
      const sid = rec.sessionId ? ` sid=${singleLine(rec.sessionId)}` : ''
      const args = rec.argsSummary ? ` args=${JSON.stringify(rec.argsSummary)}` : ''
      const msgText = rec.message !== undefined && rec.message !== null ? singleLine(rec.message) : ''
      const msg = msgText ? ` msg=${truncateText(msgText, 120)}` : ''
      lines.push(`  ${singleLine(rec.ts)} ${singleLine(rec.kind)} ${singleLine(rec.plugin)}/${singleLine(rec.tool)}${code}${sid}${msg}${args}`)
    }
  }

  return lines.join('\n')
}
