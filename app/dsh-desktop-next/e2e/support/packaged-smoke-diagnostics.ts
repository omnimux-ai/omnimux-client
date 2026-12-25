import { readDiagnosticsSummary } from './runtime-oracle.ts'
import type {
  DiagnosticsEntry,
  DiagnosticsErrorMatch,
  DiagnosticsSummary,
  HttpServerErrorRecord,
  RequestFailureRecord,
  RuntimeOracle,
} from './runtime-oracle.ts'
import type { RecordedGatewayRequest } from './scripted-gateway.ts'

const MAX_DETAIL_ITEMS = 16
const MAX_URL_PATH_SEGMENTS = 8
const MAX_URL_PATH_LENGTH = 128

export type PackagedSmokeFailureCategory =
  | 'launch-spawn'
  | 'launch-exit'
  | 'launch-port-file'
  | 'launch-cdp'
  | 'launch-renderer'
  | 'forced-cleanup'
  | 'process-inventory'
  | 'process-survived'
  | 'nonzero-exit'
  | 'orphan-processes'
  | 'runtime-oracle'
  | 'diagnostics-empty'
  | 'diagnostics-errors'
  | 'host-shutdown'
  | 'scripted-gateway-unexpected'
  | 'stage-assertion'
  | 'stage-timeout'
  | 'unknown'

export type SanitizedConsoleErrorClass =
  | 'resize-observer'
  | 'http-status-error'
  | 'uncaught-exception'
  | 'unhandled-rejection'
  | 'security-policy'
  | 'network-error'
  | 'ipc-error'
  | 'react-error'
  | 'other'

export type SanitizedPageErrorClass =
  | 'resize-observer'
  | 'chunk-or-module-load'
  | 'type-error'
  | 'reference-error'
  | 'syntax-error'
  | 'range-error'
  | 'dom-error'
  | 'network-error'
  | 'ipc-error'
  | 'other'

export type SanitizedRequestFailureClass =
  | 'aborted'
  | 'connection-refused'
  | 'connection-reset'
  | 'timed-out'
  | 'name-not-resolved'
  | 'tls-error'
  | 'other'

export type SanitizedDiagnosticLevel =
  | 'fatal'
  | 'error'
  | 'warn'
  | 'info'
  | 'debug'
  | 'unknown'

export type SanitizedDiagnosticReason =
  | 'entry-level'
  | 'critical-message-pattern'
  | 'error-field'
  | 'other'

export interface SanitizedHttpErrorSummary {
  readonly method: string
  readonly status: number
  readonly path: string
}

export interface SanitizedRequestFailureSummary {
  readonly method: string
  readonly path: string
  readonly errorClass: SanitizedRequestFailureClass
}

export interface SanitizedOracleSummary {
  readonly pageErrorCount: number
  readonly pageErrorClasses: SanitizedPageErrorClass[]
  readonly consoleErrorCount: number
  readonly consoleErrorClasses: SanitizedConsoleErrorClass[]
  readonly httpServerErrorCount: number
  readonly httpServerErrors: SanitizedHttpErrorSummary[]
  readonly httpClientErrorCount: number
  readonly httpClientErrors: SanitizedHttpErrorSummary[]
  readonly failedRequestCount: number
  readonly failedRequests: SanitizedRequestFailureSummary[]
}

export interface SanitizedDiagnosticEvent {
  readonly level: SanitizedDiagnosticLevel
  readonly source: string
  readonly event: string
  readonly reason: SanitizedDiagnosticReason
  readonly status?: number
}

export interface SanitizedGatewayRequest {
  readonly method: string
  readonly path: string
}

export interface PackagedSmokeFailureDetail {
  readonly hostExit?: HostExitSummary
  readonly category: PackagedSmokeFailureCategory
  readonly exitCode?: number | null
  readonly quitElapsedMs?: number
  readonly forcedProcessNames?: string[]
  readonly survivingProcessNames?: string[]
  readonly orphanProcessNames?: string[]
  readonly diagnosticsTotalEntries?: number
  readonly diagnosticEvents?: SanitizedDiagnosticEvent[]
  readonly oracle?: SanitizedOracleSummary
  readonly unexpectedGatewayRequests?: SanitizedGatewayRequest[]
  readonly cleanupCategory?: PackagedSmokeFailureCategory
}

export interface HostExitSummary {
  readonly exitCode?: number | null
  readonly signal?: 'SIGTERM' | 'SIGKILL' | null
  readonly expected?: boolean
  readonly acknowledged?: boolean
  readonly escalated: boolean
  readonly startMs?: number
  readonly disposeMs?: number
  readonly completeMs?: number
  readonly termMs?: number
  readonly killMs?: number
  readonly closeMs?: number
}

// Capture before spawn. A restarted Electron can reuse its predecessor's PID,
// and log file order is not a reliable ordering of desktop launches.
export function existingPackagedRuns(home: string): ReadonlySet<string> {
  const ids = new Set<string>()
  readDiagnosticsSummary(home, {
    onEntry(entry) {
      if (typeof entry.runId === 'string' && entry.runId) ids.add(entry.runId)
    },
  })
  return ids
}

export function summarizeHostExit(
  entries: DiagnosticsEntry[],
  mainPid: number,
  priorRuns: ReadonlySet<string>,
): HostExitSummary | undefined {
  const starts = entries.filter(e => e.source === 'electron' && e.event === 'run.start' && e.pid === mainPid
    && typeof e.runId === 'string' && e.runId && !priorRuns.has(e.runId))
  const [run] = starts
  if (starts.length !== 1 || !run) return
  const ordered = entries.filter(e => e.runId === run.runId && Number.isSafeInteger(e.sequence))
    .sort((a, b) => a.sequence! - b.sequence!)
  const spawn = ordered.findLast(e => e.source === 'host.process' && e.event === 'spawn')
  if (!spawn || !Number.isSafeInteger(spawn.pid)) return
  const events = ordered.filter(e => e.pid === spawn.pid && e.sequence! > spawn.sequence!)
  const exit = events.find(e => e.source === 'host.process' && e.event === 'exit')
  const request = events.findLast(e => e.source === 'host.process' && e.event === 'shutdown.request')
  if (!exit && !request) return
  function sinceRequest(source: string, event: string, signal?: string): number | undefined {
    if (!request?.time) return
    const entry = events.find(e => e.sequence! > request.sequence! && e.source === source && e.event === event
      && (!signal || e.fields?.signal === signal))
    const ms = Date.parse(entry?.time ?? '') - Date.parse(request.time)
    return ms >= 0 && ms <= 60_000 ? ms : undefined
  }
  const { exitCode, signal, expected, acknowledged } = exit?.fields ?? {}
  return {
    exitCode: exitCode === null || (typeof exitCode === 'number' && Number.isInteger(exitCode)
      && exitCode >= -2147483648 && exitCode <= 4294967295) ? exitCode : undefined,
    signal: signal === null || signal === 'SIGTERM' || signal === 'SIGKILL' ? signal : undefined,
    expected: typeof expected === 'boolean' ? expected : undefined,
    acknowledged: typeof acknowledged === 'boolean' ? acknowledged : undefined,
    escalated: events.some(e => e.source === 'host.process' && e.event === 'shutdown.escalate'),
    startMs: sinceRequest('host', 'shutdown.start'),
    disposeMs: sinceRequest('host', 'shutdown.dispose'),
    completeMs: sinceRequest('host', 'shutdown.complete'),
    termMs: sinceRequest('host.process', 'shutdown.escalate', 'SIGTERM'),
    killMs: sinceRequest('host.process', 'shutdown.escalate', 'SIGKILL'),
    closeMs: sinceRequest('host.process', 'exit'),
  }
}

export function packagedDiagnostics(home: string, mainPid: number | undefined, priorRuns: ReadonlySet<string>) {
  let hostExit: HostExitSummary | undefined
  return {
    get hostExit() {
      // Process cleanup can fail before the regular diagnostics check. A failed
      // fallback read must preserve the original shutdown error.
      if (!hostExit && mainPid !== undefined) {
        try { this.read() } catch { return undefined }
      }
      return hostExit
    },
    read(allowedPatterns?: readonly RegExp[]): DiagnosticsSummary {
      const lifecycle: DiagnosticsEntry[] = []
      const summary = readDiagnosticsSummary(home, {
        allowedPatterns,
        onEntry(entry) {
          if ((entry.source === 'electron' && entry.event === 'run.start')
            || (entry.source === 'host' && typeof entry.event === 'string' && entry.event.startsWith('shutdown.'))
            || entry.source === 'host.process') lifecycle.push(entry)
        },
      })
      hostExit = mainPid === undefined ? undefined : summarizeHostExit(lifecycle, mainPid, priorRuns)
      return summary
    },
  }
}

export function assertCleanHostExit(exit: HostExitSummary | undefined, quitElapsedMs?: number): void {
  if (!exit?.expected || !exit.acknowledged || exit.exitCode !== 0 || exit.signal !== null
    || exit.escalated || exit.closeMs === undefined) {
    throw new PackagedSmokeFailureError('host-shutdown', { quitElapsedMs })
  }
}

export interface PackagedOnboardingFailure {
  readonly step: 'preview' | 'guide' | 'skip' | 'rail' | 'dismissed'
  readonly visible: string[] | null
  readonly catalogRequested: boolean
  readonly pageErrors?: SanitizedPageErrorClass[]
  readonly consoleErrors?: SanitizedConsoleErrorClass[]
  readonly requestErrors?: SanitizedRequestFailureClass[]
  readonly httpErrors?: number
}

export interface PackagedProfileAttemptTiming {
  readonly onboarding?: PackagedOnboardingFailure
  readonly hostExit?: HostExitSummary
  readonly profile: string
  readonly boot: 'first' | 'restart'
  readonly status: 'passed' | 'failed'
  readonly failedStage?: string
  readonly totalMs: number
  readonly stageMs: Record<string, number>
  readonly quitElapsedMs?: number
}

export class PackagedSmokeFailureError extends Error {
  readonly category: PackagedSmokeFailureCategory
  readonly detail: PackagedSmokeFailureDetail

  constructor(
    category: PackagedSmokeFailureCategory,
    detail: Omit<PackagedSmokeFailureDetail, 'category'> = {},
    cause?: unknown,
  ) {
    const fullDetail: PackagedSmokeFailureDetail = { ...detail, category }
    super(`Packaged smoke failed (${formatSanitizedFailureSummary(fullDetail)})`, { cause })
    this.name = 'PackagedSmokeFailureError'
    this.category = category
    this.detail = fullDetail
  }
}

const ALLOWED_HTTP_METHODS = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
])

const CANONICAL_PROCESS_NAMES: Array<[RegExp, string]> = [
  [/^omnimux[\s._-]*helper[\s._-]*(?:renderer|\(renderer\))$/i, 'omnimux-helper-renderer'],
  [/^omnimux[\s._-]*helper[\s._-]*(?:gpu|\(gpu\))$/i, 'omnimux-helper-gpu'],
  [/^omnimux[\s._-]*helper[\s._-]*(?:plugin|\(plugin\))$/i, 'omnimux-helper-plugin'],
  [/^omnimux[\s._-]*helper[\s._-]*(?:alerts|\(alerts\))$/i, 'omnimux-helper-alerts'],
  [/^omnimux[\s._-]*helper$/i, 'omnimux-helper'],
  [/^omnimux[\s._-]*hub$/i, 'omnimux-hub'],
  [/^omnimux$/i, 'omnimux'],
  [/^deepseek[\s._-]*harness$/i, 'deepseek-harness'],
  [/^electron(?:\s*helper(?:\s*\([^)]+\))?)?$/i, 'electron'],
  [/^chromium(?:\s*helper)?$/i, 'chromium'],
  [/^esbuild$/i, 'esbuild'],
  [/^node$/i, 'node'],
  [/^npm$/i, 'npm'],
  [/^pnpm$/i, 'pnpm'],
  [/^yarn$/i, 'yarn'],
  [/^python(?:\d+(?:\.\d+)*)?$/i, 'python'],
  [/^uv$/i, 'uv'],
  [/^rg$|^ripgrep$/i, 'rg'],
  [/^git$/i, 'git'],
  [/^conhost$/i, 'conhost'],
  [/^powershell$|^pwsh$/i, 'powershell'],
  [/^cmd$/i, 'cmd'],
  [/^(?:chrome[_-])?crashpad(?:[_-]handler)?$/i, 'crashpad'],
]

const PATH_LIKE_SEGMENT_REJECT = /^(?:users|home|var|tmp|private|opt|volumes|etc|usr|appdata|program\s*files|programdata|runneradmin|runner|[a-z]:)$/i
const UUID_SEGMENT_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX_OR_DIGITS_SEGMENT_PATTERN = /^(?:\d+|[0-9a-f]{16,})$/i
const SECRET_OR_TOKEN_SEGMENT_PATTERN = /^(?:sk-|rk-|pk-|gh[pousr]_|glpat-|eyJ[a-z0-9_-]{6,})|[=@]/i
const SAFE_PATH_SEGMENT_PATTERN = /^[a-z0-9._-]+$/i
const SAFE_DIAGNOSTIC_IDENTIFIER_PATTERN = /^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/i
const DISALLOWED_DIAGNOSTIC_PREFIX = /^(?:[a-z]:|https?:|file:|data:|blob:|ws:|wss:|devtools:|chrome-extension:|app:|\/Users\/|\/home\/|\\\\)/i
const DISALLOWED_DIAGNOSTIC_DOMAIN_OR_IP = /(?:(?:^|[^0-9])\d{1,3}(?:\.\d{1,3}){3}(?:$|[^0-9])|(?:^|\.)\d+(?:\.\d+)+(?:\.|$)|\.(?:corp|internal|local|invalid|localhost|com|net|org|io|dev|ai)(?:$|\.)|:\d)/i

function sanitizeHttpMethod(method: string): string {
  const normalized = method.trim().toUpperCase()
  return ALLOWED_HTTP_METHODS.has(normalized) ? normalized : 'OTHER'
}

function dedupeCap(values: readonly string[], limit = MAX_DETAIL_ITEMS): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value)
      out.push(value)
      if (out.length >= limit) break
    }
  }
  return out
}

export function sanitizeProcessName(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return 'other'

  // Unwrap macOS `sandbox-pid:<pid> (<cmd ...>)` format, `<pid>:` prefix, or ` (pid=<pid>)` suffix.
  let unwrapped = trimmed
  const sandboxMatch = trimmed.match(/^sandbox-pid:\d+\s*\((.+)\)$/i)
  if (sandboxMatch?.[1]) {
    unwrapped = sandboxMatch[1]
  }
  const withoutPid = unwrapped
    .replace(/^\d+:\s*/, '')
    .replace(/\s*\(pid=\d+\)\s*$/i, '')
    .trim()
  let token = withoutPid.replace(/^["']/, '')
  const quotedEnd = withoutPid.startsWith('"') ? withoutPid.indexOf('"', 1) : -1
  if (quotedEnd > 1) {
    token = withoutPid.slice(1, quotedEnd)
  } else {
    const exeMatch = token.match(/^(.+?\.(?:exe|app|bin))(?:\s+|$)/i)
    if (exeMatch?.[1]) {
      token = exeMatch[1]
    } else {
      const cliFlagIdx = token.search(/\s+--?[a-z0-9]/i)
      if (cliFlagIdx > 0) {
        token = token.slice(0, cliFlagIdx)
      }
    }
  }

  const parts = token.split(/[/\\]/).filter(Boolean)
  let base = parts.at(-1) ?? token
  // Mac bundles may pass .../Foo.app/Contents/MacOS/Foo or just Foo.app
  if (/^Contents$/i.test(base) && parts.length >= 2) {
    base = parts.at(-2) ?? base
  }
  base = base.replace(/\.(?:exe|app|bin)$/i, '').trim()

  for (const [pattern, canonical] of CANONICAL_PROCESS_NAMES) {
    if (pattern.test(base)) return canonical
  }

  // Fallback check if whitespace args followed an unquoted bare command name.
  const firstWord = base.split(/\s+/)[0]?.replace(/\.(?:exe|app|bin)$/i, '') ?? ''
  for (const [pattern, canonical] of CANONICAL_PROCESS_NAMES) {
    if (pattern.test(firstWord)) return canonical
  }

  return 'other'
}

export function sanitizeUrlForDiagnostic(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return '[empty-url]'
  if (/^file:/i.test(trimmed)) return '[file-url]'
  if (trimmed.includes('\\')) return '[redacted-path]'

  const collapsed = trimmed.startsWith('///') ? trimmed.replace(/^\/{3,}/, '/') : trimmed
  if (/^(?:[a-z]:[/\\]|\\\\|\/Users\/|\/home\/)/i.test(collapsed)) {
    return '[redacted-path]'
  }

  let pathname: string | undefined
  if (collapsed.startsWith('/') && !collapsed.startsWith('//')) {
    const qIdx = collapsed.search(/[?#]/)
    pathname = qIdx === -1 ? collapsed : collapsed.slice(0, qIdx)
  } else {
    let parsed: URL
    try {
      parsed = collapsed.startsWith('//') ? new URL(`http:${collapsed}`) : new URL(collapsed)
    } catch {
      return '[unknown-url]'
    }
    const proto = parsed.protocol.toLowerCase()
    if (proto === 'file:') return '[file-url]'
    if (proto === 'data:') return '[data-url]'
    if (proto === 'blob:') return '[blob-url]'
    if (proto !== 'http:' && proto !== 'https:' && proto !== 'ws:' && proto !== 'wss:') {
      return `[${proto.slice(0, -1)}-url]`
    }
    if (PATH_LIKE_SEGMENT_REJECT.test(parsed.hostname)) {
      return '[redacted-path]'
    }
    pathname = parsed.pathname
  }

  const rawSegments = pathname.split('/').filter(Boolean)
  if (rawSegments.length === 0) return '/'

  if (rawSegments.some(seg => PATH_LIKE_SEGMENT_REJECT.test(seg))) {
    return '[redacted-path]'
  }

  const sanitizedSegments: string[] = []
  for (const seg of rawSegments.slice(0, MAX_URL_PATH_SEGMENTS)) {
    if (UUID_SEGMENT_PATTERN.test(seg) || HEX_OR_DIGITS_SEGMENT_PATTERN.test(seg)) {
      sanitizedSegments.push(':id')
    } else if (
      SECRET_OR_TOKEN_SEGMENT_PATTERN.test(seg) ||
      seg.length > 36 ||
      !SAFE_PATH_SEGMENT_PATTERN.test(seg)
    ) {
      sanitizedSegments.push(':redacted')
    } else {
      sanitizedSegments.push(seg)
    }
  }

  let result = `/${sanitizedSegments.join('/')}`
  if (rawSegments.length > MAX_URL_PATH_SEGMENTS) {
    result += '/:more'
  }
  return result.length > MAX_URL_PATH_LENGTH
    ? result.slice(0, MAX_URL_PATH_LENGTH)
    : result
}

export function classifyConsoleError(text: string): SanitizedConsoleErrorClass {
  if (/ResizeObserver\s+loop/i.test(text)) return 'resize-observer'
  if (/status of [45]\d{2}|Failed to load resource/i.test(text)) return 'http-status-error'
  if (/Unhandled(?:Promise)?Rejection|Unhandled rejection/i.test(text)) return 'unhandled-rejection'
  if (/Uncaught\s+(?:Error|TypeError|ReferenceError|SyntaxError|RangeError)/i.test(text)) return 'uncaught-exception'
  if (/Content Security Policy|CSP|CORS|Cross-Origin/i.test(text)) return 'security-policy'
  if (/ERR_|ECONNREFUSED|ECONNRESET|ETIMEDOUT|net::|Failed to fetch|NetworkError/i.test(text)) return 'network-error'
  if (/ipc|invoke|contextBridge/i.test(text)) return 'ipc-error'
  if (/React|hydration|Minified React error/i.test(text)) return 'react-error'
  return 'other'
}

export function classifyPageError(text: string): SanitizedPageErrorClass {
  if (/ResizeObserver\s+loop/i.test(text)) return 'resize-observer'
  if (/ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|ERR_MODULE_NOT_FOUND/i.test(text)) {
    return 'chunk-or-module-load'
  }
  if (/\bTypeError\b/.test(text)) return 'type-error'
  if (/\bReferenceError\b/.test(text)) return 'reference-error'
  if (/\bSyntaxError\b/.test(text)) return 'syntax-error'
  if (/\bRangeError\b/.test(text)) return 'range-error'
  if (/DOMException|NotFoundError|InvalidStateError|HierarchyRequestError/i.test(text)) return 'dom-error'
  if (/NetworkError|Failed to fetch|ERR_CONNECTION|ECONN/i.test(text)) return 'network-error'
  if (/ipc|contextBridge/i.test(text)) return 'ipc-error'
  return 'other'
}

export function classifyRequestFailure(errorText: string): SanitizedRequestFailureClass {
  if (/ERR_ABORTED|NS_BINDING_ABORTED|ABORT_ERR/i.test(errorText)) return 'aborted'
  if (/ERR_CONNECTION_REFUSED|ECONNREFUSED/i.test(errorText)) return 'connection-refused'
  if (/ERR_CONNECTION_RESET|ECONNRESET/i.test(errorText)) return 'connection-reset'
  if (/ERR_TIMED_OUT|ETIMEDOUT|Timed?\s*out/i.test(errorText)) return 'timed-out'
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND/i.test(errorText)) return 'name-not-resolved'
  if (/ERR_CERT_|ERR_SSL_|CERT_|SSL|TLS/i.test(errorText)) return 'tls-error'
  return 'other'
}

function summarizeHttpRecords(records: readonly HttpServerErrorRecord[]): SanitizedHttpErrorSummary[] {
  return records.slice(0, MAX_DETAIL_ITEMS).map(record => ({
    method: sanitizeHttpMethod(record.method),
    status: record.status,
    path: sanitizeUrlForDiagnostic(record.url),
  }))
}

function summarizeRequestFailures(records: readonly RequestFailureRecord[]): SanitizedRequestFailureSummary[] {
  return records.slice(0, MAX_DETAIL_ITEMS).map(record => ({
    method: sanitizeHttpMethod(record.method),
    path: sanitizeUrlForDiagnostic(record.url),
    errorClass: classifyRequestFailure(record.errorText),
  }))
}

export function summarizeRuntimeOracle(oracle: RuntimeOracle): SanitizedOracleSummary {
  return {
    pageErrorCount: oracle.pageErrors.length,
    pageErrorClasses: oracle.pageErrors.slice(0, MAX_DETAIL_ITEMS).map(classifyPageError),
    consoleErrorCount: oracle.consoleErrors.length,
    consoleErrorClasses: oracle.consoleErrors.slice(0, MAX_DETAIL_ITEMS).map(classifyConsoleError),
    httpServerErrorCount: oracle.httpServerErrors.length,
    httpServerErrors: summarizeHttpRecords(oracle.httpServerErrors),
    httpClientErrorCount: oracle.httpClientErrors.length,
    httpClientErrors: summarizeHttpRecords(oracle.httpClientErrors),
    failedRequestCount: oracle.failedRequests.length,
    failedRequests: summarizeRequestFailures(oracle.failedRequests),
  }
}

export function hasOracleIssues(summary: SanitizedOracleSummary): boolean {
  return (
    summary.pageErrorCount > 0 ||
    summary.consoleErrorCount > 0 ||
    summary.httpServerErrorCount > 0 ||
    summary.httpClientErrorCount > 0 ||
    summary.failedRequestCount > 0
  )
}

function sanitizeDiagnosticLevel(level: unknown): SanitizedDiagnosticLevel {
  if (typeof level !== 'string') return 'unknown'
  const normalized = level.trim().toLowerCase()
  if (
    normalized === 'fatal' ||
    normalized === 'error' ||
    normalized === 'warn' ||
    normalized === 'info' ||
    normalized === 'debug'
  ) {
    return normalized
  }
  return 'unknown'
}

function sanitizeDiagnosticIdentifier(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return 'unknown'
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLen) return 'unknown'
  if (DISALLOWED_DIAGNOSTIC_PREFIX.test(trimmed)) return 'unknown'
  if (DISALLOWED_DIAGNOSTIC_DOMAIN_OR_IP.test(trimmed)) return 'unknown'
  if (trimmed.includes('\\') || trimmed.includes('/') || trimmed.includes('..')) return 'unknown'
  if (!SAFE_DIAGNOSTIC_IDENTIFIER_PATTERN.test(trimmed)) return 'unknown'
  const segments = trimmed.split('.')
  if (segments.some(seg => PATH_LIKE_SEGMENT_REJECT.test(seg) || SECRET_OR_TOKEN_SEGMENT_PATTERN.test(seg))) {
    return 'unknown'
  }
  return trimmed
}

function classifyDiagnosticReason(reason: string): SanitizedDiagnosticReason {
  const lower = reason.toLowerCase()
  if (lower.includes('level')) return 'entry-level'
  if (lower.includes('critical') || lower.includes('pattern')) return 'critical-message-pattern'
  if (lower.includes('error')) return 'error-field'
  return 'other'
}

function extractSafeHttpStatus(entry: DiagnosticsEntry): number | undefined {
  const fields = entry.fields
  if (!fields || typeof fields !== 'object') return undefined
  for (const key of ['status', 'statusCode', 'httpStatus'] as const) {
    const candidate = fields[key]
    if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 100 && candidate <= 599) {
      return candidate
    }
  }
  return undefined
}

export function sanitizeDiagnosticMatch(match: DiagnosticsErrorMatch): SanitizedDiagnosticEvent {
  const status = extractSafeHttpStatus(match.entry)
  return {
    level: sanitizeDiagnosticLevel(match.entry.level),
    source: sanitizeDiagnosticIdentifier(match.entry.source, 48),
    event: sanitizeDiagnosticIdentifier(match.entry.event, 64),
    reason: classifyDiagnosticReason(match.reason),
    ...(status !== undefined ? { status } : {}),
  }
}

export function summarizeDiagnosticsErrors(summary: DiagnosticsSummary): SanitizedDiagnosticEvent[] {
  return summary.errors.slice(0, MAX_DETAIL_ITEMS).map(sanitizeDiagnosticMatch)
}

export function summarizeGatewayRequests(
  requests: readonly RecordedGatewayRequest[],
): SanitizedGatewayRequest[] {
  return requests.slice(0, MAX_DETAIL_ITEMS).map(request => ({
    method: sanitizeHttpMethod(request.method),
    path: sanitizeUrlForDiagnostic(request.url || request.pathname),
  }))
}

export function sanitizeSurvivingProcessNames(names: readonly string[]): string[] {
  return dedupeCap(names.map(sanitizeProcessName))
}

function classifyNonDiagnosticError(error: unknown): PackagedSmokeFailureDetail {
  if (error && typeof error === 'object') {
    const errObj = error as { name?: unknown; code?: unknown; message?: unknown }
    const name = typeof errObj.name === 'string' ? errObj.name : ''
    const code = typeof errObj.code === 'string' ? errObj.code : ''
    const message = typeof errObj.message === 'string' ? errObj.message : ''
    if (name === 'TimeoutError' || code === 'ETIMEDOUT' || /timed?\s*out|Timeout\s+\d+ms\s+exceeded/i.test(message)) {
      return { category: 'stage-timeout' }
    }
    if (name === 'AssertionError' || code === 'ERR_ASSERTION') {
      return { category: 'stage-assertion' }
    }
  }
  return { category: 'unknown' }
}

export function classifyPackagedSmokeError(error: unknown, depth = 0): PackagedSmokeFailureDetail {
  if (depth > 8 || error == null) {
    return { category: 'unknown' }
  }

  if (error instanceof PackagedSmokeFailureError) {
    return error.detail
  }

  if (error instanceof AggregateError && error.errors.length > 0) {
    const primary = classifyPackagedSmokeError(error.errors[0], depth + 1)
    if (error.errors.length > 1) {
      const secondary = classifyPackagedSmokeError(error.errors[1], depth + 1)
      return {
        exitCode: secondary.exitCode,
        quitElapsedMs: secondary.quitElapsedMs,
        forcedProcessNames: secondary.forcedProcessNames,
        survivingProcessNames: secondary.survivingProcessNames,
        orphanProcessNames: secondary.orphanProcessNames,
        ...primary,
        cleanupCategory: primary.cleanupCategory ?? secondary.category,
      }
    }
    return primary
  }

  if (error instanceof Error && error.cause !== undefined) {
    const causeDetail = classifyPackagedSmokeError(error.cause, depth + 1)
    if (causeDetail.category !== 'unknown' || causeDetail.cleanupCategory !== undefined) {
      return causeDetail
    }
  }

  return classifyNonDiagnosticError(error)
}

export function formatSanitizedFailureSummary(detail: PackagedSmokeFailureDetail): string {
  const parts: string[] = [detail.category]

  if (detail.exitCode !== undefined) {
    parts.push(`exitCode=${String(detail.exitCode)}`)
  }
  if (detail.quitElapsedMs !== undefined) {
    parts.push(`quitElapsedMs=${String(Math.round(detail.quitElapsedMs))}`)
  }
  if (detail.forcedProcessNames?.length) {
    parts.push(`forced=[${detail.forcedProcessNames.join(',')}]`)
  }
  if (detail.survivingProcessNames && detail.survivingProcessNames.length > 0) {
    parts.push(`procs=[${detail.survivingProcessNames.join(',')}]`)
  }
  if (detail.orphanProcessNames && detail.orphanProcessNames.length > 0) {
    parts.push(`orphans=[${detail.orphanProcessNames.join(',')}]`)
  }
  if (detail.diagnosticsTotalEntries !== undefined) {
    parts.push(`diagEntries=${String(detail.diagnosticsTotalEntries)}`)
  }
  if (detail.diagnosticEvents && detail.diagnosticEvents.length > 0) {
    const eventTags = detail.diagnosticEvents
      .slice(0, 4)
      .map(ev => `${ev.source}:${ev.event}:${ev.level}${ev.status !== undefined ? `:${String(ev.status)}` : ''}`)
    parts.push(`diagEvents=[${eventTags.join(',')}]`)
  }
  if (detail.oracle && hasOracleIssues(detail.oracle)) {
    const o = detail.oracle
    const oracleTags: string[] = []
    if (o.pageErrorCount > 0) oracleTags.push(`page:${String(o.pageErrorCount)}(${o.pageErrorClasses.slice(0, 3).join(',')})`)
    if (o.consoleErrorCount > 0) oracleTags.push(`console:${String(o.consoleErrorCount)}(${o.consoleErrorClasses.slice(0, 3).join(',')})`)
    if (o.httpServerErrorCount > 0) {
      oracleTags.push(`http5xx:${String(o.httpServerErrorCount)}(${o.httpServerErrors.slice(0, 3).map(e => `${e.method}:${e.path}:${String(e.status)}`).join(',')})`)
    }
    if (o.httpClientErrorCount > 0) {
      oracleTags.push(`http4xx:${String(o.httpClientErrorCount)}(${o.httpClientErrors.slice(0, 3).map(e => `${e.method}:${e.path}:${String(e.status)}`).join(',')})`)
    }
    if (o.failedRequestCount > 0) {
      oracleTags.push(`net:${String(o.failedRequestCount)}(${o.failedRequests.slice(0, 3).map(r => `${r.method}:${r.path}:${r.errorClass}`).join(',')})`)
    }
    parts.push(`oracle=[${oracleTags.join(';')}]`)
  }
  if (detail.unexpectedGatewayRequests && detail.unexpectedGatewayRequests.length > 0) {
    const reqTags = detail.unexpectedGatewayRequests
      .slice(0, 4)
      .map(r => `${r.method}:${r.path}`)
    parts.push(`gateway=[${reqTags.join(',')}]`)
  }
  if (detail.cleanupCategory) {
    parts.push(`cleanup=${detail.cleanupCategory}`)
  }

  return parts.join(' ')
}

export interface CollectCloseContextOptions {
  readonly oracle?: RuntimeOracle
  readonly skipOracle?: boolean
  readonly skipDiagnostics?: boolean
  readonly readDiagnostics?: () => DiagnosticsSummary
}

// No session is returned when launch fails. Read the current Host receipt only
// after the native cleanup has finished, including when that cleanup throws.
export async function failPackagedLaunch(
  error: unknown,
  child: { readonly exitCode: number | null },
  diagnostics: { readonly hostExit?: HostExitSummary },
  close: () => Promise<{ forced: boolean; quitElapsedMs: number; survivingProcessNames?: string[] }>,
): Promise<never> {
  const startedAt = Date.now()
  let failure = error
  let quitElapsedMs: number | undefined
  try {
    const result = await close()
    quitElapsedMs = result.quitElapsedMs
    assertCleanAppExit(child.exitCode, result, {})
  } catch (cleanupError) {
    failure = new AggregateError([error, cleanupError])
  }
  const detail = classifyPackagedSmokeError(failure)
  throw new PackagedSmokeFailureError(detail.category, {
    ...detail,
    exitCode: child.exitCode,
    quitElapsedMs: detail.quitElapsedMs ?? quitElapsedMs ?? Math.max(0, Date.now() - startedAt),
    hostExit: diagnostics.hostExit,
  }, failure)
}

/** An empty process list after forced cleanup is not a normal application exit. */
export function assertCleanAppExit(
  exitCode: number | null,
  result: { forced: boolean; quitElapsedMs: number; survivingProcessNames?: string[] },
  context: CollectCloseContextOptions,
): void {
  if (!result.forced && exitCode === 0) return
  throw new PackagedSmokeFailureError(result.forced ? 'forced-cleanup' : 'nonzero-exit', {
    quitElapsedMs: result.quitElapsedMs,
    exitCode,
    ...(result.forced ? { survivingProcessNames: result.survivingProcessNames } : {}),
    ...collectBestEffortCloseContext(context),
  })
}

export function collectBestEffortCloseContext(
  options: CollectCloseContextOptions,
): Pick<PackagedSmokeFailureDetail, 'oracle' | 'diagnosticsTotalEntries' | 'diagnosticEvents'> {
  let oracleSummary: SanitizedOracleSummary | undefined
  if (!options.skipOracle && options.oracle) {
    try {
      const candidate = summarizeRuntimeOracle(options.oracle)
      if (hasOracleIssues(candidate)) {
        oracleSummary = candidate
      }
    } catch {
      // Best-effort runtime oracle snapshot during failure classification.
    }
  }

  let diagnosticsTotalEntries: number | undefined
  let diagnosticEvents: SanitizedDiagnosticEvent[] | undefined
  if (!options.skipDiagnostics && options.readDiagnostics) {
    try {
      const summary = options.readDiagnostics()
      diagnosticsTotalEntries = summary.totalEntries
      if (summary.errors.length > 0) {
        diagnosticEvents = summarizeDiagnosticsErrors(summary)
      }
    } catch {
      // Diagnostics logs may be unavailable after partial launch or forced cleanup.
    }
  }

  return {
    ...(oracleSummary ? { oracle: oracleSummary } : {}),
    ...(diagnosticsTotalEntries !== undefined ? { diagnosticsTotalEntries } : {}),
    ...(diagnosticEvents ? { diagnosticEvents } : {}),
  }
}

export function assertSanitizedRuntimeOracle(
  oracle: RuntimeOracle,
  contextLabel?: string,
  quitElapsedMs?: number,
): void {
  try {
    oracle.assertClean(contextLabel)
  } catch (error) {
    throw new PackagedSmokeFailureError('runtime-oracle', {
      ...(quitElapsedMs !== undefined ? { quitElapsedMs } : {}),
      oracle: summarizeRuntimeOracle(oracle),
    }, error)
  }
}

export function assertSanitizedDiagnostics(
  readSummary: () => DiagnosticsSummary,
  options: {
    requireNonEmpty: boolean
    emptyPredicate?: (summary: DiagnosticsSummary) => boolean
    quitElapsedMs?: number
  },
): DiagnosticsSummary {
  const summary = readSummary()
  const isEmpty = options.emptyPredicate
    ? options.emptyPredicate(summary)
    : summary.totalEntries === 0 || summary.logFiles.length === 0
  if (options.requireNonEmpty && isEmpty) {
    throw new PackagedSmokeFailureError('diagnostics-empty', {
      ...(options.quitElapsedMs !== undefined ? { quitElapsedMs: options.quitElapsedMs } : {}),
      diagnosticsTotalEntries: summary.totalEntries,
    })
  }
  if (summary.errors.length > 0) {
    throw new PackagedSmokeFailureError('diagnostics-errors', {
      ...(options.quitElapsedMs !== undefined ? { quitElapsedMs: options.quitElapsedMs } : {}),
      diagnosticsTotalEntries: summary.totalEntries,
      diagnosticEvents: summarizeDiagnosticsErrors(summary),
    })
  }
  return summary
}
