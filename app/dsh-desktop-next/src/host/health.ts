/**
 * Host event-loop stalls for the standard log. One unreferenced timer samples the loop every second, and every
 * 250 ms while a turn or plugin operation runs; nothing is logged per sample. A sample that fires late by the
 * interval's threshold counts as a stall only when the loop was busy for most of that lateness: a late timer on an
 * idle loop means the process was suspended or its timers were coalesced, not that the Host was blocked.
 *
 * The existing 30-second memory push reads the window. The first window with a stall records `stall.started`;
 * the first window without one records `stall.recovered` with the worst delay of the incident. A delay is the
 * lateness of one sample, so the block lasted at least that long and at most one sampling interval longer.
 */
import { performance } from 'node:perf_hooks'
import type { LogInput } from '../log-record.ts'
import { MEMORY_SAMPLE_INTERVAL_MS } from '../memory-monitor.ts'

export const IDLE_SAMPLE_MS = 1000
export const ACTIVE_SAMPLE_MS = 250
/** Post-resume grace window so wake thaw latency is not reported as a runtime stall. */
export const RESUME_GRACE_MS = 5_000
/** Unannounced window/tick gap treated as OS suspend/sleep: normal 30s push plus 60s headroom. */
export const SUSPEND_WINDOW_GAP_MS = MEMORY_SAMPLE_INTERVAL_MS * 3
/** Maximum process CPU share during an unannounced long gap that still counts as OS suspend/sleep. */
const SLEEP_CPU_SHARE = 0.25
/** Lateness that counts as a stall: blocks from 1.5 s while idle and from 650 ms during activity are always seen. */
const STALL_MS = { idle: 500, active: 400 } as const
/** Share of the lateness the loop must have spent busy for the lateness to count as a block. */
const BUSY_SHARE = 0.9

/** The clocks the sampler reads; tests replace them. */
export interface HealthClock {
  /** Monotonic milliseconds. */
  now(): number
  /** Milliseconds the event loop has spent outside its idle wait since it started. */
  busy(): number
  /** Optional process CPU milliseconds (user + system) to distinguish CPU-bound stalls from OS freezes or blocking I/O. */
  cpu?(): number
}

const PROCESS_CLOCK: HealthClock = {
  now: () => performance.now(),
  busy: () => performance.eventLoopUtilization().active,
  cpu: () => {
    const usage = process.cpuUsage()
    return (usage.user + usage.system) / 1000
  },
}

interface Reading { readonly at: number; readonly busy: number; readonly cpu?: number }
interface Stall { delayMs: number; sampleMs: number; cpuMs?: number }

export class HostHealth {
  private readonly activities = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private interval = IDLE_SAMPLE_MS
  private started = false
  private suspended = false
  private resumeGraceUntil = -Infinity
  private tick: Reading
  private window: Reading
  /** The worst stall of the current window. */
  private worst: Stall | undefined
  private incident: (Stall & { windows: number }) | undefined

  constructor(private readonly record: (input: LogInput) => void, private readonly clock: HealthClock = PROCESS_CLOCK) {
    this.tick = this.window = this.read()
  }

  /** Start sampling; the Desktop Host calls this at `process.ready` so cold boot is not reported as a stall. */
  start(): void {
    this.started = true
    if (this.timer !== undefined || this.suspended) return
    this.interval = this.activities.size > 0 ? ACTIVE_SAMPLE_MS : IDLE_SAMPLE_MS
    this.tick = this.window = this.read()
    this.schedule()
  }

  /** Pause sampling across OS suspend/sleep and reset any open incident spanning the sleep boundary. */
  suspend(): void {
    if (this.suspended) return
    this.suspended = true
    this.worst = undefined
    this.resetIncident('power-suspend')
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  /** Resume sampling after OS wake with a brief grace window and clean baseline readings. */
  resume(): void {
    const now = this.read()
    this.suspended = false
    this.tick = this.window = now
    this.worst = undefined
    this.resetIncident('power-resume')
    this.resumeGraceUntil = now.at + RESUME_GRACE_MS
    if (this.started && this.timer === undefined) this.schedule()
  }

  /**
   * Sample faster while any activity runs.
   * @param key - The activity, such as `session:<id>` or `operation:<id>`.
   * @param active - Whether it started or ended.
   */
  activity(key: string, active: boolean): void {
    if (active) this.activities.add(key); else this.activities.delete(key)
    const interval = this.activities.size > 0 ? ACTIVE_SAMPLE_MS : IDLE_SAMPLE_MS
    if (interval === this.interval) return
    if (this.timer === undefined || this.suspended) { this.interval = interval; return }
    // The pending sample may already be overdue when the activity ends: count it before switching.
    const now = this.read()
    this.observe(now, this.interval)
    clearTimeout(this.timer)
    this.tick = now
    this.interval = interval
    this.schedule()
  }

  /**
   * Close the current window; the existing 30-second memory push calls this.
   * @returns The window's event-loop utilization, which the push carries to the Desktop.
   */
  sample(): number {
    if (this.suspended) return 0
    const now = this.read()
    const elapsed = now.at - this.window.at
    const windowCpu = now.cpu !== undefined && this.window.cpu !== undefined ? Math.max(0, now.cpu - this.window.cpu) : undefined
    // Guard unannounced low-CPU sleeps or SIGSTOP races where ELU counts suspended wall time outside poll wait as busy.
    if (elapsed > SUSPEND_WINDOW_GAP_MS && (windowCpu === undefined || windowCpu < elapsed * SLEEP_CPU_SHARE)) {
      this.window = this.tick = now
      this.worst = undefined
      this.resetIncident('suspend-gap')
      this.resumeGraceUntil = Math.max(this.resumeGraceUntil, now.at + RESUME_GRACE_MS)
      return 0
    }
    const utilization = elapsed > 0 ? Math.round(Math.min(1, Math.max(0, (now.busy - this.window.busy) / elapsed)) * 10_000) / 10_000 : 0
    this.window = now
    const worst = this.worst
    this.worst = undefined
    if (worst !== undefined && this.incident === undefined) {
      this.incident = { ...worst, windows: 1 }
      this.record({ source: 'host.health', event: 'stall.started', level: 'warn', message: 'Host event loop stalled',
        fields: {
          delayMs: Math.round(worst.delayMs),
          sampleMs: worst.sampleMs,
          utilization,
          ...(worst.cpuMs === undefined ? {} : { cpuMs: Math.round(worst.cpuMs) }),
        } })
    } else if (worst !== undefined && this.incident !== undefined) {
      this.incident.windows++
      if (worst.delayMs > this.incident.delayMs) Object.assign(this.incident, worst)
    } else if (this.incident !== undefined) {
      const { delayMs, sampleMs, windows } = this.incident
      this.incident = undefined
      this.record({ source: 'host.health', event: 'stall.recovered', message: 'Host event loop recovered',
        fields: { worstDelayMs: Math.round(delayMs), sampleMs, windows, utilization } })
    }
    return utilization
  }

  /** Stop sampling, on shutdown or when the logging plugin unmounts. */
  stop(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.activities.clear()
    this.interval = IDLE_SAMPLE_MS
    this.started = false
    this.suspended = false
    this.resumeGraceUntil = -Infinity
    this.worst = undefined
    this.incident = undefined
  }

  private resetIncident(reason: 'power-suspend' | 'power-resume' | 'suspend-gap'): void {
    if (this.incident === undefined) return
    const { delayMs, sampleMs, windows } = this.incident
    this.incident = undefined
    this.record({ source: 'host.health', event: 'stall.reset', level: 'info', message: 'Host event loop incident reset',
      fields: { reason, worstDelayMs: Math.round(delayMs), sampleMs, windows } })
  }

  private read(): Reading {
    return this.clock.cpu === undefined
      ? { at: this.clock.now(), busy: this.clock.busy() }
      : { at: this.clock.now(), busy: this.clock.busy(), cpu: this.clock.cpu() }
  }

  private observe(now: Reading, interval: number): void {
    if (this.suspended || this.tick.at < this.resumeGraceUntil) return
    const delayMs = now.at - this.tick.at - interval
    const threshold = interval === ACTIVE_SAMPLE_MS ? STALL_MS.active : STALL_MS.idle
    if (delayMs < threshold || now.busy - this.tick.busy < delayMs * BUSY_SHARE) return
    const cpuMs = now.cpu !== undefined && this.tick.cpu !== undefined ? Math.max(0, now.cpu - this.tick.cpu) : undefined
    if (delayMs > SUSPEND_WINDOW_GAP_MS && (cpuMs === undefined || cpuMs < delayMs * SLEEP_CPU_SHARE)) return
    if (this.worst === undefined || delayMs > this.worst.delayMs) {
      this.worst = cpuMs === undefined ? { delayMs, sampleMs: interval } : { delayMs, sampleMs: interval, cpuMs }
    }
  }

  private schedule(): void {
    const interval = this.interval
    this.timer = setTimeout(() => {
      if (this.suspended || !this.started) return
      const now = this.read()
      this.observe(now, interval)
      this.tick = now
      this.schedule()
    }, interval)
    this.timer.unref()
  }
}
