import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  CHROME_OVERRIDE_ENV_VARS,
  CHROME_PATH_COMMANDS,
  LINUX_CHROME_BINARIES,
  MAC_CHROME_BINARIES,
  WINDOWS_CHROME_RELATIVE,
  buildHeadlessChromeArgs,
  candidateChromePaths,
  locateChromeBrowser,
  locateChromeBrowserAsync,
} from '../src/chrome.js'

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'host-kit-chrome-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('@omnimux/host-kit chrome locator & args', () => {
  it('exposes canonical override vars, binary lists, and deduplicated override priority', () => {
    assert.deepEqual(CHROME_OVERRIDE_ENV_VARS, ['OMNIMUX_CHROME_PATH', 'CHROME_PATH', 'CHROME_BIN'])
    assert.equal(MAC_CHROME_BINARIES.length, 5)
    assert.equal(LINUX_CHROME_BINARIES.length, 6)
    assert.equal(WINDOWS_CHROME_RELATIVE.length, 4)
    assert.equal(CHROME_PATH_COMMANDS.length, 5)

    const paths = candidateChromePaths(
      { OMNIMUX_CHROME_PATH: '/custom/chrome', CHROME_PATH: '/custom/chrome', CHROME_BIN: '/fallback/chrome' },
      'linux',
    )
    assert.equal(paths[0], '/custom/chrome')
    assert.equal(paths[1], '/fallback/chrome')
    assert.equal(new Set(paths).size, paths.length)
  })

  it('expands both mac-arm64 and mac-x64 cache bundles ordered by arch and supports bare headless shells', (t) => {
    const home = makeTempDir(t)
    const arm64Chrome = join(
      home,
      'Library',
      'Caches',
      'puppeteer',
      'chrome',
      'mac_arm-131.0.0.0',
      'chrome-mac-arm64',
      'chrome-mac-arm64',
      'Google Chrome for Testing.app',
      'Contents',
      'MacOS',
      'Google Chrome for Testing',
    )
    const x64Shell = join(
      home,
      '.cache',
      'ms-playwright',
      'chromium-1148',
      'chrome-mac',
      'chrome-headless-shell-mac-x64',
      'chrome-headless-shell',
    )
    mkdirSync(join(arm64Chrome, '..'), { recursive: true })
    mkdirSync(join(x64Shell, '..'), { recursive: true })
    writeFileSync(arm64Chrome, '')
    writeFileSync(x64Shell, '')

    const arm64Candidates = candidateChromePaths({}, 'darwin', { homeDir: home, arch: 'arm64' })
    const x64Candidates = candidateChromePaths({}, 'darwin', { homeDir: home, arch: 'x64' })
    assert.ok(arm64Candidates.includes(arm64Chrome))
    assert.ok(arm64Candidates.includes(x64Shell))
    assert.ok(
      x64Candidates.some((p) => p.includes('chrome-mac-x64')),
      'Intel macOS candidates must include chrome-mac-x64 bundles',
    )
    const firstPuppeteerX64 = x64Candidates.findIndex((p) => p.includes('chrome-mac-x64'))
    const firstPuppeteerArm64 = x64Candidates.findIndex((p) => p.includes('mac_arm-131.0.0.0/chrome-mac-arm64/chrome-mac-arm64'))
    assert.ok(firstPuppeteerX64 >= 0 && firstPuppeteerArm64 >= 0 && firstPuppeteerX64 < firstPuppeteerArm64)
  })

  it('resolves win32 PATH commands with .exe suffix and semicolon delimiter without splitting drive colons', () => {
    const winPaths = candidateChromePaths(
      {
        PROGRAMFILES: 'C:\\Program Files',
        LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
        PATH: 'C:\\tools\\bin;D:\\browsers',
      },
      'win32',
    )
    assert.ok(winPaths.includes(join('C:\\tools\\bin', 'google-chrome.exe')))
    assert.ok(winPaths.includes(join('D:\\browsers', 'chrome.exe')))
    assert.equal(winPaths.some((p) => p === join('C', 'google-chrome.exe')), false)
  })

  it('respects strictOverride vs fallback and isolates throwing probes', async (t) => {
    const home = makeTempDir(t)
    const customFile = join(home, 'custom-chrome')
    writeFileSync(customFile, '')

    assert.equal(
      locateChromeBrowser({ OMNIMUX_CHROME_PATH: '/missing/chrome' }, {
        platform: 'linux',
        strictOverride: true,
        isFile: (p) => p === customFile,
      }),
      null,
    )

    assert.equal(
      locateChromeBrowser({ OMNIMUX_CHROME_PATH: '/missing/chrome' }, {
        platform: 'darwin',
        strictOverride: false,
        isFile: (p) => p.endsWith('/Chromium'),
      }),
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    )

    const warnings = []
    let calls = 0
    const recovered = locateChromeBrowser({}, {
      platform: 'darwin',
      isFile: (candidate) => {
        calls += 1
        if (calls === 1) throw new Error('EACCES')
        return candidate.endsWith('/Chromium')
      },
      onWarning: (err, candidate) => warnings.push({ message: err.message, candidate }),
    })
    assert.equal(recovered, '/Applications/Chromium.app/Contents/MacOS/Chromium')
    assert.equal(warnings.length, 1)

    const asyncStrictMissing = await locateChromeBrowserAsync(
      { OMNIMUX_CHROME_PATH: join(home, 'does-not-exist') },
      { platform: 'linux', homeDir: home, strictOverride: true },
    )
    assert.equal(asyncStrictMissing, null)

    const asyncStrictFound = await locateChromeBrowserAsync(
      { OMNIMUX_CHROME_PATH: customFile },
      { platform: 'linux', homeDir: home, strictOverride: true },
    )
    assert.equal(asyncStrictFound, customFile)

    const pwExec = join(
      home,
      '.cache',
      'ms-playwright',
      'chromium-1200',
      'chrome-linux',
      'chrome-headless-shell-linux64',
      'chrome-headless-shell',
    )
    mkdirSync(join(pwExec, '..'), { recursive: true })
    writeFileSync(pwExec, '')

    const foundAsync = await locateChromeBrowserAsync(
      { PATH: '' },
      {
        platform: 'linux',
        homeDir: home,
        isFile: async (candidate) => {
          if (!candidate.startsWith(home)) return false
          return (await stat(candidate).catch(() => null))?.isFile() === true
        },
      },
    )
    assert.equal(foundAsync, pwExec)

    const asyncWarnings = []
    let asyncCalls = 0
    const foundWithThrowingProbe = await locateChromeBrowserAsync(
      { PATH: '' },
      {
        platform: 'darwin',
        homeDir: home,
        isFile: async (candidate) => {
          asyncCalls += 1
          if (asyncCalls === 1) throw new Error('EPERM')
          return candidate.endsWith('/Chromium')
        },
        onWarning: (err, target) => asyncWarnings.push({ message: err.message, target }),
      },
    )
    assert.equal(foundWithThrowingProbe, '/Applications/Chromium.app/Contents/MacOS/Chromium')
    assert.equal(asyncWarnings.length, 1)
  })

  it('builds standardized headless args for both basic proxy and hardened airgap modes', () => {
    const basicArgs = buildHeadlessChromeArgs('/tmp/profile-a', { proxyServer: 'http://127.0.0.1:8888' })
    assert.ok(basicArgs.includes('--headless=new'))
    assert.ok(basicArgs.includes('--use-mock-keychain'))
    assert.ok(basicArgs.includes('--password-store=basic'))
    assert.ok(basicArgs.includes('--user-data-dir=/tmp/profile-a'))
    assert.ok(basicArgs.includes('--window-size=1440,900'))
    assert.ok(basicArgs.includes('--disable-gpu'))
    assert.ok(basicArgs.includes('--proxy-server=http://127.0.0.1:8888'))
    assert.ok(basicArgs.includes('--proxy-bypass-list=<-loopback>'))
    assert.ok(basicArgs.includes('--disable-quic'))
    assert.ok(basicArgs.includes('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'))
    assert.equal(basicArgs.includes('--disable-dev-shm-usage'), false)
    assert.equal(basicArgs.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'), false)
    assert.equal(basicArgs.at(-1), 'about:blank')

    const airgapArgs = buildHeadlessChromeArgs('/tmp/profile-b', {
      proxyServer: 'http://127.0.0.1:9999',
      webgl: true,
      width: 1080,
      height: 1920,
      disableDevShmUsage: true,
      disableNonProxiedUdp: true,
      extraArgs: ['--custom-flag'],
    })
    assert.ok(airgapArgs.includes('--window-size=1080,1920'))
    assert.ok(airgapArgs.includes('--use-mock-keychain'))
    assert.ok(airgapArgs.includes('--password-store=basic'))
    assert.ok(airgapArgs.includes('--disable-dev-shm-usage'))
    assert.ok(airgapArgs.includes('--use-gl=angle'))
    assert.ok(airgapArgs.includes('--use-angle=swiftshader'))
    assert.ok(airgapArgs.includes('--enable-unsafe-swiftshader'))
    assert.equal(airgapArgs.includes('--disable-gpu'), false)
    assert.ok(airgapArgs.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'))
    assert.ok(airgapArgs.includes('--custom-flag'))
    assert.equal(airgapArgs.at(-1), 'about:blank')
  })
})
