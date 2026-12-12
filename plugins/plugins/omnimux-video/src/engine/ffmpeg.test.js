import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createVideoProcessApi } from '../index.js'
import { parseVideoConfig } from '../config.js'
import { VideoError } from '../errors.js'
import {
  FFMPEG_ENV_KEYS,
  parseVersion,
  versionTuple,
  supportsXfade,
  truncateTail,
  resolveBinaryPaths,
  resolveBin,
  resolveBinAsync,
  readEnvFfmpegPath,
  formatInstallHint,
  spawnFfmpeg,
  spawnFfprobe,
  killAll,
} from './ffmpeg.js'

test('parseVersion extracts semver from ffmpeg -version output', () => {
  assert.equal(parseVersion('ffmpeg version 8.1.2 Copyright (c) 2000-2026 the FFmpeg developers'), '8.1.2')
  assert.equal(parseVersion('ffmpeg version 4.3.1'), '4.3.1')
  assert.equal(parseVersion('garbage'), null)
})

test('versionTuple parses major.minor.patch', () => {
  assert.deepEqual(versionTuple('8.1.2'), [8, 1, 2])
  assert.deepEqual(versionTuple('4.3'), [4, 3, 0])
  assert.deepEqual(versionTuple(null), [0, 0, 0])
})

test('supportsXfade requires >= 4.3', () => {
  assert.equal(supportsXfade('8.1.2'), true)
  assert.equal(supportsXfade('4.3.0'), true)
  assert.equal(supportsXfade('4.2.9'), false)
  assert.equal(supportsXfade('3.4'), false)
  assert.equal(supportsXfade(null), false)
})

test('truncateTail caps long text and keeps the tail', () => {
  const long = 'x'.repeat(2000)
  const out = truncateTail(long, 800)
  assert.ok(out.length < 1000)
  assert.ok(out.endsWith('x'.repeat(800)))
  assert.ok(out.startsWith('…[truncated'))
  assert.equal(truncateTail('short', 800), 'short')
})

test('resolveBinaryPaths: empty → PATH names', () => {
  assert.deepEqual(resolveBinaryPaths(''), { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' })
  assert.deepEqual(resolveBinaryPaths('  '), { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' })
})

test('resolveBinaryPaths: file path → sibling ffprobe', () => {
  assert.deepEqual(resolveBinaryPaths('/opt/homebrew/bin/ffmpeg'), {
    ffmpeg: '/opt/homebrew/bin/ffmpeg',
    ffprobe: '/opt/homebrew/bin/ffprobe',
  })
})

test('resolveBin: bogus path → missing:true, never throws', () => {
  const bin = resolveBin({ ffmpegPath: '/nonexistent/ffmpeg-xyz' })
  assert.equal(bin.missing, true)
  assert.equal(bin.version, null)
})

test('resolveBin: directory path resolves binaries inside it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-video-bin-'))
  try {
    const { ffmpeg, ffprobe } = resolveBinaryPaths(dir)
    assert.equal(ffmpeg, join(dir, 'ffmpeg'))
    assert.equal(ffprobe, join(dir, 'ffprobe'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

function mockRunChild(result) {
  return () => ({
    child: { kill() {} },
    done: Promise.resolve(result),
  })
}

test('spawnFfmpeg prepends -hide_banner -loglevel error -y', async () => {
  let seen = null
  const runChild = (cmd, args) => {
    seen = { cmd, args }
    return { child: { kill() {} }, done: Promise.resolve({ code: 0, stdout: '', stderr: '' }) }
  }
  const out = await spawnFfmpeg({ bin: { ffmpeg: 'ffmpeg' }, args: ['-i', 'x.mp4', 'out.mp4'], runChild })
  assert.equal(out.code, 0)
  assert.deepEqual(seen.args, ['-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file,pipe', '-i', 'x.mp4', 'out.mp4'])
})

test('spawnFfmpeg loglevel defaults to error but is overridable', async () => {
  let seen = null
  const runChild = (cmd, args) => {
    seen = { cmd, args }
    return { child: { kill() {} }, done: Promise.resolve({ code: 0, stdout: '', stderr: '' }) }
  }
  await spawnFfmpeg({ bin: { ffmpeg: 'ffmpeg' }, args: ['-i', 'x.mp4'], runChild })
  assert.deepEqual(seen.args.slice(0, 3), ['-hide_banner', '-loglevel', 'error'])
  await spawnFfmpeg({ bin: { ffmpeg: 'ffmpeg' }, args: ['-i', 'x.mp4'], runChild, loglevel: 'info' })
  assert.deepEqual(seen.args.slice(0, 3), ['-hide_banner', '-loglevel', 'info'])
})

test('spawnFfmpeg throws video-ffmpeg-failed on non-zero exit', async () => {
  await assert.rejects(
    () => spawnFfmpeg({ bin: { ffmpeg: 'ffmpeg' }, args: [], runChild: mockRunChild({ code: 1, stdout: '', stderr: 'boom' }) }),
    (e) => e instanceof VideoError && e.code === 'video-ffmpeg-failed' && e.message.includes('boom'),
  )
})

test('spawnFfmpeg throws video-timeout when the child never finishes', async () => {
  const runChild = () => {
    const child = { kill() { resolve({ code: 137, stdout: '', stderr: 'killed' }) } }
    let resolve
    const done = new Promise((r) => { resolve = r })
    return { child, done }
  }
  await assert.rejects(
    () => spawnFfmpeg({ bin: { ffmpeg: 'ffmpeg' }, args: [], timeoutMs: 30, runChild }),
    (e) => e instanceof VideoError && e.code === 'video-timeout',
  )
})

test('spawnFfmpeg throws video-canceled on abort', async () => {
  const ac = new AbortController()
  const runChild = () => {
    const child = { kill() { resolve({ code: 143, stdout: '', stderr: '' }) } }
    let resolve
    const done = new Promise((r) => { resolve = r })
    return { child, done }
  }
  const pending = spawnFfmpeg({ bin: { ffmpeg: 'ffmpeg' }, args: [], signal: ac.signal, runChild })
  setTimeout(() => ac.abort(), 10)
  await assert.rejects(
    () => pending,
    (e) => e instanceof VideoError && e.code === 'video-canceled',
  )
})

test('spawnFfprobe returns stdout text on success', async () => {
  const runChild = () => ({ child: { kill() {} }, done: Promise.resolve({ code: 0, stdout: '{"ok":true}', stderr: '' }) })
  const text = await spawnFfprobe({ bin: { ffprobe: 'ffprobe' }, args: ['-of', 'json', 'x'], runChild })
  assert.equal(text, '{"ok":true}')
})

test('spawnFfprobe throws on non-zero', async () => {
  await assert.rejects(
    () => spawnFfprobe({ bin: { ffprobe: 'ffprobe' }, args: [], runChild: mockRunChild({ code: 2, stdout: '', stderr: 'bad' }) }),
    (e) => e instanceof VideoError && e.code === 'video-ffmpeg-failed',
  )
})

test('procs registry: children are added and removed', async () => {
  const procs = new Set()
  const runChild = () => {
    const child = { kill() {} }
    return { child, done: Promise.resolve({ code: 0, stdout: '', stderr: '' }) }
  }
  await spawnFfmpeg({ bin: { ffmpeg: 'ffmpeg' }, args: [], procs, runChild })
  assert.equal(procs.size, 0) // removed in finally
})

test('killAll kills every tracked child', () => {
  const procs = new Set()
  const killed = []
  procs.add({ kill: (sig) => killed.push(sig) })
  procs.add({ kill: (sig) => killed.push(sig) })
  killAll(procs)
  assert.deepEqual(killed, ['SIGKILL', 'SIGKILL'])
})

test('readEnvFfmpegPath honors unified 4-key precedence and strips outer quotes', () => {
  assert.deepEqual(FFMPEG_ENV_KEYS, [
    'OMNIMUX_FFMPEG_PATH',
    'OMNIMUX_VIDEO_FFMPEG_PATH',
    'DSH_VIDEO_FFMPEG_PATH',
    'FFMPEG_PATH',
  ])
  assert.equal(
    readEnvFfmpegPath({
      OMNIMUX_FFMPEG_PATH: '  "C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe" ',
      FFMPEG_PATH: 'D:\\other\\ffmpeg.exe',
    }),
    'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe',
  )
  assert.equal(readEnvFfmpegPath({ FFMPEG_PATH: '/usr/local/bin/ffmpeg' }), '/usr/local/bin/ffmpeg')
})

test('resolveBinAsync probes Windows .exe, dir\\bin, WinGet, Scoop, and Choco fallbacks non-blockingly', async () => {
  const probed = []
  const winGetBin = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_123\\ffmpeg-8.1\\bin\\ffmpeg.exe'
  const winGetProbe = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_123\\ffmpeg-8.1\\bin\\ffprobe.exe'
  const res = await resolveBinAsync({
    platform: 'win32',
    homeDir: 'C:\\Users\\tester',
    env: {
      USERPROFILE: 'C:\\Users\\tester',
      LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
      SCOOP: 'D:\\scoop',
      ChocolateyInstall: 'D:\\choco',
    },
    readdirFn: async (dir) => {
      if (dir.endsWith('Packages')) return [{ name: 'Gyan.FFmpeg_123', isDirectory: () => true }]
      if (dir.endsWith('Gyan.FFmpeg_123')) return [{ name: 'ffmpeg-8.1', isDirectory: () => true }]
      return []
    },
    runChild(cmd) {
      probed.push(cmd)
      const ok = cmd === winGetBin || cmd === winGetProbe
      return {
        child: { kill() {} },
        done: Promise.resolve({ code: ok ? 0 : 1, stdout: ok ? 'ffmpeg version 8.1.2' : '', stderr: '' }),
      }
    },
  })
  assert.equal(res.missing, false)
  assert.equal(res.ffmpeg, winGetBin)
  assert.equal(res.ffprobe, winGetProbe)
  assert.ok(probed.includes('ffmpeg.exe'))
  assert.ok(probed.includes('C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Links\\ffmpeg.exe'))

  // Fail closed when an explicit directory/file fails even though WinGet/PATH exist
  const failClosedProbes = []
  const broken = await resolveBinAsync({
    ffmpegPath: 'C:\\broken\\ffmpeg.exe',
    platform: 'win32',
    runChild(cmd) {
      failClosedProbes.push(cmd)
      return { child: { kill() {} }, done: Promise.resolve({ code: 1, stdout: '', stderr: 'nope' }) }
    },
  })
  assert.equal(broken.missing, true)
  assert.deepEqual(failClosedProbes, ['C:\\broken\\ffmpeg.exe'])
})

test('createVideoProcessApi hot-reloads via Hub ffmpegResolver seam and live env updates without restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-video-hot-'))
  const sampleFile = join(dir, 'sample.txt')
  await writeFile(sampleFile, 'hello')
  const config = parseVideoConfig({})
  const resolverCalls = []
  let activeFfmpeg = ''
  const fakeResolver = {
    async resolveAsync(opts) {
      resolverCalls.push(opts)
      if (!activeFfmpeg) {
        return { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', version: null, missing: true, installHint: 'install hint' }
      }
      return { ffmpeg: activeFfmpeg, ffprobe: 'ffprobe', version: '8.1.2', missing: false, installHint: 'install hint' }
    },
  }
  const { processApi, dispose } = createVideoProcessApi(config, {
    getFfmpegResolver: () => fakeResolver,
  })
  try {
    await assert.rejects(
      () => processApi.execute({ capability: 'media_metadata', input: { mediaUrl: sampleFile }, dest: join(dir, 'out.json') }),
      (err) => err instanceof VideoError && err.code === 'ffmpeg-missing',
    )
    activeFfmpeg = '/custom/bin/ffmpeg'
    await assert.rejects(
      () => processApi.execute({ capability: 'unknown_cap', input: {}, dest: join(dir, 'out.json') }),
      (err) => err instanceof VideoError && err.code !== 'ffmpeg-missing',
    )
    assert.equal(resolverCalls.length, 2)
    assert.match(formatInstallHint('win32'), /winget install Gyan\.FFmpeg/)
    assert.match(formatInstallHint('darwin'), /brew install ffmpeg/)
  } finally {
    dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('createVideoProcessApi standalone mode fails closed when live env transitions from valid to malformed', async () => {
  if (process.platform === 'win32') return
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-video-env-failclosed-'))
  const fakeFfmpeg = join(dir, 'ffmpeg')
  const fakeFfprobe = join(dir, 'ffprobe')
  await writeFile(fakeFfmpeg, '#!/bin/sh\necho "ffmpeg version n7.1.1"\n')
  await writeFile(fakeFfprobe, '#!/bin/sh\necho "ffprobe version n7.1.1"\n')
  await chmod(fakeFfmpeg, 0o755)
  await chmod(fakeFfprobe, 0o755)

  const prevEnv = process.env.OMNIMUX_FFMPEG_PATH
  const prevForce = process.env.FFMPEG_PATH
  process.env.OMNIMUX_FFMPEG_PATH = dir
  const config = parseVideoConfig({})
  const { processApi, dispose } = createVideoProcessApi(config)
  try {
    // First call resolves the valid dir-based binaries -> reaches capability dispatch (not ffmpeg-missing)
    await assert.rejects(
      () => processApi.execute({ capability: 'unknown_cap', input: {}, dest: join(dir, 'out.json') }),
      (err) => err instanceof VideoError && err.code !== 'ffmpeg-missing',
    )

    // Subsequent malformed env override MUST clear stale bin and fail closed with ffmpeg-missing
    process.env.OMNIMUX_FFMPEG_PATH = '""'
    await assert.rejects(
      () => processApi.execute({ capability: 'unknown_cap', input: {}, dest: join(dir, 'out.json') }),
      (err) => err instanceof VideoError && err.code === 'ffmpeg-missing',
    )
  } finally {
    if (prevEnv === undefined) delete process.env.OMNIMUX_FFMPEG_PATH
    else process.env.OMNIMUX_FFMPEG_PATH = prevEnv
    if (prevForce === undefined) delete process.env.FFMPEG_PATH
    else process.env.FFMPEG_PATH = prevForce
    dispose()
    await rm(dir, { recursive: true, force: true })
  }
})