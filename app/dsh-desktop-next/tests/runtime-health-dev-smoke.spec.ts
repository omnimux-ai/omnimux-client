import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopRuntimeHealthWriter, RUNTIME_HEALTH_FILENAME } from '../src/runtime-health.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const DEV_SMOKE_SCRIPT = join(REPO_ROOT, 'plugins/scripts/dev-smoke.mjs')

const tempRoots: string[] = []
afterEach(() => {
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop()!, { recursive: true, force: true })
  }
})

describe('DesktopRuntimeHealthWriter + dev-smoke.mjs CLI integration', () => {
  it('passes in CDP-free health-manifest mode, catches hash drift as needs-restart, and blocks on exiting', () => {
    const root = mkdtempSync(join(tmpdir(), 'omx-rh-smoke-e2e-'))
    tempRoots.push(root)
    const home = join(root, 'home')
    const evidenceRoot = join(root, 'evidence')
    const profileDir = join(home, 'profiles', 'omnimux')
    const pluginDir = join(profileDir, 'node_modules', 'omnimux-bots')
    mkdirSync(join(pluginDir, 'src'), { recursive: true })
    mkdirSync(join(pluginDir, 'lib'), { recursive: true })
    mkdirSync(evidenceRoot, { recursive: true })

    const lstartRes = spawnSync('ps', ['-p', String(process.pid), '-o', 'lstart='], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    })
    const parsedStartMs = Date.parse(lstartRes.stdout.trim())
    const startMs = Number.isFinite(parsedStartMs) ? parsedStartMs : Date.now()
    const fixtureTime = new Date(startMs - 5000)

    const profilePkg = join(profileDir, 'package.json')
    const pluginPkg = join(pluginDir, 'package.json')
    const pluginIndex = join(pluginDir, 'src', 'index.js')
    const pluginClient = join(pluginDir, 'lib', 'client.js')
    writeFileSync(profilePkg, JSON.stringify({ dependencies: { 'omnimux-bots': '0.1.0' } }))
    writeFileSync(pluginPkg, JSON.stringify({ name: 'omnimux-bots', version: '0.1.0' }))
    writeFileSync(pluginIndex, 'export const v = 1\n')
    writeFileSync(pluginClient, 'export const c = 1\n')
    for (const file of [profilePkg, pluginPkg, pluginIndex, pluginClient]) {
      utimesSync(file, fixtureTime, fixtureTime)
    }

    const writer = new DesktopRuntimeHealthWriter({
      home,
      releaseChannel: 'development',
      appVersion: '2.0.34',
      dshVersion: '0.3.0-alpha.1',
      pid: process.pid,
      processStartedAt: new Date(startMs),
      now: () => new Date(startMs + 2000),
    })

    writer.recordStartup({ profile: 'omnimux', profileDir, hostPhase: 'starting' })
    writer.recordHostPhase({ profile: 'omnimux', profileDir, hostPhase: 'ready', hostPid: process.pid })
    writer.recordRendererHealthy()

    const healthFile = join(home, RUNTIME_HEALTH_FILENAME)
    const profilePlugins = join(profileDir, 'node_modules')

    const passRun = spawnSync(
      process.execPath,
      [
        DEV_SMOKE_SCRIPT,
        '--health-file', healthFile,
        '--profile-plugins', profilePlugins,
        '--evidence-root', evidenceRoot,
        '--plugins', 'omnimux-bots',
        '--allow-any-process',
      ],
      { encoding: 'utf8' },
    )
    expect(passRun.status).toBe(0)
    expect(passRun.stdout).toContain('status=pass')
    expect(passRun.stdout).toContain('mode=health-manifest')

    // Mutate materialized plugin without restarting process -> must flag needs-restart via SHA-256 mismatch.
    writeFileSync(join(pluginDir, 'lib', 'client.js'), 'export const c = 2\n')
    const staleRun = spawnSync(
      process.execPath,
      [
        DEV_SMOKE_SCRIPT,
        '--health-file', healthFile,
        '--profile-plugins', profilePlugins,
        '--evidence-root', evidenceRoot,
        '--plugins', 'omnimux-bots',
        '--allow-any-process',
      ],
      { encoding: 'utf8' },
    )
    expect(staleRun.status).toBe(0)
    expect(staleRun.stdout).toContain('status=needs-restart')
    const reportPath = join(evidenceRoot, '.workbuddy', 'evidence', 'dev-smoke', 'dev-smoke-report.json')
    const staleReport = JSON.parse(readFileSync(reportPath, 'utf8'))
    expect(staleReport.probeMode).toBe('health-manifest')
    expect(staleReport.needsRestart).toBe(true)

    // Exiting state -> exit 2 (blocked)
    writer.recordExiting()
    const exitingRun = spawnSync(
      process.execPath,
      [
        DEV_SMOKE_SCRIPT,
        '--health-file', healthFile,
        '--evidence-root', evidenceRoot,
        '--allow-any-process',
      ],
      { encoding: 'utf8' },
    )
    expect(exitingRun.status).toBe(2)
    expect(exitingRun.stdout).toContain('status=blocked')
  })
})
