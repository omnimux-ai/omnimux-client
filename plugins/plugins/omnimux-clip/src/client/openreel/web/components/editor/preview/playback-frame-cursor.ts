export interface PlaybackWrappedCanvas {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  timestamp: number;
  duration: number;
}

export interface PlaybackCanvasSink {
  getCanvas(timestamp: number): Promise<PlaybackWrappedCanvas | null>;
  canvases?(startTimestamp?: number): AsyncIterable<PlaybackWrappedCanvas>;
}

export interface PlaybackFrameCursorOptions {
  /** Maximum gap (seconds) to advance sequentially before re-seeking. */
  forwardWindowSec?: number;
}

const TIMESTAMP_EPSILON = 1e-8;
const REVERSE_EPSILON = 1e-6;

/**
 * Sequential forward-cursor wrapper around a MediaBunny `CanvasSink`.
 *
 * `CanvasSink.getCanvas(t)` opens a fresh decoder from the previous keyframe on
 * every call. During real-time playback this wrapper keeps one forward
 * `canvases()` iterator with a single-frame lookahead so frame selection matches
 * `getCanvas(t)` (last frame with `timestamp <= t`), while decoding each packet
 * once. Reverse steps delegate directly to `getCanvas(t)`, and sinks without
 * `canvases()` (such as `NativeCanvasSink`) pass straight through.
 */
export class PlaybackFrameCursor {
  private readonly forwardWindowSec: number;
  private iterator: AsyncIterator<PlaybackWrappedCanvas> | null = null;
  private currentFrame: PlaybackWrappedCanvas | null = null;
  private nextFrame: PlaybackWrappedCanvas | null = null;
  private done = false;
  private disposed = false;
  private openedFromZero = false;
  private lastRequestedTime: number | null = null;
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly sink: PlaybackCanvasSink,
    options: PlaybackFrameCursorOptions = {},
  ) {
    this.forwardWindowSec = options.forwardWindowSec ?? 2.0;
  }

  getCanvas(timestamp: number): Promise<PlaybackWrappedCanvas | null> {
    const work = this.tail.then(() => this.readFrame(timestamp));
    this.tail = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  dispose(): void {
    this.disposed = true;
    this.closeIterator();
  }

  private closeIterator(): void {
    const iterator = this.iterator;
    this.iterator = null;
    this.currentFrame = null;
    this.nextFrame = null;
    this.done = false;
    this.openedFromZero = false;
    if (iterator?.return) {
      void Promise.resolve(iterator.return()).catch(() => undefined);
    }
  }

  private canServe(timestamp: number): boolean {
    if (!this.iterator || !this.currentFrame) return false;
    if (timestamp < this.currentFrame.timestamp - TIMESTAMP_EPSILON) {
      return this.openedFromZero && timestamp >= 0;
    }
    const gap = timestamp - this.currentFrame.timestamp;
    return (
      gap <= this.forwardWindowSec ||
      (this.nextFrame !== null && this.nextFrame.timestamp > timestamp + TIMESTAMP_EPSILON)
    );
  }

  private async readFrame(timestamp: number): Promise<PlaybackWrappedCanvas | null> {
    if (this.disposed) return null;

    if (!this.sink.canvases) {
      const frame = await this.sink.getCanvas(timestamp);
      if (this.disposed) return null;
      this.lastRequestedTime = timestamp;
      return frame;
    }

    const isReverseStep =
      this.lastRequestedTime !== null &&
      timestamp < this.lastRequestedTime - REVERSE_EPSILON;

    if (isReverseStep) {
      if (
        this.iterator &&
        this.currentFrame &&
        timestamp >= this.currentFrame.timestamp - TIMESTAMP_EPSILON &&
        (this.nextFrame ? timestamp < this.nextFrame.timestamp - TIMESTAMP_EPSILON : this.done)
      ) {
        this.lastRequestedTime = timestamp;
        return this.currentFrame;
      }
      this.closeIterator();
      const frame = await this.sink.getCanvas(timestamp);
      if (this.disposed) return null;
      this.lastRequestedTime = timestamp;
      return frame;
    }

    try {
      if (!this.canServe(timestamp)) {
        this.closeIterator();
        if (this.disposed) return null;
        const start = Math.max(0, timestamp);
        this.openedFromZero = start === 0;
        this.iterator = this.sink.canvases(start)[Symbol.asyncIterator]();
        const first = await this.iterator.next();
        if (this.disposed) {
          this.closeIterator();
          return null;
        }
        if (first.done) {
          this.done = true;
          this.lastRequestedTime = timestamp;
          return null;
        }
        this.currentFrame = first.value;
      }

      while (!this.disposed) {
        if (!this.nextFrame && !this.done && this.iterator) {
          const step = await this.iterator.next();
          if (this.disposed) {
            this.closeIterator();
            return null;
          }
          if (step.done) {
            this.done = true;
          } else {
            this.nextFrame = step.value;
          }
        }
        if (this.nextFrame && this.nextFrame.timestamp <= timestamp + TIMESTAMP_EPSILON) {
          this.currentFrame = this.nextFrame;
          this.nextFrame = null;
          continue;
        }
        break;
      }

      if (this.disposed) return null;
      this.lastRequestedTime = timestamp;
      if (!this.currentFrame || this.currentFrame.timestamp > timestamp + TIMESTAMP_EPSILON) {
        return null;
      }
      return this.currentFrame;
    } catch (error) {
      this.closeIterator();
      throw error;
    }
  }
}
