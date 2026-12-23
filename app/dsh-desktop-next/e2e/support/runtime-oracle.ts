import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ConsoleMessage, Page, Request, Response } from 'playwright'

export interface HttpServerErrorRecord {
  method: string
  url: string
  status: number
}

export interface RequestFailureRecord {
  method: string
  url: string
  errorText: string
}

export interface RuntimeOracleOptions {
  allowConsolePatterns?: readonly RegExp[]
  allowPageErrorPatterns?: readonly RegExp[]
  allowHttp5xxPatterns?: readonly RegExp[]
  allowHttpClientErrorPatterns?: readonly RegExp[]
  allowRequestFailedPatterns?: readonly RegExp[]
}

export interface DiagnosticsEntry {
  time?: string
  runId?: string
  sequence?: number
  source?: string
  event?: string
  level?: string
  message?: string
  fields?: Record<string, unknown>
  error?: unknown
  [key: string]: unknown
}

export interface DiagnosticsErrorMatch {
  file: string
  line: number
  reason: string
  entry: DiagnosticsEntry
}

export interface DiagnosticsSummary {
  logsDir: string
  logFiles: string[]
  totalEntries: number
  warnCount: number
  errors: DiagnosticsErrorMatch[]
}

export interface OnboardingLeakReport {
  visibleSampleCount: number
  totalChecks: number
  leakedSelectors: string[]
}

export interface TranscriptSample {
  time: number
  count: number
  lastLength: number
  preview: string
}

export interface TranscriptSamplerReport {
  samples: TranscriptSample[]
  distinctNonEmptyLengths: number[]
  maxLength: number
  finalLength: number
  droppedToZeroAfterContent: boolean
}

const CRITICAL_DIAGNOSTIC_PATTERN = /slot entry crashed|render-process-gone|child-process-gone|sandbox\.launch-failed/iu
const LOG_FILENAME_PATTERN = /^desktop-next-\d{4}-\d{2}-\d{2}\.\d+\.jsonl$/u

function matchesAny(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some(pattern => pattern.test(text))
}

export interface RuntimeOracle {
  readonly pageErrors: string[]
  readonly consoleErrors: string[]
  readonly httpServerErrors: HttpServerErrorRecord[]
  readonly httpClientErrors: HttpServerErrorRecord[]
  readonly failedRequests: RequestFailureRecord[]
  clear(): void
  detach(): void
  assertClean(contextLabel?: string): void
}

export function attachRuntimeOracle(page: Page, options: RuntimeOracleOptions = {}): RuntimeOracle {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  const httpServerErrors: HttpServerErrorRecord[] = []
  const httpClientErrors: HttpServerErrorRecord[] = []
  const failedRequests: RequestFailureRecord[] = []

  const allowConsole = options.allowConsolePatterns ?? []
  const allowPage = options.allowPageErrorPatterns ?? []
  const allow5xx = options.allowHttp5xxPatterns ?? []
  const allow4xx = options.allowHttpClientErrorPatterns ?? []
  const allowFailedRequests = options.allowRequestFailedPatterns ?? []

  const onPageError = (error: Error) => {
    const text = error.stack || error.message || String(error)
    if (!matchesAny(text, allowPage)) {
      pageErrors.push(text)
    }
  }

  const onConsole = (message: ConsoleMessage) => {
    if (message.type() !== 'error') return
    const text = message.text()
    const locationUrl = message.location()?.url
    const formatted = locationUrl ? `${text} (${locationUrl})` : text
    if (!matchesAny(text, allowConsole) && !matchesAny(formatted, allowConsole)) {
      consoleErrors.push(formatted)
    }
  }

  const onResponse = (response: Response) => {
    const status = response.status()
    if (status < 400) return
    const url = response.url()
    const record: HttpServerErrorRecord = {
      method: response.request().method(),
      url,
      status,
    }
    if (status >= 500) {
      if (!matchesAny(url, allow5xx)) {
        httpServerErrors.push(record)
      }
      return
    }
    if (!matchesAny(`${String(status)} ${url}`, allow4xx) && !matchesAny(url, allow4xx)) {
      httpClientErrors.push(record)
    }
  }

  const onRequestFailed = (request: Request) => {
    const errorText = request.failure()?.errorText ?? 'unknown request failure'
    if (errorText === 'net::ERR_ABORTED') return
    const record: RequestFailureRecord = {
      method: request.method(),
      url: request.url(),
      errorText,
    }
    const summary = `${record.method} ${record.url} (${record.errorText})`
    if (!matchesAny(summary, allowFailedRequests) && !matchesAny(record.url, allowFailedRequests)) {
      failedRequests.push(record)
    }
  }

  page.on('pageerror', onPageError)
  page.on('console', onConsole)
  page.on('response', onResponse)
  page.on('requestfailed', onRequestFailed)

  return {
    pageErrors,
    consoleErrors,
    httpServerErrors,
    httpClientErrors,
    failedRequests,
    clear() {
      pageErrors.length = 0
      consoleErrors.length = 0
      httpServerErrors.length = 0
      httpClientErrors.length = 0
      failedRequests.length = 0
    },
    detach() {
      page.off('pageerror', onPageError)
      page.off('console', onConsole)
      page.off('response', onResponse)
      page.off('requestfailed', onRequestFailed)
    },
    assertClean(contextLabel = 'runtime oracle') {
      const failures: string[] = []
      if (pageErrors.length > 0) {
        failures.push(`pageerror(${String(pageErrors.length)}):\n  - ${pageErrors.join('\n  - ')}`)
      }
      if (consoleErrors.length > 0) {
        failures.push(`console.error(${String(consoleErrors.length)}):\n  - ${consoleErrors.join('\n  - ')}`)
      }
      if (httpClientErrors.length > 0) {
        const clientLines = httpClientErrors.map(item => `${item.method} ${item.url} -> ${String(item.status)}`)
        failures.push(`HTTP 4xx(${String(httpClientErrors.length)}):\n  - ${clientLines.join('\n  - ')}`)
      }
      if (httpServerErrors.length > 0) {
        const lines = httpServerErrors.map(item => `${item.method} ${item.url} -> ${String(item.status)}`)
        failures.push(`HTTP 5xx(${String(httpServerErrors.length)}):\n  - ${lines.join('\n  - ')}`)
      }
      if (failedRequests.length > 0) {
        const reqLines = failedRequests.map(item => `${item.method} ${item.url} -> ${item.errorText}`)
        failures.push(`requestfailed(${String(failedRequests.length)}):\n  - ${reqLines.join('\n  - ')}`)
      }
      if (failures.length > 0) {
        throw new Error(`[${contextLabel}] Runtime oracle detected errors:\n${failures.join('\n')}`)
      }
    },
  }
}

export async function installOnboardingLeakSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const globalObj = window as unknown as Record<string, unknown>
    const previous = globalObj.__omnimuxOnboardingSampler as { observer?: MutationObserver } | undefined
    previous?.observer?.disconnect()

    const selectors = ['[data-omnimux-native-runtime]', '.omnimux-onboarding-login-dialog']
    const state = {
      visibleSampleCount: 0,
      totalChecks: 0,
      leakedSelectors: [] as string[],
      checkNow: () => {
        state.totalChecks += 1
        for (const selector of selectors) {
          const el = document.querySelector(selector)
          if (!el) continue
          const rect = el.getBoundingClientRect()
          const style = window.getComputedStyle(el)
          if (
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            style.opacity !== '0'
          ) {
            state.visibleSampleCount += 1
            if (!state.leakedSelectors.includes(selector)) {
              state.leakedSelectors.push(selector)
            }
          }
        }
      },
      reset: () => {
        state.visibleSampleCount = 0
        state.totalChecks = 0
        state.leakedSelectors = []
      },
      observer: null as MutationObserver | null,
    }

    const observer = new MutationObserver(() => {
      state.checkNow()
    })
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'data-omnimux-nav-view'],
    })
    state.observer = observer
    state.checkNow()
    globalObj.__omnimuxOnboardingSampler = state
  })
}

export async function resetOnboardingLeakSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const globalObj = window as unknown as Record<string, unknown>
    const sampler = globalObj.__omnimuxOnboardingSampler as { reset?: () => void; checkNow?: () => void } | undefined
    sampler?.reset?.()
    sampler?.checkNow?.()
  })
}

export async function readOnboardingLeakReport(page: Page): Promise<OnboardingLeakReport> {
  return await page.evaluate(() => {
    const globalObj = window as unknown as Record<string, unknown>
    const sampler = globalObj.__omnimuxOnboardingSampler as
      | {
          visibleSampleCount: number
          totalChecks: number
          leakedSelectors: string[]
          checkNow?: () => void
        }
      | undefined
    if (!sampler) {
      return { visibleSampleCount: 0, totalChecks: 0, leakedSelectors: [] }
    }
    sampler.checkNow?.()
    return {
      visibleSampleCount: sampler.visibleSampleCount,
      totalChecks: sampler.totalChecks,
      leakedSelectors: [...sampler.leakedSelectors],
    }
  })
}

export async function installTranscriptSampler(
  page: Page,
  assistantSelector = '[data-message-bubble][data-role="assistant"], [data-role="assistant"] [data-message-bubble], [data-message-bubble]',
): Promise<void> {
  await page.evaluate(selector => {
    const globalObj = window as unknown as Record<string, unknown>
    const previous = globalObj.__omnimuxTranscriptSampler as { observer?: MutationObserver } | undefined
    previous?.observer?.disconnect()

    const state = {
      samples: [] as Array<{ time: number; count: number; lastLength: number; preview: string }>,
      lastKey: '',
      sampleNow: () => {
        const nodes = Array.from(document.querySelectorAll(selector))
        const count = nodes.length
        const last = nodes.at(-1)
        const text = (last?.textContent ?? '').trim()
        const key = `${String(count)}:${String(text.length)}:${text.slice(-24)}`
        if (key === state.lastKey) return
        state.lastKey = key
        state.samples.push({
          time: performance.now(),
          count,
          lastLength: text.length,
          preview: text.slice(0, 80),
        })
      },
      observer: null as MutationObserver | null,
    }

    const observer = new MutationObserver(() => {
      state.sampleNow()
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    state.observer = observer
    state.sampleNow()
    globalObj.__omnimuxTranscriptSampler = state
  }, assistantSelector)
}

export async function readTranscriptSampler(page: Page): Promise<TranscriptSamplerReport> {
  return await page.evaluate(() => {
    const globalObj = window as unknown as Record<string, unknown>
    const sampler = globalObj.__omnimuxTranscriptSampler as
      | {
          samples: Array<{ time: number; count: number; lastLength: number; preview: string }>
          sampleNow?: () => void
        }
      | undefined
    sampler?.sampleNow?.()
    const samples = sampler ? [...sampler.samples] : []
    const nonEmptyLengths: number[] = []
    let sawContent = false
    let droppedToZeroAfterContent = false
    let maxLength = 0

    for (const sample of samples) {
      if (sample.lastLength > 0) {
        sawContent = true
        if (sample.lastLength > maxLength) maxLength = sample.lastLength
        if (!nonEmptyLengths.includes(sample.lastLength)) {
          nonEmptyLengths.push(sample.lastLength)
        }
      } else if (sawContent && sample.count === 0) {
        droppedToZeroAfterContent = true
      }
    }

    const finalLength = samples.at(-1)?.lastLength ?? 0
    return {
      samples,
      distinctNonEmptyLengths: nonEmptyLengths,
      maxLength,
      finalLength,
      droppedToZeroAfterContent,
    }
  })
}

export function readDiagnosticsSummary(
  desktopNextHome: string,
  options: { allowedPatterns?: readonly RegExp[]; onEntry?: (entry: DiagnosticsEntry) => void } = {},
): DiagnosticsSummary {
  const logsDir = join(desktopNextHome, 'logs')
  if (!existsSync(logsDir)) {
    return { logsDir, logFiles: [], totalEntries: 0, warnCount: 0, errors: [] }
  }

  const allowedPatterns = options.allowedPatterns ?? []
  const logFiles = readdirSync(logsDir)
    .filter(name => LOG_FILENAME_PATTERN.test(name))
    .sort()

  let totalEntries = 0
  let warnCount = 0
  const errors: DiagnosticsErrorMatch[] = []

  for (const file of logFiles) {
    const fullPath = join(logsDir, file)
    const raw = readFileSync(fullPath, 'utf8')
    const lines = raw.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i]?.trim()
      if (!lineText) continue
      totalEntries += 1
      let entry: DiagnosticsEntry
      try {
        entry = JSON.parse(lineText) as DiagnosticsEntry
      } catch {
        continue
      }
      options.onEntry?.(entry)
      if (entry.level === 'warn') warnCount += 1

      const combined = [entry.event ?? '', entry.message ?? '', typeof entry.error === 'string' ? entry.error : JSON.stringify(entry.error ?? '')]
        .filter(Boolean)
        .join(' | ')

      if (matchesAny(combined, allowedPatterns)) continue

      if (entry.level === 'error') {
        errors.push({ file, line: i + 1, reason: 'level=error', entry })
      } else if (CRITICAL_DIAGNOSTIC_PATTERN.test(combined)) {
        errors.push({ file, line: i + 1, reason: 'critical-event', entry })
      }
    }
  }

  return {
    logsDir,
    logFiles,
    totalEntries,
    warnCount,
    errors,
  }
}

export function assertDiagnosticsClean(
  desktopNextHome: string,
  options: { allowedPatterns?: readonly RegExp[]; requireNonEmpty?: boolean } = {},
): DiagnosticsSummary {
  const summary = readDiagnosticsSummary(desktopNextHome, options)
  if ((options.requireNonEmpty ?? true) && summary.logFiles.length === 0) {
    throw new Error(`Expected diagnostics JSONL files in ${summary.logsDir}, found none`)
  }
  if (summary.errors.length > 0) {
    const details = summary.errors
      .slice(0, 10)
      .map(err => `${err.file}:${String(err.line)} [${err.reason}] ${err.entry.event ?? ''} ${err.entry.message ?? ''}`.trim())
      .join('\n  - ')
    throw new Error(`Diagnostics logs reported ${String(summary.errors.length)} error(s):\n  - ${details}`)
  }
  return summary
}
