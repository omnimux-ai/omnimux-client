import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, extname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { LaunchPackagedProfile, PackagedProfileScenario } from './packaged-profile-smoke.ts'
import {
  classifyPackagedSmokeError,
  formatSanitizedFailureSummary,
  type PackagedProfileAttemptTiming,
  type PackagedSmokeFailureDetail,
} from './packaged-smoke-diagnostics.ts'
import {
  currentWindowsSmokeRun,
  hashPackagedArtifact,
  readPackagedSmokeSource,
  verifyWindowsBuildReceipt,
  type GeneratedPlugins,
  type PackagedSmokeSource,
} from './packaged-windows-build-receipt.ts'

const usage = 'Usage: node --experimental-transform-types dsh-desktop-next/e2e/support/run-packaged-profile-smoke.ts --artifact <DMG|NSIS installer> --output <summary.json> [--windows-build-receipt <receipt.json> (required on Windows)]'

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    artifact: { type: 'string' },
    output: { type: 'string' },
    'windows-build-receipt': { type: 'string' },
    help: { type: 'boolean' },
  } })
  if (values.help) {
    console.log(usage)
    return
  }
  if (!values.artifact || !values.output) {
    console.error(usage)
    process.exitCode = 1
    return
  }

  const artifactPath = resolve(values.artifact)
  const outputPath = resolve(values.output)
  const receiptPath = values['windows-build-receipt'] && resolve(values['windows-build-receipt'])
  const windows = process.platform === 'win32'
  const extension = extname(artifactPath).toLowerCase()
  if (!((process.platform === 'darwin' && extension === '.dmg') || (windows && extension === '.exe'))) {
    console.error('Supply a macOS DMG on macOS or the Windows NSIS installer on Windows.')
    process.exitCode = 1
    return
  }
  if (windows && !receiptPath) {
    console.error('Supply the Windows installer build receipt with --windows-build-receipt.')
    process.exitCode = 1
    return
  }
  if (outputPath === artifactPath || outputPath === receiptPath || extname(outputPath).toLowerCase() !== '.json') {
    console.error('The smoke summary requires a separate JSON file.')
    process.exitCode = 1
    return
  }

  const desktopRoot = resolve(import.meta.dirname, '../..')
  const repoRoot = resolve(desktopRoot, '../..')
  const runStartedAt = Date.now()
  let stage = 'read-build-identity'
  let failure: string | undefined
  let failureDetail: PackagedSmokeFailureDetail | undefined
  let identity: (PackagedSmokeSource & { artifactSha256: string; generatedPlugins?: GeneratedPlugins }) | undefined
  let nsisPayload: { fileCount: number; sha256: string } | undefined
  let scenarios: PackagedProfileScenario[] | undefined
  let attempts: PackagedProfileAttemptTiming[] = []
  let dispose: (() => Promise<void> | void) | undefined
  try {
    let source: PackagedSmokeSource
    let launch: LaunchPackagedProfile
    if (windows && receiptPath) {
      stage = 'verify-windows-build-receipt'
      identity = await verifyWindowsBuildReceipt(receiptPath, artifactPath, { repoRoot, desktopRoot, run: currentWindowsSmokeRun() })
      source = identity
      stage = 'prepare-artifact'
      const { preparePackagedWindowsInstaller, launchPackagedWindowsApp } = await import('./packaged-windows-harness.ts')
      const installation = await preparePackagedWindowsInstaller(artifactPath)
      dispose = () => installation.dispose()
      nsisPayload = installation.payload
      launch = (sandbox, options) => launchPackagedWindowsApp(sandbox, { executablePath: installation.executablePath, ...options })
    } else {
      source = readPackagedSmokeSource(repoRoot, desktopRoot)
      stage = 'prepare-artifact'
      const { resolvePackagedAppBundle, launchPackagedMacApp } = await import('./packaged-mac-harness.ts')
      const mount = resolvePackagedAppBundle(artifactPath)
      dispose = () => mount.dispose()
      if (mount.buildInfo.repo?.commit !== source.commit || mount.buildInfo.repo.dirty !== false || mount.buildInfo.version !== source.version) {
        throw new Error('The DMG build metadata does not match the clean source checkout and package version.')
      }
      identity = { ...source, artifactSha256: await hashPackagedArtifact(artifactPath) }
      launch = (sandbox, options) => launchPackagedMacApp(sandbox, { appOrDmgPath: mount.appPath, ...options })
    }

    stage = 'profile-smoke'
    const { PackagedProfileSmokeError, runPackagedProfileSmoke } = await import('./packaged-profile-smoke.ts')
    try {
      scenarios = await runPackagedProfileSmoke(launch, source.version, {
        onAttempt: attempt => {
          attempts.push(attempt)
        },
      })
    } catch (error) {
      if (error instanceof PackagedProfileSmokeError) {
        stage = error.stage
        if (error.attempts.length > 0) {
          attempts = [...error.attempts]
        }
      }
      throw error
    }
  } catch (error) {
    // CI artifacts from this runner are public. Record stable steps and sanitized codes rather than raw logs, paths or URLs.
    failure = stage
    failureDetail = classifyPackagedSmokeError(error)
  } finally {
    try {
      await dispose?.()
    } catch (disposeError) {
      const disposeDetail = classifyPackagedSmokeError(disposeError)
      if (failure) {
        failure = `${failure}:artifact-cleanup`
        failureDetail = failureDetail
          ? { ...failureDetail, cleanupCategory: failureDetail.cleanupCategory ?? disposeDetail.category }
          : { category: 'unknown', cleanupCategory: disposeDetail.category }
      } else {
        failure = 'artifact-cleanup'
        failureDetail = disposeDetail
      }
    }
  }

  const report = {
    schemaVersion: 1,
    platform: process.platform,
    arch: process.arch,
    status: failure ? 'failed' : 'passed',
    identity,
    nsisPayload,
    scenarios,
    timings: {
      totalMs: Math.max(0, Date.now() - runStartedAt),
      attempts,
    },
    failure,
    failureDetail,
  }
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`)
  if (failure) {
    const summary = failureDetail ? ` (${formatSanitizedFailureSummary(failureDetail)})` : ''
    console.error(`Packaged profile smoke failed at ${failure}${summary}.`)
    process.exitCode = 1
  } else {
    console.log('Packaged profile smoke passed for fresh and upgraded homes.')
  }
}

try {
  await main()
} catch {
  console.error(`Could not run packaged profile smoke. ${usage}`)
  process.exitCode = 1
}
