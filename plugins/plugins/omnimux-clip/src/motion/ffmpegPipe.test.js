import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'
import {
  FFMPEG_ENV_KEYS,
  FFMPEG_PROTOCOL_WHITELIST,
  buildEncodeArgs,
  openFfmpegPngEncoder,
  probeRenderedMp4,
  resolveCpuBudget,
  resolveDefaultMediaConcurrency,
  resolveFfmpegBinAsync,
} from './ffmpegPipe.js'

describe('ffmpegPipe', () => {
  it('injects -protocol_whitelist file,pipe before pipe:0 and forces h264 yuv420p', () => {
    const args = buildEncodeArgs({ fps: 30, outputPath: 'out.mp4' })
    const whitelistIdx = args.indexOf('-protocol_whitelist')
    const inputIdx = args.indexOf('-i')
    assert.ok(whitelistIdx >= 0 && whitelistIdx < inputIdx, '-protocol_whitelist must precede -i')
    assert.equal(args[whitelistIdx + 1], FFMPEG_PROTOCOL_WHITELIST)
    assert.equal(args[inputIdx + 1], 'pipe:0')
    assert.equal(args[args.indexOf('-c:v') + 1], 'libx264')
    assert.equal(args[args.indexOf('-pix_fmt') + 1], 'yuv420p')
  })

  it('probes ffmpeg and ffprobe asynchronously without spawning sync processes', async () => {
    const seen = []
    const res = await resolveFfmpegBinAsync({
      env: {},
      platform: 'darwin',
      runChild(cmd, args) {
        seen.push([cmd, ...args])
        const ok = cmd === '/opt/homebrew/bin/ffmpeg' || cmd === '/opt/homebrew/bin/ffprobe'
        return {
          child: { kill() {} },
          done: Promise.resolve({
            code: ok ? 0 : 1,
            stdout: cmd.endsWith('ffmpeg') ? 'ffmpeg version 7.1.1 Copyright' : 'ffprobe version 7.1.1',
            stderr: '',
          }),
        }
      },
    })
    assert.equal(res.missing, false)
    assert.equal(res.ffmpeg, '/opt/homebrew/bin/ffmpeg')
    assert.equal(res.ffprobe, '/opt/homebrew/bin/ffprobe')
    assert.equal(res.version, '7.1.1')
    assert.ok(seen.length >= 2)

    const missing = await resolveFfmpegBinAsync({
      env: {},
      runChild: () => ({ child: { kill() {} }, done: Promise.resolve({ code: 1, stdout: '', stderr: 'not found' }) }),
    })
    assert.equal(missing.missing, true)
  })

  it('escalates SIGTERM -> SIGKILL when canceled or timed out during pipe encoding', async () => {
    const killed = []
    const controller = new AbortController()
    const fakeChild = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stderr: new PassThrough(),
      kill(sig) {
        killed.push(sig)
        queueMicrotask(() => fakeChild.emit('close', 1))
      },
    })

    const encoder = openFfmpegPngEncoder({
      bin: { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' },
      fps: 30,
      outputPath: 'x.mp4',
      signal: controller.signal,
      spawnImpl: () => fakeChild,
    })

    controller.abort()
    await assert.rejects(() => encoder.finish(), (err) => err.code === 'motion-canceled')
    assert.ok(killed.includes('SIGTERM'))
  })

  it('verifies ffprobe stream codec, yuv420p, frame count, and duration with -protocol_whitelist', async () => {
    const seenArgs = []
    const okOut = await probeRenderedMp4({
      bin: { ffprobe: 'ffprobe' },
      filePath: 'ok.mp4',
      expectedWidth: 1080,
      expectedHeight: 1920,
      expectedFrames: 60,
      expectedDurationSec: 2,
      fps: 30,
      runChild(cmd, args) {
        seenArgs.push([cmd, ...args])
        return {
          child: { kill() {} },
          done: Promise.resolve({
            code: 0,
            stdout: JSON.stringify({
              streams: [{ codec_name: 'h264', width: 1080, height: 1920, pix_fmt: 'yuv420p', nb_frames: '60' }],
              format: { duration: '2.000000' },
            }),
            stderr: '',
          }),
        }
      },
    })
    assert.equal(okOut.codec, 'h264')
    assert.equal(okOut.nbFrames, 60)
    assert.ok(seenArgs[0].includes('-protocol_whitelist'))
    assert.ok(seenArgs[0].includes('file,pipe'))

    await assert.rejects(() => probeRenderedMp4({
      bin: { ffprobe: 'ffprobe' },
      filePath: 'bad.mp4',
      expectedWidth: 1080,
      expectedHeight: 1920,
      expectedFrames: 60,
      expectedDurationSec: 2,
      fps: 30,
      runChild: () => ({
        child: { kill() {} },
        done: Promise.resolve({
          code: 0,
          stdout: JSON.stringify({
            streams: [{ codec_name: 'h264', width: 1080, height: 1920, pix_fmt: 'yuv444p', nb_frames: '60' }],
            format: { duration: '2.0' },
          }),
          stderr: '',
        }),
      }),
    }), (err) => err.code === 'motion-render-failed' && err.message.includes('yuv420p'))
  })

  it('supports unified 4 env keys, Windows fallback, fail-closed invalid env, and Hub ffmpegResolver seam', async () => {
    assert.deepEqual(FFMPEG_ENV_KEYS, [
      'OMNIMUX_FFMPEG_PATH',
      'OMNIMUX_VIDEO_FFMPEG_PATH',
      'DSH_VIDEO_FFMPEG_PATH',
      'FFMPEG_PATH',
    ])

    const fromSeam = await resolveFfmpegBinAsync({
      platform: 'win32',
      ffmpegResolver: {
        resolveAsync: async () => ({
          ffmpeg: 'C:\\Custom\\ffmpeg\\bin\\ffmpeg.exe',
          ffprobe: 'C:\\Custom\\ffmpeg\\bin\\ffprobe.exe',
          version: '8.1.2',
          missing: false,
          installHint: 'winget',
        }),
      },
    })
    assert.equal(fromSeam.missing, false)
    assert.equal(fromSeam.ffmpeg, 'C:\\Custom\\ffmpeg\\bin\\ffmpeg.exe')
    assert.equal(fromSeam.ffprobe, 'C:\\Custom\\ffmpeg\\bin\\ffprobe.exe')

    // Invalid explicit env path fails closed without scanning WinGet/fallback
    const badProbes = []
    const badEnv = await resolveFfmpegBinAsync({
      platform: 'win32',
      env: { DSH_VIDEO_FFMPEG_PATH: 'C:\\broken\\ffmpeg.exe' },
      runChild(cmd) {
        badProbes.push(cmd)
        return { child: { kill() {} }, done: Promise.resolve({ code: 1, stdout: '', stderr: '' }) }
      },
    })
    assert.equal(badEnv.missing, true)
    assert.deepEqual(badProbes, ['C:\\broken\\ffmpeg.exe'])

    const scoopFfmpeg = 'D:\\scoop\\shims\\ffmpeg.exe'
    const scoopFfprobe = 'D:\\scoop\\shims\\ffprobe.exe'
    const winFallback = await resolveFfmpegBinAsync({
      platform: 'win32',
      env: { USERPROFILE: 'C:\\Users\\tester', LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local', SCOOP: 'D:\\scoop' },
      readdirFn: async () => [],
      runChild(cmd) {
        const ok = cmd === scoopFfmpeg || cmd === scoopFfprobe
        return {
          child: { kill() {} },
          done: Promise.resolve({ code: ok ? 0 : 1, stdout: ok ? 'ffmpeg version n8.1.2' : '', stderr: '' }),
        }
      },
    })
    assert.equal(winFallback.missing, false)
    assert.equal(winFallback.ffmpeg, scoopFfmpeg)
    assert.equal(winFallback.version, '8.1.2')
    assert.match(winFallback.installHint, /winget install Gyan\.FFmpeg/)
  })

  it('resolveCpuBudget & resolveDefaultMediaConcurrency respect cgroup v2/v1 quotas and env overrides', () => {
    assert.equal(resolveCpuBudget({ env: {}, hostCpus: 16, cgroupV2Max: '200000 100000' }), 2)
    assert.equal(resolveDefaultMediaConcurrency({}, { hostCpus: 16, cgroupV2Max: '200000 100000' }), 1)
    assert.equal(resolveCpuBudget({ env: {}, hostCpus: 16, cgroupV1Quota: 400_000, cgroupV1Period: 100_000 }), 4)
    assert.equal(resolveDefaultMediaConcurrency({}, { hostCpus: 16, cgroupV1Quota: 400_000, cgroupV1Period: 100_000 }), 2)
    assert.equal(resolveCpuBudget({ env: { OMNIMUX_CPUS: '3' }, hostCpus: 16, cgroupV2Max: '800000 100000' }), 3)
    assert.equal(resolveDefaultMediaConcurrency({ OMNIMUX_CLIP_FFMPEG_CONCURRENCY: '6' }, { hostCpus: 2 }), 6)
  })
})
