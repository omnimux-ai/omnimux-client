import { v4 as uuidv4 } from "uuid";
import type { MediaItem } from "@openreel/core";
import { getMediaBridge, initializeMediaBridge } from "../bridges/media-bridge";

/** Materialize each recorded stream as its own audio-only media source. */
export async function extractAudioTracks(
  media: MediaItem,
  options?: { signal?: AbortSignal },
): Promise<MediaItem[]> {
  options?.signal?.throwIfAborted();
  if (!media.blob) {
    throw new Error("Relink the original video before separating its audio.");
  }

  const {
    extractAudioTrackStreamCopy,
    extractAudioWav,
    getFFmpegFallback,
    nativeMediaAvailable,
    probeAudioStreamCountViaNative,
    probeAudioTracksFast,
    shouldProbeAudioStreamsWithFfmpeg,
  } = await import("@openreel/core/media");

  let count = media.metadata.audioTrackCount;
  if (nativeMediaAvailable()) {
    count = count ?? 1;
    if (count <= 1) {
      try {
        count = await probeAudioStreamCountViaNative(media.blob);
      } catch {
        // Native probe unavailable for this container; fall back to metadata count.
      }
    }
  } else {
    const fastProbe = await probeAudioTracksFast(media.blob, { signal: options?.signal });
    if (fastProbe.status === "ok") {
      count = fastProbe.count;
      if (count === 0 && getFFmpegFallback().isLoaded()) {
        try {
          count = (await getFFmpegFallback().probeAudioStreams(media.blob)).audioStreamCount;
        } catch {
          // Loaded ffmpeg double-check failed; preserve fastProbe result (0 streams).
        }
      }
    } else if (
      shouldProbeAudioStreamsWithFfmpeg(count, media.blob.size, {
        hasFastProbe: getFFmpegFallback().isLoaded(),
      })
    ) {
      try {
        count = (await getFFmpegFallback().probeAudioStreams(media.blob)).audioStreamCount;
      } catch {
        // Older or unreadable containers fall back to metadata flags below.
      }
    }
    count = count ?? (media.metadata.hasAudio || (media.metadata.channels ?? 0) > 0 ? 1 : 0);
  }

  if (!Number.isInteger(count) || (count ?? 0) < 1) {
    throw new Error("This video has no recorded audio streams to separate.");
  }
  const trackCount = count!;

  const bridge = getMediaBridge();
  if (!bridge.isInitialized()) await initializeMediaBridge();
  const sources: MediaItem[] = [];
  const baseName = media.name.replace(/\.[^.]+$/, "");
  // Extract sequentially to bound decoder memory use on long recordings.
  for (let index = 0; index < trackCount; index++) {
    options?.signal?.throwIfAborted();
    let extractedBlob: Blob;
    let ext = ".wav";
    let mimeType = "audio/wav";

    if (nativeMediaAvailable()) {
      extractedBlob = await extractAudioWav(media.blob, index);
    } else {
      const copied = await extractAudioTrackStreamCopy(media.blob, index, {
        signal: options?.signal,
      });
      if (copied.status === "ok") {
        extractedBlob = copied.blob;
        ext = copied.ext;
        mimeType = copied.mimeType;
      } else if (copied.status === "none") {
        throw new Error("This video has no recorded audio streams to separate.");
      } else {
        extractedBlob = await extractAudioWav(media.blob, index);
      }
    }

    options?.signal?.throwIfAborted();
    const file = new File([extractedBlob], `${baseName} - Audio ${index + 1}${ext}`, {
      type: mimeType,
    });
    const result = await bridge.importFile(file, false, false, undefined, {
      untracked: true,
      signal: options?.signal,
    });
    if (!result.success || !result.media || !result.media.metadata.hasAudio || result.media.metadata.hasVideo) {
      throw new Error(result.error || `Could not decode audio stream ${index + 1}.`);
    }
    const { metadata, waveformData } = result.media;
    const reusedWaveform =
      trackCount === 1 && media.waveformData && media.waveformData.length > 0
        ? new Float32Array(media.waveformData)
        : null;
    sources.push({
      id: uuidv4(),
      name: file.name,
      type: "audio",
      fileHandle: null,
      blob: file,
      metadata: {
        duration: metadata.duration,
        width: 0,
        height: 0,
        frameRate: 0,
        codec: metadata.codec,
        sampleRate: metadata.sampleRate,
        channels: metadata.channels,
        fileSize: file.size,
        audioTrackCount: 1,
        hasAudio: true,
        hasVideo: false,
      },
      thumbnailUrl: null,
      waveformData: waveformData?.peaks ?? reusedWaveform,
      sourceFile: { name: file.name, size: file.size, lastModified: file.lastModified },
    });
  }
  return sources;
}
