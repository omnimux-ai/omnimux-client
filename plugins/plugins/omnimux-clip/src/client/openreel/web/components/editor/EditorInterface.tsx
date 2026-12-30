import { TimelineImportDialog } from "./TimelineImportDialog";
import { InterchangeExportReportDialog } from "./InterchangeExportReportDialog";
import { InterchangeExportDialog } from "./InterchangeExportDialog";
import "./reference-workspace.css";
import React, { useEffect, useState, useRef, useCallback } from "react";
import { Button, Button as ShadcnButton, Dialog, DialogContent, DialogTitle, ScrollArea } from "@openreel/ui";

import { Film, FolderOpen, SlidersHorizontal } from "@/icons/lucide-compat";
import { BackgroundTasksIndicator } from "./BackgroundTasksPanel";
import { Toolbar } from "./Toolbar";
import { EditorActionRail } from "./EditorActionRail";
import { AssetsPanel } from "./AssetsPanel";
import { Preview } from "./Preview";
import { SourceMonitor } from "./SourceMonitor";
import { useSourceMonitorStore } from "../../stores/source-monitor-store";
import { InspectorPanel } from "./InspectorPanel";
import { Timeline } from "./Timeline";
import { useLatch } from "./use-latch";
import { PanelErrorBoundary } from "../ErrorBoundary";
import { SpotlightTour, MoGraphTour } from "./tour";
import { useProjectStore, registerSmoothKeyframeRefresh } from "../../stores/project-store";
import { useUIStore } from "../../stores/ui-store";
import { useAudioChannelsStore } from "../../stores/audio-channels-store";
import { useColorMonitorStore } from "../../stores/color-monitor-store";
import { useEditorWorkspaceStore } from "../../stores/editor-workspace-store";
import {
  useClipUiMode,
  getClipUiModeSnapshot,
  registerSimpleModeStores,
  reconcileSimpleModeState,
} from "../../../../simple-mode/uiModeStore.js";
import {
  useDockSize,
  MIN_MEDIA_W, MAX_MEDIA_W, MIN_INSPECTOR_W, MAX_INSPECTOR_W, MIN_TIMELINE_VH, MAX_TIMELINE_VH,
} from "../../stores/workspace-layout-store";
import { WorkspaceSaveDialog } from "./WorkspaceSaveDialog";
import { ClipSpeedDialog } from "./ClipSpeedDialog";
import { ProjectLockBanner } from "./ProjectLockBanner";
import { MissingFontsBanner } from "./MissingFontsBanner";
import { applyPendingWorkspace } from "../../services/workspace-apply";
import { useTimelineStore } from "../../stores/timeline-store";
import { copyKeyframeSet, pasteKeyframeSet, applyKeyframeInterpolation, refreshSmoothKeyframesAfterEdit, type KeyframeInterpolationOp, type KeyframeInterpolationSide } from "@openreel/core";
import { useInspectorNavigationStore } from "../../stores/inspector-navigation-store";
import { useKeyboardShortcuts } from "../../hooks/useKeyboardShortcuts";
import { useEditorInitialization } from "../../hooks/useEditorInitialization";
import { useCompactEditor } from "../../hooks/useCompactEditor";
import { usePhoneEditor } from "../../hooks/usePhoneEditor";
import { usePreviewProxyPreference } from "../../hooks/use-preview-proxy-preference";
import { startProxyIngest } from "../../services/proxy-ingest";
import { useMediaWaveforms } from "../../hooks/use-media-waveforms";
import { startAudioRackSync } from "../../services/audio-rack-sync";
import { startAudioOutputService } from "../../services/audio-output-service";
import { startLinkedCompHost } from "../../services/linked-comp-host";
import "./editor-responsive.css";
import { useClipT } from "../../../../i18n/index.js";
import { ClipTooltip } from "../../../../theme/ClipTooltip.jsx";

const KeyboardShortcutsOverlay = React.lazy(() =>
  import("./KeyboardShortcutsOverlay").then((module) => ({ default: module.KeyboardShortcutsOverlay })),
);
const MobileEditorTools = React.lazy(() => import("./mobile/MobileEditorTools").then(module => ({ default: module.MobileEditorTools })));

const NO_SELECTED_ITEMS: never[] = [];

/** Retry a dynamic import once (stale chunk hash, flaky network) before surfacing the error. */
export const importWithRetry = <T,>(load: () => Promise<T>, delayMs = 400): Promise<T> =>
  load().catch(
    (): Promise<T> =>
      new Promise<void>((resolve) => setTimeout(resolve, delayMs)).then(load),
  );

const loadKeyframeEditorPanel = () =>
  importWithRetry(() => import("./KeyframeEditorPanel"));
const loadAudioMixer = () => importWithRetry(() => import("../audio-mixer"));
const loadMultiCameraDialog = () =>
  importWithRetry(() => import("./MultiCameraDialog"));
const loadMulticamMonitor = () => importWithRetry(() => import("./MulticamMonitor"));
const loadMulticamSourceDialog = () => importWithRetry(() => import("./MulticamSourceDialog"));
const MulticamMonitor = React.lazy(() =>
  loadMulticamMonitor().then((module) => ({ default: module.MulticamMonitor })),
);
const MulticamSourceDialog = React.lazy(() =>
  loadMulticamSourceDialog().then((module) => ({ default: module.MulticamSourceDialog })),
);
const KeyframeEditorPanel = React.lazy(() =>
  loadKeyframeEditorPanel().then((module) => ({ default: module.KeyframeEditorPanel })),
);
const AudioMixer = React.lazy(() =>
  loadAudioMixer().then((module) => ({ default: module.AudioMixer })),
);
const AudioChannelsDialog = React.lazy(() => import("./AudioChannelsDialog").then(module => ({ default: module.AudioChannelsDialog })));
const MultiCameraDialog = React.lazy(() =>
  loadMultiCameraDialog().then((module) => ({ default: module.MultiCameraDialog })),
);

// Timeline area (bottom band) is sized as a container percentage so the top workspace (media | stage |
// inspector) gets the rest. Dock sizes and their limits live in the workspace layout store so
// saved workspaces can apply them.
// Compact mode: timeline takes most of the height, leaving a small preview.
const COMPACT_TIMELINE_VH = 80;

// The reference rail has 52 px of content plus its 1 px separator.
const RAIL_WIDTH = 53;

const MIN_STAGE_W = 380;
const RESIZE_HANDLE = 1;

type ResizeTarget = "timeline" | "media" | "inspector";

const clamp = (value: number, min: number, max: number): number => {
  return Math.min(Math.max(value, min), Math.max(min, max));
};

/** Warm the lazy panels once the editor is idle so first open has no network wait. */
const useIdlePanelPrefetch = (enabled: boolean) => {
  useEffect(() => {
    if (!enabled) return;
    const run = () => {
      void loadKeyframeEditorPanel().catch(() => undefined);
      void loadAudioMixer().catch(() => undefined);
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(run, { timeout: 4000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(run, 2000);
    return () => window.clearTimeout(id);
  }, [enabled]);
};

/** Applies the remembered monitor output device and reports unplug / replug while the editor is open. */
const useAudioOutputDevice = () => {
  useEffect(() => startAudioOutputService(), []);
};

/**
 * Auto-save initialization hook
 */
const useAutoSave = () => {
  const initializeAutoSave = useProjectStore((state) => state.initializeAutoSave);

  useEffect(() => {
    initializeAutoSave().catch(console.error);
  }, [initializeAutoSave]);
};

/**
 * Main Editor Interface — v2 cinematic layout.
 *
 * Grid (per mockup):
 *
 *   ┌─────────────── topbar ───────────────┐
 *   │                                      │
 *   │  media │   stage   │   inspector     │  ← top row (auto-fit)
 *   │   460  │   1fr     │      360        │
 *   ├──────────────────────────────────────┤
 *   │             timeline                 │  ← `tl-height` (%)
 *   └──────────────────────────────────────┘
 *
 * Column widths and timeline height are user-resizable via the
 * dividers between panels. Values are persisted to CSS custom
 * properties on the root grid so panels can pick them up.
 */
registerSmoothKeyframeRefresh(refreshSmoothKeyframesAfterEdit);

type CompactPanel = "timeline" | "media" | "inspector";

export function EditorInterface({ active = true, canvasMode }: { active?: boolean; canvasMode?: boolean }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const compact = useCompactEditor();
  const phone = usePhoneEditor();
  const [compactPanel, setCompactPanel] = useState<CompactPanel>("timeline");
  return (
    <div
      ref={rootRef}
      data-compact-panel={compact ? compactPanel : undefined}
      data-platform={phone ? /Android/i.test(navigator.userAgent) ? "android" : "ios" : undefined}
      className={`editor-shell w-full h-full bg-bg text-fg overflow-hidden font-sans select-none relative z-20 flex flex-col ${compact ? "editor-compact" : ""} ${phone ? "editor-phone" : ""}`}
      style={active ? undefined : { display: "none" }}
    >
      {active && <EditorWorkspace {...{ canvasMode, rootRef, compact, phone, compactPanel, setCompactPanel }} />}
    </div>
  );
}

function EditorWorkspace({ canvasMode, rootRef, compact, phone, compactPanel, setCompactPanel }: {
  canvasMode?: boolean;
  rootRef: React.RefObject<HTMLDivElement | null>;
  compact: boolean;
  phone: boolean;
  compactPanel: CompactPanel;
  setCompactPanel: (panel: CompactPanel) => void;
}) {
  const t = useClipT();
  const { initialized, initializing, initError, initStatus, retry } =
    useEditorInitialization();

  const { showShortcutsOverlay, setShowShortcutsOverlay } =
    useKeyboardShortcuts();
  const shortcutsOverlayLatched = useLatch(showShortcutsOverlay);
  useAutoSave();
  useAudioOutputDevice();
  // Onboarding Pro row: apply the workspace picked on the welcome screen, once.
  const { mode: uiMode, drawerOpen } = useClipUiMode();
  const isSimple = uiMode === "simple";
  useEffect(() => {
    applyPendingWorkspace();
    const stores = {
      workspaceStore: useEditorWorkspaceStore,
      uiStore: useUIStore,
      sourceMonitorStore: useSourceMonitorStore,
      colorMonitorStore: useColorMonitorStore,
    };
    const unregister = registerSimpleModeStores(stores);
    if (getClipUiModeSnapshot().mode === "simple") {
      reconcileSimpleModeState(stores);
    }
    return unregister;
  }, []);
  usePreviewProxyPreference();
  useEffect(() => startProxyIngest(), []);
  useMediaWaveforms(initialized);
  useIdlePanelPrefetch(initialized);

  const sourceTab = useSourceMonitorStore((state) => state.tab);
  const audioChannelsOpen = useAudioChannelsStore((state) => state.open);
  const audioMixerOpen = useUIStore((state) => state.panels.audioMixer?.visible ?? false);
  const setPanelVisible = useUIStore((state) => state.setPanelVisible);
  const keyframeEditorOpen = useUIStore((state) => state.keyframeEditorOpen);
  const setKeyframeEditorOpen = useUIStore((state) => state.setKeyframeEditorOpen);
  // Selection only matters here while the keyframe editor is open (or as a boolean for the
  // compact "edit selected" bar): subscribing to the raw array re-rendered the whole shell
  // (toolbar, panels, preview host) on every click.
  const selectedItems = useUIStore((state) => (state.keyframeEditorOpen ? state.selectedItems : NO_SELECTED_ITEMS));
  const hasSelection = useUIStore((state) => state.selectedItems.length > 0);
  const inspectorRequest = useInspectorNavigationStore(state => state.request);
  const handledInspectorRequest = useRef(inspectorRequest);
  const timelineMaximized = useUIStore((state) => state.timelineMaximized);
  const tracks = useProjectStore((state) => state.project.timeline.tracks);
  const updateClipKeyframes = useProjectStore((state) => state.updateClipKeyframes);

  const [selectedKeyframeIds, setSelectedKeyframeIds] = React.useState<string[]>([]);
  const [copiedKeyframes, setCopiedKeyframes] = React.useState<
    import("@openreel/core").Keyframe[]
  >([]);

  const selectedClip = React.useMemo(() => {
    const selectedIds = selectedItems.filter((item) => item.type === "clip").map((item) => item.id);
    if (selectedIds.length === 0) return null;
    const clipId = selectedIds[0];
    for (const track of tracks) {
      const clip = track.clips.find((c) => c.id === clipId);
      if (clip) return clip;
    }
    return null;
  }, [selectedItems, tracks]);

  const keyframePlayhead = useTimelineStore(state => keyframeEditorOpen ? state.playheadPosition : 0);
  const keyframePlayheadTime = selectedClip
    ? Math.min(Math.max(0, keyframePlayhead - selectedClip.startTime), selectedClip.duration)
    : 0;
  const keyframeProjectId = useProjectStore(state => state.project.id);
  const keyframeExporting = useUIStore(state => state.exportState.isExporting);
  const keyframeOperationLocked = useTimelineStore(state => Boolean(state.playbackLockedReason));
  const keyframeTrackLocked = tracks.some(track => track.locked && track.clips.some(clip => clip.id === selectedClip?.id));
  const getEditableKeyframeClip = React.useCallback((clipId: string) => {
    const state = useProjectStore.getState();
    if (state.project.id !== keyframeProjectId || useUIStore.getState().exportState.isExporting || useTimelineStore.getState().playbackLockedReason) return null;
    const track = state.project.timeline.tracks.find(track => track.clips.some(clip => clip.id === clipId));
    return track && !track.locked ? track.clips.find(clip => clip.id === clipId) ?? null : null;
  }, [keyframeProjectId]);

  const handleUpdateKeyframes = React.useCallback(
    (
      keyframeIds: string[],
      updates: Partial<import("@openreel/core").Keyframe>,
    ) => {
      const clip = selectedClip && getEditableKeyframeClip(selectedClip.id);
      if (!clip?.keyframes) return;
      const ids = new Set(keyframeIds);
      let changed = false;
      const keyframes = clip.keyframes.map(key => {
        if (!ids.has(key.id) || !Object.entries(updates).some(([field, value]) => key[field as keyof typeof key] !== value)) return key;
        changed = true;
        const next: Record<string, unknown> = { ...key, ...updates };
        // An explicit undefined (e.g. presets clearing Bezier handles) removes the field.
        for (const [field, value] of Object.entries(updates)) if (value === undefined) delete next[field];
        return next as unknown as import("@openreel/core").Keyframe;
      });
      if (changed) {
        updateClipKeyframes(clip.id, keyframes);
      }
    },
    [selectedClip, getEditableKeyframeClip, updateClipKeyframes],
  );

  const handleApplyInterpolation = React.useCallback(
    (keyframeIds: string[], op: KeyframeInterpolationOp, side: KeyframeInterpolationSide) => {
      const clip = selectedClip && getEditableKeyframeClip(selectedClip.id);
      if (!clip?.keyframes || !keyframeIds.length) return;
      updateClipKeyframes(clip.id, applyKeyframeInterpolation(clip.keyframes, keyframeIds, op, side), { derived: true });
    },
    [selectedClip, getEditableKeyframeClip, updateClipKeyframes],
  );

  const handleDeleteKeyframes = React.useCallback(
    (keyframeIds: string[]) => {
      const clip = selectedClip && getEditableKeyframeClip(selectedClip.id);
      if (!clip?.keyframes) return;
      const ids = new Set(keyframeIds);
      const keyframes = clip.keyframes.filter(key => !ids.has(key.id));
      if (keyframes.length === clip.keyframes.length) return;
      updateClipKeyframes(clip.id, keyframes);
      setSelectedKeyframeIds(prev => prev.filter(id => !ids.has(id)));
    },
    [selectedClip, getEditableKeyframeClip, updateClipKeyframes],
  );

  const handleCopyKeyframes = React.useCallback(
    (keyframeIds: string[]) => {
      if (!selectedClip?.keyframes) return;
      const picked = selectedClip.keyframes.filter((kf) => keyframeIds.includes(kf.id));
      // Stored with times rebased to the earliest copied key so paste can land at the playhead.
      setCopiedKeyframes([...copyKeyframeSet(picked).keyframes]);
    },
    [selectedClip],
  );

  const handlePasteKeyframes = React.useCallback(
    (clipId: string, time: number, targetProperty?: string) => {
      const targetClip = getEditableKeyframeClip(clipId);
      if (!targetClip || !copiedKeyframes.length) return;
      const copied = copyKeyframeSet(copiedKeyframes);
      const merged = pasteKeyframeSet(targetClip.keyframes ?? [], copied, {
        time,
        targetProperty,
        maxTime: targetClip.duration,
        newId: () => `kf-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      });
      // One setAll action: the whole paste is a single undo step.
      updateClipKeyframes(clipId, merged);
    },
    [copiedKeyframes, getEditableKeyframeClip, updateClipKeyframes],
  );

  const handleSelectKeyframe = React.useCallback(
    (keyframeId: string, addToSelection: boolean) => {
      if (addToSelection) {
        setSelectedKeyframeIds((prev) =>
          prev.includes(keyframeId)
            ? prev.filter((id) => id !== keyframeId)
            : [...prev, keyframeId],
        );
      } else {
        setSelectedKeyframeIds([keyframeId]);
      }
    },
    [],
  );

  // Keep the live audio graph's per-track/master effect racks in sync with the project.
  useEffect(() => startAudioRackSync(), []);
  // Linked composition windows (web pop-up or desktop window) edit through this host.
  useEffect(() => startLinkedCompHost(), []);

  // ── Layout state (resizable columns and timeline band) ──────────
  const dockRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!phone || !root) return;
    const resize = () => { if (root.clientWidth > 0) root.style.setProperty("--phone-preview-height", `${Math.round(root.clientWidth * 9 / 16)}px`); };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    return () => observer.disconnect();
  }, [phone, initialized]);
  const resizeRef = useRef<ResizeTarget | null>(null);
  const [mediaWidth, setMediaWidth] = useDockSize("mediaWidth");
  const [inspectorWidth, setInspectorWidth] = useDockSize("inspectorWidth");
  const [timelineVh, setTimelineVh] = useDockSize("timelineVh");

  useEffect(() => {
    if (handledInspectorRequest.current === inspectorRequest) return;
    handledInspectorRequest.current = inspectorRequest;
    if (compact && inspectorRequest && useUIStore.getState().selectedItems.some(item => item.id === inspectorRequest.clipId)) {
      setCompactPanel("inspector");
    }
  }, [inspectorRequest, compact]);
  const openCompactPanel = setCompactPanel;

  const mediaRef = useRef(mediaWidth);
  const inspectorRef = useRef(inspectorWidth);
  const isSimpleRef = useRef(isSimple);
  const drawerOpenRef = useRef(drawerOpen);
  const hasSelectionRef = useRef(hasSelection);
  useEffect(() => {
    mediaRef.current = mediaWidth;
  }, [mediaWidth]);
  useEffect(() => {
    inspectorRef.current = inspectorWidth;
  }, [inspectorWidth]);
  useEffect(() => {
    isSimpleRef.current = isSimple;
    drawerOpenRef.current = drawerOpen;
    hasSelectionRef.current = hasSelection;
  }, [isSimple, drawerOpen, hasSelection]);
  const beginResize = useCallback(
    (target: ResizeTarget) => (e: React.MouseEvent) => {
      e.preventDefault();
      resizeRef.current = target;
      const root = rootRef.current;
      if (root) {
        root.style.cursor = target === "timeline" ? "row-resize" : "col-resize";
        root.style.userSelect = "none";
      }
    },
    [],
  );

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const root = rootRef.current;
      const target = resizeRef.current;
      if (!root || !target) return;
      const rect = root.getBoundingClientRect();
      const railOffset = isSimpleRef.current ? 0 : RAIL_WIDTH;
      const inspectorReserve =
        isSimpleRef.current && !hasSelectionRef.current
          ? 0
          : inspectorRef.current + RESIZE_HANDLE;
      const mediaReserve =
        isSimpleRef.current && !drawerOpenRef.current
          ? 0
          : mediaRef.current + RESIZE_HANDLE;
      if (target === "media") {
        const maxByStage =
          rect.width - railOffset - inspectorReserve - RESIZE_HANDLE - MIN_STAGE_W;
        setMediaWidth(
          clamp(e.clientX - rect.left - railOffset, MIN_MEDIA_W, Math.min(MAX_MEDIA_W, maxByStage)),
        );
        return;
      }
      if (target === "inspector") {
        const maxByStage =
          rect.width - railOffset - mediaReserve - RESIZE_HANDLE - MIN_STAGE_W;
        setInspectorWidth(
          clamp(
            rect.right - e.clientX,
            MIN_INSPECTOR_W,
            Math.min(MAX_INSPECTOR_W, maxByStage),
          ),
        );
        return;
      }
      const dock = dockRef.current?.getBoundingClientRect();
      if (dock?.height) {
        const ratio = ((dock.bottom - e.clientY) / dock.height) * 100;
        setTimelineVh(clamp(ratio, MIN_TIMELINE_VH, MAX_TIMELINE_VH));
      }
    };

    const onUp = () => {
      resizeRef.current = null;
      const root = rootRef.current;
      if (root) {
        root.style.cursor = "";
        root.style.userSelect = "";
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      onUp();
    };
  }, [rootRef, setMediaWidth, setInspectorWidth, setTimelineVh]);

  // Reflect resized panel sizes back into CSS variables so child styles
  // (timeline header padding, etc.) can react.
  useEffect(() => {
    const r = rootRef.current;
    if (!r) return;
    const tlVh = timelineMaximized ? COMPACT_TIMELINE_VH : timelineVh;
    r.style.setProperty("--media-w", `${mediaWidth}px`);
    r.style.setProperty("--inspector-w", `${inspectorWidth}px`);
    r.style.setProperty("--tl-height", `${tlVh}%`);
  }, [mediaWidth, inspectorWidth, timelineVh, timelineMaximized, initialized]);

  if (initializing || !initialized) {
    return (
      <div className="w-full h-full bg-bg flex items-center justify-center">
        <div className="text-center">
          {initError ? (
            <div role="alert" className="max-w-md space-y-4 px-6">
              <span className="text-[13px] leading-5 text-fg-2 font-bold">{t("The editor couldn't start")}</span>
              <span className="font-normal text-status-error text-xs">{initError}</span>
              <Button onClick={retry} type="button" aria-label={t("Try again")} className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded-[7px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 h-8 px-3 text-[12px] bg-accent text-accent-fg hover:bg-accent/90">
                <span className="truncate">{t("Try again")}</span>
              </Button>
            </div>
          ) : (
            <div role="status">
              <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin mx-auto mb-4" />
              <span className="font-normal text-fg-2 text-sm">{t("Initializing editor…")}</span>
              <span className="font-normal text-fg-muted text-xs mt-2">{initStatus}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── Render ───────────────────────────────────────────────────────
  // Grid template uses inline CSS for the resizable columns. The CSS
  // variables `--media-w`, `--inspector-w`, `--tl-height` are kept in
  // sync via the effect above so other components can use them too.
  const effectiveTimelineVh = timelineMaximized
    ? COMPACT_TIMELINE_VH
    : timelineVh;
  const showSimpleDrawer = !compact && isSimple && drawerOpen;
  const showSimpleInspector = !compact && isSimple && hasSelection;
  const gridStyle: React.CSSProperties = compact
    ? {
        gridTemplateColumns: "minmax(0, 1fr)",
        gridTemplateRows: phone
          ? `calc(var(--phone-preview-height, 219px) + 48px) ${compactPanel === "media" ? "48px " : ""}minmax(0, 1fr)`
          : compactPanel === "media" ? "minmax(180px, 40%) 48px minmax(0, 1fr)" : "minmax(220px, 48%) minmax(0, 1fr)",
        gridTemplateAreas: compactPanel === "media" ? "'stage' 'rail' 'media'" : `'stage' '${compactPanel}'`,
      }
    : isSimple
      ? showSimpleDrawer && showSimpleInspector
        ? {
            gridTemplateColumns: `min(${mediaWidth}px, 34%) ${RESIZE_HANDLE}px minmax(0, 1fr) ${RESIZE_HANDLE}px min(${inspectorWidth}px, 32%)`,
            gridTemplateRows: `38px minmax(0, 1fr) ${RESIZE_HANDLE}px ${effectiveTimelineVh}%`,
            gridTemplateAreas: "'rail mh stage ih inspector' 'media mh stage ih inspector' 'th th th th th' 'timeline timeline timeline timeline timeline'",
          }
        : showSimpleDrawer
          ? {
              gridTemplateColumns: `min(${mediaWidth}px, 34%) ${RESIZE_HANDLE}px minmax(0, 1fr)`,
              gridTemplateRows: `38px minmax(0, 1fr) ${RESIZE_HANDLE}px ${effectiveTimelineVh}%`,
              gridTemplateAreas: "'rail mh stage' 'media mh stage' 'th th th' 'timeline timeline timeline'",
            }
          : showSimpleInspector
            ? {
                gridTemplateColumns: `minmax(0, 1fr) ${RESIZE_HANDLE}px min(${inspectorWidth}px, 32%)`,
                gridTemplateRows: `minmax(0, 1fr) ${RESIZE_HANDLE}px ${effectiveTimelineVh}%`,
                gridTemplateAreas: "'stage ih inspector' 'th th th' 'timeline timeline timeline'",
              }
            : {
                gridTemplateColumns: "minmax(0, 1fr)",
                gridTemplateRows: `minmax(0, 1fr) ${RESIZE_HANDLE}px ${effectiveTimelineVh}%`,
                gridTemplateAreas: "'stage' 'th' 'timeline'",
              }
      : {
          gridTemplateColumns: `${RAIL_WIDTH}px min(${mediaWidth}px, 34%) ${RESIZE_HANDLE}px minmax(0, 1fr) ${RESIZE_HANDLE}px min(${inspectorWidth}px, 32%)`,
          gridTemplateRows: `minmax(0, 1fr) ${RESIZE_HANDLE}px ${effectiveTimelineVh}%`,
          gridTemplateAreas: "'rail media mh stage ih inspector' 'th th th th th th' 'timeline timeline timeline timeline timeline timeline'",
        };

  return (
    <>
      <Toolbar canvasMode={canvasMode} />
      <ProjectLockBanner />
      <MissingFontsBanner />

      {phone && compactPanel !== "timeline" && <div className="mobile-panel-heading">
        <ShadcnButton variant="ghost" onClick={() => openCompactPanel("timeline")}>{t("Back to timeline")}</ShadcnButton>
        <span>{compactPanel === "media" ? t("Library") : t("Clip controls")}</span>
      </div>}

      <div className="editor-body flex-1 min-h-0 flex">

        <div
          ref={dockRef}
          className="editor-workspace flex-1 min-w-0 min-h-0 grid gap-0 bg-bg"
          style={gridStyle}
        >
        <div className="editor-rail" style={{ gridArea: "rail" }} hidden={compact ? compactPanel !== "media" : isSimple && !drawerOpen}><EditorActionRail /></div>
        <div
          id="editor-panel-media"
          hidden={compact ? compactPanel !== "media" : isSimple && !drawerOpen}
          className="editor-panel bg-bg-1 min-w-0 min-h-0 overflow-hidden workspace-surface"
          style={{ gridArea: "media" }}
        >
          <PanelErrorBoundary name="Media">
            <AssetsPanel />
          </PanelErrorBoundary>
        </div>

        <div
          hidden={compact || (isSimple && !drawerOpen)}
          className="editor-resizer grid place-items-center cursor-col-resize group/h"
          style={{ gridArea: "mh" }}
          onMouseDown={beginResize("media")}
          role="separator"
          aria-label={t("Resize media panel")}
          aria-orientation="vertical"
          aria-valuenow={mediaWidth}
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setMediaWidth((w) => clamp(w + (e.key === "ArrowRight" ? 20 : -20), MIN_MEDIA_W, MAX_MEDIA_W)); } }}
        >
          <span className="h-10 w-1 rounded-full bg-transparent group-hover/h:bg-accent/40 transition-colors" />
        </div>

        <div
          className="editor-stage relative bg-stage-bg min-w-0 min-h-0 overflow-hidden workspace-surface"
          style={{ gridArea: "stage" }}
        >
          <PanelErrorBoundary name="Stage">
            <Preview />
            {sourceTab === "source" && <SourceMonitor />}
            {sourceTab === "multicam" && (
              <React.Suspense fallback={null}>
                <MulticamMonitor />
              </React.Suspense>
            )}
          </PanelErrorBoundary>
        </div>

        <><div
          hidden={compact || (isSimple && !hasSelection)}
          className="editor-resizer grid place-items-center cursor-col-resize group/h"
          style={{ gridArea: "ih" }}
          onMouseDown={beginResize("inspector")}
        >
          <span className="h-10 w-1 rounded-full bg-transparent group-hover/h:bg-accent/40 transition-colors" />
        </div>

        <div
          id="editor-panel-inspector"
          hidden={compact ? compactPanel !== "inspector" : isSimple && !hasSelection}
          className="editor-panel bg-bg-1 min-w-0 min-h-0 overflow-hidden workspace-surface"
          style={{ gridArea: "inspector" }}
        >
          <PanelErrorBoundary name="Inspector">
            <InspectorPanel />
          </PanelErrorBoundary>
        </div></>

        <div
          hidden={compact}
          className="editor-resizer grid place-items-center cursor-row-resize group/h"
          style={{ gridArea: "th" }}
          onMouseDown={beginResize("timeline")}
        >
          <span className="w-10 h-1 rounded-full bg-transparent group-hover/h:bg-accent/40 transition-colors" />
        </div>

        <div
          id="editor-panel-timeline"
          hidden={compact && compactPanel !== "timeline"}
          className="editor-panel bg-tl-bg min-w-0 min-h-0 overflow-hidden flex flex-col workspace-surface"
          style={{ gridArea: "timeline" }}
        >
          {compact && !phone && hasSelection && (
            <ShadcnButton variant="ghost" size="sm" type="button" onClick={() => openCompactPanel("inspector")} className="h-auto shrink-0 whitespace-normal rounded-none p-0 text-xs font-normal leading-[1.4] text-accent bg-accent/10">
              {t("Edit selected clip · trim, captions, audio & effects")}
            </ShadcnButton>
          )}
          <div className="flex-1 min-h-0 flex">
            <div hidden={compact && keyframeEditorOpen} className="flex-1 min-w-0 min-h-0">
              <PanelErrorBoundary name="Timeline">
                <Timeline onOpenMedia={() => openCompactPanel("media")} />
              </PanelErrorBoundary>
            </div>

            {keyframeEditorOpen && (
              <div className={compact ? "w-full shrink-0 min-w-0" : "w-[min(640px,100%)] shrink-0 min-w-0"}>
                <PanelErrorBoundary name="Keyframe Editor">
                  <React.Suspense fallback={<div className="grid h-full place-items-center text-xs text-fg-muted" role="status">{t("Loading keyframes…")}</div>}>
                  <KeyframeEditorPanel
                    clip={selectedClip}
                    playheadTime={keyframePlayheadTime}
                    onClose={() => setKeyframeEditorOpen(false)}
                    disabled={keyframeExporting || keyframeOperationLocked || keyframeTrackLocked}
                    onUpdateKeyframes={handleUpdateKeyframes}
                    onApplyInterpolation={handleApplyInterpolation}
                    onDeleteKeyframes={handleDeleteKeyframes}
                    onCopyKeyframes={handleCopyKeyframes}
                    onPasteKeyframes={handlePasteKeyframes}
                    selectedKeyframeIds={selectedKeyframeIds}
                    onSelectKeyframe={handleSelectKeyframe}
                    copiedKeyframes={copiedKeyframes}
                  />
                  </React.Suspense>
                </PanelErrorBoundary>
              </div>
            )}
          </div>
        </div>
      </div>
      </div>

      {!phone && (
        <footer data-testid="editor-status-bar" data-clip-pro-only="true" className="flex h-7 shrink-0 items-center justify-between border-t border-border bg-bg-1 px-1">
          <BackgroundTasksIndicator />
        </footer>
      )}

      {phone && <React.Suspense fallback={<div style={{ height: 66, flexShrink: 0 }} role="status" aria-label={t("Loading mobile tools")}/>}><MobileEditorTools onPanel={openCompactPanel}/></React.Suspense>}
      {compact && !phone && (
        <nav aria-label={t("Editor workspace")} className="editor-workspace-tabs">
          <div className="editor-workspace-tabs-track">
            {([
              ["timeline", "Timeline", Film],
              ["media", "Media", FolderOpen],
              ["inspector", "Edit", SlidersHorizontal],
            ] as const).map(([panel, label, Icon]) => {
              const active = compactPanel === panel;
              const tabLabel = t(label);
              return (
                <ClipTooltip key={panel} label={tabLabel} side="top">
                  <ShadcnButton
                    variant="ghost"
                    size="sm"
                    type="button"
                    aria-label={tabLabel}
                    aria-controls={`editor-panel-${panel}`}
                    aria-pressed={active}
                    data-active={active ? "true" : undefined}
                    data-tooltip={tabLabel}
                    onClick={() => openCompactPanel(panel)}
                    className={active ? "text-accent bg-accent/10" : "text-fg-muted"}
                  >
                    <Icon size={14} aria-hidden="true" />
                    <span className="editor-workspace-tab-label">{tabLabel}</span>
                  </ShadcnButton>
                </ClipTooltip>
              );
            })}
          </div>
        </nav>
      )}

      {shortcutsOverlayLatched && (
        <React.Suspense fallback={null}>
          <KeyboardShortcutsOverlay
            isOpen={showShortcutsOverlay}
            onClose={() => setShowShortcutsOverlay(false)}
          />
        </React.Suspense>
      )}
      {audioChannelsOpen && (
        <PanelErrorBoundary name="Audio channels" silent>
          <React.Suspense fallback={null}>
            <AudioChannelsDialog />
          </React.Suspense>
        </PanelErrorBoundary>
      )}
      <PanelErrorBoundary name="Multicam" silent>
        <React.Suspense fallback={null}>
          <MultiCameraDialog />
        </React.Suspense>
      </PanelErrorBoundary>
      <PanelErrorBoundary name="Multicam source" silent>
        <React.Suspense fallback={null}>
          <MulticamSourceDialog />
        </React.Suspense>
      </PanelErrorBoundary>
      <TimelineImportDialog />
      <InterchangeExportReportDialog />
      <InterchangeExportDialog />
      <Dialog open={audioMixerOpen} onOpenChange={(open) => setPanelVisible("audioMixer", open)}>
        <DialogContent hideCloseButton aria-describedby={undefined} className="w-[calc(100vw-32px)] max-w-3xl gap-0 overflow-hidden border-border bg-bg-1 p-0 text-fg">
          <DialogTitle className="sr-only">{t("Audio Mixer")}</DialogTitle>
          <ScrollArea className="h-[min(760px,calc(100dvh-32px))]">
            <PanelErrorBoundary name="Audio Mixer">
              <React.Suspense fallback={<div className="grid h-40 place-items-center text-xs text-fg-muted" role="status">{t("Loading mixer…")}</div>}>
                <AudioMixer visible onClose={() => setPanelVisible("audioMixer", false)} />
              </React.Suspense>
            </PanelErrorBoundary>
          </ScrollArea>
        </DialogContent>
      </Dialog>

      <WorkspaceSaveDialog />
      <ClipSpeedDialog />
      <SpotlightTour />
      <MoGraphTour />
    </>
  );
}
