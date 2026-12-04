import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, extname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { LaunchPackagedProfile, PackagedProfileScenario } from './packaged-profile-smoke.ts'

const usage = 'Usage: node --experimental-transform-types dsh-desktop-next/e2e/support/run-packaged-profile-smoke.ts --artifact <DMG|NSIS installer> --output <summary.json>'

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    artifact: { type: 'string' },
    output: { type: 'string' },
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
  const extension = extname(artifactPath).toLowerCase()
  if (!((process.platform === 'darwin' && extension === '.dmg') || (process.platform === 'win32' && extension === '.exe'))) {
    console.error('Supply a macOS DMG on macOS or the Windows NSIS installer on Windows.')
    process.exitCode = 1
    return
  }
  if (outputPath === artifactPath || extname(outputPath).toLowerCase() !== '.json') {
    console.error('The smoke summary requires a separate JSON file.')
    process.exitCode = 1
    return
  }

  const desktopRoot = resolve(import.meta.dirname, '../..')
  const repoRoot = resolve(desktopRoot, '../..')
  let stage = 'read-build-identity'
  let failure: string | undefined
  let identity: { commit: string; inputsSha256: string; version: string; artifactSha256: string } | undefined
  let nsisPayload: { fileCount: number; sha256: string } | undefined
  let scenarios: PackagedProfileScenario[] | undefined
  let dispose: (() => Promise<void> | void) | undefined
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim()
    const { version } = JSON.parse(readFileSync(resolve(desktopRoot, 'package.json'), 'utf8')) as { version: string }
    const verifier = resolve(repoRoot, 'app/scripts/verify-desktop-acceptance.mjs')
    const inputs = JSON.parse(execFileSync(process.execPath, [verifier, '--print-inputs', commit], {
      cwd: repoRoot,
      encoding: 'utf8',
    })) as { commit: string; inputsSha256: string }
    if (inputs.commit !== commit || !/^[a-f0-9]{64}$/u.test(inputs.inputsSha256)) {
      throw new Error('Packaging input fingerprint does not match the source checkout.')
    }
    identity = { commit, inputsSha256: inputs.inputsSha256, version, artifactSha256: await sha256(artifactPath) }

    stage = 'prepare-artifact'
    let launch: LaunchPackagedProfile
    if (process.platform === 'darwin') {
      const { resolvePackagedAppBundle, launchPackagedMacApp } = await import('./packaged-mac-harness.ts')
      const mount = resolvePackagedAppBundle(artifactPath)
      dispose = () => mount.dispose()
      if (mount.buildInfo.repo?.commit !== commit || mount.buildInfo.repo.dirty !== false || mount.buildInfo.version !== version) {
        throw new Error('The DMG build metadata does not match the clean source checkout and package version.')
      }
      launch = (sandbox, options) => launchPackagedMacApp(sandbox, { appOrDmgPath: mount.appPath, ...options })
    } else {
      const { preparePackagedWindowsInstaller, launchPackagedWindowsApp } = await import('./packaged-windows-harness.ts')
      const installation = await preparePackagedWindowsInstaller(artifactPath)
      dispose = () => installation.dispose()
      nsisPayload = installation.payload
      launch = (sandbox, options) => launchPackagedWindowsApp(sandbox, { executablePath: installation.executablePath, ...options })
    }

    stage = 'profile-smoke'
    const { PackagedProfileSmokeError, runPackagedProfileSmoke } = await import('./packaged-profile-smoke.ts')
    try {
      scenarios = await runPackagedProfileSmoke(launch, version)
    } catch (error) {
      if (error instanceof PackagedProfileSmokeError) stage = error.stage
      throw error
    }
  } catch {
    // CI artifacts from this runner are public. Record stable steps rather than raw logs, paths or URLs.
    failure = stage
  } finally {
    try {
      await dispose?.()
    } catch {
      failure = failure ? `${failure}:artifact-cleanup` : 'artifact-cleanup'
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
    failure,
  }
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`)
  if (failure) {
    console.error(`Packaged profile smoke failed at ${failure}.`)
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
