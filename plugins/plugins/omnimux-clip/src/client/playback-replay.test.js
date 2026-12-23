import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const directory = fileURLToPath(new URL('./', import.meta.url))
const vendor = fileURLToPath(new URL('./openreel/', import.meta.url))
const require = createRequire(import.meta.url)

const built = await build({
  stdin: {
    contents: `
      export { resolvePlaybackEndPosition, resolvePlaybackStart, resolvePlaybackLoop } from './openreel/web/utils/playback-loop.ts';
      export { MasterTimelineClock } from './openreel/core/playback/master-timeline-clock.ts';
      export { PlaybackController } from './openreel/core/playback/playback-controller.ts';
      export { PlaybackBridge } from './openreel/web/bridges/playback-bridge.ts';
      export { useTimelineStore } from './openreel/web/stores/timeline-store.ts';
      export { useProjectStore } from './openreel/web/stores/project-store.ts';
      export { useEngineStore } from './openreel/web/stores/engine-store.ts';
    `,
    resolveDir: directory,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  alias: {
    '@openreel/core': `${vendor}core`,
    '@openreel/ui': `${vendor}ui`,
    '@openreel/agent': `${vendor}agent`,
    '@openreel/creation-schema': `${vendor}creation-schema`,
  },
  loader: { '.wgsl': 'text', '.css': 'empty', '.svg': 'dataurl', '.wasm': 'dataurl' },
  define: {
    'import.meta.env': '{}',
    'import.meta.hot': 'undefined',
    'import.meta.url': JSON.stringify(import.meta.url),
  },
  plugins: [
    {
      name: 'unused-browser-workers',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /\?worker&url$/ }, () => ({ path: 'worker', namespace: 'worker' }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'worker' }, () => ({ contents: 'export default "about:blank"' }))
        pluginBuild.onResolve({ filter: /\/decode-worker$/ }, () => ({ path: 'decode-worker', namespace: 'decode-worker' }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'decode-worker' }, () => ({ contents: 'export function createDecodeWorkerUrl() { return ""; }' }))
      },
    },
  ],
})

const prevLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
if (typeof globalThis.localStorage?.setItem !== 'function') {
  const memoryStorage = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => memoryStorage.get(key) ?? null,
      setItem: (key, value) => memoryStorage.set(key, String(value)),
      removeItem: (key) => memoryStorage.delete(key),
      clear: () => memoryStorage.clear(),
    },
  })
}

const testModule = { exports: {} }
new Function('require', 'module', 'exports', built.outputFiles[0].text)(
  require,
  testModule,
  testModule.exports,
)

after(() => {
  if (prevLocalStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', prevLocalStorageDescriptor)
  } else {
    delete globalThis.localStorage
  }
})
const {
  resolvePlaybackEndPosition,
  resolvePlaybackStart,
  MasterTimelineClock,
  PlaybackController,
  PlaybackBridge,
  useTimelineStore,
  useProjectStore,
} = testModule.exports

function installFakeClockEnv() {
  const prevAudioContext = globalThis.AudioContext
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancelRaf = globalThis.cancelAnimationFrame
  let audioTime = 0
  let nextRafId = 1
  const rafCallbacks = new Map()

  class FakeAudioContext {
    constructor() {
      this.state = 'running'
      this.sampleRate = 48000
      this.destination = {}
    }
    get currentTime() {
      return audioTime
    }
    async resume() {
      this.state = 'running'
    }
    createGain() {
      return {
        gain: {
          value: 1,
          setValueAtTime() {},
          linearRampToValueAtTime() {},
          cancelScheduledValues() {},
        },
        connect() {
          return this
        },
        disconnect() {},
      }
    }
    createDynamicsCompressor() {
      return {
        threshold: { value: -24 },
        knee: { value: 30 },
        ratio: { value: 12 },
        attack: { value: 0.003 },
        release: { value: 0.25 },
        connect() {
          return this
        },
        disconnect() {},
      }
    }
    createAnalyser() {
      return {
        fftSize: 2048,
        frequencyBinCount: 1024,
        connect() {
          return this
        },
        disconnect() {},
        getFloatTimeDomainData() {},
      }
    }
    createStereoPanner() {
      return {
        pan: { value: 0 },
        connect() {
          return this
        },
        disconnect() {},
      }
    }
    close() {}
  }

  globalThis.AudioContext = FakeAudioContext
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++
    rafCallbacks.set(id, cb)
    return id
  }
  globalThis.cancelAnimationFrame = (id) => {
    rafCallbacks.delete(id)
  }

  return {
    setTime(seconds) {
      audioTime = seconds
    },
    flushOneFrame() {
      const entries = [...rafCallbacks.entries()]
      rafCallbacks.clear()
      for (const [, cb] of entries) {
        cb(audioTime * 1000)
      }
    },
    restore() {
      globalThis.AudioContext = prevAudioContext
      globalThis.requestAnimationFrame = prevRaf
      globalThis.cancelAnimationFrame = prevCancelRaf
    },
  }
}

function makeProject(duration, frameRate) {
  return {
    id: 'proj-replay-test',
    name: 'Replay Test',
    settings: { width: 1080, height: 1920, frameRate, sampleRate: 48000 },
    mediaLibrary: { items: [] },
    timeline: {
      tracks: [],
      subtitles: [],
      duration,
      markers: [],
    },
  }
}

describe('playback-loop end and restart helpers', () => {
  it('property: sweeps standard and fractional frame rates and durations', () => {
    assert.equal(resolvePlaybackStart(8.7 - 1 / 30, 8.7, null, 30), 0)
    const frameRates = [23.976, 24, 25, 29.97, 30, 50, 60]
    for (const fps of frameRates) {
      const frame = 1 / fps
      const durations = [0.02, 2 * frame, 8.7, 8.71, 120.5]
      for (const duration of durations) {
        const endPos = resolvePlaybackEndPosition(duration, fps)
        assert.ok(endPos >= 0 && endPos < duration, `expected 0 <= ${endPos} < ${duration} at ${fps}fps`)
        assert.equal(resolvePlaybackStart(endPos, duration, null, fps), 0)
        assert.equal(resolvePlaybackStart(duration, duration, null, fps), 0)
        assert.equal(resolvePlaybackStart(duration + 1, duration, null, fps), 0)

        const sliderMax = Math.floor(duration * fps) / fps
        if (duration >= 2 * frame && sliderMax >= duration - frame - 1e-6) {
          assert.equal(resolvePlaybackStart(sliderMax, duration, null, fps), 0)
        }

        if (duration > 4 * frame) {
          const interior = Math.max(0, duration - 2 * frame)
          assert.equal(resolvePlaybackStart(interior, duration, null, fps), interior)

          const loop = { start: frame, end: duration - frame }
          if (loop.end - loop.start > 3 * frame) {
            assert.equal(resolvePlaybackStart(0, duration, loop, fps), loop.start)
            assert.equal(resolvePlaybackStart(loop.end - frame, duration, loop, fps), loop.start)
            assert.equal(resolvePlaybackStart(loop.end, duration, loop, fps), loop.start)
            assert.equal(resolvePlaybackStart(loop.end + 0.5, duration, loop, fps), loop.start)

            const loopInterior = loop.end - 2 * frame
            assert.equal(resolvePlaybackStart(loopInterior, duration, loop, fps), loopInterior)
          }
        }
      }
    }
    assert.equal(resolvePlaybackEndPosition(0, 30), 0)
    assert.equal(resolvePlaybackStart(1, 0, null, 30), 0)
    assert.equal(resolvePlaybackStart(Number.NaN, 8.7, null, 30), 0)
    assert.equal(resolvePlaybackStart(-1, 8.7, null, 30), 0)
    assert.equal(resolvePlaybackStart(Number.POSITIVE_INFINITY, 8.7, null, 30), 0)
    assert.equal(resolvePlaybackStart(1.01, 8.7, { start: 1, end: 1 + 1 / 60 }, 30), 1)
  })
})

describe('MasterTimelineClock natural completion and replay', () => {
  it('stays parked at duration with ended=true when rAF fires first, then rewinds to 0 on play()', async () => {
    const env = installFakeClockEnv()
    try {
      const clock = new MasterTimelineClock({ frameRate: 30 })
      const updates = []
      const states = []
      const callOrder = []
      clock.subscribe({
        onTimeUpdate: (time) => {
          updates.push(time)
          callOrder.push(`time:${time}`)
        },
        onStateChange: (state) => {
          states.push(state)
          callOrder.push(`state:${state}`)
        },
      })

      clock.setDuration(8.7)
      clock.setFrameRate?.(30)
      clock.seek(8.6)
      await clock.play()

      // Simulate audio clock advancing past duration before Preview rAF runs.
      env.setTime(0.15)
      env.flushOneFrame()

      assert.equal(clock.isPlaying, false)
      assert.equal(clock.currentTime, 8.7)
      assert.equal(clock.ended, true)
      assert.equal(typeof clock.setFrameRate, 'function')
      assert.equal(updates.at(-1), 8.7)
      assert.equal(states.at(-1), 'stopped')
      assert.deepEqual(callOrder.slice(-2), ['time:8.7', 'state:stopped'])

      // Pressing Play after natural end rewinds to 0 and clears ended.
      await clock.play()
      assert.equal(clock.isPlaying, true)
      assert.equal(clock.ended, false)
      assert.equal(clock.currentTime, 0)

      env.setTime(0.4)
      env.flushOneFrame()
      assert.equal(clock.isPlaying, true)
      assert.ok(clock.currentTime > 0.2 && clock.currentTime < 0.3, `unexpected time ${clock.currentTime}`)

      clock.dispose()
    } finally {
      env.restore()
    }
  })

  it('rewinds from the final displayable frame (duration - 1/fps) on play()', async () => {
    const env = installFakeClockEnv()
    try {
      const clock = new MasterTimelineClock({ frameRate: 30 })
      clock.setDuration(8.7)
      clock.setFrameRate?.(30)
      clock.seek(8.7 - 1 / 30)

      await clock.play()
      assert.equal(clock.isPlaying, true)
      assert.equal(clock.currentTime, 0)
      assert.equal(resolvePlaybackEndPosition(8.7, 30), 8.7 - 1 / 30)
      clock.dispose()
    } finally {
      env.restore()
    }
  })

  it('clears ended on setDuration, pause, stop, seek, and dispose; ignores invalid fps and handles duration<=0', async () => {
    const env = installFakeClockEnv()
    try {
      const clock = new MasterTimelineClock({ frameRate: 30 })
      clock.setDuration(8.7)
      clock.setFrameRate(Number.NaN)
      clock.setFrameRate(-10)
      clock.seek(8.6)
      await clock.play()
      env.setTime(0.2)
      env.flushOneFrame()
      assert.equal(clock.ended, true)

      clock.setDuration(10)
      assert.equal(clock.ended, false)

      clock.seek(9.9)
      await clock.play()
      env.setTime(0.4)
      env.flushOneFrame()
      assert.equal(clock.ended, true)
      clock.seek(2)
      assert.equal(clock.ended, false)

      await clock.play()
      clock.pause()
      assert.equal(clock.ended, false)

      clock.stop()
      assert.equal(clock.ended, false)

      clock.setDuration(0)
      await clock.play()
      env.setTime(1.0)
      env.flushOneFrame()
      assert.equal(clock.isPlaying, false)
      assert.equal(clock.ended, false)
      assert.equal(clock.currentTime, 0)

      clock.dispose()
      assert.equal(clock.ended, false)
    } finally {
      env.restore()
    }
  })
})

describe('PlaybackController and PlaybackBridge sibling paths', () => {
  it('PlaybackController rewinds from last frame and emits statechange before ended', async () => {
    const env = installFakeClockEnv()
    try {
      const controller = new PlaybackController({ frameRate: 30, enableAudio: false })
      await controller.initialize({ renderFrame: async () => null }, {})
      controller.setProject(makeProject(8.7, 30))

      const events = []
      controller.addEventListener('statechange', (e) => events.push({ type: e.type, state: e.state, time: e.time }))
      controller.addEventListener('ended', (e) => events.push({ type: e.type, state: e.state, time: e.time }))

      controller.getMasterClock().seek(8.7 - 1 / 30)
      await controller.play()
      assert.equal(controller.getCurrentTime(), 0)
      assert.equal(controller.getState(), 'playing')

      events.length = 0
      env.setTime(8.75)
      env.flushOneFrame()

      assert.equal(controller.getState(), 'stopped')
      assert.equal(controller.getCurrentTime(), 8.7)
      assert.deepEqual(events.map((e) => e.type), ['statechange', 'ended'])
      assert.equal(events[1].time, 8.7)

      controller.dispose()
    } finally {
      env.restore()
    }
  })

  it('PlaybackBridge.play() and togglePlayback() rewind to 0 when loop is disabled', async () => {
    const env = installFakeClockEnv()
    const origTimelineState = useTimelineStore.getState()
    const origProjectState = useProjectStore.getState()
    const origGetDuration = origProjectState.getTimelineDuration
    try {
      const controller = new PlaybackController({ frameRate: 30, enableAudio: false })
      await controller.initialize({ renderFrame: async () => null }, {})
      const project = makeProject(8.7, 30)
      controller.setProject(project)

      useProjectStore.setState({
        project,
        getTimelineDuration: () => 8.7,
      })
      useTimelineStore.setState({
        loopEnabled: false,
        loopStart: 0,
        loopEnd: 0,
        playbackState: 'paused',
        playheadPosition: 8.7 - 1 / 30,
      })

      const seekCalls = []
      const origSeek = controller.seek
      controller.seek = async (time) => {
        seekCalls.push(time)
        return origSeek.call(controller, time)
      }

      const bridge = new PlaybackBridge()
      bridge.playbackController = controller
      bridge.initialized = true

      await bridge.play()
      assert.equal(seekCalls[0], 0)
      assert.equal(controller.getCurrentTime(), 0)
      assert.equal(useTimelineStore.getState().playheadPosition, 0)
      assert.equal(useTimelineStore.getState().playbackState, 'playing')

      await bridge.togglePlayback()
      assert.equal(controller.getState(), 'paused')
      assert.equal(useTimelineStore.getState().playbackState, 'paused')

      seekCalls.length = 0
      useTimelineStore.setState({ playheadPosition: 8.7 - 1 / 30 })
      controller.getMasterClock().seek(8.7 - 1 / 30)
      await bridge.togglePlayback()
      assert.equal(seekCalls[0], 0)
      assert.equal(controller.getCurrentTime(), 0)
      assert.equal(useTimelineStore.getState().playbackState, 'playing')

      controller.dispose()
    } finally {
      useTimelineStore.setState({
        loopEnabled: origTimelineState.loopEnabled,
        loopStart: origTimelineState.loopStart,
        loopEnd: origTimelineState.loopEnd,
        playbackState: origTimelineState.playbackState,
        playheadPosition: origTimelineState.playheadPosition,
      })
      useProjectStore.setState({
        project: origProjectState.project,
        getTimelineDuration: origGetDuration,
      })
      env.restore()
    }
  })

  it('PlaybackBridge parks playhead at endPosition on natural ended event, then rewinds on play()', async () => {
    const env = installFakeClockEnv()
    const origTimelineState = useTimelineStore.getState()
    const origProjectState = useProjectStore.getState()
    const origGetDuration = origProjectState.getTimelineDuration
    try {
      const controller = new PlaybackController({ frameRate: 30, enableAudio: false })
      await controller.initialize({ renderFrame: async () => null }, {})
      const project = makeProject(8.7, 30)
      controller.setProject(project)

      useProjectStore.setState({
        project,
        getTimelineDuration: () => 8.7,
      })
      useTimelineStore.setState({
        loopEnabled: false,
        loopStart: 0,
        loopEnd: 0,
        playbackState: 'paused',
        playheadPosition: 8.1,
        isScrubbing: false,
      })

      const bridge = new PlaybackBridge()
      bridge.playbackController = controller
      bridge.initialized = true
      bridge.setupPlaybackEventSubscriptions()

      await bridge.play()
      controller.getMasterClock().seek(8.6)
      // Simulate clock finishing naturally while Preview async frame work lags behind.
      env.setTime(0.2)
      env.flushOneFrame()

      const expectedEnd = resolvePlaybackEndPosition(8.7, 30)
      assert.equal(useTimelineStore.getState().playbackState, 'paused')
      assert.equal(useTimelineStore.getState().playheadPosition, expectedEnd)

      await bridge.play()
      assert.equal(controller.getCurrentTime(), 0)
      assert.equal(useTimelineStore.getState().playheadPosition, 0)
      assert.equal(useTimelineStore.getState().playbackState, 'playing')

      bridge.unsubscribePlaybackEvents?.()
      controller.dispose()
    } finally {
      useTimelineStore.setState({
        loopEnabled: origTimelineState.loopEnabled,
        loopStart: origTimelineState.loopStart,
        loopEnd: origTimelineState.loopEnd,
        playbackState: origTimelineState.playbackState,
        playheadPosition: origTimelineState.playheadPosition,
        isScrubbing: origTimelineState.isScrubbing,
      })
      useProjectStore.setState({
        project: origProjectState.project,
        getTimelineDuration: origGetDuration,
      })
      env.restore()
    }
  })
})

describe('Preview and SourceMonitor replay wiring', () => {
  it('wires Preview completion, frameRate tolerance, and fresh-start sync', () => {
    const previewSource = readFileSync(
      join(directory, 'openreel/web/components/editor/Preview.tsx'),
      'utf8',
    )
    assert.match(previewSource, /resolvePlaybackEndPosition/)
    assert.match(previewSource, /const wasPlayingRef = useRef\(false\)/)
    assert.match(previewSource, /if \(!wasPlayingRef\.current\)\s*\{\s*startPositionRef\.current = useTimelineStore\.getState\(\)\.playheadPosition;\s*wasPlayingRef\.current = true;\s*\}/)
    assert.match(previewSource, /resolvePlaybackStart\(\s*startPositionRef\.current,\s*actualEndTime,\s*resolvePlaybackLoop\(useTimelineStore\.getState\(\), actualEndTime\),\s*settings\.frameRate,\s*\)/)
    const endedMatches = previewSource.match(/currentPlayhead >= actualEndTime \|\| masterClock\.ended/g) ?? []
    assert.equal(endedMatches.length, 2, 'native and multi-track paths must both check masterClock.ended')
    assert.match(previewSource, /if \(masterClock\.ended && !isScrubbingRef\.current\)/)
    const setFrameRateMatches = previewSource.match(/masterClock\.setFrameRate\(settings\.frameRate\)/g) ?? []
    assert.equal(setFrameRateMatches.length, 2, 'native and multi-track paths must both sync frameRate to masterClock')
    assert.match(previewSource, /if \(masterClock\.ended\)\s*\{\s*if \(!isScrubbingRef\.current && actualEndTime > 0\)/)
    const endPosCalls = previewSource.match(/resolvePlaybackEndPosition\(\s*actualEndTime,\s*settings\.frameRate,\s*\)/g) ?? []
    assert.ok(endPosCalls.length >= 6, `expected >= 6 resolvePlaybackEndPosition calls in Preview.tsx, got ${endPosCalls.length}`)
  })

  it('wires SourceMonitor forward playback rewind before el.play()', () => {
    const sourceMonitor = readFileSync(
      join(directory, 'openreel/web/components/editor/SourceMonitor.tsx'),
      'utf8',
    )
    assert.match(sourceMonitor, /import \{ resolvePlaybackStart \} from "\.\.\/\.\.\/utils\/playback-loop"/)
    const rewindIdx = sourceMonitor.indexOf('resolvePlaybackStart(currentPos, duration, null, frameRate)')
    const playIdx = sourceMonitor.indexOf('el.play()')
    assert.ok(rewindIdx > -1 && playIdx > -1 && rewindIdx < playIdx, 'SourceMonitor must rewind before calling el.play()')
  })

  it('wires native-view play action with project frameRate', () => {
    const nativeView = readFileSync(
      join(directory, 'live/native-view.ts'),
      'utf8',
    )
    assert.match(
      nativeView,
      /resolvePlaybackStart\(from \?\? timeline\.playheadPosition, durationSec, resolvePlaybackLoop\(timeline, durationSec\), project\.settings\.frameRate\)/,
    )
  })
})
