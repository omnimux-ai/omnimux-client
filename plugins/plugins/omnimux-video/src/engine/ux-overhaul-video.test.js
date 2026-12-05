import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as depth from './capabilities/depth.js'
import { resolveBinAsync } from './ffmpeg.js'
import { executeVideoProcess } from './job.js'
import { createVideoProcessApi } from '../index.js'
import { parseVideoConfig } from '../config.js'
import { VideoError } from '../errors.js'

describe('UX overhaul regression: omnimux-video', () => {
  it('probeUv retries after a transient miss once uv becomes available instead of poisoning checked=true', async () => {
    depth.clearDepthPythonCache()
    let probeAttempts = 0
    let uvInstalled = false
    const runProbe = async () => {
      probeAttempts += 1
      if (!uvInstalled) throw new VideoError('uv-missing', 'uv not installed')
      return 'uv 0.5.0'
    }

    const first = await depth.probeUv({ runProbe })
    assert.equal(first, null, 'initial probe should return null when uv is missing')
    assert.ok(probeAttempts >= 1)

    uvInstalled = true
    const second = await depth.probeUv({ runProbe })
    assert.ok(second, 'subsequent probe after installing uv must re-probe and return candidate')

    const attemptsAfterSuccess = probeAttempts
    const third = await depth.probeUv({ runProbe })
    assert.equal(third, second, 'successful uv discovery remains cached')
    assert.equal(probeAttempts, attemptsAfterSuccess, 'cached success should not re-spawn probe')
    depth.clearDepthPythonCache()
  })

  it('resolveBinAsync probes fallbacks asynchronously without throwing', async () => {
    const probes = []
    const runChild = (cmd, args) => {
      probes.push({ cmd, args })
      const hitFallback = cmd.startsWith('/opt/homebrew/bin/')
      return {
        child: { kill() {} },
        done: Promise.resolve(
          hitFallback
            ? { code: 0, stdout: 'ffmpeg version 7.1.0\n', stderr: '' }
            : { code: 1, stdout: '', stderr: 'not found' },
        ),
      }
    }

    const found = await resolveBinAsync({ runChild })
    assert.equal(found.missing, false)
    assert.equal(found.version, '7.1.0')
    assert.equal(found.ffmpeg, '/opt/homebrew/bin/ffmpeg')
    assert.equal(found.ffprobe, '/opt/homebrew/bin/ffprobe')
    assert.ok(probes.length >= 2)

    const missing = await resolveBinAsync({
      ffmpegPath: '/nonexistent/ffmpeg-missing',
      runChild: () => ({
        child: { kill() {} },
        done: Promise.resolve({ code: 1, stdout: '', stderr: 'not found' }),
      }),
    })
    assert.equal(missing.missing, true)
    assert.equal(missing.version, null)
  })

  it('defers ffmpeg probing and retries through a single probe shared by concurrent requests', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-video-retry-'))
    const ffmpegBin = join(dir, 'ffmpeg')
    const ffprobeBin = join(dir, 'ffprobe')
    const sampleFile = join(dir, 'sample.mp4')
    const logFile = join(dir, 'probe-count.log')

    let cleanupRetryDispose
    try {
      await writeFile(sampleFile, 'stub')
      await writeFile(
        ffmpegBin,
        `#!/bin/sh\necho "$1" >> "${logFile}"\necho "ffmpeg version 7.1.0"\n`,
        { mode: 0o755 },
      )
      const { processApi: videoProcess, dispose } = createVideoProcessApi(parseVideoConfig({ video: { ffmpegPath: ffmpegBin } }))
      cleanupRetryDispose = dispose
      await assert.rejects(readFile(logFile, 'utf8'), { code: 'ENOENT' })

      await assert.rejects(
        () => videoProcess.execute({ capability: 'media_metadata', input: { mediaUrl: sampleFile } }),
        (err) => err instanceof VideoError && err.code === 'ffmpeg-missing',
      )

      assert.equal(await readFile(logFile, 'utf8'), '-version\n')
      await rm(logFile)
      await writeFile(
        ffprobeBin,
        '#!/bin/sh\nif [ "$1" = "-version" ]; then echo "ffprobe version 7.1.0"; else echo \'{"format":{"duration":"2.5","size":"128"},"streams":[{"codec_type":"video","width":640,"height":360,"duration":"2.5"}]}\'; fi\n',
      )
      await chmod(ffprobeBin, 0o755)

      const [first, second] = await Promise.all([
        videoProcess.execute({ capability: 'media_metadata', input: { mediaUrl: sampleFile } }),
        videoProcess.execute({ capability: 'media_metadata', input: { mediaUrl: sampleFile } }),
      ])

      assert.equal(first.result.width, 640)
      assert.equal(second.result.height, 360)
      const calls = (await readFile(logFile, 'utf8')).trim().split('\n').filter(Boolean)
      assert.equal(calls.length, 1, 'concurrent execute calls must share a single-flight async probe')
    } finally {
      cleanupRetryDispose?.()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('createVideoProcessApi cancels pending retry immediately on signal abort and stops tracked probes on dispose', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-video-abort-'))
    const ffmpegBin = join(dir, 'ffmpeg')
    const ffprobeBin = join(dir, 'ffprobe')
    const sampleFile = join(dir, 'sample.mp4')

    let cleanupDispose
    try {
      await writeFile(sampleFile, 'stub')
      const { processApi, procs, dispose } = createVideoProcessApi(parseVideoConfig({ video: { ffmpegPath: ffmpegBin } }))
      cleanupDispose = dispose

      await writeFile(ffmpegBin, '#!/bin/sh\nexec sleep 2\n')
      await writeFile(ffprobeBin, '#!/bin/sh\necho "ffprobe version 7.1.0"\n')
      await chmod(ffmpegBin, 0o755)
      await chmod(ffprobeBin, 0o755)

      const controller = new AbortController()
      const start = Date.now()
      const pending = processApi.execute({
        capability: 'media_metadata',
        input: { mediaUrl: sampleFile },
        signal: controller.signal,
      })
      setTimeout(() => controller.abort(), 30)

      await assert.rejects(
        pending,
        (err) => err instanceof VideoError && err.code === 'video-canceled',
      )
      assert.ok(Date.now() - start < 1500, 'signal abort must not block on the 2s slow probe')

      dispose()
      await new Promise((resolve) => setTimeout(resolve, 40))
      assert.equal(procs.size, 0)
      await assert.rejects(
        () => processApi.execute({ capability: 'media_metadata', input: { mediaUrl: sampleFile } }),
        (err) => err instanceof VideoError && err.code === 'video-canceled',
      )
    } finally {
      cleanupDispose?.()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('dispose aborts queued jobs before they spawn children when an active slot frees', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-video-queue-dispose-'))
    const ffmpegBin = join(dir, 'ffmpeg')
    const ffprobeBin = join(dir, 'ffprobe')
    const sampleFile = join(dir, 'sample.mp4')
    const probeLog = join(dir, 'probe-spawns.log')

    let cleanupDispose
    try {
      await writeFile(sampleFile, 'stub')
      await writeFile(ffmpegBin, '#!/bin/sh\necho "ffmpeg version 7.1.0"\n')
      await writeFile(
        ffprobeBin,
        `#!/bin/sh
if [ "$1" = "-version" ]; then
  echo "ffprobe version 7.1.0"
  exit 0
fi
echo "spawned" >> "${probeLog}"
exec sleep 5
`,
      )
      await chmod(ffmpegBin, 0o755)
      await chmod(ffprobeBin, 0o755)

      const { processApi, procs, dispose } = createVideoProcessApi(
        parseVideoConfig({ video: { ffmpegPath: ffmpegBin, maxConcurrent: 1 } }),
      )
      cleanupDispose = dispose

      const p1 = processApi.execute({ capability: 'media_metadata', input: { mediaUrl: sampleFile } })
      const p2 = processApi.execute({ capability: 'media_metadata', input: { mediaUrl: sampleFile } })

      const deadline = Date.now() + 2000
      while (Date.now() < deadline) {
        const content = await readFile(probeLog, 'utf8').catch(() => '')
        if (content.trim().split('\n').filter(Boolean).length >= 1) break
        await new Promise((resolve) => setTimeout(resolve, 15))
      }
      assert.equal((await readFile(probeLog, 'utf8')).trim().split('\n').filter(Boolean).length, 1)

      const waitBoth = Promise.all([
        assert.rejects(p1, (err) => err instanceof VideoError && err.code === 'video-canceled'),
        assert.rejects(p2, (err) => err instanceof VideoError && err.code === 'video-canceled'),
      ])
      dispose()
      await waitBoth

      await new Promise((resolve) => setTimeout(resolve, 60))
      const finalSpawns = (await readFile(probeLog, 'utf8')).trim().split('\n').filter(Boolean)
      assert.equal(finalSpawns.length, 1, 'queued job must not spawn a child after dispose')
      assert.equal(procs.size, 0)
    } finally {
      cleanupDispose?.()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('video_depth cancellation before mux preserves pre-existing dest file', async () => {
    depth.clearDepthPythonCache()
    const dir = await mkdtemp(join(tmpdir(), 'omx-video-depth-keep-dest-'))
    const ffmpegBin = join(dir, 'ffmpeg')
    const ffprobeBin = join(dir, 'ffprobe')
    const pyBin = join(dir, 'python3')
    const sampleFile = join(dir, 'sample.mp4')
    const existingDest = join(dir, 'existing-out.mp4')
    const pyStartedLog = join(dir, 'py-started.log')
    const procs = new Set()

    try {
      await writeFile(sampleFile, 'stub')
      await writeFile(existingDest, 'keep-existing-dest')
      await writeFile(ffmpegBin, '#!/bin/sh\necho "ffmpeg version 7.1.0"\n')
      await writeFile(ffprobeBin, '#!/bin/sh\necho "ffprobe version 7.1.0"\n')
      await writeFile(
        pyBin,
        `#!/bin/sh\necho "started" >> "${pyStartedLog}"\nexec sleep 5\n`,
      )
      await chmod(ffmpegBin, 0o755)
      await chmod(ffprobeBin, 0o755)
      await chmod(pyBin, 0o755)

      const controller = new AbortController()
      const jobPromise = executeVideoProcess({
        capability: 'video_depth',
        input: { videoUrl: sampleFile },
        dest: existingDest,
        bin: { ffmpeg: ffmpegBin, ffprobe: ffprobeBin, version: '7.1.0', missing: false },
        acquire: async (fn) => fn(),
        procs,
        videoConfig: parseVideoConfig({ video: { ffmpegPath: ffmpegBin, pythonPath: pyBin } }),
        signal: controller.signal,
      })
      const rejection = assert.rejects(
        jobPromise,
        (err) => err instanceof VideoError && err.code === 'video-canceled',
      )

      const deadline = Date.now() + 2000
      while (Date.now() < deadline) {
        const started = await readFile(pyStartedLog, 'utf8').catch(() => '')
        if (started.includes('started')) break
        await new Promise((resolve) => setTimeout(resolve, 15))
      }
      assert.match(await readFile(pyStartedLog, 'utf8'), /started/)

      controller.abort()
      await rejection
      assert.equal(procs.size, 0)
      assert.equal(await readFile(existingDest, 'utf8'), 'keep-existing-dest')
    } finally {
      depth.clearDepthPythonCache()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
