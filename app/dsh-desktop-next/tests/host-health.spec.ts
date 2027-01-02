import { afterEach, expect, it, vi } from 'vitest'
import { ACTIVE_SAMPLE_MS, HostHealth, IDLE_SAMPLE_MS } from '../src/host/health.ts'
import { TurnDiagnostics } from '../src/host/default-diagnostics.ts'
import { DesktopMemoryMonitor } from '../src/memory-monitor.ts'

afterEach(() => { vi.useRealTimers() })

/** A sampler on fake timers, with clocks the test moves: `block` keeps the loop busy, `pause` leaves it idle. */
function sampler(withCpu = false) {
  vi.useFakeTimers()
  const clock = { at: 0, busy: 0, cpu: 0 }
  const record = vi.fn()
  const health = new HostHealth(record, withCpu
    ? { now: () => clock.at, busy: () => clock.busy, cpu: () => clock.cpu }
    : { now: () => clock.at, busy: () => clock.busy })
  const wait = (ms: number) => { for (let step = 0; step < ms; step += 10) { clock.at += 10; vi.advanceTimersByTime(10) } }
  /** The loop is busy for `ms`, so the next sample fires that much late. */
  const block = (ms: number, cpuMs = ms) => { clock.at += ms; clock.busy += ms; clock.cpu += cpuMs }
  /** The process is suspended or its timer coalesced: time passes, the loop does nothing. */
  const pause = (ms: number) => { clock.at += ms }
  /** OS suspend outside poll wait: monotonic time and ELU active advance together while CPU does not. */
  const suspendOutsidePoll = (ms: number) => { clock.at += ms; clock.busy += ms }
  return { health, record, clock, wait, block, pause, suspendOutsidePoll, events: () => record.mock.calls.map(([input]) => input.event) }
}

it('reports one incident across stalled windows, with its worst delay, and samples slowly when idle', () => {
  const { health, record, wait, block, events } = sampler()
  health.start()
  wait(400); block(1200); wait(600)
  health.sample()
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'host.health', event: 'stall.started', level: 'warn',
    fields: expect.objectContaining({ delayMs: 1200, sampleMs: IDLE_SAMPLE_MS }) }))
  wait(1000); block(3000); wait(1000)
  health.sample()
  expect(events()).toEqual(['stall.started'])
  wait(5000)
  health.sample()
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ event: 'stall.recovered', fields: expect.objectContaining({ worstDelayMs: 3000, windows: 2 }) }))
  health.stop()
  expect(vi.getTimerCount()).toBe(0)
})

it('ignores short delays, and late samples of an idle loop such as a suspended process', () => {
  const { health, wait, block, pause, events } = sampler()
  health.start()
  wait(500); block(450); wait(500)
  wait(500); pause(60_000); wait(500)
  health.sample()
  expect(events()).toEqual([])
  health.stop()
})

it('samples every 250 ms during overlapping activities and counts a sample that was due when they end', () => {
  const { health, record, wait, block, events } = sampler()
  health.start()
  health.activity('session:a', true); health.activity('operation:1', true); health.activity('session:a', false)
  wait(100); block(450); wait(150)
  health.sample()
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ event: 'stall.started', fields: expect.objectContaining({ delayMs: 450, sampleMs: ACTIVE_SAMPLE_MS }) }))
  wait(1000); health.sample()
  // The operation ends after a block, before the overdue sample ran.
  wait(100); block(600)
  health.activity('operation:1', false)
  health.sample()
  expect(events()).toEqual(['stall.started', 'stall.recovered', 'stall.started'])
  // Back to one sample a second: 450 ms late is under the idle threshold.
  wait(1000); health.sample()
  wait(500); block(450); wait(500); health.sample()
  expect(events()).toEqual(['stall.started', 'stall.recovered', 'stall.started', 'stall.recovered'])
  health.stop()
})

it('reports the window utilization the memory push carries', () => {
  const { health, wait, block } = sampler()
  wait(10_000); block(5000); wait(5000)
  expect(health.sample()).toBe(0.25)
  expect(health.sample()).toBe(0)
})

it('ignores ELU-busy jumps across power suspend and wake grace, then resumes reporting stalls', () => {
  const { health, record, wait, block, suspendOutsidePoll, events } = sampler(true)
  health.start()
  // Resuming before start() does not arm a timer prematurely.
  health.stop()
  health.resume()
  expect(vi.getTimerCount()).toBe(0)
  // Stale active interval from prior lifecycle is cleared by stop() even when suspend() arrives before start().
  health.activity('session:old', true)
  health.stop()
  health.suspend()
  health.start()
  expect(vi.getTimerCount()).toBe(0)
  suspendOutsidePoll(19_044)
  health.activity('session:during-sleep', true)
  health.activity('session:during-sleep', false)
  expect(vi.getTimerCount()).toBe(0)
  health.resume()
  // Wake thaw starting inside the post-resume grace window and ending after it is still ignored.
  wait(4_500); suspendOutsidePoll(3_000); wait(1_000)
  expect(health.sample()).toBeCloseTo(3_000 / 8_500, 4)
  expect(events()).toEqual([])
  // After the grace window expires, genuine stalls are detected again at idle sampling interval.
  wait(1_000); block(1_200, 1_150); wait(1_000)
  health.sample()
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({
    source: 'host.health',
    event: 'stall.started',
    level: 'warn',
    fields: expect.objectContaining({ delayMs: 1_200, sampleMs: IDLE_SAMPLE_MS, cpuMs: 1_150 }),
  }))
  // Suspending during an open incident records stall.reset instead of dropping it silently.
  health.suspend()
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({
    source: 'host.health',
    event: 'stall.reset',
    level: 'info',
    fields: expect.objectContaining({ reason: 'power-suspend', worstDelayMs: 1_200 }),
  }))
  health.stop()
})

it('resets windows and open incidents across unannounced low-CPU gaps >90 s while preserving genuine CPU stalls', () => {
  const { health, record, wait, block, suspendOutsidePoll, events } = sampler(true)
  health.start()
  // Unannounced sleep outside poll wait (matches SIGSTOP/lid-close IPC race): 977.9s ELU jump with no CPU.
  wait(500); suspendOutsidePoll(977_959); wait(500)
  expect(health.sample()).toBe(0)
  expect(events()).toEqual([])
  // Genuine stall detection resumes after the 5 s post-gap grace window.
  wait(5_000); block(1_200); wait(1_000)
  health.sample()
  expect(events()).toEqual(['stall.started'])
  // An open incident followed by an unannounced low-CPU sleep >90 s emits stall.reset, not a multi-hour recovery.
  suspendOutsidePoll(120_000)
  expect(health.sample()).toBe(0)
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({
    source: 'host.health',
    event: 'stall.reset',
    level: 'info',
    fields: expect.objectContaining({ reason: 'suspend-gap', worstDelayMs: 1_200 }),
  }))
  // A genuine 35 s CPU-bound stall straddling the 30 s push boundary (~65 s elapsed) is preserved.
  wait(5_000); wait(29_000); block(35_000, 34_500); wait(1_000)
  health.sample()
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({
    event: 'stall.started',
    fields: expect.objectContaining({ delayMs: 35_000, cpuMs: 34_500 }),
  }))
  // Even a >90 s stall with sustained high CPU is reported as a genuine stall instead of treated as sleep.
  wait(1_000); block(95_000, 94_000); wait(1_000)
  health.sample()
  expect(events()).toEqual(['stall.started', 'stall.reset', 'stall.started'])
  wait(5_000)
  health.sample()
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({
    event: 'stall.recovered',
    fields: expect.objectContaining({ worstDelayMs: 95_000, windows: 2 }),
  }))
  health.stop()
})

it('reports cpuMs without suppressing low-CPU blocking delays, omits cpuMs when unavailable, and clears state on stop()', () => {
  const { health, record, wait, block, events } = sampler(true)
  health.start()
  wait(500); block(1_200, 18); wait(500)
  health.sample()
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({
    event: 'stall.started',
    fields: expect.objectContaining({ delayMs: 1_200, cpuMs: 18 }),
  }))
  health.stop()
  // Restarting after stop() must not emit a stale stall.recovered from the prior lifecycle.
  health.start()
  wait(5_000)
  health.sample()
  expect(events()).toEqual(['stall.started'])
  health.stop()
  const withoutCpu = sampler(false)
  withoutCpu.health.start()
  withoutCpu.wait(500); withoutCpu.block(1_200); withoutCpu.wait(500)
  withoutCpu.health.sample()
  const lastRecord = withoutCpu.record.mock.lastCall?.at(0)
  expect(lastRecord?.event).toBe('stall.started')
  expect(Object.hasOwn(lastRecord?.fields ?? {}, 'cpuMs')).toBe(false)
  withoutCpu.health.stop()
})

it('summarizes failed model requests per turn, the final failure, and leaves cancellations and clean turns out', () => {
  const record = vi.fn(); const health = new HostHealth(record)
  const activity = vi.spyOn(health, 'activity')
  const turns = new TurnDiagnostics(record, health)
  turns.start('a', 1); turns.start('b', 1)
  for (let i = 0; i < 100; i++) turns.failure('a', 1, 'RATE_LIMITED')
  turns.failure('b', 1, 'NETWORK')
  turns.end('a', 1, 'error', { code: 'RATE_LIMITED', status: 429 })
  expect(record).toHaveBeenCalledOnce()
  expect(record).toHaveBeenLastCalledWith({ source: 'host.health', event: 'turn.summary', level: 'error', message: 'Turn failed: RATE_LIMITED',
    fields: { sessionId: 'a', turn: 1, outcome: 'error', modelFailures: 100, failureCode: 'RATE_LIMITED', failureStatus: 429 } })
  turns.end('b', 1, 'completed')
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ level: 'warn', fields: expect.objectContaining({ outcome: 'completed', modelFailures: 1, failureCode: 'NETWORK' }) }))
  turns.start('a', 2); turns.end('a', 2, 'aborted')
  turns.start('a', 3); turns.end('a', 2, 'completed')
  expect(turns.active('a')).toBe(true)
  expect(record).toHaveBeenCalledTimes(2)
  turns.start('c', 1); turns.remove('c')
  expect(activity).toHaveBeenLastCalledWith('session:c', false)
  turns.clear()
  expect(turns.active('a')).toBe(false)
})

it('detects missing heartbeats once, recovers once, and clears the old Host on expected exit', () => {
  vi.useFakeTimers()
  const record = vi.fn()
  const monitor = new DesktopMemoryMonitor({ record, flush() {} })
  monitor.start(); monitor.hostStarted(1)
  vi.advanceTimersByTime(120_000)
  expect(record.mock.calls.filter(([input]) => input.event === 'heartbeat.missing')).toEqual([[expect.objectContaining({ source: 'host.process', level: 'warn', pid: 1 })]])
  monitor.hostMemory({ rss: 0, heapUsed: 0, heapTotal: 0, external: 0, arrayBuffers: 0, eventLoopUtilization: 0.5 }, 1)
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'host.process', event: 'heartbeat.recovered', pid: 1, fields: { silenceMs: 120_000 } }))
  monitor.hostExited({ expected: true, code: 0, signal: null }, 1)
  vi.advanceTimersByTime(120_000)
  expect(record.mock.calls.filter(([input]) => input.event === 'heartbeat.missing')).toHaveLength(1)
  monitor.stop()
})

it('does not blame the Host for a sleeping main process or for the previous process after restart', () => {
  vi.useFakeTimers()
  const record = vi.fn()
  const monitor = new DesktopMemoryMonitor({ record, flush() {} })
  monitor.start(); monitor.hostStarted(1)
  vi.setSystemTime(Date.now() + 3_600_000)
  vi.advanceTimersByTime(30_000)
  expect(record.mock.calls.some(([input]) => input.event === 'heartbeat.missing')).toBe(false)
  monitor.hostStarted(2)
  monitor.hostMemory({ rss: 0, heapUsed: 0, heapTotal: 0, external: 0, arrayBuffers: 0 }, 1)
  monitor.hostExited({ expected: true, code: 0, signal: null }, 1)
  vi.advanceTimersByTime(90_000)
  expect(record.mock.calls.filter(([input]) => input.event === 'heartbeat.missing')).toEqual([[expect.objectContaining({ pid: 2 })]])
  monitor.stop()
})
