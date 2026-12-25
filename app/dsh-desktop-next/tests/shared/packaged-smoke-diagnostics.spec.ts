import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isPackagedMacAppTarget, waitForPackagedMacExit } from '../../e2e/support/packaged-mac-harness.ts'
import { waitForPackagedHostReady } from '../../e2e/support/packaged-host-ready.ts'
import * as harness from '../../e2e/support/electron-harness.ts'
import { DesktopDiagnostics } from '../../src/diagnostics.ts'
import {
  PackagedProfileSmokeError,
  runPackagedProfileSmoke,
} from '../../e2e/support/packaged-profile-smoke.ts'
import {
  PackagedSmokeFailureError,
  assertCleanAppExit,
  assertCleanHostExit,
  assertSanitizedDiagnostics,
  assertSanitizedRuntimeOracle,
  classifyConsoleError,
  classifyPackagedSmokeError,
  classifyPageError,
  classifyRequestFailure,
  collectBestEffortCloseContext,
  formatSanitizedFailureSummary,
  existingPackagedRuns,
  packagedDiagnostics,
  sanitizeProcessName,
  sanitizeSurvivingProcessNames,
  sanitizeUrlForDiagnostic,
  summarizeDiagnosticsErrors,
  summarizeHostExit,
  summarizeGatewayRequests,
  summarizeRuntimeOracle,
} from '../../e2e/support/packaged-smoke-diagnostics.ts'
import type { DiagnosticsSummary, RuntimeOracle } from '../../e2e/support/runtime-oracle.ts'
import { ScriptedGateway, type RecordedGatewayRequest } from '../../e2e/support/scripted-gateway.ts'

function createFakeOracle(overrides: Partial<RuntimeOracle> = {}, assertError?: Error): RuntimeOracle {
  return {
    pageErrors: [],
    consoleErrors: [],
    httpServerErrors: [],
    httpClientErrors: [],
    failedRequests: [],
    clear: vi.fn(),
    detach: vi.fn(),
    assertClean: vi.fn(() => {
      if (assertError) throw assertError
    }),
    ...overrides,
  }
}

describe('packaged smoke diagnostics', () => {
  it('sanitizes process names using a strict basename allowlist', () => {
    expect(sanitizeProcessName('"C:\\Users\\tester\\AppData\\Local\\Programs\\OmniMux\\OmniMux.exe" --type=renderer'))
      .toBe('omnimux')
    expect(sanitizeProcessName('C:\\Program Files (x86)\\OmniMux\\OmniMux Helper (GPU).exe'))
      .toBe('omnimux-helper-gpu')
    expect(sanitizeProcessName('/Users/alice/Applications/OmniMux.app/Contents/MacOS/OmniMux Helper (Renderer)'))
      .toBe('omnimux-helper-renderer')
    expect(sanitizeProcessName('1234: /private/tmp/OmniMux.app/Contents/Frameworks/OmniMux Helper (Plugin).app/Contents/MacOS/OmniMux Helper (Plugin)'))
      .toBe('omnimux-helper-plugin')
    expect(sanitizeProcessName('OmniMux (pid=4567)')).toBe('omnimux')
    expect(sanitizeProcessName('sandbox-pid:1234 (/var/tmp/OmniMux.app/Contents/Frameworks/OmniMux Helper (Renderer).app/Contents/MacOS/OmniMux Helper (Renderer) --type=renderer --user-data-dir=/var/foo)'))
      .toBe('omnimux-helper-renderer')
    expect(sanitizeProcessName('/opt/custom/secret-runner-tool --token=xyz')).toBe('other')
    expect(sanitizeProcessName('chrome_crashpad_handler')).toBe('crashpad')
    expect(sanitizeSurvivingProcessNames([
      'C:\\Users\\demo\\AppData\\OmniMux.exe',
      '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
      'C:\\Windows\\System32\\conhost.exe',
      'unknown-binary',
    ])).toEqual(['omnimux', 'conhost', 'other'])
  })

  it('strips hosts, ports, queries, paths, UUIDs, and tokens from URLs', () => {
    const runnerAdminHomeSegment = ['home', 'runneradmin'].join('/')
    expect(sanitizeUrlForDiagnostic('http://127.0.0.1:49152/omnimux/workbench/viewport?secret=123#frag'))
      .toBe('/omnimux/workbench/viewport')
    expect(sanitizeUrlForDiagnostic('https://internal.example.invalid:8443/v1/sessions/123e4567-e89b-12d3-a456-426614174000/runs/987654321/sk-live_secret_token?apiKey=abc'))
      .toBe('/v1/sessions/:id/runs/:id/:redacted')
    expect(sanitizeUrlForDiagnostic('//internal.corp/secret')).toBe('/secret')
    expect(sanitizeUrlForDiagnostic('//127.0.0.1/secret')).toBe('/secret')
    expect(sanitizeUrlForDiagnostic('//Users/alice/secret')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('///Users/alice/secret')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('//home/alice/secret')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('///home/alice/secret')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('///var/folders/xx/secret')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('///etc/passwd')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('/\\Users/alice/secret')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('http://127.0.0.1:4555/\\Users/alice/secret')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('http://127.0.0.1:49152/api/files/Users/alice/doc')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic(`http://127.0.0.1:49152/open/${runnerAdminHomeSegment}/app`)).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('/opt/runneradmin/secret')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('/Volumes/MacintoshHD/Users/alice')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('file:///Users/alice/Desktop/secret.txt')).toBe('[file-url]')
    expect(sanitizeUrlForDiagnostic('C:\\Users\\tester\\AppData\\Local\\Temp\\x.json')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('/Users/alice/secret')).toBe('[redacted-path]')
    expect(sanitizeUrlForDiagnostic('dsh-app://app/workbench')).toBe('[dsh-app-url]')
    expect(sanitizeUrlForDiagnostic('data:text/plain;base64,SGVsbG8=')).toBe('[data-url]')
    expect(sanitizeUrlForDiagnostic('blob:http://127.0.0.1:4555/123e4567')).toBe('[blob-url]')
    expect(sanitizeUrlForDiagnostic('http://127.0.0.1:4555/a/b/c/d/e/f/g/h/i/j')).toBe('/a/b/c/d/e/f/g/h/:more')
    expect(sanitizeUrlForDiagnostic('http://127.0.0.1:4555/abcdefghijklmnopqrstuvwxyz01234567890')).toBe('/:redacted')
    expect(sanitizeUrlForDiagnostic(`http://127.0.0.1:4555/${'seg012345678901234/'.repeat(8)}`.slice(0, -1)).length).toBeLessThanOrEqual(128)
    expect(sanitizeUrlForDiagnostic('not a url')).toBe('[unknown-url]')
  })

  it('classifies console, page, and network failures into closed enums', () => {
    expect(classifyConsoleError('ResizeObserver loop completed with undelivered notifications.')).toBe('resize-observer')
    expect(classifyConsoleError('Failed to load resource: the server responded with a status of 403 (Forbidden)')).toBe('http-status-error')
    expect(classifyConsoleError('Uncaught TypeError: Cannot read properties of undefined')).toBe('uncaught-exception')
    expect(classifyConsoleError('UnhandledPromiseRejection in worker')).toBe('unhandled-rejection')
    expect(classifyConsoleError('Refused to load script due to Content Security Policy')).toBe('security-policy')
    expect(classifyConsoleError('net::ERR_CONNECTION_REFUSED')).toBe('network-error')
    expect(classifyConsoleError('ipc invoke failed')).toBe('ipc-error')
    expect(classifyConsoleError('Minified React error #185')).toBe('react-error')
    expect(classifyConsoleError('something unexpected')).toBe('other')

    expect(classifyPageError('TypeError: window.desktopNext is undefined')).toBe('type-error')
    expect(classifyPageError('ReferenceError: foo is not defined')).toBe('reference-error')
    expect(classifyPageError('SyntaxError: Unexpected token')).toBe('syntax-error')
    expect(classifyPageError('RangeError: Maximum call stack size exceeded')).toBe('range-error')
    expect(classifyPageError('DOMException: The operation is insecure')).toBe('dom-error')
    expect(classifyPageError('ChunkLoadError: Loading chunk 12 failed')).toBe('chunk-or-module-load')
    expect(classifyPageError('ResizeObserver loop limit exceeded')).toBe('resize-observer')
    expect(classifyPageError('NetworkError when attempting to fetch resource')).toBe('network-error')
    expect(classifyPageError('contextBridge call failed')).toBe('ipc-error')
    expect(classifyPageError('custom failure')).toBe('other')

    expect(classifyRequestFailure('net::ERR_ABORTED')).toBe('aborted')
    expect(classifyRequestFailure('net::ERR_CONNECTION_REFUSED')).toBe('connection-refused')
    expect(classifyRequestFailure('net::ERR_CONNECTION_RESET')).toBe('connection-reset')
    expect(classifyRequestFailure('net::ERR_TIMED_OUT')).toBe('timed-out')
    expect(classifyRequestFailure('net::ERR_NAME_NOT_RESOLVED')).toBe('name-not-resolved')
    expect(classifyRequestFailure('net::ERR_CERT_AUTHORITY_INVALID')).toBe('tls-error')
    expect(classifyRequestFailure('weird socket fault')).toBe('other')
  })

  it('summarizes runtime oracle without leaking hosts, queries, or stack details', () => {
    const oracle = createFakeOracle({
      pageErrors: ['TypeError: bad property at C:\\Users\\tester\\app\\bundle.js:12:4'],
      consoleErrors: [
        'Failed to load resource: the server responded with a status of 403 at http://127.0.0.1:49999/omnimux/workbench/viewport?t=secret',
      ],
      httpClientErrors: [
        { method: 'post', url: 'http://127.0.0.1:49999/omnimux/workbench/viewport?t=secret', status: 403 },
      ],
      httpServerErrors: [
        { method: 'weird_method', url: 'https://internal.corp:9000/v1/runs/123456', status: 502 },
      ],
      failedRequests: [
        { method: 'GET', url: 'http://127.0.0.1:49999/api/models?token=abc', errorText: 'net::ERR_CONNECTION_REFUSED' },
      ],
    }, new Error('oracle dirty'))

    const summary = summarizeRuntimeOracle(oracle)
    expect(summary).toEqual({
      pageErrorCount: 1,
      pageErrorClasses: ['type-error'],
      consoleErrorCount: 1,
      consoleErrorClasses: ['http-status-error'],
      httpServerErrorCount: 1,
      httpServerErrors: [{ method: 'OTHER', status: 502, path: '/v1/runs/:id' }],
      httpClientErrorCount: 1,
      httpClientErrors: [{ method: 'POST', status: 403, path: '/omnimux/workbench/viewport' }],
      failedRequestCount: 1,
      failedRequests: [{ method: 'GET', path: '/api/models', errorClass: 'connection-refused' }],
    })

    let thrown: unknown
    try {
      assertSanitizedRuntimeOracle(oracle, 'fresh-first', 412)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(PackagedSmokeFailureError)
    const detail = classifyPackagedSmokeError(thrown)
    expect(detail.category).toBe('runtime-oracle')
    expect(detail.quitElapsedMs).toBe(412)
    expect(JSON.stringify(detail)).not.toMatch(/tester|secret|127\.0\.0\.1|internal\.corp/)
  })

  it('sanitizes diagnostics log entries and flags empty or error logs', () => {
    const diagSummary: DiagnosticsSummary = {
      logsDir: '/Users/alice/logs',
      logFiles: ['hub.jsonl'],
      totalEntries: 25,
      warnCount: 2,
      errors: [
        {
          file: 'hub.jsonl',
          line: 18,
          reason: 'level=error',
          entry: {
            level: 'ERROR',
            source: 'hub',
            event: 'http.request.failed',
            message: 'Request to C:\\Users\\tester\\secret failed with token=sk-secret',
            fields: { status: 403, secretPath: '/Users/alice/foo' },
          },
        },
        {
          file: 'renderer.jsonl',
          line: 9,
          reason: 'critical-pattern',
          entry: {
            level: 'fatal',
            source: 'C:\\Users\\tester\\bad.ts',
            event: 'https://internal.corp/secret?q=1',
            message: 'sensitive stack',
          },
        },
        {
          file: 'main.jsonl',
          line: 12,
          reason: 'level=error',
          entry: {
            level: 'error',
            source: 'dir/sub/secret.ts',
            event: 'subdir/private/leak',
            message: 'relative path should be dropped',
          },
        },
        {
          file: 'hub.jsonl',
          line: 20,
          reason: 'error-field',
          entry: {
            level: 'error',
            source: 'localhost:49152',
            event: 'gateway.internal.corp:8443',
          },
        },
        {
          file: 'hub.jsonl',
          line: 21,
          reason: 'error-field',
          entry: {
            level: 'error',
            source: 'http.127.0.0.1:49152',
            event: 'sk-live_secret_123',
          },
        },
        {
          file: 'hub.jsonl',
          line: 22,
          reason: 'error-field',
          entry: {
            level: 'error',
            source: 'gateway.internal.corp',
            event: 'host.127.0.0.1',
          },
        },
      ],
    }

    const sanitizedEvents = summarizeDiagnosticsErrors(diagSummary)
    expect(sanitizedEvents).toEqual([
      { level: 'error', source: 'hub', event: 'http.request.failed', reason: 'entry-level', status: 403 },
      { level: 'fatal', source: 'unknown', event: 'unknown', reason: 'critical-message-pattern' },
      { level: 'error', source: 'unknown', event: 'unknown', reason: 'entry-level' },
      { level: 'error', source: 'unknown', event: 'unknown', reason: 'error-field' },
      { level: 'error', source: 'unknown', event: 'unknown', reason: 'error-field' },
      { level: 'error', source: 'unknown', event: 'unknown', reason: 'error-field' },
    ])
    expect(JSON.stringify(sanitizedEvents)).not.toMatch(/tester|secret|internal\.corp|alice|127\.0\.0\.1|localhost|49152|8443|sk-live/)

    expect(() => assertSanitizedDiagnostics(() => diagSummary, { requireNonEmpty: true, quitElapsedMs: 250 }))
      .toThrow(PackagedSmokeFailureError)

    const emptySummary: DiagnosticsSummary = {
      logsDir: '/tmp/empty',
      logFiles: [],
      totalEntries: 0,
      warnCount: 0,
      errors: [],
    }
    let emptyThrown: unknown
    try {
      assertSanitizedDiagnostics(() => emptySummary, { requireNonEmpty: true, quitElapsedMs: 120 })
    } catch (error) {
      emptyThrown = error
    }
    expect(classifyPackagedSmokeError(emptyThrown)).toEqual({
      category: 'diagnostics-empty',
      quitElapsedMs: 120,
      diagnosticsTotalEntries: 0,
    })
  })

  it('collects best-effort oracle and diagnostics snapshots without overwriting primary errors', () => {
    const oracle = createFakeOracle({
      httpClientErrors: [{ method: 'POST', url: 'http://127.0.0.1:4555/omnimux/workbench/viewport', status: 403 }],
    })
    const context = collectBestEffortCloseContext({
      oracle,
      readDiagnostics: () => {
        throw new Error('EACCES /Users/alice/locked')
      },
    })
    expect(context.oracle?.httpClientErrors).toEqual([
      { method: 'POST', status: 403, path: '/omnimux/workbench/viewport' },
    ])
    expect(context.diagnosticEvents).toBeUndefined()
  })

  it('unwraps PackagedProfileSmokeError and AggregateError cleanup causes cleanly', () => {
    const primary = new PackagedSmokeFailureError('forced-cleanup', {
      quitElapsedMs: 18015,
      survivingProcessNames: ['omnimux', 'omnimux-helper'],
      diagnosticsTotalEntries: 44,
    })
    const cleanup = new PackagedSmokeFailureError('process-survived', {
      survivingProcessNames: ['omnimux'],
    })
    const wrapped = new PackagedProfileSmokeError(
      'fresh:first:shutdown-and-cleanup',
      new AggregateError([primary, cleanup]),
      [
        {
          profile: 'fresh',
          boot: 'first',
          status: 'failed',
          failedStage: 'shutdown',
          totalMs: 25100,
          stageMs: { launch: 4200, shutdown: 18500 },
          quitElapsedMs: 18015,
        },
      ],
    )

    const detail = classifyPackagedSmokeError(wrapped)
    expect(detail).toEqual({
      category: 'forced-cleanup',
      quitElapsedMs: 18015,
      survivingProcessNames: ['omnimux', 'omnimux-helper'],
      diagnosticsTotalEntries: 44,
      cleanupCategory: 'process-survived',
    })
    expect(formatSanitizedFailureSummary(detail)).toBe(
      'forced-cleanup quitElapsedMs=18015 procs=[omnimux,omnimux-helper] diagEntries=44 cleanup=process-survived',
    )

    let assertionError: unknown
    try {
      assert.equal(1, 2)
    } catch (err) {
      assertionError = err
    }
    expect(classifyPackagedSmokeError(new PackagedProfileSmokeError('fresh:first:more-menu', assertionError)))
      .toEqual({ category: 'stage-assertion' })

    const timeoutError = Object.assign(new Error('locator.waitFor: Timeout 45000ms exceeded'), { name: 'TimeoutError' })
    expect(classifyPackagedSmokeError(new PackagedProfileSmokeError('fresh:first:host-ready', timeoutError)))
      .toEqual({ category: 'stage-timeout' })

    const gatewayReq: RecordedGatewayRequest = {
      method: 'POST',
      url: 'http://127.0.0.1:41234/v1/unknown?secret=x',
      pathname: '/v1/unknown',
      headers: {},
      bodyText: '',
      bodyJson: null,
    }
    const gwError = new PackagedSmokeFailureError('scripted-gateway-unexpected', {
      quitElapsedMs: 325,
      unexpectedGatewayRequests: summarizeGatewayRequests([
        gatewayReq,
        {
          method: 'GET',
          url: '//Users/alice/secret',
          pathname: '/alice/secret',
          headers: {},
          bodyText: '',
          bodyJson: null,
        },
        {
          method: 'GET',
          url: '///Users/alice/secret',
          pathname: '/alice/secret',
          headers: {},
          bodyText: '',
          bodyJson: null,
        },
      ]),
    })
    expect(formatSanitizedFailureSummary(classifyPackagedSmokeError(gwError))).toBe(
      'scripted-gateway-unexpected quitElapsedMs=325 gateway=[POST:/v1/unknown,GET:[redacted-path],GET:[redacted-path]]',
    )

    // Preserve cleanupCategory even when the primary error classifies to 'unknown'.
    const unknownPrimaryWithCleanup = new PackagedProfileSmokeError(
      'fresh:first:host-ready-and-cleanup',
      new AggregateError([
        new Error('Custom target closed error with /Users/alice/secret'),
        new PackagedSmokeFailureError('orphan-processes', { orphanProcessNames: ['omnimux-helper-renderer'] }),
      ]),
    )
    expect(classifyPackagedSmokeError(unknownPrimaryWithCleanup)).toEqual({
      category: 'unknown',
      cleanupCategory: 'orphan-processes',
      orphanProcessNames: ['omnimux-helper-renderer'],
    })

    // Cover formatting of exitCode, orphanProcessNames, diagnosticEvents, and oracle fields.
    const richFormatted = formatSanitizedFailureSummary({
      category: 'orphan-processes',
      exitCode: 7,
      orphanProcessNames: ['omnimux', 'omnimux-helper-renderer'],
      diagnosticEvents: [
        { level: 'error', source: 'hub', event: 'http.failed', reason: 'entry-level', status: 403 },
      ],
      oracle: {
        pageErrorCount: 1,
        pageErrorClasses: ['type-error'],
        consoleErrorCount: 1,
        consoleErrorClasses: ['http-status-error'],
        httpServerErrorCount: 1,
        httpServerErrors: [{ method: 'GET', status: 500, path: '/v1/fail' }],
        httpClientErrorCount: 1,
        httpClientErrors: [{ method: 'POST', status: 403, path: '/omnimux/workbench/viewport' }],
        failedRequestCount: 1,
        failedRequests: [{ method: 'GET', path: '/api/pricing', errorClass: 'timed-out' }],
      },
    })
    expect(richFormatted).toBe(
      'orphan-processes exitCode=7 orphans=[omnimux,omnimux-helper-renderer] diagEvents=[hub:http.failed:error:403] oracle=[page:1(type-error);console:1(http-status-error);http5xx:1(GET:/v1/fail:500);http4xx:1(POST:/omnimux/workbench/viewport:403);net:1(GET:/api/pricing:timed-out)]',
    )
  })
})

describe('installed Host shutdown evidence', () => {
  it('rejects forced cleanup even when the final process inventory is empty', () => {
    const readDiagnostics = vi.fn(() => ({ logsDir: '', logFiles: [], errors: [], totalEntries: 2, warnCount: 0 }))
    const verify = (forced: boolean, exitCode: number | null) => assertCleanAppExit(
      exitCode, { forced, quitElapsedMs: 400 }, { readDiagnostics },
    )
    verify(false, 0)
    expect(readDiagnostics).not.toHaveBeenCalled()
    expect(() => verify(true, 0)).toThrow('forced-cleanup')
    expect(() => verify(true, null)).toThrow('forced-cleanup')
    expect(() => verify(false, 2)).toThrow('nonzero-exit')
    expect(() => verify(false, null)).toThrow('nonzero-exit')
    expect(readDiagnostics).toHaveBeenCalledTimes(4)
  })

  it('waits for resolved Host readiness after a delayed bridge and a starting phase', async () => {
    vi.useFakeTimers()
    try {
      const ready = { phase: 'ready', selected: 'fixture' }
      const evaluate = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({ phase: 'starting' }).mockResolvedValueOnce(ready)
      const result = waitForPackagedHostReady({ evaluate } as unknown as import('playwright').Page, 2_000)
      await vi.advanceTimersByTimeAsync(500)
      expect(await result).toBe(ready)
      expect(evaluate).toHaveBeenCalledTimes(3)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['error', 'recovery'])('does not accept a Host in %s', async phase => {
    const evaluate = vi.fn().mockResolvedValue({ phase })
    await expect(waitForPackagedHostReady({ evaluate } as unknown as import('playwright').Page, 500))
      .rejects.toThrow(phase)
    expect(evaluate).toHaveBeenCalledTimes(1)
  })

  it.each(['starting', 'unanswered'])('bounds a %s Host by the original readiness deadline', async mode => {
    vi.useFakeTimers()
    try {
      const evaluate = vi.fn(() => mode === 'starting' ? Promise.resolve({ phase: mode }) : new Promise(() => {}))
      const result = waitForPackagedHostReady({ evaluate } as unknown as import('playwright').Page, 460)
      const expired = expect(result).rejects.toThrow('timed out')
      await vi.advanceTimersByTimeAsync(460)
      await expired
      expect(evaluate).toHaveBeenCalledTimes(mode === 'starting' ? 2 : 1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('selects only the macOS app renderer when recovery and auxiliary pages coexist', () => {
    const targets = [
      undefined, 'about:blank', 'dsh-app://shell/index.html#recovery',
      'dsh-app://shell/index.html#onboarding', 'dsh-app://app.invalid/', 'dsh-app://app/',
    ]
    expect(targets.filter(isPackagedMacAppTarget)).toEqual(['dsh-app://app/'])
    expect(isPackagedMacAppTarget('dsh-app://app/#home')).toBe(true)
  })

  it.each([false, true])('counts a macOS force attempt only for a still-live PID (alive=%s)', async alive => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    try {
      vi.spyOn(harness, 'waitForProcessesToExit').mockResolvedValueOnce(['pid:34']).mockResolvedValueOnce([])
      vi.spyOn(harness, 'isPidAlive').mockReturnValue(alive)
      const result = await waitForPackagedMacExit([34], 'fixture')
      expect(kill).toHaveBeenCalledTimes(alive ? 1 : 0)
      expect(result).toEqual({ forced: alive, leftover: [] })
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('retains the current Host receipt when process cleanup throws before diagnostics validation', () => {
    const home = mkdtempSync(join(tmpdir(), 'host-cleanup-'))
    try {
      const priorRuns = existingPackagedRuns(home)
      const log = new DesktopDiagnostics(home)
      log.begin({})
      for (const event of ['spawn', 'shutdown.request']) log.record({ source: 'host.process', event, pid: 34 })
      log.record({ source: 'host.process', event: 'exit', pid: 34,
        fields: { exitCode: 0, signal: null, expected: true, acknowledged: true } })
      log.end(true)
      const diagnostics = packagedDiagnostics(home, process.pid, priorRuns)
      expect(diagnostics.hostExit).toMatchObject({ exitCode: 0, acknowledged: true, escalated: false })

      const unreadable = packagedDiagnostics(home, process.pid, priorRuns)
      rmSync(join(home, 'logs'), { recursive: true, force: true })
      writeFileSync(join(home, 'logs'), '')
      expect(unreadable.hostExit).toBeUndefined()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('checks acknowledgements in actual log history independently of diagnostic severity', () => {
    const home = mkdtempSync(join(tmpdir(), 'host-receipt-'))
    try {
      for (const acknowledged of [true, false]) {
        const priorRuns = existingPackagedRuns(home)
        const log = new DesktopDiagnostics(home)
        log.begin({})
        for (const event of ['spawn', 'shutdown.request']) log.record({ source: 'host.process', event, pid: 78 })
        log.record({ source: 'host.process', event: 'exit', pid: 78,
          fields: { exitCode: 0, signal: null, expected: true, acknowledged } })
        log.end(true)
        const diagnostics = packagedDiagnostics(home, process.pid, priorRuns)
        expect(diagnostics.read().errors).toEqual([])
        expect(diagnostics.hostExit?.acknowledged).toBe(acknowledged)
        const check = () => assertCleanHostExit(diagnostics.hostExit)
        if (acknowledged) expect(check).not.toThrow()
        else expect(check).toThrow(PackagedSmokeFailureError)
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('requires an acknowledged clean exit without escalation even if Electron exited normally', () => {
    const clean = { exitCode: 0, signal: null, expected: true, acknowledged: true, escalated: false, closeMs: 0 }
    expect(() => assertCleanHostExit(clean, 50)).not.toThrow()
    for (const delta of [{ exitCode: 1 }, { signal: 'SIGTERM' as const }, { expected: false },
      { acknowledged: false }, { escalated: true }, { closeMs: undefined }]) {
      expect(() => assertCleanHostExit({ ...clean, ...delta }, 50)).toThrow(PackagedSmokeFailureError)
    }
    expect(() => assertCleanHostExit(undefined, 50)).toThrow(PackagedSmokeFailureError)
  })

  it.each(['missing', 'reordered'])('excludes prior launches on Electron PID reuse (%s start)', mode => {
    const launch = { source: 'electron', event: 'run.start', pid: 32, sequence: 1 }
    const host = [
      { source: 'host.process', event: 'spawn', pid: 40, sequence: 2 },
      { source: 'host.process', event: 'shutdown.request', pid: 40, sequence: 3 },
    ]
    const prior = [launch, ...host, { source: 'host.process', event: 'exit', pid: 40, sequence: 4,
      fields: { expected: true, acknowledged: true, signal: null, exitCode: 0 } }]
      .map(row => ({ ...row, runId: 'first', time: new Date(row.sequence).toISOString() }))
    const current = (mode === 'missing' ? host : [launch, ...host]).map(row => ({ ...row, runId: 'second' }))
    const exit = summarizeHostExit([...current, ...prior], 32, new Set(['first']))
    expect(() => assertCleanHostExit(exit)).toThrow('host-shutdown')
    if (mode === 'missing') expect(exit).toBeUndefined()
    else expect(exit).toMatchObject({ escalated: false })
  })

  it.each([false, true])('retains process evidence after a locked sandbox (gateway failure=%s)', async gatewayFails => {
    const hostExit = { escalated: true, termMs: 3900 }
    const sandbox = harness.createGoldenSandbox('locked-profile')
    const locked = () => Object.assign(new Error('private fixture path'), { code: 'EBUSY' })
    try {
      vi.spyOn(harness, 'createGoldenSandbox').mockReturnValueOnce({
        ...sandbox, cleanup: async () => { throw locked() },
      })
      if (gatewayFails) {
        const close = ScriptedGateway.prototype.close
        vi.spyOn(ScriptedGateway.prototype, 'close').mockImplementationOnce(async function (this: ScriptedGateway) {
          await close.call(this)
          throw locked()
        })
      }
      const error = await runPackagedProfileSmoke(async () => {
        throw new PackagedSmokeFailureError('launch-cdp', {
          cleanupCategory: 'process-survived', survivingProcessNames: ['conhost'],
          quitElapsedMs: 270, exitCode: 1, hostExit,
        })
      }, 'fixture').catch((cause: unknown) => cause)
      expect(error).toBeInstanceOf(PackagedProfileSmokeError)
      const suffix = gatewayFails ? ':gateway-cleanup' : ''
      expect(error).toMatchObject({
        stage: 'fresh:first:launch:sandbox-cleanup' + suffix,
        attempts: [{ failedStage: 'launch', hostExit }],
      })
      const detail = classifyPackagedSmokeError(error)
      expect(detail).toMatchObject({
        category: 'launch-cdp', cleanupCategory: 'process-survived',
        survivingProcessNames: ['conhost'], quitElapsedMs: 270, exitCode: 1, hostExit,
      })
      expect(JSON.stringify(detail)).not.toContain('private fixture path')
    } finally {
      vi.restoreAllMocks()
      await sandbox.cleanup()
    }
  })

  it('reports a failed launch with the Host receipt even when no session was returned', async () => {
    const hostExit = { escalated: true, termMs: 3900 }
    const run = runPackagedProfileSmoke(async () => {
      throw new PackagedSmokeFailureError('launch-renderer', { hostExit, quitElapsedMs: 4000 })
    }, 'fixture')
    await expect(run).rejects.toMatchObject({ stage: 'fresh:first:launch', attempts: [
      { status: 'failed', failedStage: 'launch', hostExit, quitElapsedMs: 4000 },
    ] })
  })

  it('preserves sanitized cleanup details with an earlier failure', () => {
    const detail = classifyPackagedSmokeError(new AggregateError([
      new Error('timeout 3000ms exceeded'),
      new PackagedSmokeFailureError('forced-cleanup', {
        quitElapsedMs: 4200, exitCode: 1, survivingProcessNames: ['conhost'],
      }),
    ]))
    expect(detail).toMatchObject({
      category: 'stage-timeout', cleanupCategory: 'forced-cleanup',
      quitElapsedMs: 4200, exitCode: 1, survivingProcessNames: ['conhost'],
    })
  })

  it('records only fixed onboarding signals before cleanup, preserving the original failure', async () => {
    const receipt = { exitCode: 0, signal: null, expected: true, acknowledged: true, escalated: false, closeMs: 2 }
    let closed = false
    const run = runPackagedProfileSmoke(async () => ({
      page: {
        evaluate: async () => closed ? {} : { surface: true, guide: false, rail: 'private fixture', unknown: true },
      } as unknown as import('playwright').Page,
      oracle: createFakeOracle({ pageErrors: ['TypeError: private fixture'] }),
      async dismissPreviewNoticeIfPresent() { throw new Error('onboarding timeout 30000ms exceeded') },
      async close() { closed = true },
      get hostExit() { return closed ? receipt : undefined },
    }), 'fixture')
    const error = await run.catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(PackagedProfileSmokeError)
    const attempt = (error as PackagedProfileSmokeError).attempts[0]
    expect(attempt).toMatchObject({
      failedStage: 'onboarding', hostExit: receipt, status: 'failed',
      onboarding: { step: 'preview', visible: ['surface'], pageErrors: ['type-error'] },
    })
    expect(JSON.stringify(attempt)).not.toContain('private fixture')
  })

  it('reports the Host receipt obtained while cleaning up an earlier scenario failure', async () => {
    const receipt = { exitCode: 0, signal: null, expected: true, acknowledged: true, escalated: false, closeMs: 2 }
    let closed = false
    const run = runPackagedProfileSmoke(async () => ({
      page: {} as import('playwright').Page,
      async dismissPreviewNoticeIfPresent() { throw new Error('onboarding unavailable') },
      async close() { closed = true },
      get hostExit() { return closed ? receipt : undefined },
    }), 'fixture')
    await expect(run).rejects.toMatchObject({ stage: 'fresh:first:onboarding', attempts: [
      { status: 'failed', failedStage: 'onboarding', hostExit: receipt },
    ] })
  })

  it('does not credit the prior process when the latest Host has no exit record', () => {
    const rows = [
      { source: 'electron', event: 'run.start', pid: 32 },
      { source: 'host.process', event: 'spawn', pid: 40 },
      { source: 'host.process', event: 'shutdown.request', pid: 40 },
      { source: 'host.process', event: 'exit', pid: 40, fields: { expected: true, acknowledged: true, signal: null, exitCode: 0 } },
      { source: 'host.process', event: 'spawn', pid: 40 },
    ].map((row, index) => ({ runId: 'one', sequence: index + 1, time: new Date(1000 + index).toISOString(), ...row }))
    expect(summarizeHostExit(rows.slice(0, -1), 32, new Set())?.acknowledged).toBe(true)
    expect(summarizeHostExit(rows, 32, new Set())).toBeUndefined()
  })

  it('selects the last Host in this launch and publishes only bounded timing and exit fields', () => {
    const row = (sequence: number, source: string, event: string, fields = {}) => ({
      runId: 'fixture-run', pid: 72, sequence, source, event, fields,
      time: new Date(1000 + sequence * 10).toISOString(),
    })
    const launch = { ...row(1, 'electron', 'run.start'), pid: 32 }
    const log = [
      launch, row(2, 'host.process', 'spawn'), row(3, 'host.process', 'shutdown.request'),
      row(4, 'host', 'shutdown.start'), row(5, 'host', 'shutdown.dispose'),
      { ...row(6, 'host.process', 'shutdown.escalate', { signal: 'SIGKILL' }), pid: 71 },
      row(7, 'host.process', 'shutdown.escalate', { signal: 'SIGTERM' }),
      row(8, 'host.process', 'exit', { exitCode: null, signal: 'SIGTERM', expected: true, acknowledged: false, extra: 'private' }),
      { ...row(9, 'host.process', 'exit', { exitCode: 0 }), runId: 'previous' },
    ]
    expect(summarizeHostExit([...log].reverse(), 32, new Set())).toEqual({
      exitCode: null, signal: 'SIGTERM', expected: true, acknowledged: false, escalated: true,
      startMs: 10, disposeMs: 20, termMs: 40, closeMs: 50,
    })
    const interrupted = summarizeHostExit(log.slice(0, 7), 32, new Set())
    expect(interrupted).toEqual({ startMs: 10, disposeMs: 20, escalated: true, termMs: 40 })
    expect(() => assertCleanHostExit(interrupted)).toThrow('host-shutdown')
    expect(summarizeHostExit(log, 33, new Set())).toBeUndefined()
    const polluted = { exitCode: 'private', signal: 'private', expected: 'private', acknowledged: {} }
    expect(summarizeHostExit([launch, row(2, 'host.process', 'spawn'), row(3, 'host.process', 'exit', polluted)], 32, new Set()))
      .toEqual({ escalated: false })
  })
})
