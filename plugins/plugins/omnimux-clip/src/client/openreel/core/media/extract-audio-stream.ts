import type { OutputFormat } from "mediabunny";

export interface AudioStreamContainer {
  ext: ".m4a" | ".mp3" | ".webm" | ".flac" | ".wav";
  mimeType: "audio/mp4" | "audio/mpeg" | "audio/webm" | "audio/flac" | "audio/wav";
  createFormat: (mb: typeof import("mediabunny")) => OutputFormat;
}

export type AudioTrackProbeResult =
  | { status: "ok"; count: number }
  | { status: "unsupported" };

export type AudioStreamCopyResult =
  | { status: "ok"; blob: Blob; ext: string; mimeType: string }
  | { status: "none" }
  | { status: "unsupported" };

const PCM_CODECS = new Set([
  "pcm-s16",
  "pcm-s16be",
  "pcm-s24",
  "pcm-s24be",
  "pcm-s32",
  "pcm-s32be",
  "pcm-f32",
  "pcm-f32be",
  "pcm-f64",
  "pcm-f64be",
  "pcm-u8",
  "ulaw",
  "alaw",
]);

const MP4_EXTRA_AUDIO_CODECS = new Set(["ac3", "eac3", "dts"]);

/**
 * Selects a compact audio-only output container compatible with the source audio codec so packets can be
 * remuxed directly without re-encoding or materializing multi-hundred-MB uncompressed WAV buffers.
 */
export function selectAudioStreamContainer(
  codec: string | null | undefined,
  mb?: typeof import("mediabunny"),
): AudioStreamContainer | null {
  const normalized = typeof codec === "string" ? codec.trim().toLowerCase() : "";
  if (!normalized) return null;

  if (normalized === "aac") {
    return {
      ext: ".m4a",
      mimeType: "audio/mp4",
      createFormat: (m) => new m.Mp4OutputFormat({ fastStart: "in-memory" }),
    };
  }
  if (normalized === "mp3") {
    return {
      ext: ".mp3",
      mimeType: "audio/mpeg",
      createFormat: (m) => new m.Mp3OutputFormat(),
    };
  }
  if (normalized === "opus" || normalized === "vorbis") {
    return {
      ext: ".webm",
      mimeType: "audio/webm",
      createFormat: (m) => new m.WebMOutputFormat(),
    };
  }
  if (normalized === "flac") {
    return {
      ext: ".flac",
      mimeType: "audio/flac",
      createFormat: (m) => new m.FlacOutputFormat(),
    };
  }
  if (PCM_CODECS.has(normalized)) {
    return {
      ext: ".wav",
      mimeType: "audio/wav",
      createFormat: (m) => new m.WavOutputFormat(),
    };
  }

  const mp4Supported = mb?.Mp4OutputFormat
    ? new mb.Mp4OutputFormat({ fastStart: "in-memory" })
        .getSupportedAudioCodecs()
        .includes(normalized as never)
    : MP4_EXTRA_AUDIO_CODECS.has(normalized);
  if (mp4Supported) {
    return {
      ext: ".m4a",
      mimeType: "audio/mp4",
      createFormat: (m) => new m.Mp4OutputFormat({ fastStart: "in-memory" }),
    };
  }

  return null;
}

/**
 * Normalizes encoded audio packet timestamps for audio-only container muxing. Standard faststart AAC tracks in MP4
 * frequently carry a leading edit-list priming packet with a negative PTS (e.g. `-0.02322s`); dropping pure pre-roll
 * packets and clamping straddling or non-monotonic timestamps prevents `IsobmffMuxer` timestamp rejections while keeping
 * timeline alignment intact.
 */
export function normalizeAudioPacketForMux<
  T extends {
    timestamp: number;
    duration: number;
    clone(overrides: { timestamp?: number; duration?: number }): T;
  },
>(packet: T, lastTimestamp: number): T | null {
  const duration = Number.isFinite(packet.duration) && packet.duration > 0 ? packet.duration : 0;
  if (!Number.isFinite(packet.timestamp)) return null;
  if (packet.timestamp + duration <= 1e-6) {
    return null;
  }
  if (packet.timestamp < 0) {
    return packet.clone({
      timestamp: 0,
      duration: Math.max(0, packet.timestamp + duration),
    });
  }
  if (packet.timestamp < lastTimestamp) {
    return packet.clone({ timestamp: lastTimestamp });
  }
  return packet;
}

/**
 * Counts audio tracks directly from the container index via `mediabunny` (`BlobSource` reads only header slices),
 * avoiding cold-downloading remote `ffmpeg-core.wasm` just to inspect single/multi-track recordings.
 */
export async function probeAudioTracksFast(
  file: File | Blob,
  options?: { signal?: AbortSignal },
): Promise<AudioTrackProbeResult> {
  options?.signal?.throwIfAborted();
  let input: { [Symbol.dispose]?: () => void } | null = null;
  try {
    const { Input, ALL_FORMATS, BlobSource } = await import("mediabunny");
    const opened = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    input = opened as unknown as { [Symbol.dispose]?: () => void };
    const tracks = await opened.getAudioTracks();
    options?.signal?.throwIfAborted();
    return { status: "ok", count: tracks.length };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    return { status: "unsupported" };
  } finally {
    try {
      input?.[Symbol.dispose]?.();
    } catch {
      // Best-effort resource disposal.
    }
  }
}

/**
 * Extracts a single compressed or PCM audio track from a media Blob using `mediabunny` packet stream copy without
 * copying the entire source video into Emscripten WASM memory or decoding uncompressed PCM WAV.
 */
export async function extractAudioTrackStreamCopy(
  file: File | Blob,
  trackIndex: number,
  options?: { signal?: AbortSignal; requireCanDecode?: boolean },
): Promise<AudioStreamCopyResult> {
  options?.signal?.throwIfAborted();
  let input: { [Symbol.dispose]?: () => void } | null = null;
  let output: { cancel(): Promise<void> } | null = null;
  let finalized = false;

  try {
    const mb = await import("mediabunny");
    const { Input, ALL_FORMATS, BlobSource, Output, BufferTarget, EncodedAudioPacketSource, EncodedPacketSink } = mb;

    const opened = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    input = opened as unknown as { [Symbol.dispose]?: () => void };
    const tracks = await opened.getAudioTracks();
    if (tracks.length === 0) return { status: "none" };

    const track = tracks[trackIndex];
    if (!track) return { status: "unsupported" };

    const codec = track.codec;
    if (!codec) return { status: "unsupported" };

    if (options?.requireCanDecode !== false) {
      if (!(await track.canDecode())) return { status: "unsupported" };
    }

    const container = selectAudioStreamContainer(codec, mb);
    if (!container) return { status: "unsupported" };

    const decoderConfig = await track.getDecoderConfig();
    options?.signal?.throwIfAborted();

    const target = new BufferTarget();
    const out = new Output({
      format: container.createFormat(mb),
      target,
    });
    output = out;

    const packetSource = new EncodedAudioPacketSource(codec);
    out.addAudioTrack(packetSource);
    await out.start();

    const sink = new EncodedPacketSink(track);
    let lastTimestamp = 0;
    let written = 0;
    let firstRawPacket: {
      timestamp: number;
      duration: number;
      clone(overrides: { timestamp?: number; duration?: number }): unknown;
    } | null = null;

    for await (const packet of sink.packets()) {
      options?.signal?.throwIfAborted();
      if (!firstRawPacket) firstRawPacket = packet;
      const normalized = normalizeAudioPacketForMux(packet, lastTimestamp);
      if (!normalized) continue;
      await packetSource.add(
        normalized,
        written === 0 && decoderConfig ? { decoderConfig } : undefined,
      );
      lastTimestamp = normalized.timestamp;
      written++;
    }

    if (written === 0) {
      if (firstRawPacket) {
        const recovered = (firstRawPacket as typeof firstRawPacket & {
          clone(overrides: { timestamp?: number; duration?: number }): never;
        }).clone({
          timestamp: 0,
          duration: Math.max(0.001, Number.isFinite(firstRawPacket.duration) ? firstRawPacket.duration : 0.001),
        });
        await packetSource.add(recovered, decoderConfig ? { decoderConfig } : undefined);
        written = 1;
      } else {
        await out.cancel();
        finalized = true;
        return { status: "unsupported" };
      }
    }

    await out.finalize();
    finalized = true;

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      return { status: "unsupported" };
    }

    return {
      status: "ok",
      blob: new Blob([buffer], { type: container.mimeType }),
      ext: container.ext,
      mimeType: container.mimeType,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    return { status: "unsupported" };
  } finally {
    if (output && !finalized) {
      try {
        await output.cancel();
      } catch {
        // Best-effort cancel when stream extraction aborts or falls back.
      }
    }
    try {
      input?.[Symbol.dispose]?.();
    } catch {
      // Best-effort input disposal.
    }
  }
}
