import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { setImmediate as nextTurn } from 'node:timers/promises'
import fc from 'fast-check'
import { build as esbuild } from 'esbuild'
import { ClipDomainError } from '../errors.js'
import {
  classifyFfmpegLane,
  createFfmpegPool,
  runControlled,
} from '../motion/ffmpegPipe.js'
import {
  computeReframeGeometry,
  validateExportRangeOptions,
} from './exportOptions.js'
import {
  DEFAULT_TRUE_PEAK_DBTP,
  buildLoudnormPass2Filter,
  validateLoudnessOptions,
} from './loudness.js'
import { PlaybackGate } from '../client/openreel/core/playback/playback-gate.ts'
import {
  MAX_CONSECUTIVE_STALLS,
  STALL_THRESHOLD_MS,
  STALL_WINDOW_MS,
  createStallGuard,
  startFrameWatchdog,
} from '../client/openreel/web/components/editor/preview/playback-watchdog.ts'

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('P3-C PlaybackGate, StallGuard, bounded FFmpeg pool & numerical media regressions', () => {
  it('enforces bounded FFmpeg media concurrency while keeping probe lane unblocked', async () => {
    const pool = createFfmpegPool({ maxConcurrency: 2, probeConcurrency: 2, maxQueued: 20 })
    let activeMedia = 0
    let peakMedia = 0
    let probeDuringSaturation = false

    const tasks = Array.from({ length: 8 }, (_, idx) => runControlled({
      cmd: 'ffmpeg',
      args: ['-i', `clip-${idx}.mp4`, `out-${idx}.mp4`],
      pool,
      runChild: () => {
        activeMedia += 1
        peakMedia = Math.max(peakMedia, activeMedia)
        return {
          child: { kill() {} },
          done: waitMs(15).then(() => {
            activeMedia -= 1
            return { code: 0, stdout: 'ok', stderr: '' }
          }),
        }
      },
    }))

    // Yield one tick so 2 media tasks hold both media slots, then run a probe
    await waitMs(4)
    const probeRes = await runControlled({
      cmd: 'ffprobe',
      args: ['-version'],
      pool,
      runChild: () => {
        if (pool.stats().media.active === 2) probeDuringSaturation = true
        return {
          child: { kill() {} },
          done: Promise.resolve({ code: 0, stdout: 'ffprobe version 7.1.1', stderr: '' }),
        }
      },
    })
    assert.equal(probeRes.code, 0)
    assert.equal(probeDuringSaturation, true)

    await Promise.all(tasks)
    assert.equal(peakMedia, 2)
    assert.equal(pool.stats().media.active, 0)
    assert.equal(pool.stats().media.queued, 0)
    assert.equal(pool.stats().completed, 9)
    assert.equal(classifyFfmpegLane('/usr/local/bin/ffprobe', ['-of', 'json']), 'probe')
    assert.equal(classifyFfmpegLane('ffmpeg', ['-filters']), 'probe')
    assert.equal(classifyFfmpegLane('ffmpeg', ['-i', 'in.mp4', 'out.mp4']), 'media')
  })

  it('evicts aborted queued FFmpeg jobs without spawning and recovers slots on child failures', async () => {
    const pool = createFfmpegPool({ maxConcurrency: 1, maxQueued: 2 })
    let spawned = 0
    let releaseFirst
    const holdFirst = new Promise((resolve) => { releaseFirst = resolve })

    const p1 = runControlled({
      cmd: 'ffmpeg',
      args: ['-i', 'a.mp4'],
      pool,
      runChild: () => {
        spawned += 1
        return { child: { kill() {} }, done: holdFirst.then(() => ({ code: 1, stdout: '', stderr: 'boom' })) }
      },
    })

    const ac = new AbortController()
    const pQueuedAborted = runControlled({
      cmd: 'ffmpeg',
      args: ['-i', 'b.mp4'],
      pool,
      signal: ac.signal,
      runChild: () => {
        spawned += 1
        return { child: { kill() {} }, done: Promise.resolve({ code: 0, stdout: '', stderr: '' }) }
      },
    })

    const pQueuedValid = runControlled({
      cmd: 'ffmpeg',
      args: ['-i', 'c.mp4'],
      pool,
      runChild: () => {
        spawned += 1
        return { child: { kill() {} }, done: Promise.resolve({ code: 0, stdout: 'recovered', stderr: '' }) }
      },
    })

    // Queue cap is 2 -> 3rd queued item must fail fast
    await assert.rejects(() => runControlled({
      cmd: 'ffmpeg',
      args: ['-i', 'overflow.mp4'],
      pool,
      runChild: () => ({ child: { kill() {} }, done: Promise.resolve({ code: 0, stdout: '', stderr: '' }) }),
    }), (err) => err instanceof ClipDomainError && err.code === 'motion-render-failed')

    ac.abort()
    await assert.rejects(() => pQueuedAborted, (err) => err instanceof ClipDomainError && err.code === 'motion-canceled')

    releaseFirst()
    await assert.rejects(() => p1, (err) => err instanceof ClipDomainError && err.code === 'motion-render-failed')
    const validRes = await pQueuedValid
    assert.equal(validRes.stdout, 'recovered')
    assert.equal(spawned, 2)
    assert.equal(pool.stats().media.active, 0)
    assert.equal(pool.stats().rejected, 1)
  })

  it('FFmpeg pool property: submitted render batches honor the media limit while probe tasks complete (#647)', async () => {
    const batches = fc.record({
      limit: fc.integer({ min: 1, max: 4 }),
      extraJobs: fc.integer({ min: 1, max: 5 }),
      probeCount: fc.integer({ min: 1, max: 3 }),
    })
    await fc.assert(fc.asyncProperty(batches, async ({ limit, extraJobs, probeCount }) => {
      const pool = createFfmpegPool({ maxConcurrency: limit, probeConcurrency: 1, maxQueued: 20 })
      const mediaGate = Promise.withResolvers()
      const success = { code: 0, stdout: '', stderr: '' }
      let mediaStarted = 0
      const renders = Array.from({ length: limit + extraJobs }, (_, index) => runControlled({
        cmd: 'ffmpeg',
        args: ['-i', `in-${index}.mp4`, `out-${index}.mp4`],
        pool,
        runChild() {
          mediaStarted++
          return { child: { kill() {} }, done: mediaGate.promise.then(() => success) }
        },
      }))
      const completed = []
      const renderResults = Promise.allSettled(renders)
      let probeResults = Promise.resolve([])
      try {
        await nextTurn()
        assert.equal(mediaStarted, limit, 'only the bounded media batch may start before release')
        const probes = Array.from({ length: probeCount }, () => runControlled({
          cmd: 'ffprobe',
          args: ['-version'],
          pool,
          runChild: () => ({ child: { kill() {} }, done: Promise.resolve(success) }),
        }).then(result => { completed.push(result.code) }))
        probeResults = Promise.allSettled(probes)
        await nextTurn()
        assert.deepEqual(completed, Array(probeCount).fill(0))
        assert.equal(mediaStarted, limit, 'probes finish while the render batch still holds the media slots')
      } finally {
        mediaGate.resolve()
        await Promise.all([renderResults, probeResults])
      }
      assert.ok((await renderResults).every(result => result.status === 'fulfilled'))
      assert.equal(mediaStarted, limit + extraJobs)
      assert.equal(pool.stats().media.active, 0)
      assert.equal(pool.stats().media.queued, 0)
    }), { seed: 647, numRuns: 20, examples: [[{ limit: 2, extraJobs: 6, probeCount: 1 }]] })
  })

  it('watchdog property: consecutive decoder hangs and paint freezes reach escalation and stop rebuilding (#647)', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] })
    for (const kind of ['frame-hang', 'paint-freeze']) {
      for (const ticks of [1, 2, 3, 5, 8]) {
        let clock = 1000
        const recovered = []
        const escalated = []
        const stop = startFrameWatchdog({
          now: () => clock,
          stallMs: STALL_THRESHOLD_MS,
          intervalMs: STALL_THRESHOLD_MS,
          isProcessing: () => kind === 'frame-hang',
          frameStartedAt: () => 1000,
          isClockAdvancing: () => true,
          lastPaintedAt: () => 1000,
          stage: () => 'decode-frames',
          playhead: () => 4.25,
          recover: stall => recovered.push(stall),
          onEscalate: stall => escalated.push(stall),
        })
        try {
          for (let index = 0; index < ticks; index++) {
            clock += STALL_THRESHOLD_MS
            t.mock.timers.tick(STALL_THRESHOLD_MS)
          }
          assert.equal(recovered.length, Math.min(ticks, MAX_CONSECUTIVE_STALLS - 1), `${kind} rebuilds at tick ${ticks}`)
          assert.equal(escalated.length, Number(ticks >= MAX_CONSECUTIVE_STALLS), `${kind} escalation at tick ${ticks}`)
        } finally {
          stop()
        }
      }
    }
  })

  it('PlaybackGate holds cooldown debounce across pause/scrub bursts and aborts waiters cleanly', async () => {
    const gate = new PlaybackGate({ cooldownMs: 40 })
    const transitions = []
    const unsub = gate.subscribe((state) => transitions.push(state))

    gate.setReason('playback', true)
    assert.equal(gate.isGated(), true)
    gate.setReason('scrub', true)
    assert.deepEqual(gate.getState().reasons, ['playback', 'scrub'])

    gate.setReason('playback', false)
    assert.equal(gate.isGated(), true)
    assert.equal(gate.getState().inCooldown, false)

    // Pre-aborted signal rejects immediately
    const preAbort = new AbortController()
    preAbort.abort()
    await assert.rejects(() => gate.waitUntilClear(preAbort.signal), (err) => err?.name === 'AbortError')

    // In-flight waitUntilClear aborted cleanly before release
    const waitAbort = new AbortController()
    const abortedWait = gate.waitUntilClear(waitAbort.signal)
    waitAbort.abort()
    await assert.rejects(() => abortedWait, (err) => err?.name === 'AbortError')

    // Clearing last reason enters cooldown before unblocking waiters
    let resolvedDuringCooldown = false
    const clearPromise = gate.waitUntilClear().then(() => { resolvedDuringCooldown = true })
    gate.setReason('scrub', false)
    assert.equal(gate.isGated(), true)
    assert.equal(gate.getState().inCooldown, true)
    await waitMs(10)
    assert.equal(resolvedDuringCooldown, false)

    await clearPromise
    assert.equal(resolvedDuringCooldown, true)
    assert.equal(gate.isGated(), false)
    assert.equal(gate.getState().inCooldown, false)
    assert.ok(transitions.length >= 4)

    unsub()
    gate.dispose()
  })

  it('StallGuard detects frame-hang and paint-freeze, resets on paint, and escalates after 3 consecutive stalls', () => {
    let clock = 1000
    let processing = false
    let startedAt = 0
    let paintedAt = 1000
    let clockMoving = true
    const recovered = []
    const escalated = []

    const guard = createStallGuard({
      now: () => clock,
      stallMs: STALL_THRESHOLD_MS,
      paintFreezeMs: STALL_THRESHOLD_MS,
      windowMs: STALL_WINDOW_MS,
      maxConsecutiveStalls: MAX_CONSECUTIVE_STALLS,
      isProcessing: () => processing,
      frameStartedAt: () => startedAt,
      lastPaintedAt: () => paintedAt,
      isClockAdvancing: () => clockMoving,
      stage: () => (processing ? 'decode-frames' : 'composite'),
      playhead: () => 4.25,
      recover: (stall) => recovered.push(stall),
      onEscalate: (stall) => escalated.push(stall),
    })

    // 1. Healthy frame painted before threshold does not stall
    clock = 2500
    assert.equal(guard.check(), null)
    paintedAt = 2500
    guard.markFramePainted(2500)

    // 2. Frame hang after STALL_THRESHOLD_MS triggers stall 1 and resets on subsequent paint
    processing = true
    startedAt = 2500
    clock = 2500 + STALL_THRESHOLD_MS
    const hangStall = guard.check()
    assert.equal(hangStall?.kind, 'frame-hang')
    assert.equal(hangStall?.consecutive, 1)
    assert.equal(hangStall?.escalated, false)
    assert.equal(recovered.length, 1)

    processing = false
    paintedAt = 4400
    guard.markFramePainted(4400)
    assert.equal(guard.getState().consecutive, 0)

    // 3. Three consecutive paint-freeze stalls within window trigger escalation circuit-breaker
    clock = 4400 + STALL_THRESHOLD_MS
    assert.equal(guard.check()?.kind, 'paint-freeze')
    assert.equal(guard.check(), null) // Ignored inside min grace spacing

    clock += STALL_THRESHOLD_MS
    assert.equal(guard.check()?.consecutive, 2)

    clock += STALL_THRESHOLD_MS
    const trip = guard.check()
    assert.equal(trip?.consecutive, 3)
    assert.equal(trip?.escalated, true)
    assert.equal(escalated.length, 1)
    assert.equal(recovered.length, 3) // Escalated stall stopped calling recover
    assert.equal(guard.getState().escalated, true)

    clock += STALL_THRESHOLD_MS
    assert.equal(guard.check(), null)
    guard.reset()
    assert.equal(guard.getState().escalated, false)
    clockMoving = false

    // Legacy caller without onEscalate continues recovering across repeated stalls
    const legacyRecovered = []
    let legacyClock = 1000
    const legacyGuard = createStallGuard({
      now: () => legacyClock,
      stallMs: STALL_THRESHOLD_MS,
      maxConsecutiveStalls: MAX_CONSECUTIVE_STALLS,
      isProcessing: () => true,
      frameStartedAt: () => legacyClock - STALL_THRESHOLD_MS,
      stage: () => 'legacy',
      playhead: () => 1.0,
      recover: (stall) => legacyRecovered.push(stall),
    })
    legacyGuard.check()
    legacyClock += STALL_THRESHOLD_MS
    legacyGuard.check()
    legacyClock += STALL_THRESHOLD_MS
    const thirdLegacy = legacyGuard.check()
    assert.equal(thirdLegacy?.escalated, false)
    assert.equal(legacyRecovered.length, 3)
  })

  it('syncs useTimelineStore playback/scrub with sharedPlaybackGate and cancels gated RenderCache cleanly', async () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const openreelRoot = join(here, '..', 'client', 'openreel')
    const entry = `
      export { sharedPlaybackGate } from ${JSON.stringify(join(openreelRoot, 'core', 'playback', 'playback-gate.ts'))};
      export { MemoryChunkStore } from ${JSON.stringify(join(openreelRoot, 'core', 'render-cache', 'chunk-store.ts'))};
      export { RenderCache } from ${JSON.stringify(join(openreelRoot, 'core', 'render-cache', 'render-cache-engine.ts'))};
      export { useTimelineStore } from ${JSON.stringify(join(openreelRoot, 'web', 'stores', 'timeline-store.ts'))};
    `
    const built = await esbuild({
      stdin: { contents: entry, resolveDir: openreelRoot, loader: 'js' },
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'node',
      external: ['zustand', 'zustand/*'],
      loader: { '.ts': 'ts' },
      logLevel: 'silent',
    })
    const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const memStorage = new Map()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key) => (memStorage.has(key) ? memStorage.get(key) : null),
        setItem: (key, val) => memStorage.set(key, String(val)),
        removeItem: (key) => memStorage.delete(key),
      },
    })

    const localRequire = createRequire(import.meta.url)
    const mod = { exports: {} }
    const fn = new Function('require', 'module', 'exports', built.outputFiles[0].text)
    fn(localRequire, mod, mod.exports)
    const { sharedPlaybackGate, MemoryChunkStore, RenderCache, useTimelineStore } = mod.exports

    sharedPlaybackGate.reset()
    try {
      // 1. UI/shortcut actions on useTimelineStore drive sharedPlaybackGate directly
      useTimelineStore.getState().play()
      assert.equal(sharedPlaybackGate.isGated(), true)
      assert.ok(sharedPlaybackGate.getState().reasons.includes('playback'))

      useTimelineStore.getState().togglePlayback()
      assert.equal(sharedPlaybackGate.getState().reasons.includes('playback'), false)
      assert.equal(sharedPlaybackGate.getState().inCooldown, true)

      useTimelineStore.getState().togglePlayback()
      assert.equal(sharedPlaybackGate.getState().reasons.includes('playback'), true)
      assert.equal(sharedPlaybackGate.getState().inCooldown, false)

      useTimelineStore.getState().startScrubbing(2.5)
      assert.equal(sharedPlaybackGate.getState().reasons.includes('scrub'), true)
      useTimelineStore.getState().endScrubbing()
      assert.equal(sharedPlaybackGate.getState().reasons.includes('scrub'), false)

      // A legal render blocked by playback reports cancellation if stopped before the wait rejects, and still reports an uncanceled rejection as failure.
      for (const range of [{ start: 0, end: 1 }, { start: 0.25, end: 0.75 }]) {
        for (const stopBy of ['cancelRender', 'caller signal', 'dispose', 'uncanceled failure']) {
          const entered = Promise.withResolvers()
          const waiter = new AbortController()
          const caller = new AbortController()
          const cache = new RenderCache({
            store: new MemoryChunkStore(),
            createCodec: async () => ({
              id: 'stub-codec',
              width: 320,
              height: 180,
              encode: async () => ({ frame: 0, width: 320, height: 180, byteLength: 4, data: new Uint8Array(4) }),
              decode: async () => ({ close() {} }),
              dispose() {},
            }),
            renderFrame: async () => {
              entered.resolve()
              await sharedPlaybackGate.waitUntilClear(waiter.signal)
              return { close() {} }
            },
          })
          cache.setProject({
            id: 'proj-gate-cancel',
            settings: { width: 1280, height: 720, frameRate: 24 },
            timeline: { tracks: [], duration: 1 },
            mediaLibrary: { items: [] },
          })

          const render = cache.renderRange(range, { signal: caller.signal })
          try {
            await entered.promise
            if (stopBy === 'cancelRender') cache.cancelRender()
            if (stopBy === 'caller signal') caller.abort()
            if (stopBy === 'dispose') cache.dispose()
            waiter.abort()
            const summary = await render
            if (stopBy === 'uncanceled failure') assert.equal(summary.status, 'failed')
            else assert.equal(summary.status, 'canceled')
            assert.equal(summary.framesRendered, 0)
            assert.equal(Boolean(summary.message), stopBy === 'uncanceled failure')
          } finally {
            cache.dispose()
          }
        }
      }
    } finally {
      useTimelineStore.getState().pause()
      sharedPlaybackGate.reset()
      if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage)
      else delete globalThis.localStorage
    }
  })

  it('maintains even dimensions, bounded crop coordinates, and aspect fidelity in focal reframe geometry', () => {
    const sources = [
      { w: 1920, h: 1080 },
      { w: 1280, h: 720 },
      { w: 1080, h: 1920 },
      { w: 3840, h: 2160 },
      { w: 1081, h: 721 },
    ]
    const shapes = [
      { shape: '9:16', ratio: 9 / 16 },
      { shape: '1:1', ratio: 1 },
      { shape: '4:5', ratio: 4 / 5 },
    ]
    const focals = [0, 0.25, 0.5, 0.75, 1]

    for (const src of sources) {
      for (const spec of shapes) {
        for (const fx of focals) {
          for (const fy of focals) {
            const g = computeReframeGeometry(src.w, src.h, spec.shape, { x: fx, y: fy })
            assert.equal(g.cropW % 2, 0)
            assert.equal(g.cropH % 2, 0)
            assert.equal(g.outputWidth % 2, 0)
            assert.equal(g.outputHeight % 2, 0)
            assert.ok(g.cropW >= 2 && g.cropW <= src.w)
            assert.ok(g.cropH >= 2 && g.cropH <= src.h)
            assert.ok(g.cropX >= 0 && g.cropX + g.cropW <= src.w)
            assert.ok(g.cropY >= 0 && g.cropY + g.cropH <= src.h)
            const actualOutRatio = g.outputWidth / g.outputHeight
            assert.ok(Math.abs(actualOutRatio - spec.ratio) / spec.ratio < 0.005)
          }
        }
      }
    }

    // Left focal shifts cropX strictly <= right focal on landscape -> 9:16
    const leftCrop = computeReframeGeometry(1920, 1080, '9:16', { x: 0.1, y: 0.5 })
    const rightCrop = computeReframeGeometry(1920, 1080, '9:16', { x: 0.9, y: 0.5 })
    assert.ok(leftCrop.cropX < rightCrop.cropX)
  })

  it('validates loudness bounds and range trim monotonicity deterministically', () => {
    const validLoud = validateLoudnessOptions({ loudnessTargetLufs: -14 })
    assert.deepEqual(validLoud, { targetLufs: -14, truePeakLimitDbtp: DEFAULT_TRUE_PEAK_DBTP })
    const filter = buildLoudnormPass2Filter({
      targetLufs: -14,
      truePeakLimitDbtp: -1.5,
      stats: { inputI: -22.5, inputTp: -3.2, inputLra: 4.1, inputThresh: -33.0, targetOffset: 0.8 },
    })
    assert.match(filter, /^loudnorm=I=-14:TP=-1\.5:LRA=11:measured_I=-22\.5:.*:linear=true/)

    assert.throws(() => validateLoudnessOptions({ loudnessTargetLufs: -4 }), (err) => err.code === 'invalid-json')
    assert.throws(() => validateLoudnessOptions({ loudnessTargetLufs: -37 }), (err) => err.code === 'invalid-json')
    assert.throws(() => validateLoudnessOptions({ truePeakLimitDbtp: -1 }), (err) => err.code === 'invalid-json')

    const validExplicit = validateExportRangeOptions({ fromSec: 1.5, toSec: 4.0, durationSec: 4.0 })
    assert.deepEqual(validExplicit, { startTime: 1.5, endTime: 4.0 })
    const clampedInOut = validateExportRangeOptions({
      rangeOnly: true,
      timelineInOut: { inSec: 1.5, outSec: 4.5 },
      durationSec: 4.0,
    })
    assert.deepEqual(clampedInOut, { startTime: 1.5, endTime: 4.0 })
    assert.throws(
      () => validateExportRangeOptions({ fromSec: 1.5, toSec: 4.2, durationSec: 4.0 }),
      (err) => err.code === 'invalid-json',
    )
    assert.throws(
      () => validateExportRangeOptions({ fromSec: 3.0, toSec: 2.0, durationSec: 10 }),
      (err) => err.code === 'invalid-json',
    )
    assert.throws(
      () => validateExportRangeOptions({ rangeOnly: true, timelineInOut: null, durationSec: 10 }),
      (err) => err.code === 'export-range-missing',
    )
  })
})
