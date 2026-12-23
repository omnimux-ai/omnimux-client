import assert from 'node:assert/strict'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { parse } from 'yaml'
import { DEFAULT_PROFILE } from '../../src/desktop-contract.ts'
import { LEGACY_OMNIMUX_PROFILE, WEB_BUNDLES } from '../../src/profiles.ts'
import { createGoldenSandbox, type GoldenSandbox } from './electron-harness.ts'
import {
  LEGACY_PROFILE_LOCALE,
  LEGACY_MANAGED_HUB_SPEC,
  RETIRED_LEGACY_BUNDLES,
  SUPPORTED_LEGACY_BUNDLES,
  seedLegacyOmnimuxProfile,
} from './legacy-profile-fixture.ts'
import type { RuntimeOracleOptions } from './runtime-oracle.ts'
import {
  PackagedSmokeFailureError,
  assertCleanHostExit,
  classifyPackagedSmokeError,
  summarizeGatewayRequests,
  type PackagedProfileAttemptTiming,
} from './packaged-smoke-diagnostics.ts'
import { ScriptedGateway } from './scripted-gateway.ts'

interface PackagedProfileSession {
  readonly page: Page
  readonly lastQuitElapsedMs?: number
  readonly hostExit?: PackagedProfileAttemptTiming['hostExit']
  dismissPreviewNoticeIfPresent(timeoutMs?: number): Promise<boolean>
  close(options?: { skipOracleAssert?: boolean; skipDiagnosticsAssert?: boolean }): Promise<void>
}

export type LaunchPackagedProfile = (
  sandbox: GoldenSandbox,
  options: {
    gatewayBaseUrl: string
    env: Record<string, string>
    oracleOptions: RuntimeOracleOptions
  },
) => Promise<PackagedProfileSession>

export interface PackagedProfileScenario {
  readonly profile: 'fresh' | 'upgraded'
  readonly launches: Array<{
    readonly boot: 'first' | 'restart'
    readonly selectedProfile: string
    readonly runtimeGuide: 'skipped' | 'absent'
    readonly bundleCount: number
    readonly documentLanguage: string
    readonly expectedDocumentLanguage?: 'en' | 'zh-CN'
    readonly alphaMenuEntries: number
    readonly catalogPricingRequests: number
  }>
}

export class PackagedProfileSmokeError extends Error {
  readonly stage: string
  readonly attempts: readonly PackagedProfileAttemptTiming[]

  constructor(
    stage: string,
    cause: unknown,
    attempts: readonly PackagedProfileAttemptTiming[] = [],
  ) {
    super(`Packaged profile smoke failed at ${stage}`, { cause })
    this.stage = stage
    this.attempts = attempts
  }
}

const RUNTIME_ORACLE_OPTIONS: RuntimeOracleOptions = {
  allowConsolePatterns: [/status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u],
  allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
}

function readProfileManifest(sandbox: GoldenSandbox, selectedProfile: string): {
  dsh: { profile: { bundles: unknown[] }; desktopNextOnboarding?: unknown }
  dependencies?: Record<string, unknown>
} {
  const path = join(sandbox.desktopNextHome, 'profiles', selectedProfile, 'package.json')
  return JSON.parse(readFileSync(path, 'utf8'))
}

function canonicalPath(path: string): string {
  const real = realpathSync.native(path)
  return process.platform === 'win32' ? real.toLowerCase() : real
}

/** Exercise both profile states against the real packaged renderer and Host. */
export interface RunPackagedProfileSmokeOptions {
  readonly onAttempt?: (attempt: PackagedProfileAttemptTiming) => void
}

export async function runPackagedProfileSmoke(
  launch: LaunchPackagedProfile,
  expectedVersion: string,
  options?: RunPackagedProfileSmokeOptions,
): Promise<PackagedProfileScenario[]> {
  const gateway = await ScriptedGateway.start()
  const countCatalogPricingRequests = () => gateway.getRequests().filter(({ method, pathname }) => (
    method === 'GET' && pathname === '/api/pricing'
  )).length
  const results: PackagedProfileScenario[] = []
  const attempts: PackagedProfileAttemptTiming[] = []
  // A surviving child can keep files locked. Cleanup must not replace the
  // attempt that failed, even if the next resource also fails to close.
  let failure: PackagedProfileSmokeError | undefined
  async function release(stage: string, close: () => Promise<void>) {
    try {
      await close()
    } catch (error) {
      failure = failure
        ? new PackagedProfileSmokeError(`${failure.stage}:${stage}`, new AggregateError([failure, error]), attempts)
        : new PackagedProfileSmokeError(stage, error, attempts)
      throw failure
    }
  }
  let freshDocumentLanguage: string | undefined
  try {
    for (const profile of ['fresh', 'upgraded'] as const) {
      const sandbox = createGoldenSandbox(`packaged-profile-${profile}`)
      const launches: PackagedProfileScenario['launches'] = []
      const selectedProfile = profile === 'fresh' ? DEFAULT_PROFILE : LEGACY_OMNIMUX_PROFILE
      try {
        // The fixture's explicit language must differ from the same machine's Fresh UI.
        const legacyLocale = freshDocumentLanguage === 'zh-CN' ? 'en' : LEGACY_PROFILE_LOCALE
        const legacy = profile === 'upgraded'
          ? seedLegacyOmnimuxProfile(sandbox.desktopNextHome, legacyLocale, { managedHub: true })
          : undefined
        const expectedDocumentLanguage = legacy ? (legacyLocale === 'zh' ? 'zh-CN' : 'en') : undefined
        for (const boot of ['first', 'restart'] as const) {
          let session: PackagedProfileSession | undefined
          let closeQuitElapsedMs: number | undefined
          let hostExit: PackagedProfileAttemptTiming['hostExit']
          let stage = 'launch'
          const attemptStartedAt = Date.now()
          let stageStartedAt = attemptStartedAt
          const stageMs: Record<string, number> = {}
          const enterStage = (nextStage: string) => {
            const now = Date.now()
            stageMs[stage] = (stageMs[stage] ?? 0) + Math.max(0, now - stageStartedAt)
            stage = nextStage
            stageStartedAt = now
          }
          const finishCurrentStage = () => {
            const now = Date.now()
            stageMs[stage] = (stageMs[stage] ?? 0) + Math.max(0, now - stageStartedAt)
            stageStartedAt = now
          }
          try {
            gateway.clearLogs()
            session = await launch(sandbox, {
              gatewayBaseUrl: gateway.baseUrl,
              env: { OMNIMUX_BASE_URL: `${gateway.baseUrl}/v1` },
              oracleOptions: RUNTIME_ORACLE_OPTIONS,
            })
            enterStage('onboarding')
            await session.dismissPreviewNoticeIfPresent()
            const { page } = session
            const rail = page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]')
            const guide = page.locator('[data-omnimux-native-runtime]')
            const skip = page.getByRole('button', { name: /^(?:跳过|Skip)$/u })
            if (profile === 'fresh') {
              // With no configured account, Golden 01 expects the guide on every launch.
              await guide.waitFor({ state: 'visible', timeout: 30_000 })
            } else {
              await rail.or(skip).filter({ visible: true }).first().waitFor({ timeout: 30_000 })
            }
            const guideSkipped = profile === 'fresh' || await skip.isVisible()
            if (guideSkipped) await skip.click({ timeout: 10_000 })
            await rail.waitFor({ state: 'visible', timeout: 25_000 })
            await guide.waitFor({ state: 'hidden', timeout: 10_000 })

            enterStage('host-ready')
            await page.waitForFunction(async () => (await window.desktopNext?.state())?.phase === 'ready', undefined, { timeout: 45_000 })
            const state = await page.evaluate(() => window.desktopNext?.state())
            assert.equal(state?.selected, selectedProfile)
            assert.equal(state?.version, expectedVersion)
            assert.equal(state?.platform, process.platform)
            assert.equal(state?.dataDirectory?.source, 'environment')
            assert.ok(state?.home)
            assert.equal(canonicalPath(state.home), canonicalPath(sandbox.desktopNextHome))

            enterStage('profile-state')
            const manifest = readProfileManifest(sandbox, selectedProfile)
            const bundles = manifest.dsh.profile.bundles
            assert.deepEqual(bundles, legacy ? SUPPORTED_LEGACY_BUNDLES : WEB_BUNDLES)
            if (legacy) {
              assert.deepEqual(JSON.parse(readFileSync(legacy.selectionPath, 'utf8')), { version: 1, active: LEGACY_OMNIMUX_PROFILE })
              assert.deepEqual(manifest.dsh.desktopNextOnboarding, { version: 1, outcome: 'skipped' })
              const dependencies = manifest.dependencies ?? {}
              for (const retired of RETIRED_LEGACY_BUNDLES) assert.ok(!Object.hasOwn(dependencies, retired))
              assert.equal(dependencies.omnimux, LEGACY_MANAGED_HUB_SPEC)
              const patches = parse(readFileSync(legacy.patchPath, 'utf8')) as Array<{ id?: string; config?: { preference?: string } }>
              assert.deepEqual(patches.filter(row => row.id === 'locale').map(row => row.config?.preference), [legacyLocale])
            }

            enterStage('profile-language')
            if (expectedDocumentLanguage) {
              assert.ok(freshDocumentLanguage)
              assert.notEqual(expectedDocumentLanguage, freshDocumentLanguage)
              // The official Client locale service updates the root language after adopting the Host preference.
              await page.locator(`html[lang="${expectedDocumentLanguage}"]`).waitFor({ state: 'attached', timeout: 15_000 })
            }
            const documentLanguage = await page.locator('html').getAttribute('lang')
            assert.ok(documentLanguage)
            if (expectedDocumentLanguage) assert.equal(documentLanguage, expectedDocumentLanguage)
            else {
              freshDocumentLanguage ??= documentLanguage
              assert.equal(documentLanguage, freshDocumentLanguage)
            }

            enterStage('more-menu')
            const more = rail.locator('[data-omnimux-rail-item="more"]')
            const imageGeneration = page.locator('[data-omnimux-more-item="image-generation"]:visible').first()
            await more.click()
            await imageGeneration.waitFor({ state: 'visible', timeout: 10_000 })
            const alphaMenuEntries = await page.locator(
              '.omnimux-nav-rail-more-alpha:visible, .omnimux-explore-more-alpha:visible',
            ).count()
            assert.equal(alphaMenuEntries, 0, 'Stable More menu shows Alpha badges')
            assert.equal(await page.locator('[data-omnimux-more-item="device"]:visible').count(), 0,
              'Stable More menu shows the Alpha mobile devices entry')
            await page.keyboard.press('Escape')
            await imageGeneration.waitFor({ state: 'hidden', timeout: 10_000 })

            enterStage('catalog-refresh')
            if (countCatalogPricingRequests() === 0) {
              // A warm cache may omit the startup request. Use the Models Settings refresh action through the Host.
              const catalog = await page.evaluate(async () => {
                const response = await fetch('/omnimux/model-catalog/refresh', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: '{}',
                  signal: AbortSignal.timeout(15_000),
                })
                const result = await response.json() as { status?: unknown; reason?: unknown }
                return { httpStatus: response.status, status: result.status, reason: result.reason }
              })
              assert.equal(catalog.httpStatus, 200)
              // The small pricing fixture must not replace a larger bundled catalog.
              assert.ok(catalog.status === 'ok' || (catalog.status === 'failed' && catalog.reason === 'disappearance-guard'))
            }
            const catalogPricingRequests = countCatalogPricingRequests()
            assert.ok(catalogPricingRequests > 0, 'Scripted gateway did not receive the catalog pricing request')

            enterStage('shutdown')
            await session.close()
            closeQuitElapsedMs = session.lastQuitElapsedMs
            hostExit = session.hostExit
            const quitElapsedMs = closeQuitElapsedMs
            assertCleanHostExit(hostExit, quitElapsedMs)
            session = undefined
            enterStage('scripted-gateway')
            const unexpectedRequests = gateway.getUnexpectedRequests()
            if (unexpectedRequests.length > 0) {
              throw new PackagedSmokeFailureError('scripted-gateway-unexpected', {
                ...(quitElapsedMs !== undefined ? { quitElapsedMs } : {}),
                unexpectedGatewayRequests: summarizeGatewayRequests(unexpectedRequests),
              })
            }
            finishCurrentStage()
            const passedAttempt: PackagedProfileAttemptTiming = {
              hostExit,
              profile,
              boot,
              status: 'passed',
              totalMs: Math.max(0, Date.now() - attemptStartedAt),
              stageMs,
              ...(quitElapsedMs !== undefined ? { quitElapsedMs } : {}),
            }
            attempts.push(passedAttempt)
            options?.onAttempt?.(passedAttempt)
            launches.push({
              boot,
              selectedProfile,
              runtimeGuide: guideSkipped ? 'skipped' : 'absent',
              bundleCount: bundles.length,
              documentLanguage,
              expectedDocumentLanguage,
              alphaMenuEntries,
              catalogPricingRequests,
            })
          } catch (error) {
            finishCurrentStage()
            let cleanupFailure: AggregateError | undefined
            if (session && stage !== 'shutdown') {
              try {
                await session.close({ skipOracleAssert: true, skipDiagnosticsAssert: true })
                assertCleanHostExit(session.hostExit, session.lastQuitElapsedMs)
              } catch (cleanupError) {
                cleanupFailure = new AggregateError([error, cleanupError])
              }
            }
            const detail = classifyPackagedSmokeError(cleanupFailure ?? error)
            const quitElapsedMs = closeQuitElapsedMs ?? session?.lastQuitElapsedMs ?? detail.quitElapsedMs
            const failedAttempt: PackagedProfileAttemptTiming = {
              hostExit: hostExit ?? session?.hostExit ?? detail.hostExit,
              profile,
              boot,
              status: 'failed',
              failedStage: stage,
              totalMs: Math.max(0, Date.now() - attemptStartedAt),
              stageMs,
              ...(quitElapsedMs !== undefined ? { quitElapsedMs } : {}),
            }
            attempts.push(failedAttempt)
            options?.onAttempt?.(failedAttempt)
            const failedStage = `${profile}:${boot}:${stage}${cleanupFailure ? '-and-cleanup' : ''}`
            failure = new PackagedProfileSmokeError(failedStage, cleanupFailure ?? error, attempts)
            throw failure
          }
        }
        results.push({ profile, launches })
      } finally {
        await release('sandbox-cleanup', () => sandbox.cleanup())
      }
    }
  } finally {
    await release('gateway-cleanup', () => gateway.close())
  }
  return results
}
