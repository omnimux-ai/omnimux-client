import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  FFMPEG_ENV_KEYS,
  collectAutoProbeCandidates,
  createFfmpegResolver,
  expandConfiguredPairs,
  formatInstallHint,
  normalizeConfiguredPath,
  resolveConfiguredSource,
  resolveManagedFfmpegDir,
} from './resolver.js'

function dirent(name, dir = true) {
  return { name, isDirectory: () => dir }
}

function makeFakeFs({ dirs = new Set(), entries = {} } = {}) {
  const normalizedDirs = new Set([...dirs].map((d) => d.toLowerCase()))
  const statFn = async (target) => {
    const key = String(target).toLowerCase()
    if (normalizedDirs.has(key)) return { isDirectory: () => true }
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }
  const readdirFn = async (target) => {
    const key = String(target)
    if (Object.hasOwn(entries, key)) return entries[key]
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }
  return { statFn, readdirFn }
}

describe('omnimux/ffmpeg resolver', () => {
  it('enforces unified env priority and explicit > settings > env > auto precedence', () => {
    assert.deepEqual(FFMPEG_ENV_KEYS, [
      'OMNIMUX_FFMPEG_PATH',
      'OMNIMUX_VIDEO_FFMPEG_PATH',
      'DSH_VIDEO_FFMPEG_PATH',
      'FFMPEG_PATH',
    ])

    const envAll = {
      OMNIMUX_FFMPEG_PATH: '  "C:\\Tools\\ffmpeg-1\\bin\\ffmpeg.exe"  ',
      OMNIMUX_VIDEO_FFMPEG_PATH: 'C:\\Tools\\ffmpeg-2\\bin\\ffmpeg.exe',
      DSH_VIDEO_FFMPEG_PATH: 'C:\\Tools\\ffmpeg-3\\bin\\ffmpeg.exe',
      FFMPEG_PATH: 'C:\\Tools\\ffmpeg-4\\bin\\ffmpeg.exe',
    }
    assert.deepEqual(
      resolveConfiguredSource({ ffmpegPath: '/explicit/ffmpeg', settings: { ffmpegPath: '/settings/ffmpeg' }, env: envAll }),
      { configuredPath: '/explicit/ffmpeg', source: 'explicit', invalid: false, error: '' },
    )
    assert.deepEqual(
      resolveConfiguredSource({ settings: { ffmpegPath: '  /settings/ffmpeg  ' }, env: envAll }),
      { configuredPath: '/settings/ffmpeg', source: 'settings', invalid: false, error: '' },
    )
    assert.deepEqual(
      resolveConfiguredSource({ settings: { ffmpegPath: '' }, env: envAll }),
      { configuredPath: 'C:\\Tools\\ffmpeg-1\\bin\\ffmpeg.exe', source: 'env', envKey: 'OMNIMUX_FFMPEG_PATH', invalid: false, error: '' },
    )
    assert.deepEqual(
      resolveConfiguredSource({ env: { FFMPEG_PATH: '/usr/local/bin/ffmpeg' }, ignoreSettings: true, settings: { ffmpegPath: '/settings/ffmpeg' } }),
      { configuredPath: '/usr/local/bin/ffmpeg', source: 'env', envKey: 'FFMPEG_PATH', invalid: false, error: '' },
    )
    assert.deepEqual(
      resolveConfiguredSource({ settings: { ffmpegPath: '' }, env: {} }),
      { configuredPath: '', source: 'auto', invalid: false, error: '' },
    )
  })

  it('rejects control characters and overlong strings in normalizeConfiguredPath', () => {
    assert.deepEqual(normalizeConfiguredPath('  "C:\\ffmpeg\\bin\\ffmpeg.exe" '), { ok: true, value: 'C:\\ffmpeg\\bin\\ffmpeg.exe' })
    assert.deepEqual(normalizeConfiguredPath("  '/opt/homebrew/bin/ffmpeg' "), { ok: true, value: '/opt/homebrew/bin/ffmpeg' })
    assert.equal(normalizeConfiguredPath('bad\npath').ok, false)
    assert.equal(normalizeConfiguredPath('bad\0path').ok, false)
    assert.equal(normalizeConfiguredPath('x'.repeat(5000)).ok, false)
    assert.equal(normalizeConfiguredPath(123).ok, false)
  })

  it('expands Windows/POSIX executable, dir, dir\\bin, ffprobe sibling, and missing .exe pairs', async () => {
    const { statFn } = makeFakeFs({
      dirs: new Set(['C:\\ffmpeg', 'C:\\ffmpeg\\bin', '/opt/ffmpeg']),
    })
    assert.deepEqual(
      await expandConfiguredPairs('C:\\ffmpeg', { platform: 'win32', statFn }),
      [
        ['C:\\ffmpeg\\ffmpeg.exe', 'C:\\ffmpeg\\ffprobe.exe'],
        ['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\ffmpeg\\bin\\ffprobe.exe'],
      ],
    )
    assert.deepEqual(
      await expandConfiguredPairs('C:\\ffmpeg\\bin\\ffmpeg', { platform: 'win32', statFn }),
      [
        ['C:\\ffmpeg\\bin\\ffmpeg', 'C:\\ffmpeg\\bin\\ffprobe.exe'],
        ['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\ffmpeg\\bin\\ffprobe.exe'],
      ],
    )
    assert.deepEqual(
      await expandConfiguredPairs('C:\\ffmpeg\\bin\\ffprobe.exe', { platform: 'win32', statFn }),
      [['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\ffmpeg\\bin\\ffprobe.exe']],
    )
    assert.deepEqual(
      await expandConfiguredPairs('C:\\ffmpeg\\bin\\ffprobe', { platform: 'win32', statFn }),
      [
        ['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\ffmpeg\\bin\\ffprobe'],
        ['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\ffmpeg\\bin\\ffprobe.exe'],
      ],
    )
    assert.deepEqual(
      await expandConfiguredPairs('/opt/ffmpeg', { platform: 'darwin', statFn }),
      [
        ['/opt/ffmpeg/ffmpeg', '/opt/ffmpeg/ffprobe'],
        ['/opt/ffmpeg/bin/ffmpeg', '/opt/ffmpeg/bin/ffprobe'],
      ],
    )
  })

  it('collects managed dir > PATH > Windows fallback dirs (WinGet, Scoop, Choco, ProgramFiles)', async () => {
    const env = {
      DSH_HOME: 'C:\\Users\\tester\\.dsh-custom',
      USERPROFILE: 'C:\\Users\\tester',
      LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
      SCOOP: 'D:\\scoop',
      ChocolateyInstall: 'D:\\choco',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      ProgramData: 'C:\\ProgramData',
    }
    const { readdirFn } = makeFakeFs({
      entries: {
        'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Packages': [
          dirent('Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe'),
          dirent('Some.Other.Package'),
        ],
        'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe': [
          dirent('ffmpeg-8.1-full_build'),
        ],
      },
    })

    assert.equal(resolveManagedFfmpegDir({ env, homeDir: 'C:\\Users\\tester', platform: 'win32' }), 'C:\\Users\\tester\\.dsh-custom\\omnimux\\tools\\ffmpeg\\bin')
    const candidates = await collectAutoProbeCandidates({
      platform: 'win32',
      env,
      homeDir: 'C:\\Users\\tester',
      readdirFn,
    })
    assert.equal(candidates[0].source, 'managed')
    assert.equal(candidates[0].ffmpeg, 'C:\\Users\\tester\\.dsh-custom\\omnimux\\tools\\ffmpeg\\bin\\ffmpeg.exe')
    assert.deepEqual(candidates[1], { ffmpeg: 'ffmpeg.exe', ffprobe: 'ffprobe.exe', source: 'path' })

    const paths = candidates.map((c) => c.ffmpeg)
    assert.ok(paths.includes('C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Links\\ffmpeg.exe'))
    assert.ok(paths.includes('C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1-full_build\\bin\\ffmpeg.exe'))
    assert.ok(paths.includes('D:\\scoop\\shims\\ffmpeg.exe'))
    assert.ok(paths.includes('D:\\choco\\bin\\ffmpeg.exe'))
    assert.ok(paths.includes('C:\\ffmpeg\\bin\\ffmpeg.exe'))
    assert.ok(paths.includes('C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe'))
  })

  it('fails closed on invalid explicit/settings/env path without falling back to PATH, and supports hot reload', async () => {
    let settings = { ffmpegPath: 'C:\\broken\\ffmpeg.exe' }
    const validWinGet = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Links\\ffmpeg.exe'
    const validWinGetProbe = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Links\\ffprobe.exe'
    const validCustomDir = 'D:\\Tools\\ffmpeg'
    const validCustomBin = 'D:\\Tools\\ffmpeg\\bin\\ffmpeg.exe'
    const validCustomProbe = 'D:\\Tools\\ffmpeg\\bin\\ffprobe.exe'

    const { statFn, readdirFn } = makeFakeFs({ dirs: new Set([validCustomDir, 'D:\\Tools\\ffmpeg\\bin']) })
    const probed = []
    const working = new Set([
      `${validWinGet}|${validWinGetProbe}`,
      `${validCustomBin}|${validCustomProbe}`,
    ])
    const resolver = createFfmpegResolver({
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
        FFMPEG_PATH: 'ffmpeg.exe',
      },
      getSettings: () => settings,
      getHomeDir: () => 'C:\\Users\\tester',
      statFn,
      readdirFn,
      runChild(cmd) {
        probed.push(cmd)
        const ok = cmd === validWinGet || cmd === validWinGetProbe
          || cmd === validCustomBin || cmd === validCustomProbe
          || cmd === 'ffmpeg.exe' || cmd === 'ffprobe.exe'
        const stdout = cmd.toLowerCase().includes('ffprobe')
          ? 'ffprobe version 8.1.2 Copyright'
          : 'ffmpeg version 8.1.2 Copyright'
        return {
          child: { kill() {} },
          done: Promise.resolve({ code: ok ? 0 : 1, stdout: ok ? stdout : '', stderr: ok ? '' : 'not found' }),
        }
      },
    })

    // Invalid configured path MUST NOT fall back to PATH/WinGet even when FFMPEG_PATH is set
    const badRes = await resolver.resolveAsync()
    assert.equal(badRes.missing, true)
    assert.equal(badRes.source, 'settings')
    assert.equal(resolver.getCached(), null)
    assert.ok(!probed.includes(validWinGet))
    assert.ok(!probed.includes('ffmpeg.exe'))

    // Update settings to valid directory containing bin\ffmpeg.exe -> resolves after invalidate()
    settings = { ffmpegPath: `"${validCustomDir}"` }
    resolver.invalidate()
    const customRes = await resolver.resolveAsync()
    assert.equal(customRes.missing, false)
    assert.equal(customRes.source, 'settings')
    assert.equal(customRes.ffmpeg, validCustomBin)
    assert.equal(customRes.ffprobe, validCustomProbe)
    assert.equal(customRes.version, '8.1.2')
    assert.equal(resolver.getCached()?.ffmpeg, validCustomBin)
    assert.equal(working.has(`${customRes.ffmpeg}|${customRes.ffprobe}`), true)

    // Changing settings invalidates getCached() even before invalidate()
    settings = { ffmpegPath: '' }
    assert.equal(resolver.getCached(), null)
  })

  it('fails closed on malformed higher-precedence inputs without falling through to env or PATH', async () => {
    const probed = []
    const resolver = createFfmpegResolver({
      platform: 'win32',
      env: { FFMPEG_PATH: 'ffmpeg.exe' },
      getSettings: () => ({ ffmpegPath: '""' }),
      runChild(cmd) {
        probed.push(cmd)
        return { child: { kill() {} }, done: Promise.resolve({ code: 0, stdout: 'ffmpeg version 8.1.2', stderr: '' }) }
      },
    })
    const badSettings = await resolver.resolveAsync()
    assert.equal(badSettings.missing, true)
    assert.equal(badSettings.source, 'settings')
    assert.deepEqual(probed, [])

    const badEnv = await resolver.resolveAsync({ ignoreSettings: true, env: { OMNIMUX_FFMPEG_PATH: 'bad\npath' } })
    assert.equal(badEnv.missing, true)
    assert.equal(badEnv.source, 'env')
    assert.deepEqual(probed, [])
  })

  it('formats platform-specific install hints without middle dots', () => {
    for (const plat of ['win32', 'darwin', 'linux']) {
      const hint = formatInstallHint(plat)
      assert.equal(hint.includes('·'), false)
      assert.equal(hint.includes('检测到'), false)
    }
    assert.match(formatInstallHint('win32'), /winget install Gyan\.FFmpeg/)
    assert.match(formatInstallHint('darwin'), /brew install ffmpeg/)
    assert.match(formatInstallHint('linux'), /apt install ffmpeg/)
  })
})
