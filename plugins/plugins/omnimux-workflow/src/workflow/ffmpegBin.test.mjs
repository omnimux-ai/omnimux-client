import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  FFMPEG_ENV_KEYS,
  resolveWorkflowFfmpegCandidatesAsync,
  resolveWorkflowFfmpegSync,
} from './ffmpegBin.ts'
import { formatFfmpegInstallHint } from './ffmpegHint.ts'

describe('omnimux-workflow ffmpegBin', () => {
  it('supports unified env keys and Windows .exe + WinGet/Scoop/Choco fallback', async () => {
    assert.deepEqual(FFMPEG_ENV_KEYS, [
      'OMNIMUX_FFMPEG_PATH',
      'OMNIMUX_VIDEO_FFMPEG_PATH',
      'DSH_VIDEO_FFMPEG_PATH',
      'FFMPEG_PATH',
    ])

    const envRes = await resolveWorkflowFfmpegCandidatesAsync('ffmpeg', {
      platform: 'win32',
      env: { FFMPEG_PATH: '"C:\\Tools\\ffmpeg\\bin"' },
      statFn: async (p) => ({ isDirectory: () => p.toLowerCase() === 'c:\\tools\\ffmpeg\\bin' }),
    })
    assert.deepEqual(envRes, [
      'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe',
      'C:\\Tools\\ffmpeg\\bin\\bin\\ffmpeg.exe',
    ])

    const fallback = await resolveWorkflowFfmpegCandidatesAsync('ffprobe', {
      platform: 'win32',
      homeDir: 'C:\\Users\\tester',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
        SCOOP: 'D:\\scoop',
        ChocolateyInstall: 'D:\\choco',
      },
      readdirFn: async (dir) => {
        if (dir.endsWith('Packages')) {
          return [{ name: 'Gyan.FFmpeg_123', isDirectory: () => true }]
        }
        if (dir.endsWith('Gyan.FFmpeg_123')) {
          return [{ name: 'ffmpeg-8.1', isDirectory: () => true }]
        }
        return []
      },
    })
    assert.ok(fallback.includes('ffprobe.exe'))
    assert.ok(fallback.includes('C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Links\\ffprobe.exe'))
    assert.ok(fallback.includes('C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_123\\ffmpeg-8.1\\bin\\ffprobe.exe'))
    assert.ok(fallback.includes('D:\\scoop\\shims\\ffprobe.exe'))
    assert.ok(fallback.includes('D:\\choco\\bin\\ffprobe.exe'))
  })

  it('prefers Hub ffmpegResolver async and getCached() before fallback dirs', async () => {
    const seamRes = await resolveWorkflowFfmpegCandidatesAsync('ffmpeg', {
      platform: 'win32',
      ffmpegResolver: {
        resolveAsync: async () => ({
          ffmpeg: 'C:\\Custom\\ffmpeg.exe',
          ffprobe: 'C:\\Custom\\ffprobe.exe',
          missing: false,
        }),
      },
    })
    assert.deepEqual(seamRes, ['C:\\Custom\\ffmpeg.exe'])

    const syncHit = resolveWorkflowFfmpegSync('ffprobe', {
      platform: 'win32',
      ffmpegResolver: {
        getCached: () => ({ ffmpeg: 'C:\\Custom\\ffmpeg.exe', ffprobe: 'C:\\Custom\\ffprobe.exe', missing: false }),
      },
    })
    assert.equal(syncHit, 'C:\\Custom\\ffprobe.exe')

    // Cold-cache / broken settings path via getConfiguredPath must fail closed without falling back to PATH
    const failClosed = resolveWorkflowFfmpegSync('ffprobe', {
      platform: 'win32',
      env: { FFMPEG_PATH: 'C:\\Fallback\\ffmpeg.exe' },
      ffmpegResolver: {
        getCached: () => null,
        getConfiguredPath: () => ({ configuredPath: 'C:\\broken\\ffmpeg.exe', source: 'settings', invalid: false }),
      },
      existsFn: (p) => p === 'C:\\Fallback\\ffprobe.exe',
    })
    assert.equal(failClosed, '')

    // Malformed non-empty env override fails closed
    const badEnvAsync = await resolveWorkflowFfmpegCandidatesAsync('ffmpeg', {
      platform: 'win32',
      env: { OMNIMUX_FFMPEG_PATH: '""' },
    })
    assert.deepEqual(badEnvAsync, [])
  })

  it('formats platform-aware install hints without middle dots', () => {
    const win = formatFfmpegInstallHint('win32')
    const mac = formatFfmpegInstallHint('darwin')
    assert.match(win, /winget install Gyan\.FFmpeg/)
    assert.match(mac, /brew install ffmpeg/)
    assert.equal(win.includes('·'), false)
    assert.equal(mac.includes('·'), false)
  })
})
