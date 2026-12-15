import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DesktopRuntimeHealthWriter,
  RUNTIME_HEALTH_FILENAME,
  collectProfilePluginFingerprints,
  sanitizeHealthError,
} from '../src/runtime-health.ts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

describe('runtime-health manifest writer', () => {
  it('sanitizes errors without keeping URLs, bearer tokens, cookies, or local paths', () => {
    const raw = new Error(
      'Failed http://127.0.0.1:45120/secret token=abc123 Authorization=xyz Bearer supersecret.jwt /Users/tester/.omnimux-dev/secret.txt',
    )
    const clean = sanitizeHealthError(raw)
    expect(clean).not.toContain('127.0.0.1')
    expect(clean).not.toContain('abc123')
    expect(clean).not.toContain('supersecret.jwt')
    expect(clean).not.toContain('/Users/tester')
    expect(clean.length).toBeLessThanOrEqual(160)
    expect(clean).toContain('[redacted-url]')
    expect(clean).toContain('[redacted-path]')
  })

  it('collects sorted plugin SHA-256 and mtime records across bundles and symlinked pnpm packages', () => {
    const home = tempDir('omx-rh-plugins-')
    const profileDir = join(home, 'profiles', 'omnimux')
    const storePkg = join(home, 'store', 'omnimux-bots')
    const symlinkTarget = join(profileDir, 'node_modules', 'omnimux-bots')
    mkdirSync(join(storePkg, 'src'), { recursive: true })
    mkdirSync(join(storePkg, 'lib'), { recursive: true })
    mkdirSync(join(profileDir, 'node_modules'), { recursive: true })

    writeFileSync(
      join(profileDir, 'package.json'),
      JSON.stringify({
        name: 'profile-omnimux',
        dsh: { profile: { bundles: ['omnimux', '../escape', 'omnimux-bots'] } },
        dependencies: { omnimux: 'file:.materialize-snapshots/plugins/omnimux', 'omnimux-bots': 'link:../../store/omnimux-bots' },
      }),
    )

    const hostCode = 'export function apply() { return 1 }\n'
    const clientCode = 'export const client = 2\n'
    writeFileSync(join(storePkg, 'package.json'), JSON.stringify({ name: 'omnimux-bots', version: '0.1.0', main: './src/index.js' }))
    writeFileSync(join(storePkg, 'src', 'index.js'), hostCode)
    writeFileSync(join(storePkg, 'lib', 'client.js'), clientCode)
    symlinkSync(storePkg, symlinkTarget)

    const hubDir = join(profileDir, 'node_modules', 'omnimux')
    mkdirSync(join(hubDir, 'src'), { recursive: true })
    const hubCode = 'export function hub() {}\n'
    writeFileSync(join(hubDir, 'package.json'), JSON.stringify({ name: 'omnimux', version: '0.1.11' }))
    writeFileSync(join(hubDir, 'src', 'index.js'), hubCode)

    const records = collectProfilePluginFingerprints(profileDir)
    expect(records.map(r => r.name)).toEqual(['omnimux', 'omnimux-bots'])

    const bots = records.find(r => r.name === 'omnimux-bots')!
    expect(bots.version).toBe('0.1.0')
    expect(bots.entry).toBe('src/index.js')
    expect(bots.entrySha256).toBe(createHash('sha256').update(hostCode).digest('hex'))
    expect(bots.clientEntry).toBe('lib/client.js')
    expect(bots.clientSha256).toBe(createHash('sha256').update(clientCode).digest('hex'))
    expect(typeof bots.mtimeSec).toBe('number')
  })

  it('tracks starting -> host-ready -> ready -> exiting and refuses symlinked manifest targets', () => {
    const home = tempDir('omx-rh-lifecycle-')
    const profileDir = join(home, 'profiles', 'omnimux')
    mkdirSync(join(profileDir, 'node_modules', 'omnimux-bots', 'src'), { recursive: true })
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: { 'omnimux-bots': '0.1.0' } }))
    writeFileSync(join(profileDir, 'node_modules', 'omnimux-bots', 'package.json'), JSON.stringify({ name: 'omnimux-bots', version: '0.1.0' }))
    writeFileSync(join(profileDir, 'node_modules', 'omnimux-bots', 'src', 'index.js'), 'export const ok = true\n')

    let tick = 0
    const times = [
      new Date('2026-12-15T10:00:00.000Z'),
      new Date('2026-12-15T10:00:01.000Z'),
      new Date('2026-12-15T10:00:02.000Z'),
      new Date('2026-12-15T10:00:03.000Z'),
      new Date('2026-12-15T10:00:04.000Z'),
    ]
    const warnings: string[] = []
    const writer = new DesktopRuntimeHealthWriter({
      home,
      releaseChannel: 'development',
      appVersion: '2.0.34',
      dshVersion: '0.3.0-alpha.1',
      pid: 43210,
      processStartedAt: new Date('2026-12-15T10:00:00.000Z'),
      now: () => times[Math.min(tick++, times.length - 1)]!,
      warn: msg => warnings.push(msg),
    })

    const s1 = writer.recordStartup({ profile: 'omnimux', profileDir, hostPhase: 'starting', hostPid: null })
    expect(s1?.status).toBe('starting')
    expect(s1?.rendererHealthy).toBe(false)
    expect(s1?.plugins).toHaveLength(1)

    const fileInfo = lstatSync(join(home, RUNTIME_HEALTH_FILENAME))
    expect(fileInfo.mode & 0o777).toBe(0o600)

    const s2 = writer.recordHostPhase({ profile: 'omnimux', profileDir, hostPhase: 'ready', hostPid: 54321 })
    expect(s2?.status).toBe('host-ready')
    expect(s2?.hostPid).toBe(54321)
    expect(s2?.hostReadyAt).toBeTruthy()

    const s3 = writer.recordRendererHealthy()
    expect(s3?.status).toBe('ready')
    expect(s3?.rendererHealthy).toBe(true)
    expect(s3?.firstPaintAt).toBeTruthy()
    expect(s3?.bootErrorCount).toBe(0)

    const rawText = readFileSync(join(home, RUNTIME_HEALTH_FILENAME), 'utf8')
    expect(rawText).not.toContain(home)

    const s4 = writer.recordRendererFailure('token=leaked /Users/tester/secret failure')
    expect(s4?.status).toBe('error')
    expect(s4?.bootErrorCount).toBe(1)
    expect(s4?.lastError).not.toContain('leaked')
    expect(s4?.lastError).not.toContain('/Users/tester')

    const s5 = writer.recordExiting()
    expect(s5?.status).toBe('exiting')
    expect(warnings).toEqual([])

    const symlinkHome = tempDir('omx-rh-symlink-')
    const victim = join(symlinkHome, 'victim.txt')
    writeFileSync(victim, 'untouched\n')
    symlinkSync(victim, join(symlinkHome, RUNTIME_HEALTH_FILENAME))
    const symlinkWarnings: string[] = []
    const blockedWriter = new DesktopRuntimeHealthWriter({
      home: symlinkHome,
      releaseChannel: 'development',
      appVersion: '2.0.34',
      warn: msg => symlinkWarnings.push(msg),
    })
    expect(blockedWriter.recordStartup({ profile: 'omnimux' })).toBeUndefined()
    expect(readFileSync(victim, 'utf8')).toBe('untouched\n')
    expect(symlinkWarnings).toHaveLength(1)
  })
})
