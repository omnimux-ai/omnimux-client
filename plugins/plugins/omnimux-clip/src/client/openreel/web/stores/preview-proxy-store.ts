import { useStore } from "zustand";
import { FFmpegFallback, MediaImportService, getDeviceProfile, getMediaEngine, nativeMediaAvailable, proxyViaNative, sharedPlaybackGate } from "@openreel/core";
import { PreviewProxyCache, computeProxyCacheBytes, computeProxyConcurrency, type PreviewProxyPreset, type PreviewProxyState } from "../services/preview-proxy-cache";
import { loadMediaRecord } from "../services/media-storage";
import { useProjectStore } from "./project-store";
import { useTimelineStore } from "./timeline-store";
import { useUIStore } from "./ui-store";
import { getHydratedSystemMemoryBytes } from "../../../live/host-memory.js";
import { hasAuthenticatedClipHost } from "../../../live/host-media";
import { getHostProxyStatus, requestHostProxy } from "../../../live/host-proxy.js";

const isDesktop = () => typeof window !== "undefined" && window.openreel?.platform === "desktop";
const hasHostProxyRuntime = () => isDesktop() || hasAuthenticatedClipHost() || getHostProxyStatus().status === "available";
const logicalCores = () => (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 4;
// Native jobs cannot be paused mid-run, so playback and export hold back the next job instead.
const isBusy = () => useTimelineStore.getState().playbackState === "playing" || useUIStore.getState().exportState.isExporting;
const isExportOrScrubGated = () =>
  useUIStore.getState().exportState.isExporting
  || sharedPlaybackGate.getState().reasons.some((reason) => reason === "export" || reason === "scrub");

const WEBCODECS_PROXY_SPECS: Record<PreviewProxyPreset, { maxLong: number; maxShort: number; videoBitrate: number; audioBitrate: number }> = {
  low: { maxLong: 960, maxShort: 540, videoBitrate: 1_000_000, audioBitrate: 96_000 },
  medium: { maxLong: 1280, maxShort: 720, videoBitrate: 2_500_000, audioBitrate: 128_000 },
  high: { maxLong: 1920, maxShort: 1080, videoBitrate: 5_000_000, audioBitrate: 192_000 },
};

async function generateBrowserNativeProxy(
  file: File,
  preset: PreviewProxyPreset,
  onProgress: (value: number) => void,
  signal: AbortSignal,
): Promise<Blob | null> {
  const mediaEngine = getMediaEngine();
  if (!mediaEngine.isAvailable()) return null;
  const metadata = await mediaEngine.extractMetadata(file);
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  if (!Number.isFinite(metadata.width) || !Number.isFinite(metadata.height) || metadata.width <= 0 || metadata.height <= 0) {
    return null;
  }
  const spec = WEBCODECS_PROXY_SPECS[preset];
  const isPortrait = metadata.height > metadata.width;
  const maxW = isPortrait ? spec.maxShort : spec.maxLong;
  const maxH = isPortrait ? spec.maxLong : spec.maxShort;
  const scale = Math.min(1, maxW / metadata.width, maxH / metadata.height);
  const blob = await mediaEngine.generateProxy(
    file,
    (progress) => onProgress(progress.progress),
    signal,
    {
      width: Math.max(2, Math.floor((metadata.width * scale) / 2) * 2),
      height: Math.max(2, Math.floor((metadata.height * scale) / 2) * 2),
      videoBitrate: spec.videoBitrate,
      audioBitrate: spec.audioBitrate,
      videoCodec: "avc",
      audioCodec: "aac",
    },
  );
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  const proxyMetadata = await mediaEngine.extractMetadata(blob);
  if (!proxyMetadata.hasVideo || !(proxyMetadata.canDecodeVideo ?? proxyMetadata.canDecode)) {
    return null;
  }
  return blob;
}

// A dedicated fallback worker makes proxy cancellation safe during imports/exports.
export const previewProxyCache = new PreviewProxyCache({
  async loadOriginal(projectId, item) {
    if (item.blob) return item.blob;
    if (item.fileHandle) return item.fileHandle.getFile();
    const record = await loadMediaRecord(item.id);
    if (record?.projectId === projectId && record.blob) return record.blob;
    throw new Error("Relink the original media before creating a preview proxy.");
  },
  async inspect(blob) {
    const metadata = await getMediaEngine().extractMetadata(blob);
    if (!metadata.hasVideo || !(metadata.canDecodeVideo ?? metadata.canDecode)) throw new Error("This browser cannot play the generated proxy. Using the original.");
    return { width: metadata.width, height: metadata.height, duration: metadata.duration, frameRate: metadata.frameRate, codec: metadata.codec };
  },
  getConcurrency: () => computeProxyConcurrency(logicalCores(), hasHostProxyRuntime()),
  isPaused: () => (isDesktop() ? (isBusy() || sharedPlaybackGate.isGated()) : isExportOrScrubGated()),
  async getMaxBytes() {
    const hostRam = getHydratedSystemMemoryBytes();
    if (hostRam && hostRam > 0) return computeProxyCacheBytes(hostRam, true);
    if (!isDesktop()) return computeProxyCacheBytes(null, false);
    try {
      return computeProxyCacheBytes((await getDeviceProfile()).memory.gb * 1024 ** 3, true);
    } catch {
      return computeProxyCacheBytes(null, false);
    }
  },
  async generate(file, preset, onProgress, signal, context) {
    if (isDesktop()) {
      // Never fall back to ffmpeg.wasm on desktop; a missing native bridge is an error.
      if (!nativeMediaAvailable()) throw new Error("Native media tools are unavailable. Using the original.");
      signal.throwIfAborted();
      // The native job reports no progress; the entry stays "encoding" until it finishes.
      const proxy = await proxyViaNative(file, preset);
      signal.throwIfAborted();
      onProgress(1);
      return proxy;
    }

    onProgress(0.15);
    const hostRes = await requestHostProxy({
      projectId: context?.projectId,
      mediaId: context?.item?.id,
      file,
      preset,
      signal,
    });
    if (hostRes.status === "ok" && hostRes.blob) {
      signal.throwIfAborted();
      onProgress(1);
      return hostRes.blob;
    }
    if (hostRes.status === "ffmpeg-missing") {
      // Never cold-download ffmpeg-core.wasm when Host explicitly reports FFmpeg missing;
      // allow browser-native WebCodecs transcode only, else surface a clear actionable error.
      const browserProxy = await generateBrowserNativeProxy(file, preset, onProgress, signal).catch((error) => {
        if (signal.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
        return null;
      });
      if (browserProxy) return browserProxy;
      throw new Error("Local FFmpeg is unavailable. Configure FFmpeg in Settings or install FFmpeg to create proxies.");
    }

    const fallback = new FFmpegFallback();
    const service = new MediaImportService(undefined, fallback);
    try {
      await service.initialize();
      return await service.generateProxyWithPreset(file, preset, (progress) => onProgress(progress.progress), signal);
    } finally {
      fallback.terminate();
    }
  },
});

const sync = () => {
  const { project, hasOpenProject } = useProjectStore.getState();
  previewProxyCache.syncProject(hasOpenProject ? project : null);
};
sync();
const unsubscribeBusy = (() => {
  const resumeIfIdle = () => {
    const paused = isDesktop() ? (isBusy() || sharedPlaybackGate.isGated()) : isExportOrScrubGated();
    if (!paused) previewProxyCache.resume();
  };
  const offGate = sharedPlaybackGate.subscribe(() => resumeIfIdle());
  const offExport = useUIStore.subscribe((state, previous) => {
    if (state.exportState.isExporting !== previous.exportState.isExporting) resumeIfIdle();
  });
  if (!isDesktop()) return () => { offGate(); offExport(); };
  const offPlayback = useTimelineStore.subscribe((state, previous) => {
    if (state.playbackState !== previous.playbackState) resumeIfIdle();
  });
  return () => { offGate(); offPlayback(); offExport(); };
})();
const unsubscribe = useProjectStore.subscribe((state, previous) => {
  if (state.project !== previous.project || state.hasOpenProject !== previous.hasOpenProject) sync();
});
if (import.meta.hot) import.meta.hot.dispose(() => {
  unsubscribe();
  unsubscribeBusy();
  previewProxyCache.syncProject(null);
});

export const usePreviewProxyStore = <T,>(selector: (state: PreviewProxyState) => T): T => useStore(previewProxyCache.store, selector);
