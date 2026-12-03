export type PlaybackGateReason = "playback" | "scrub" | "export";

export interface PlaybackGateState {
  readonly gated: boolean;
  readonly reasons: readonly PlaybackGateReason[];
  readonly inCooldown: boolean;
}

export interface PlaybackGateOptions {
  cooldownMs?: number;
}

type GateListener = (state: PlaybackGateState) => void;

interface GateWaiter {
  resolve: () => void;
  reject: (reason?: unknown) => void;
  cleanup?: () => void;
}

const DEFAULT_COOLDOWN_MS = 250;

function createAbortError(message = "Aborted while waiting for playback gate to clear"): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export class PlaybackGate {
  private readonly cooldownMs: number;
  private readonly reasons = new Set<PlaybackGateReason>();
  private readonly listeners = new Set<GateListener>();
  private readonly waiters = new Set<GateWaiter>();
  private cooldownTimer: ReturnType<typeof setTimeout> | null = null;
  private inCooldown = false;

  constructor(options: PlaybackGateOptions = {}) {
    const raw = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.cooldownMs = typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_COOLDOWN_MS;
  }

  private clearCooldownTimer(): void {
    if (this.cooldownTimer !== null) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = null;
    }
    this.inCooldown = false;
  }

  private notify(): void {
    const snapshot = this.getState();
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot);
      } catch (err) {
        console.warn("[PlaybackGate] Listener threw:", err);
      }
    }
    if (!snapshot.gated) {
      this.flushWaiters();
    }
  }

  private flushWaiters(): void {
    if (this.waiters.size === 0) return;
    const pending = [...this.waiters];
    this.waiters.clear();
    for (const waiter of pending) {
      waiter.cleanup?.();
      waiter.resolve();
    }
  }

  isGated(): boolean {
    return this.reasons.size > 0 || this.inCooldown;
  }

  getState(): PlaybackGateState {
    return {
      gated: this.isGated(),
      reasons: [...this.reasons],
      inCooldown: this.inCooldown,
    };
  }

  setReason(reason: PlaybackGateReason, active: boolean): void {
    const wasGated = this.isGated();
    if (active) {
      const hadReason = this.reasons.has(reason);
      const wasCooling = this.inCooldown;
      this.clearCooldownTimer();
      this.reasons.add(reason);
      if (!hadReason || wasCooling || !wasGated) {
        this.notify();
      }
      return;
    }

    if (!this.reasons.has(reason)) return;
    this.reasons.delete(reason);
    if (this.reasons.size > 0) {
      this.notify();
      return;
    }

    if (this.cooldownMs <= 0) {
      this.clearCooldownTimer();
      this.notify();
      return;
    }

    this.clearCooldownTimer();
    this.inCooldown = true;
    this.notify();
    const timer = setTimeout(() => {
      if (this.cooldownTimer !== timer) return;
      this.cooldownTimer = null;
      this.inCooldown = false;
      this.notify();
    }, this.cooldownMs);
    (timer as { unref?: () => void }).unref?.();
    this.cooldownTimer = timer;
  }

  acquire(reason: PlaybackGateReason): () => void {
    let released = false;
    this.setReason(reason, true);
    return () => {
      if (released) return;
      released = true;
      this.setReason(reason, false);
    };
  }

  waitUntilClear(signal?: AbortSignal): Promise<void> {
    if (!this.isGated()) {
      return signal?.aborted ? Promise.reject(createAbortError()) : Promise.resolve();
    }
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: GateWaiter = { resolve, reject };
      if (signal) {
        const onAbort = () => {
          if (!this.waiters.delete(waiter)) return;
          waiter.cleanup = undefined;
          reject(createAbortError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
      }
      this.waiters.add(waiter);
    });
  }

  subscribe(listener: GateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  reset(): void {
    const wasGated = this.isGated();
    this.reasons.clear();
    this.clearCooldownTimer();
    if (wasGated || this.waiters.size > 0) {
      this.notify();
    }
  }

  dispose(): void {
    this.reasons.clear();
    this.clearCooldownTimer();
    const pending = [...this.waiters];
    this.waiters.clear();
    for (const waiter of pending) {
      waiter.cleanup?.();
      waiter.resolve();
    }
    this.listeners.clear();
  }
}

export const sharedPlaybackGate = new PlaybackGate();
