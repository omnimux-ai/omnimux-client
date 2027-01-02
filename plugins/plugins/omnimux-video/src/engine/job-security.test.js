import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { applyInputProtocolWhitelist, spawnFfmpeg, spawnFfmpegBuffer, spawnFfprobe } from './ffmpeg.js'
import { assertSafeRemoteMediaUrl, materializeInput } from './job.js'
import * as probe from './capabilities/probe.js'
import * as trim from './capabilities/trim.js'
import * as split from './capabilities/split.js'
import * as unitSplit from './capabilities/unit-split.js'
import * as retime from './capabilities/retime.js'
import * as compare from './capabilities/compare.js'
import * as forensics from './capabilities/forensics.js'
import * as survey from './capabilities/survey.js'
import * as cleanRegion from './capabilities/clean-region.js'
import * as drivePrep from './capabilities/drive-prep.js'
import * as audio from './capabilities/audio.js'
import * as audioAnalyze from './capabilities/audio-analyze.js'
import * as audioStems from './capabilities/audio-stems.js'
import * as scene from './capabilities/scene.js'
import * as thumb from './capabilities/thumb.js'
import * as inline from './capabilities/inline.js'
import * as slideshow from './capabilities/slideshow.js'

function makeMockRequest(handler) {
  return (url, opts, onResponse) => {
    const req = new EventEmitter()
    req.end = () => {
      const incoming = new PassThrough()
      handler(url, opts, incoming, req)
      onResponse(incoming)
    }
    return req
  }
}

describe('omnimux-video materializeInput, FFmpeg protocol whitelist, and capability SSRF hardening (#367)', () => {
  it('injects -protocol_whitelist file,pipe before every -i in spawnFfmpeg and in spawnFfprobe', async () => {
    assert.deepEqual(
      applyInputProtocolWhitelist(['-ss', '1', '-i', '/a.mp4', '-stream_loop', '-1', '-i', '/b.mp3', '/out.mp4']),
      ['-ss', '1', '-protocol_whitelist', 'file,pipe', '-i', '/a.mp4', '-stream_loop', '-1', '-protocol_whitelist', 'file,pipe', '-i', '/b.mp3', '/out.mp4'],
    )

    let seenFfmpeg = null
    let seenFfprobe = null
    const runChild = (cmd, args) => {
      if (cmd === 'ffmpeg') seenFfmpeg = args
      else seenFfprobe = args
      return { child: { kill() {} }, done: Promise.resolve({ code: 0, stdout: '{}', stderr: '' }) }
    }
    await spawnFfmpeg({ bin: { ffmpeg: 'ffmpeg' }, args: ['-i', '/a.mp4', '-i', '/b.mp4', '/out.mp4'], runChild })
    await spawnFfprobe({ bin: { ffprobe: 'ffprobe' }, args: ['-of', 'json', '/a.mp4'], runChild })

    assert.equal(seenFfmpeg.filter((a) => a === '-protocol_whitelist').length, 2)
    assert.deepEqual(seenFfprobe.slice(0, 5), ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe'])
  })

  it('rejects loopback, metadata, private IPv4/IPv6, double-dot hosts, credentials, and DNS rebinding', async () => {
    for (const url of [
      'http://127.0.0.1/secret.mp4',
      'http://127.0.0.1../secret.mp4',
      'http://localhost../secret.mp4',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/a.mp4',
      'http://[::ffff:127.0.0.1]/a.mp4',
      'http://[64:ff9b::127.0.0.1]/a.mp4',
      'http://[fe80::1]/a.mp4',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://0177.0.0.1/a.mp4',
      'https://user:pass@cdn.example.com/a.mp4',
    ]) {
      await assert.rejects(() => assertSafeRemoteMediaUrl(url), /not allowed|not public|credentials|http\(s\)/i)
    }

    await assert.rejects(
      () => assertSafeRemoteMediaUrl('https://evil.example.com/v.mp4', async () => [{ address: '10.0.0.5', family: 4 }]),
      /non-public IP/i,
    )
  })

  it('rejects non-http(s) URI and FFmpeg protocol schemes in materializeInput while allowing POSIX and Windows paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-scheme-'))
    try {
      for (const bad of [
        'concat:http://127.0.0.1:8080/a.mp4',
        'subfile:,,start,0,end,100,,http://169.254.169.254/latest/meta-data/',
        'tcp://127.0.0.1:6379/',
        'ftp://example.com/a.mp4',
        'hls+http://example.com/list.m3u8',
        'file:///etc/passwd',
        'data:video/mp4;base64,AAAA',
      ]) {
        await assert.rejects(() => materializeInput(bad, dir, 'x'), /unsupported media URI scheme/i)
      }
      assert.equal(await materializeInput('/tmp/local.mp4', dir, 'ok'), '/tmp/local.mp4')
      assert.equal(await materializeInput('C:\\Users\\demo\\clip.mp4', dir, 'win'), 'C:\\Users\\demo\\clip.mp4')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects redirects to internal addresses and invalid upstream HTTP status codes cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-sec-'))
    try {
      let requestCount = 0
      const lookup = async (host) => {
        if (host === 'cdn.example.com') return [{ address: '93.184.216.34', family: 4 }]
        return [{ address: '127.0.0.1', family: 4 }]
      }
      const requestImpl = makeMockRequest((_url, _opts, incoming) => {
        requestCount += 1
        incoming.statusCode = 302
        incoming.headers = { location: 'http://127.0.0.1:8080/internal' }
        incoming.end()
      })
      await assert.rejects(
        () => materializeInput('https://cdn.example.com/clip.mp4', dir, 'in', { lookup, requestImpl }),
        /not public|not allowed/i,
      )
      assert.equal(requestCount, 1)

      const badStatusImpl = makeMockRequest((_url, _opts, incoming) => {
        incoming.statusCode = 101
        incoming.headers = {}
        incoming.end()
      })
      await assert.rejects(
        () => materializeInput('https://cdn.example.com/clip.mp4', dir, 'bad', { lookup, requestImpl: badStatusImpl }),
        /unexpected HTTP status 101/i,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('streams downloads directly to disk, cleans up .part files on oversize, and pins validated DNS IP even if fetcher=globalThis.fetch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-cap-'))
    try {
      const lookup = async () => [{ address: '93.184.216.34', family: 4 }]
      const oversizeImpl = makeMockRequest((_url, _opts, incoming) => {
        incoming.statusCode = 200
        incoming.headers = { 'content-type': 'video/mp4' }
        incoming.end(Buffer.alloc(2048, 0x41))
      })
      await assert.rejects(
        () => materializeInput('https://cdn.example.com/huge.mp4', dir, 'huge', { lookup, requestImpl: oversizeImpl, maxBytes: 1024 }),
        /exceeds 1024 byte limit/i,
      )
      assert.deepEqual(readdirSync(dir), [], 'oversize failure must leave zero .part files in tmpDir')

      let pinnedIp = null
      const okPayload = Buffer.from('0000001866747970', 'hex')
      const okImpl = makeMockRequest((_url, opts, incoming) => {
        opts.lookup('cdn.example.com', { all: false }, (_err, ip) => { pinnedIp = ip })
        incoming.statusCode = 200
        incoming.headers = { 'content-type': 'video/mp4', 'content-length': String(okPayload.length) }
        incoming.end(okPayload)
      })
      const file = await materializeInput('https://cdn.example.com/small.mp4', dir, 'small', {
        fetcher: globalThis.fetch,
        lookup,
        requestImpl: okImpl,
        maxBytes: 1024,
      })
      assert.equal(pinnedIp, '93.184.216.34')
      assert.deepEqual(readFileSync(file), okPayload)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('all sibling capabilities materialize inputs and block unsafe URLs before spawning ffmpeg/ffprobe', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-caps-'))
    try {
      let spawned = 0
      const makeCtx = () => ({
        dest: join(dir, 'out.mp4'),
        tmpDir: dir,
        binVersion: '8.1.2',
        addFile() {},
        materialize: (u, l) => materializeInput(u, dir, l),
        runFprobe: async () => { spawned += 1; return '{}' },
        runFfmpeg: async () => { spawned += 1; return { code: 0, stdout: '', stderr: '' } },
        statBytes: async () => 100,
      })

      await assert.rejects(() => probe.execute({ mediaUrl: 'http://127.0.0.1:8080/x.mp4' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => trim.execute({ videoUrl: 'http://169.254.169.254/v.mp4' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => split.execute({ videoUrl: 'concat:http://127.0.0.1/v.mp4', segments: [{ startSeconds: 0, durationSeconds: 1 }] }, makeCtx()), /unsupported media URI scheme/i)
      await assert.rejects(() => audio.executeExtract({ videoUrl: 'http://127.0.0.1/v.mp4' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => audio.executePrepare({ audioUrl: 'http://127.0.0.1/a.mp3' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => scene.execute({ videoUrl: 'http://127.0.0.1/v.mp4' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => thumb.execute({ videoUrl: 'http://127.0.0.1/v.mp4' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => inline.execute({ videoUrl: 'http://127.0.0.1/v.mp4', preserveTimeline: false }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => slideshow.execute({ imageUrls: ['http://127.0.0.1/img.jpg'] }, makeCtx()), /not public|not allowed/i)
      assert.equal(spawned, 0, 'no capability may invoke ffprobe/ffmpeg when input URL is unsafe')

      // Slideshow must also materialize audioUrl (even when imageUrls are local paths)
      const seenSlideshowAudio = []
      await assert.rejects(
        () => slideshow.execute({ imageUrls: ['/local/a.jpg'], audioUrl: 'http://127.0.0.1/bgm.mp3' }, {
          ...makeCtx(),
          runFprobe: async () => JSON.stringify({ streams: [{ width: 100, height: 100 }] }),
          runFfmpeg: async (args) => { seenSlideshowAudio.push(args) },
        }),
        /not public|not allowed/i,
      )
      assert.ok(seenSlideshowAudio.every((args) => !args.includes('http://127.0.0.1/bgm.mp3')))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('allows 198.18.0.0/15 fake-IP only for reviewed official and catalog media hosts', async () => {
    const fakeProxyLookup = async () => [{ address: '198.18.31.188', family: 4 }]
    for (const url of [
      'https://omnimux.ai/media/demo.mp4',
      'https://assets.omnimux.ai/public-avatars/pippit/demo.mp4',
      'https://files.omnimux.ai/videos/demo.mp4',
      'https://media.aftermark.workers.dev/clip.mp4',
      'https://media.aftermark.ai/clip.mp4',
    ]) {
      const target = await assertSafeRemoteMediaUrl(url, fakeProxyLookup)
      assert.deepEqual(target.addresses, [{ address: '198.18.31.188', family: 4 }])
    }

    await assert.rejects(
      () => assertSafeRemoteMediaUrl('https://evil.example/v.mp4', fakeProxyLookup),
      /non-public IP/i,
    )
    await assert.rejects(
      () => assertSafeRemoteMediaUrl('https://attacker.workers.dev/v.mp4', fakeProxyLookup),
      /non-public IP/i,
    )
    await assert.rejects(
      () => assertSafeRemoteMediaUrl('https://198.18.31.188/v.mp4', fakeProxyLookup),
      /not public|not allowed/i,
    )
    await assert.rejects(
      () => assertSafeRemoteMediaUrl('https://assets.omnimux.ai/v.mp4', async () => [{ address: '127.0.0.1', family: 4 }]),
      /non-public IP/i,
    )
  })

  it('allows 198.18.0.0/15 fake-IP for reviewed social media CDN hosts while keeping SSRF blocks intact (#1883)', async () => {
    const fakeIpLookup = async () => [{ address: '198.18.0.1', family: 4 }]
    const fakeIpUpperLookup = async () => [{ address: '198.19.255.254', family: 4 }]

    for (const url of [
      'https://i.ytimg.com/vi/abc123/hqdefault.jpg',
      'https://I.YTIMG.COM./vi/abc123/maxresdefault.jpg',
      'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/1280x720/clip.mp4',
      'https://pbs.twimg.com/media/demo.jpg',
      'https://rr1---sn-x.googlevideo.com/videoplayback',
      'https://v16-webapp.tiktokcdn.com/video.mp4',
      'https://scontent.cdninstagram.com/clip.mp4',
      'https://sns-webpic-qc.xhscdn.com/cover.jpg',
    ]) {
      const target = await assertSafeRemoteMediaUrl(url, fakeIpLookup)
      assert.deepEqual(target.addresses, [{ address: '198.18.0.1', family: 4 }], url)
    }

    const upperTarget = await assertSafeRemoteMediaUrl('https://video.twimg.com/clip.mp4', fakeIpUpperLookup)
    assert.deepEqual(upperTarget.addresses, [{ address: '198.19.255.254', family: 4 }])

    // End-to-end materializeInput pins 198.18.0.1 and preserves TLS SNI servername.
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-fakeip-'))
    try {
      let pinnedIp = null
      let seenServername = null
      const payload = Buffer.from('0000001866747970', 'hex')
      const okImpl = makeMockRequest((_url, opts, incoming) => {
        seenServername = opts.servername
        opts.lookup('video.twimg.com', { all: false }, (_err, ip) => { pinnedIp = ip })
        incoming.statusCode = 200
        incoming.headers = { 'content-type': 'video/mp4', 'content-length': String(payload.length) }
        incoming.end(payload)
      })
      const file = await materializeInput(
        'https://video.twimg.com/ext_tw_video/123/clip.mp4',
        dir,
        'tw',
        { lookup: fakeIpLookup, requestImpl: okImpl, maxBytes: 1024 },
      )
      assert.equal(pinnedIp, '198.18.0.1')
      assert.equal(seenServername, 'video.twimg.com')
      assert.deepEqual(readFileSync(file), payload)

      // Redirect from an allowlisted social CDN host to a non-allowlisted fake-IP host must stay blocked.
      let hopCount = 0
      const redirectImpl = makeMockRequest((_url, _opts, incoming) => {
        hopCount += 1
        incoming.statusCode = 302
        incoming.headers = { location: 'https://evil.example/payload.mp4' }
        incoming.end()
      })
      await assert.rejects(
        () => materializeInput('https://i.ytimg.com/vi/abc/hqdefault.jpg', dir, 'redir', { lookup: fakeIpLookup, requestImpl: redirectImpl }),
        /non-public IP/i,
      )
      assert.equal(hopCount, 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    // Non-allowlisted, spoofed, malformed, and literal fake-IP hosts remain blocked.
    for (const blockedUrl of [
      'https://evil.example/v.mp4',
      'https://evil-ytimg.com/vi/abc/hqdefault.jpg',
      'https://ytimg.com.evil.com/vi/abc/hqdefault.jpg',
      'https://evil-twimg.com/clip.mp4',
      'https://twimg.com.attacker.com/clip.mp4',
      'https://i..ytimg.com/vi/abc/hqdefault.jpg',
      'https://i.ytimg.com../vi/abc/hqdefault.jpg',
      'https://198.18.0.1/clip.mp4',
    ]) {
      await assert.rejects(
        () => assertSafeRemoteMediaUrl(blockedUrl, fakeIpLookup),
        /non-public IP|not public|not allowed/i,
        blockedUrl,
      )
    }

    // Even allowlisted CDN hosts remain hard-blocked on loopback, metadata, RFC1918, CGNAT, non-public IPv6, IPv4-mapped fake-IP, and mixed answers.
    const blockedAnswers = [
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '169.254.169.254', family: 4 }],
      [{ address: '10.0.0.1', family: 4 }],
      [{ address: '100.64.0.1', family: 4 }],
      [{ address: '172.16.0.1', family: 4 }],
      [{ address: '192.168.1.1', family: 4 }],
      [{ address: '::1', family: 6 }],
      [{ address: '::ffff:198.18.0.1', family: 6 }],
      [{ address: '198.18.0.1', family: 4 }, { address: '10.0.0.1', family: 4 }],
      [{ address: '198.18.0.1', family: 4 }, { address: '127.0.0.1', family: 4 }],
    ]
    for (const host of ['i.ytimg.com', 'video.twimg.com']) {
      for (const answers of blockedAnswers) {
        await assert.rejects(
          () => assertSafeRemoteMediaUrl(`https://${host}/media`, async () => answers),
          /non-public IP/i,
          `${host} -> ${JSON.stringify(answers)}`,
        )
      }
    }
  })

  it('blocks unsafe URLs across unit_split, retime, and compare secondary inputs before spawning and enforces spawnFfmpegBuffer limits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-p2-sec-'))
    try {
      let spawned = 0
      const makeCtx = () => ({
        dest: join(dir, 'out.mp4'),
        tmpDir: dir,
        addFile() {},
        materialize: (u, l) => materializeInput(u, dir, l),
        runFprobe: async () => { spawned += 1; return '{}' },
        runFfmpeg: async () => { spawned += 1; return { code: 0, stdout: '', stderr: '' } },
        runFfmpegRaw: async () => { spawned += 1; return { code: 0, stdout: Buffer.alloc(0), stderr: '' } },
        runFfmpegPipe: async () => { spawned += 1; return { written: 0, sourceFramesRead: 0 } },
      })

      await assert.rejects(() => unitSplit.execute({ videoUrl: 'http://127.0.0.1/v.mp4', shotCount: 2 }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => unitSplit.execute({
        videoUrl: '/local/v.mp4',
        shots: [{ refImageUrl: 'http://169.254.169.254/ref.png' }, {}],
      }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => retime.execute({ videoUrl: 'http://127.0.0.1/v.mp4', targetDurationSeconds: 2 }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => retime.execute({ imageUrl: 'http://127.0.0.1/img.png', targetDurationSeconds: 2 }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => retime.execute({
        videoUrl: '/local/v.mp4',
        refVideoUrl: 'http://127.0.0.1/ref.mp4',
        mode: 'warp',
        targetDurationSeconds: 2,
      }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => compare.execute({ originalUrl: 'http://127.0.0.1/a.mp4', remakeUrl: '/local/b.mp4' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => compare.execute({ originalUrl: '/local/a.mp4', remakeUrl: 'http://127.0.0.1/b.mp4' }, makeCtx()), /not public|not allowed/i)
      assert.equal(spawned, 0, 'no Phase 2 capability may spawn ffprobe/ffmpeg on unsafe primary or secondary URLs')

      let seenArgs = null
      await spawnFfmpegBuffer({
        bin: { ffmpeg: 'ffmpeg' },
        args: ['-i', '/a.mp4', '-i', '/b.mp4', 'pipe:1'],
        maxStdoutBytes: 16,
        runChild: (_cmd, args) => {
          seenArgs = args
          return { child: { kill() {} }, done: Promise.resolve({ code: 0, stdout: Buffer.alloc(8), stderr: '' }) }
        },
      })
      assert.equal(seenArgs.filter((a) => a === '-protocol_whitelist').length, 2)

      await assert.rejects(
        () => spawnFfmpegBuffer({
          bin: { ffmpeg: 'ffmpeg' },
          args: ['-i', '/a.mp4', 'pipe:1'],
          maxStdoutBytes: 4,
          runChild: () => ({ child: { kill() {} }, done: Promise.resolve({ code: 0, stdout: Buffer.alloc(16), stderr: '' }) }),
        }),
        /exceeded 4 byte limit/i,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('blocks unsafe URLs across video_forensics, video_survey, and reveal_slowmo before spawning', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-p3a-sec-'))
    try {
      let spawned = 0
      const makeCtx = () => ({
        dest: dir,
        tmpDir: dir,
        addFile() {},
        materialize: (u, l) => materializeInput(u, dir, l),
        runFprobe: async () => { spawned += 1; return '{}' },
        runFfmpeg: async () => { spawned += 1; return { code: 0, stdout: '', stderr: '' } },
        runFfmpegRaw: async () => { spawned += 1; return { code: 0, stdout: Buffer.alloc(0), stderr: '' } },
      })

      await assert.rejects(() => forensics.execute({ videoUrl: 'http://127.0.0.1/v.mp4' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => survey.execute({ videoUrl: 'http://169.254.169.254/v.mp4', mode: 'overview' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => survey.execute({ videoUrl: 'file:///etc/passwd', mode: 'pack_ir' }, makeCtx()), /unsupported media URI scheme/i)
      await assert.rejects(() => survey.execute({ videoUrl: 'http://127.0.0.1/v.mp4', mode: 'zoom', startSeconds: 0, endSeconds: 2 }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => compare.execute({ originalUrl: 'http://127.0.0.1/v.mp4', mode: 'reveal_slowmo', revealStartSeconds: 1, revealEndSeconds: 2 }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => compare.execute({ originalUrl: 'http://127.0.0.1/a.mp4', remakeUrl: '/local/b.mp4', scoreDiff: true, worstFrameDest: join(dir, 'w.jpg') }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => scene.execute({ videoUrl: 'http://127.0.0.1/v.mp4', classifyTransitions: true }, makeCtx()), /not public|not allowed/i)
      assert.equal(spawned, 0, 'no Phase 3A capability may spawn ffprobe/ffmpeg on unsafe URLs')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('blocks unsafe URLs across video_clean_region, video_drive_prep (prepare+join), audio_analyze, and audio_stems before spawning', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-video-p3b-sec-'))
    try {
      let spawned = 0
      const makeCtx = () => ({
        dest: dir,
        tmpDir: dir,
        addFile() {},
        materialize: (u, l) => materializeInput(u, dir, l),
        runFprobe: async () => { spawned += 1; return '{}' },
        runFfmpeg: async () => { spawned += 1; return { code: 0, stdout: '', stderr: '' } },
        runFfmpegRaw: async () => { spawned += 1; return { code: 0, stdout: Buffer.alloc(0), stderr: '' } },
        runStemsRuntimeProbe: async () => { spawned += 1 },
        runUvProbe: async () => { spawned += 1 },
      })

      await assert.rejects(() => cleanRegion.execute({ videoUrl: 'http://127.0.0.1/v.mp4' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => cleanRegion.execute({ imageUrl: 'file:///etc/passwd', regions: [{ bbox: [0.1, 0.1, 0.2, 0.2] }] }, makeCtx()), /unsupported media URI scheme/i)
      await assert.rejects(() => drivePrep.execute({ mode: 'prepare', videoUrl: 'http://169.254.169.254/v.mp4' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => drivePrep.execute({ mode: 'join', segments: [{ videoUrl: '/local/a.mp4' }, { videoUrl: 'http://127.0.0.1/b.mp4' }] }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => audioAnalyze.execute({ mediaUrl: 'http://127.0.0.1/a.mp3' }, makeCtx()), /not public|not allowed/i)
      await assert.rejects(() => audioStems.execute({ mediaUrl: 'http://127.0.0.1/a.mp3' }, makeCtx()), /not public|not allowed/i)
      assert.equal(spawned, 0, 'no Phase 3B capability may spawn ffprobe/ffmpeg/python/uv on unsafe URLs')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
