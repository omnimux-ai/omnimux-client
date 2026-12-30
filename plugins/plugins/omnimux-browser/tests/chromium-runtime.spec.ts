import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  chromiumLaunchArgs,
  evaluatePairingE2EEnvironment,
  isStrictE2EEnvironment,
  resolveChromiumExecutable,
} from './e2e/chromium-runtime.ts'

describe('pairing E2E Chromium runtime and CI meta-gate', () => {
  it('recognizes strict mode from CI and OMNIMUX_REQUIRE_BROWSER_E2E flags', () => {
    expect(isStrictE2EEnvironment({})).toBe(false)
    expect(isStrictE2EEnvironment({ CI: 'false' })).toBe(false)
    expect(isStrictE2EEnvironment({ CI: 'true' })).toBe(true)
    expect(isStrictE2EEnvironment({ CI: '1' })).toBe(true)
    expect(isStrictE2EEnvironment({ OMNIMUX_REQUIRE_BROWSER_E2E: 'true' })).toBe(true)
    expect(isStrictE2EEnvironment({ OMNIMUX_REQUIRE_BROWSER_E2E: '1' })).toBe(true)
  })

  it('resolves Chrome for Testing binaries across Linux, macOS, and Windows caches', () => {
    const linuxX64 = '/mock-linux-home/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'
    expect(resolveChromiumExecutable({
      env: {},
      homeDir: '/mock-linux-home',
      platform: 'linux',
      playwrightExecutablePath: () => undefined,
      existsSync: (p) => p === '/mock-linux-home/.cache/ms-playwright' || p === linuxX64,
      readdirSync: () => ['chromium-1255'],
    })).toBe(linuxX64)

    const linuxArm64 = '/custom-cache/chromium-1300/chrome-linux-arm64/chrome'
    expect(resolveChromiumExecutable({
      env: { PLAYWRIGHT_BROWSERS_PATH: '/custom-cache' },
      homeDir: '/mock-linux-home',
      platform: 'linux',
      playwrightExecutablePath: () => undefined,
      existsSync: (p) => p === '/custom-cache' || p === linuxArm64,
      readdirSync: () => ['chromium-1200', 'chromium-1300'],
    })).toBe(linuxArm64)

    const linuxLegacy = '/mock-linux-home/.cache/ms-playwright/chromium-1140/chrome-linux/chrome'
    expect(resolveChromiumExecutable({
      env: {},
      homeDir: '/mock-linux-home',
      platform: 'linux',
      playwrightExecutablePath: () => undefined,
      existsSync: (p) => p === '/mock-linux-home/.cache/ms-playwright' || p === linuxLegacy,
      readdirSync: () => ['chromium-1140'],
    })).toBe(linuxLegacy)

    const macArm64 = '/mac-home/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
    expect(resolveChromiumExecutable({
      env: {},
      homeDir: '/mac-home',
      platform: 'darwin',
      playwrightExecutablePath: () => undefined,
      existsSync: (p) => p === '/mac-home/Library/Caches/ms-playwright' || p === macArm64,
      readdirSync: () => ['chromium-1255'],
    })).toBe(macArm64)

    const winX64 = 'C:\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe'
    const normalizedWinX64 = resolveChromiumExecutable({
      env: { LOCALAPPDATA: 'C:\\Local' },
      homeDir: 'C:\\mock-win-home',
      platform: 'win32',
      playwrightExecutablePath: () => undefined,
      existsSync: (p) => p.includes('ms-playwright') && (p.endsWith('ms-playwright') || p.endsWith('chrome.exe')),
      readdirSync: () => ['chromium-1255'],
    })
    expect(normalizedWinX64).toContain('chrome.exe')
    expect(winX64).toContain('chrome.exe')
  })

  it('prefers playwrightExecutablePath and never falls back past a broken explicit override', () => {
    const pwBinary = '/opt/pw/chrome'
    expect(resolveChromiumExecutable({
      env: {},
      homeDir: '/mock-linux-home',
      platform: 'linux',
      playwrightExecutablePath: () => pwBinary,
      existsSync: (p) => p === pwBinary,
      readdirSync: () => { throw new Error('cache scan should not run') },
    })).toBe(pwBinary)

    const validOverride = '/opt/custom/chrome-for-testing'
    expect(resolveChromiumExecutable({
      env: { OMNIMUX_E2E_CHROME_PATH: validOverride },
      homeDir: '/mock-linux-home',
      platform: 'linux',
      playwrightExecutablePath: () => pwBinary,
      existsSync: (p) => p === validOverride,
      readdirSync: () => ['chromium-1255'],
    })).toBe(validOverride)

    expect(resolveChromiumExecutable({
      env: { OMNIMUX_E2E_CHROME_PATH: '/missing/override-chrome' },
      homeDir: '/mock-linux-home',
      platform: 'linux',
      playwrightExecutablePath: () => pwBinary,
      existsSync: (p) => p === pwBinary,
      readdirSync: () => ['chromium-1255'],
    })).toBeUndefined()

    // Never fall back to branded system Chrome (137+ ignores --load-extension).
    expect(resolveChromiumExecutable({
      env: {},
      homeDir: '/mock-linux-home',
      platform: 'linux',
      playwrightExecutablePath: () => undefined,
      existsSync: (p) => p === '/usr/bin/google-chrome',
      readdirSync: () => [],
    })).toBeUndefined()
  })

  it('fails closed in strict mode when any prerequisite is missing and skips only in non-strict local mode', () => {
    expect(evaluatePairingE2EEnvironment({
      hasPlaywright: true,
      executable: '/opt/pw/chrome',
      distDir: '/ext/dist',
      env: { CI: 'true' },
      existsSync: (p) => p === '/opt/pw/chrome' || p === '/ext/dist/manifest.json',
    })).toEqual({ runnable: true, executable: '/opt/pw/chrome', missing: [] })

    expect(evaluatePairingE2EEnvironment({
      hasPlaywright: false,
      executable: undefined,
      distDir: '/ext/dist',
      env: {},
      existsSync: () => false,
    })).toMatchObject({
      runnable: false,
      executable: undefined,
      missing: expect.arrayContaining([
        expect.stringContaining('playwright-core'),
        expect.stringContaining('Playwright Chromium'),
        expect.stringContaining('manifest.json'),
      ]),
    })

    for (const env of [{ CI: 'true' }, { CI: '1' }, { OMNIMUX_REQUIRE_BROWSER_E2E: '1' }]) {
      expect(() => evaluatePairingE2EEnvironment({
        hasPlaywright: true,
        executable: undefined,
        distDir: '/ext/dist',
        env,
        existsSync: (p) => p === '/ext/dist/manifest.json',
      })).toThrow(/strict fail-closed/u)

      expect(() => evaluatePairingE2EEnvironment({
        hasPlaywright: false,
        executable: '/opt/pw/chrome',
        distDir: '/ext/dist',
        env,
        existsSync: (p) => p === '/opt/pw/chrome' || p === '/ext/dist/manifest.json',
      })).toThrow(/playwright-core package not resolvable/u)

      expect(() => evaluatePairingE2EEnvironment({
        hasPlaywright: true,
        executable: '/opt/pw/chrome',
        distDir: '/ext/dist',
        env,
        existsSync: (p) => p === '/opt/pw/chrome',
      })).toThrow(/manifest\.json missing/u)
    }
  })

  it('builds Linux sandbox args only on Linux and includes extension flags when requested', () => {
    expect(chromiumLaunchArgs({ extensionDir: '/ext/dist', platform: 'linux' })).toEqual([
      '--disable-extensions-except=/ext/dist',
      '--load-extension=/ext/dist',
      '--no-first-run',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
    ])
    expect(chromiumLaunchArgs({ extensionDir: '/ext/dist', platform: 'darwin' })).toEqual([
      '--disable-extensions-except=/ext/dist',
      '--load-extension=/ext/dist',
      '--no-first-run',
    ])
    expect(chromiumLaunchArgs({ platform: 'darwin' })).toEqual(['--no-first-run'])
  })

  it('wires strict real-Chromium pairing E2E into quality-gate.yml rest shard and package.json', () => {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8')) as {
      scripts?: Record<string, string>
    }
    expect(pkg.scripts?.['test:e2e:pairing']).toBe(
      'vitest run --config vitest.e2e.config.ts tests/e2e/pairing-real-host.e2e.spec.ts',
    )

    const workflow = readFileSync(resolve(import.meta.dirname, '../../../../.github/workflows/quality-gate.yml'), 'utf8')
    const pluginTestsIdx = workflow.indexOf('\n  plugin-tests:\n')
    const fullScanIdx = workflow.indexOf('\n  full-scan:\n')
    expect(pluginTestsIdx).toBeGreaterThan(-1)
    expect(fullScanIdx).toBeGreaterThan(pluginTestsIdx)
    const pluginTestsBlock = workflow.slice(pluginTestsIdx, fullScanIdx)

    expect(pluginTestsBlock).toContain('playwright-core install --no-shell chromium')
    expect(pluginTestsBlock).toContain('playwright-core install-deps chromium')
    expect(pluginTestsBlock).toContain("OMNIMUX_REQUIRE_BROWSER_E2E: '1'")
    expect(pluginTestsBlock).toContain('corepack pnpm --config.verify-deps-before-run=false --filter omnimux-browser run test:e2e:pairing')
    expect(pluginTestsBlock).toContain("if: matrix.shard == 'rest'")
  })
})
