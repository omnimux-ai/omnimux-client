import React, { useState, useCallback, useEffect, useRef } from "react";
import { Button, cn } from "@openreel/ui";
import { Card } from "@openreel/ui";

import { PropertySlider } from "./shell/PropertySlider";
import {
  User,
  ImageIcon,
  Palette,
  Droplets,
  Loader2,
  Info,
} from "@/icons/lucide-compat";
import { backgroundTasks } from "@openreel/core/tasks/task-registry";
import {
  getBackgroundRemovalEngine,
  initializeBackgroundRemovalEngine,
  sanitizeClipBackgroundImageUrl,
  type BackgroundRemovalSettings,
  type BackgroundMode,
  type ClipBackgroundRemovalMetadata,
  type MediaItem,
  DEFAULT_BACKGROUND_SETTINGS,
} from "@openreel/core";
import { toast } from "../../../stores/notification-store";
import { useProjectStore } from "../../../stores/project-store";
import { saveMediaBlob } from "../../../services/media-storage";
import { createProjectTaskGuard } from "../../../services/project-task-guard";
import { CLIP_API_PREFIX } from "../../../../../host/projectApi.js";
import { ColorSelector } from "../../../motion/components/primitives";
import { clipNow, useClipT } from "../../../../../i18n/index.js";

interface BackgroundRemovalSectionProps {
  clipId: string;
  onSettingsChange?: (settings: BackgroundRemovalSettings) => void;
}

const MAX_BG_IMAGE_BYTES = 25 * 1024 * 1024;
const ALLOWED_BG_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/bmp",
]);

const BACKGROUND_MODES: {
  value: BackgroundMode;
  label: string;
  icon: React.ElementType;
}[] = [
  { value: "blur", label: "Blur", icon: Droplets },
  { value: "color", label: "Color", icon: Palette },
  { value: "image", label: "Image", icon: ImageIcon },
  { value: "transparent", label: "Transparent", icon: User },
];

const PRESET_COLORS = [
  "#00ff00",
  "#0000ff",
  "#ffffff",
  "#000000",
  "#ff0000",
  "#ffff00",
  "#00ffff",
  "#ff00ff",
];

function canonicalMediaBytesUrl(projectId: string, mediaId: string): string {
  return `${CLIP_API_PREFIX}/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}/bytes`;
}

function readPersistedSettings(clipId: string): BackgroundRemovalSettings {
  const clip = useProjectStore.getState().getClip(clipId);
  const persisted = clip?.metadata?.backgroundRemoval;
  if (persisted && typeof persisted === "object") {
    const safeUrl = sanitizeClipBackgroundImageUrl(persisted.backgroundImageUrl);
    return {
      ...DEFAULT_BACKGROUND_SETTINGS,
      ...persisted,
      ...(safeUrl !== undefined ? { backgroundImageUrl: safeUrl } : { backgroundImageUrl: undefined }),
    };
  }
  const engine = getBackgroundRemovalEngine();
  if (engine) {
    const existing = engine.getSettings(clipId);
    const safeUrl = sanitizeClipBackgroundImageUrl(existing.backgroundImageUrl);
    return {
      ...existing,
      ...(safeUrl !== undefined ? { backgroundImageUrl: safeUrl } : { backgroundImageUrl: undefined }),
    };
  }
  return { ...DEFAULT_BACKGROUND_SETTINGS };
}

function persistClipBackgroundRemoval(
  clipId: string,
  nextSettings: BackgroundRemovalSettings,
  extraMediaItem?: MediaItem,
): void {
  const store = useProjectStore.getState();
  const project = store.getFullProject();
  const safeUrl = sanitizeClipBackgroundImageUrl(nextSettings.backgroundImageUrl);
  const payload: ClipBackgroundRemovalMetadata = {
    enabled: nextSettings.enabled,
    mode: nextSettings.mode,
    blurAmount: nextSettings.blurAmount,
    backgroundColor: nextSettings.backgroundColor,
    ...(nextSettings.backgroundImageMediaId ? { backgroundImageMediaId: nextSettings.backgroundImageMediaId } : {}),
    ...(safeUrl ? { backgroundImageUrl: safeUrl } : {}),
    ...(nextSettings.backgroundVideoUrl ? { backgroundVideoUrl: nextSettings.backgroundVideoUrl } : {}),
    edgeBlur: nextSettings.edgeBlur,
    threshold: nextSettings.threshold,
  };
  let touched = false;
  const tracks = project.timeline.tracks.map((track) => {
    let trackChanged = false;
    const clips = track.clips.map((clip) => {
      if (clip.id !== clipId) return clip;
      trackChanged = true;
      touched = true;
      return {
        ...clip,
        metadata: {
          ...(clip.metadata ?? {}),
          backgroundRemoval: payload,
        },
      };
    });
    return trackChanged ? { ...track, clips } : track;
  });
  if (!touched) return;
  const existingItems = project.mediaLibrary.items;
  const mediaItems = extraMediaItem
    ? existingItems.some((item) => item.id === extraMediaItem.id)
      ? existingItems.map((item) => (item.id === extraMediaItem.id ? extraMediaItem : item))
      : [...existingItems, extraMediaItem]
    : existingItems;
  const nextProject = {
    ...project,
    timeline: { ...project.timeline, tracks },
    mediaLibrary: { ...project.mediaLibrary, items: mediaItems },
    modifiedAt: Date.now(),
  };
  const committed = store.commitEditSnapshot(nextProject, "Update background removal");
  if (!committed.success) {
    useProjectStore.setState({ project: nextProject });
  }
}

export const BackgroundRemovalSection: React.FC<
  BackgroundRemovalSectionProps
> = ({ clipId, onSettingsChange }) => {
  const t = useClipT();
  const projectId = useProjectStore((state) => state.project.id);
  const [settings, setSettings] = useState<BackgroundRemovalSettings>(() =>
    readPersistedSettings(clipId),
  );
  const [isInitializing, setIsInitializing] = useState(false);
  const [isInitialized, setIsInitialized] = useState(
    () => getBackgroundRemovalEngine()?.isInitialized() ?? false,
  );
  const [isProcessing, setIsProcessing] = useState(false);
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const activeClipRef = useRef(clipId);
  activeClipRef.current = clipId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const initial = readPersistedSettings(clipId);
    setSettings(initial);
    setErrorMessage(null);
    const engine = getBackgroundRemovalEngine();
    if (engine) {
      engine.setSettings(clipId, initial);
      setIsInitialized(engine.isInitialized());
    }
  }, [clipId, projectId]);

  const isStillActive = useCallback(
    (expectedProjectId: string, expectedClipId: string) =>
      mountedRef.current
      && activeClipRef.current === expectedClipId
      && useProjectStore.getState().project.id === expectedProjectId,
    [],
  );

  const updateSettings = useCallback(
    (updates: Partial<BackgroundRemovalSettings>, extraMediaItem?: MediaItem) => {
      const nextSettings: BackgroundRemovalSettings = { ...settings, ...updates };
      if (updates.backgroundImageUrl !== undefined) {
        const safeUrl = sanitizeClipBackgroundImageUrl(updates.backgroundImageUrl);
        nextSettings.backgroundImageUrl = safeUrl;
      }
      setSettings(nextSettings);

      const engine = getBackgroundRemovalEngine() ?? initializeBackgroundRemovalEngine();
      engine.setSettings(clipId, nextSettings);
      persistClipBackgroundRemoval(clipId, nextSettings, extraMediaItem);

      onSettingsChange?.(nextSettings);
      window.dispatchEvent(new CustomEvent("openreel:preview-invalidate"));
    },
    [settings, clipId, onSettingsChange],
  );

  const processBackgroundRemoval = useCallback(async () => {
    const guard = createProjectTaskGuard();
    const expectedClipId = clipId;
    setErrorMessage(null);
    setIsProcessing(true);
    setIsInitializing(!isInitialized);

    try {
      await backgroundTasks.track(
        {
          id: `background-removal:${guard.projectId}:${expectedClipId}`,
          kind: "analysis",
          source: "background-removal",
          title: clipNow()("Background removal"),
        },
        async (ctx) => {
          const onAbort = () => {
            if (isStillActive(guard.projectId, expectedClipId)) {
              setIsProcessing(false);
              setIsInitializing(false);
            }
          };
          ctx.signal.addEventListener("abort", onAbort, { once: true });
          guard.signal.addEventListener("abort", onAbort, { once: true });
          try {
            const engine = initializeBackgroundRemovalEngine();
            await engine.initialize((progress, message) => {
              if (!isStillActive(guard.projectId, expectedClipId) || ctx.signal.aborted || guard.signal.aborted) {
                return;
              }
              ctx.progress(progress / 100, message);
            });
            guard.assertSameProject();
            if (ctx.signal.aborted) throw new DOMException("Background removal cancelled", "AbortError");
            if (!isStillActive(guard.projectId, expectedClipId)) return;
            setIsInitialized(true);
            updateSettings({ enabled: true });
          } finally {
            ctx.signal.removeEventListener("abort", onAbort);
            guard.signal.removeEventListener("abort", onAbort);
          }
        },
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      const message = error instanceof Error ? error.message : clipNow()("Could not enable background removal");
      if (isStillActive(guard.projectId, expectedClipId)) {
        setErrorMessage(message);
      }
      toast.error(clipNow()("Processing Failed"), message);
    } finally {
      guard.dispose();
      if (isStillActive(guard.projectId, expectedClipId)) {
        setIsInitializing(false);
        setIsProcessing(false);
      }
    }
  }, [clipId, isInitialized, isStillActive, updateSettings]);

  const handleUploadBackgroundImage = useCallback(
    async (file: File) => {
      if (file.size <= 0) {
        setErrorMessage(t("The selected image file is empty."));
        return;
      }
      if (file.size > MAX_BG_IMAGE_BYTES) {
        setErrorMessage(t("Image upload exceeds the 25 MiB size limit."));
        return;
      }
      const lowerMime = (file.type || "").split(";", 1)[0].trim().toLowerCase();
      if (!ALLOWED_BG_IMAGE_MIMES.has(lowerMime) || /\.svgz?$/iu.test(file.name)) {
        setErrorMessage(t("Only PNG, JPEG, WebP, GIF, AVIF, or BMP raster images are supported."));
        return;
      }
      const guard = createProjectTaskGuard();
      const expectedClipId = clipId;
      const mediaId = `bg_${crypto.randomUUID()}`;
      setIsUploadingImage(true);
      setErrorMessage(null);
      try {
        const uploadUrl = canonicalMediaBytesUrl(guard.projectId, mediaId);
        const events = (globalThis as {
          __omnimuxHubEvents?: {
            getWindowId?: () => string | null | undefined;
            windowFetch?: (url: string, init?: RequestInit, windowId?: string) => Promise<Response>;
          };
        }).__omnimuxHubEvents;
        const windowId = events?.getWindowId?.();
        const fetcher = windowId && typeof events?.windowFetch === "function"
          ? (path: string, init: RequestInit) => events.windowFetch!(path, init, windowId)
          : fetch;
        const response = await fetcher(uploadUrl, {
          method: "PUT",
          credentials: "same-origin",
          redirect: "error",
          signal: guard.signal,
          headers: {
            "Content-Type": "application/octet-stream",
            "x-clip-media-purpose": "background-image",
            "x-clip-media-name": encodeURIComponent(file.name),
            "x-clip-media-mime": lowerMime,
          },
          body: file,
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => null) as { message?: string } | null;
          throw new Error(payload?.message ?? `Background image upload failed (HTTP ${response.status}).`);
        }
        const uploaded = await response.json() as {
          handle: NonNullable<MediaItem["omnimuxSource"]>["handle"];
          sha256: string;
          size: number;
          mimeType: string;
        };
        guard.assertSameProject();
        if (!isStillActive(guard.projectId, expectedClipId)) return;
        await saveMediaBlob(mediaId, file);
        const mediaItem: MediaItem = {
          id: mediaId,
          name: file.name,
          type: "image",
          fileHandle: null,
          blob: file,
          metadata: {
            duration: 0,
            width: 0,
            height: 0,
            frameRate: 0,
            codec: uploaded.mimeType,
            sampleRate: 0,
            channels: 0,
            fileSize: uploaded.size || file.size,
          },
          omnimuxSource: {
            id: mediaId,
            version: `sha256:${uploaded.sha256}`,
            digest: uploaded.sha256,
            handle: uploaded.handle,
          },
        };
        const engine = getBackgroundRemovalEngine() ?? initializeBackgroundRemovalEngine();
        await engine.setBackgroundImageBlob(expectedClipId, uploadUrl, file);
        guard.assertSameProject();
        if (!isStillActive(guard.projectId, expectedClipId)) return;
        updateSettings(
          {
            backgroundImageMediaId: mediaId,
            backgroundImageUrl: uploadUrl,
          },
          mediaItem,
        );
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        const message = error instanceof Error ? error.message : clipNow()("Could not upload background image.");
        if (isStillActive(guard.projectId, expectedClipId)) {
          setErrorMessage(message);
        }
        toast.error(clipNow()("Upload Failed"), message);
      } finally {
        guard.dispose();
        if (isStillActive(guard.projectId, expectedClipId)) {
          setIsUploadingImage(false);
        }
      }
    },
    [clipId, isStillActive, t, updateSettings],
  );

  const handleToggleEnabled = useCallback(() => {
    if (settings.enabled) {
      updateSettings({ enabled: false });
    } else {
      void processBackgroundRemoval();
    }
  }, [settings.enabled, updateSettings, processBackgroundRemoval]);

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button onClick={handleToggleEnabled} type="button" aria-label={(settings.enabled ? "On" : "Off").trim() || undefined} disabled={(isInitializing || isProcessing)} className={cn("inline-flex min-w-0 items-center justify-center gap-1.5 rounded-[7px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50", "h-7 px-2.5 text-[12px]", (settings.enabled ? "bg-accent text-accent-fg hover:bg-accent/90" : "border border-border bg-bg-2 text-fg-2 hover:bg-bg-3 hover:text-fg"))}>
          {(isInitializing || isProcessing ? (
              <Loader2 size={12} className="animate-spin" />
            ) : undefined) ? <span className="flex h-4 w-4 shrink-0 items-center justify-center">{isInitializing || isProcessing ? (
              <Loader2 size={12} className="animate-spin" />
            ) : undefined}</span> : null}
          <span className="truncate">{settings.enabled ? t("On") : t("Off")}</span>
        </Button>
      </div>

      {errorMessage && (
        <p role="alert" className="text-[10px] text-status-error">
          {errorMessage}
        </p>
      )}

      {settings.enabled && (
        <Card className="min-w-0 rounded-[7px] border shadow-none border-transparent bg-bg-2 text-fg p-3 space-y-3">
          <div>
            <span className="text-fg-2 font-normal mb-2 block text-[10px]">
              {t("Background Mode")}
            </span>
            <div className="grid grid-cols-4 gap-1">
              {BACKGROUND_MODES.map((mode) => {
                const ModeIcon = mode.icon;
                return (
                  <Button variant="ghost" key={mode.value} onClick={() => updateSettings({ mode: mode.value })} type="button" aria-label={`${mode.label} background mode`} className={cn("group/card block h-auto min-w-0 whitespace-normal rounded-[7px] border text-left transition-[background-color,border-color,box-shadow,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50", "border-border bg-bg-1 hover:bg-bg-2", "p-3", `flex flex-col items-center gap-1 rounded p-2 transition-colors ${
                      settings.mode === mode.value
                        ? "bg-primary/20 border border-primary"
                        : "bg-bg-1 hover:bg-background-primary border border-transparent"
                    }`)}>
                    <ModeIcon size={14} />
                    <span className="text-fg font-normal text-[9px]">
                      {t(mode.label)}
                    </span>
                  </Button>
                );
              })}
            </div>
          </div>

          {settings.mode === "blur" && (
            <PropertySlider
              label={t("Blur Amount")}
              min={0}
              max={50}
              step={1}
              value={settings.blurAmount}
              onChange={(value: number) => updateSettings({ blurAmount: value })}
              formatValue={(value) => `${Math.round(value)}px`}
            />
          )}

          {settings.mode === "color" && (
            <div>
              <span className="text-fg-2 font-normal mb-2 block text-[10px]">
                {t("Background Color")}
              </span>
              <div className="grid grid-cols-8 gap-1 mb-2">
                {PRESET_COLORS.map((color) => (
                  <Button variant="ghost" key={color} onClick={() => updateSettings({ backgroundColor: color })} style={{ backgroundColor: color }} type="button" aria-label={t("Use {0} background color", [color])} className={cn("group/card block h-auto min-w-0 whitespace-normal rounded-[7px] border text-left transition-[background-color,border-color,box-shadow,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50", "border-border bg-bg-1 hover:bg-bg-2", "p-3", `w-6 h-6 rounded border-2 transition-all ${
                      settings.backgroundColor === color
                        ? "border-primary scale-110"
                        : "border-transparent hover:scale-105"
                    }`)} />
                ))}
              </div>
              <ColorSelector
                value={settings.backgroundColor}
                onChange={(value) => updateSettings({ backgroundColor: value })}
                label={t("Select replacement background color")}
              />
            </div>
          )}

          {settings.mode === "image" && (
            <div>
              <span className="text-fg-2 font-normal mb-2 block text-[10px]">
                {t("Background Image")}
              </span>
              <Button disabled={isUploadingImage} onClick={() => {
                  const input = document.createElement("input");
                  input.type = "file";
                  input.accept = "image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp";
                  input.onchange = async (e) => {
                    const file = (e.target as HTMLInputElement).files?.[0];
                    if (file) {
                      await handleUploadBackgroundImage(file);
                    }
                  };
                  input.click();
                }} type="button" aria-label={t("Choose Image")} className="inline-flex min-w-0 items-center gap-1.5 rounded-[7px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 h-7 px-2.5 text-[12px] border border-border bg-bg-2 text-fg-2 hover:bg-bg-3 hover:text-fg w-full justify-center">
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">{isUploadingImage ? <Loader2 size={14} className="animate-spin" /> : <ImageIcon size={14} />}</span>
                <span className="truncate">{isUploadingImage ? t("Uploading...") : t("Choose Image")}</span>
              </Button>
              {settings.backgroundImageUrl && (
                <span className="text-fg-2 font-normal mt-2 truncate text-[9px]">
                  {t("Image loaded")}
                </span>
              )}
            </div>
          )}

          <PropertySlider
            label={t("Edge Smoothing")}
            min={0}
            max={10}
            step={1}
            value={settings.edgeBlur}
            onChange={(value: number) => updateSettings({ edgeBlur: value })}
            formatValue={(value) => `${Math.round(value)}`}
          />

          <PropertySlider
            label={t("Detection Threshold")}
            min={0}
            max={100}
            step={1}
            value={settings.threshold * 100}
            onChange={(value: number) => updateSettings({ threshold: value / 100 })}
            formatValue={(value) => `${Math.round(value)}%`}
          />

          <div className="flex items-start gap-2 p-2 bg-primary/10 rounded border border-primary/20">
            <Info size={14} className="text-primary flex-shrink-0 mt-0.5" />
            <span className="text-fg-2 font-normal text-[9px]">
              {t("Background removal is processed in real-time. For best results, export your video after previewing.")}
            </span>
          </div>
        </Card>
      )}
    </div>
  );
};
