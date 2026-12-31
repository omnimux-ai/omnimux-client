import type { CanvasSink, VideoSample, WrappedCanvas } from "mediabunny";

export type StreamVideoSample = Pick<VideoSample, "timestamp" | "duration" | "drawWithFit" | "close">;

export interface PlaybackCanvasSource extends Pick<CanvasSink, "getCanvas"> {
  samples(time: number): AsyncIterator<StreamVideoSample>;
  canReadAhead(): boolean;
}

type StreamSurface = HTMLCanvasElement | OffscreenCanvas;

/**
 * Decode forward once per layer. Seeking to every timestamp separately replays the GOP
 * from its keyframe. Keeps one future sample and paints only the requested frame into
 * alternating 2-slot surfaces, closing skipped samples immediately.
 * Falls back to `getCanvas(time)` on reverse playback, memory pressure, or stream errors.
 */
export class PlaybackCanvasStream {
  private iterator: AsyncIterator<StreamVideoSample> | null = null;
  private current: WrappedCanvas | null = null;
  private next: StreamVideoSample | null = null;
  private done = false;
  private lastTime = -Infinity;
  private closed = false;
  private seekOnly = false;
  private tail: Promise<void> = Promise.resolve();
  private readonly surfaces: StreamSurface[] = [];
  // As in CanvasSink, Firefox needs alpha enabled to draw VideoFrames reliably.
  private readonly needsAlpha = typeof navigator !== "undefined" && Boolean(navigator.userAgent?.includes("Firefox"));

  constructor(
    private readonly source: PlaybackCanvasSource,
    private readonly width: number,
    private readonly height: number,
  ) {}

  getCanvas(time: number): Promise<WrappedCanvas | null> {
    // A warm-up can overlap the first displayed frame. Never read an iterator concurrently.
    const read = this.tail.then(() => this.read(time));
    this.tail = read.then(
      () => undefined,
      () => undefined,
    );
    return read;
  }

  private createSurface(): StreamSurface {
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const canvas = document.createElement("canvas");
      canvas.width = this.width;
      canvas.height = this.height;
      return canvas;
    }
    if (typeof OffscreenCanvas !== "undefined") {
      return new OffscreenCanvas(this.width, this.height);
    }
    throw new Error("No canvas surface available for playback stream");
  }

  private paint(sample: StreamVideoSample): WrappedCanvas {
    // Alternate surfaces so a compositor can still be using the previous frame.
    const index = this.current && this.current.canvas === this.surfaces[0] ? 1 : 0;
    let canvas = this.surfaces[index];
    if (!canvas) {
      canvas = this.createSurface();
      this.surfaces[index] = canvas;
    }
    const ctx = canvas.getContext("2d", { alpha: this.needsAlpha }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error("Could not draw a playback frame");
    if (typeof ctx.resetTransform === "function") ctx.resetTransform();
    if (this.needsAlpha) {
      ctx.fillStyle = "black";
      ctx.fillRect(0, 0, this.width, this.height);
    } else {
      ctx.clearRect(0, 0, this.width, this.height);
    }
    sample.drawWithFit(ctx as CanvasRenderingContext2D, { fit: "fill" });
    return { canvas: canvas as HTMLCanvasElement | OffscreenCanvas, timestamp: sample.timestamp, duration: sample.duration };
  }

  private async read(time: number): Promise<WrappedCanvas | null> {
    if (this.closed) return null;
    const delta = time - this.lastTime;
    this.lastTime = time;
    // Close the iterator when memory pressure disables read-ahead, including mid-clip.
    if (!this.seekOnly && !this.source.canReadAhead()) this.stopStreaming();
    // Re-seeking across a cut is cheaper than draining a long run of skipped frames.
    if (delta < 0 || delta > 0.5) this.reset();
    if (!this.seekOnly && delta >= 0) {
      let selected: StreamVideoSample | null = null;
      try {
        this.iterator ??= this.source.samples(time);
        while (!this.done) {
          if (!this.next) {
            const frame = await this.iterator.next();
            if (frame.done) {
              this.done = true;
              break;
            }
            if (this.closed) {
              frame.value.close();
              return null;
            }
            this.next = frame.value;
          }
          if (this.next.timestamp > time + 1e-8) break;
          selected?.close();
          selected = this.next;
          this.next = null;
        }
        if (this.closed) return null;
        if (selected) this.current = this.paint(selected);
        return this.current;
      } catch (error) {
        console.debug("[PlaybackCanvasStream] Falling back to seek decoding:", error);
        this.stopStreaming();
        if (this.closed) return null;
      } finally {
        selected?.close();
      }
    }
    const frame = await this.source.getCanvas(time);
    return this.closed ? null : frame;
  }

  private reset(): void {
    const iterator = this.iterator;
    this.iterator = null;
    this.current = null;
    this.next?.close();
    this.next = null;
    this.done = false;
    try {
      void Promise.resolve(iterator?.return?.()).catch(() => undefined);
    } catch (error) {
      console.debug("[PlaybackCanvasStream] Iterator return threw synchronously:", error);
    }
  }

  private stopStreaming(): void {
    this.seekOnly = true;
    this.reset();
    this.surfaces.length = 0;
  }

  dispose(): void {
    this.closed = true;
    this.stopStreaming();
  }
}
