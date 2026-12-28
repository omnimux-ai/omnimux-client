import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, IconButton } from "dsh-ui-kit";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@openreel/ui";
import { useEditorPortalRoot } from "@openreel/ui/lib/portal-root";
import { FolderOpen, RefreshCw, X } from "@/icons/lucide-compat";
import type { MediaItem } from "@openreel/core";
import { useProjectStore } from "../openreel/web/stores/project-store";
import { useVisibleEditorPane } from "../hooks/useVisibleEditorPane";
import { useClipT } from "../i18n/index.js";
import { useClipEditorActions } from "./EditorSeat.jsx";
import {
  ensureHostPlaceholderInStore,
  hydrateProjectMediaFromHost,
  type HostReconcileHandle,
} from "./bridged-media";
import "./canvas-relink-dialog.css";

interface ReconcileCandidate {
  sourceNodeId: string;
  outputIndex?: number;
  name?: string;
  materialType: MediaItem["type"];
  currentSha256?: string;
  durationMs?: number;
  canonicalHandle?: HostReconcileHandle;
}

interface ReconcileItemReport {
  mediaId: string;
  name: string;
  type: MediaItem["type"];
  reconcileState:
    | "online_exact"
    | "legacy_unsigned_exact"
    | "source_drifted"
    | "legacy_ambiguous"
    | "missing_unlinked";
  recoverable?: boolean;
  expectedSha256?: string;
  currentSha256?: string;
  canonicalHandle?: HostReconcileHandle;
  suggestedSourceNodeId?: string;
  suggestedOutputIndex?: number;
  candidates?: ReconcileCandidate[];
  reason?: string;
}

interface UnimportedUpstream {
  sourceNodeId: string;
  outputIndex: number;
  name: string;
  materialType: MediaItem["type"];
  durationMs?: number;
  currentSha256?: string;
  canonicalHandle?: HostReconcileHandle;
}

interface ReconcileReport {
  projectId: string;
  revision: number;
  items: ReconcileItemReport[];
  unimportedUpstreams: UnimportedUpstream[];
  upstreamSources?: ReconcileCandidate[];
}

export interface RelinkLibraryTarget {
  mediaId: string;
  name: string;
  type: MediaItem["type"];
}

interface CanvasRelinkDialogProps {
  open: boolean;
  focusedMediaId?: string | null;
  onClose: () => void;
  onRequestAssetLibraryRelink?: (target: RelinkLibraryTarget) => void;
  onFallbackLocalFolder?: () => void;
  restoreFocus?: () => void;
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; report: ReconcileReport };

function formatDurationMs(durationMs: number | undefined): string | null {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  const totalSec = Math.round(durationMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function candidateKey(nodeId: string, outputIndex = 0): string {
  return `${nodeId}:${outputIndex}`;
}

export function CanvasRelinkDialog({
  open,
  focusedMediaId,
  onClose,
  onRequestAssetLibraryRelink,
  onFallbackLocalFolder,
  restoreFocus,
}: CanvasRelinkDialogProps) {
  const t = useClipT();
  const portal = useEditorPortalRoot();
  const pane = useVisibleEditorPane(open ? portal : null);
  const { inspectMediaReconcile, applyMediaReconcile, canRelinkMedia } = useClipEditorActions() as {
    inspectMediaReconcile?: () => Promise<ReconcileReport>;
    applyMediaReconcile?: (actions: unknown[]) => Promise<{
      projectId: string;
      result: ReconcileReport & { upgradedMediaIds?: string[]; importedMediaIds?: string[]; project?: { mediaLibrary?: { items?: MediaItem[] } } };
    }>;
    canRelinkMedia?: boolean;
  };
  const projectId = useProjectStore((s) => s.project.id);
  const actionExecutor = useProjectStore((s) => s.actionExecutor);
  const mediaItems = useProjectStore((s) => s.project.mediaLibrary.items);

  const [loadState, setLoadState] = useState<LoadState>({ status: "loading" });
  const [lastReport, setLastReport] = useState<ReconcileReport | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const busyKeysRef = useRef<Set<string>>(new Set());
  const pendingRefreshRef = useRef(false);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [selectedCandidates, setSelectedCandidates] = useState<Record<string, string>>({});
  const reportAbortRef = useRef<AbortController | null>(null);
  const opsAbortRef = useRef<AbortController | null>(null);
  const inspectRef = useRef(inspectMediaReconcile);
  inspectRef.current = inspectMediaReconcile;
  const tRef = useRef(t);
  tRef.current = t;

  const acquireBusyKey = useCallback((key: string): boolean => {
    const busy = busyKeysRef.current;
    if (key === "__auto__") {
      if (busy.has("__auto__")) return false;
      busy.add("__auto__");
      setBusyKeys(new Set(busy));
      return true;
    }
    if (busy.has("__auto__") || busy.has(key)) return false;
    busy.add(key);
    setBusyKeys(new Set(busy));
    return true;
  }, []);

  const releaseBusyKey = useCallback((key: string) => {
    const busy = busyKeysRef.current;
    if (!busy.delete(key)) return;
    setBusyKeys(new Set(busy));
    if (busy.size === 0 && pendingRefreshRef.current) {
      pendingRefreshRef.current = false;
      setReloadTick((n) => n + 1);
    }
  }, []);

  const requestRefresh = useCallback(() => {
    if (busyKeysRef.current.size > 0) {
      pendingRefreshRef.current = true;
      return;
    }
    setReloadTick((n) => n + 1);
  }, []);

  const style = pane?.clipped
    ? {
        left: pane.left + pane.width / 2,
        top: pane.top + pane.height / 2,
        width: Math.max(0, pane.width - 24),
        maxHeight: Math.max(0, pane.height - 24),
      }
    : undefined;

  const isCurrentSession = useCallback(() => {
    const state = useProjectStore.getState();
    return open && state.project.id === projectId && state.actionExecutor === actionExecutor;
  }, [open, projectId, actionExecutor]);

  const loadReport = useCallback(async () => {
    const inspect = inspectRef.current;
    if (!open || !inspect || !canRelinkMedia) return;
    reportAbortRef.current?.abort();
    const controller = new AbortController();
    reportAbortRef.current = controller;
    setLoadState({ status: "loading" });
    try {
      const report = await inspect();
      if (controller.signal.aborted) return;
      setLastReport(report);
      setLoadState({ status: "ready", report });
      const liveItems = new Map(
        useProjectStore.getState().project.mediaLibrary.items.map((item) => [item.id, item]),
      );
      setRowErrors((prev) => {
        if (Object.keys(prev).length === 0) return prev;
        const resolvedIds = new Set(
          report.items
            .filter((item) => {
              const live = liveItems.get(item.mediaId);
              const clientOffline = live ? Boolean(live.isPlaceholder || !live.blob) : false;
              return item.reconcileState === "online_exact" && !clientOffline;
            })
            .map((item) => item.mediaId),
        );
        const presentUpstreams = new Set(
          report.unimportedUpstreams.map((u) => `import:${candidateKey(u.sourceNodeId, u.outputIndex)}`),
        );
        const next: Record<string, string> = {};
        for (const [key, msg] of Object.entries(prev)) {
          if (resolvedIds.has(key)) continue;
          if (key.startsWith("import:") && !presentUpstreams.has(key)) continue;
          next[key] = msg;
        }
        return next;
      });
      setSelectedCandidates((prev) => {
        const next = { ...prev };
        for (const item of report.items) {
          if (next[item.mediaId]) continue;
          const matching = (item.candidates?.length ? item.candidates : report.upstreamSources ?? [])
            .filter((cand) => cand.materialType === item.type);
          if (item.suggestedSourceNodeId) {
            next[item.mediaId] = candidateKey(item.suggestedSourceNodeId, item.suggestedOutputIndex ?? 0);
          } else if (matching.length === 1) {
            next[item.mediaId] = candidateKey(matching[0].sourceNodeId, matching[0].outputIndex ?? 0);
          }
        }
        return next;
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      setLastReport(null);
      setLoadState({
        status: "error",
        message: error instanceof Error ? error.message : tRef.current("Could not inspect canvas media sources."),
      });
    }
  }, [open, canRelinkMedia]);

  useEffect(() => {
    if (!open) {
      reportAbortRef.current?.abort();
      reportAbortRef.current = null;
      opsAbortRef.current?.abort();
      opsAbortRef.current = null;
      busyKeysRef.current.clear();
      pendingRefreshRef.current = false;
      setBusyKeys(new Set());
      setRowErrors({});
      setLastReport(null);
      return;
    }
    if (!opsAbortRef.current || opsAbortRef.current.signal.aborted) {
      opsAbortRef.current = new AbortController();
    }
    return () => {
      reportAbortRef.current?.abort();
      opsAbortRef.current?.abort();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    void loadReport();
    return () => {
      reportAbortRef.current?.abort();
    };
  }, [open, reloadTick, loadReport]);

  const liveById = useMemo(
    () => new Map(mediaItems.map((item) => [item.id, item])),
    [mediaItems],
  );

  const isRefreshing = loadState.status === "loading";
  const report = loadState.status === "ready" ? loadState.report : loadState.status === "loading" ? lastReport : null;

  const classified = useMemo(() => {
    if (!report) {
      return {
        actionable: [] as ReconcileItemReport[],
        online: [] as ReconcileItemReport[],
        autoRecoverable: [] as ReconcileItemReport[],
        driftedCount: 0,
        manualCount: 0,
      };
    }
    const actionable: ReconcileItemReport[] = [];
    const online: ReconcileItemReport[] = [];
    const autoRecoverable: ReconcileItemReport[] = [];
    let driftedCount = 0;
    let manualCount = 0;

    for (const item of report.items) {
      const live = liveById.get(item.mediaId);
      const clientOffline = live ? Boolean(live.isPlaceholder || !live.blob) : false;
      if (item.reconcileState === "online_exact" && !clientOffline) {
        online.push(item);
      } else {
        actionable.push(item);
        if (item.reconcileState === "legacy_unsigned_exact" || (item.reconcileState === "online_exact" && clientOffline)) {
          autoRecoverable.push(item);
        } else if (item.reconcileState === "source_drifted") {
          driftedCount += 1;
        } else {
          manualCount += 1;
        }
      }
    }

    if (focusedMediaId) {
      actionable.sort((a, b) => (a.mediaId === focusedMediaId ? -1 : b.mediaId === focusedMediaId ? 1 : 0));
    }

    return { actionable, online, autoRecoverable, driftedCount, manualCount };
  }, [report, liveById, focusedMediaId]);

  const setItemError = useCallback((key: string, message: string | null) => {
    setRowErrors((prev) => {
      const next = { ...prev };
      if (!message) delete next[key];
      else next[key] = message;
      return next;
    });
  }, []);

  const runRecoverItem = useCallback(
    async (item: ReconcileItemReport) => {
      if (!applyMediaReconcile || !report) return;
      if (!acquireBusyKey(item.mediaId)) return;
      const controller = opsAbortRef.current ?? new AbortController();
      opsAbortRef.current = controller;
      setItemError(item.mediaId, null);
      try {
        const applied = item.reconcileState === "legacy_unsigned_exact" || item.reconcileState === "online_exact"
          ? await applyMediaReconcile([{ mediaId: item.mediaId, action: "auto_upgrade_legacy" }])
          : undefined;
        const updatedReportItem = applied?.result.items?.find((row) => row.mediaId === item.mediaId) ?? item;
        const sourceId = applied?.result.project?.mediaLibrary?.items?.find((row) => row.id === item.mediaId)?.omnimuxSource?.id;
        const live = useProjectStore.getState().project.mediaLibrary.items.find((row) => row.id === item.mediaId);
        const hydrated = await hydrateProjectMediaFromHost({
          projectId: report.projectId,
          mediaId: item.mediaId,
          sourceId,
          name: updatedReportItem.name,
          type: updatedReportItem.type,
          currentSha256: updatedReportItem.currentSha256,
          canonicalHandle: updatedReportItem.canonicalHandle,
          restorePlaceholder: Boolean(live?.isPlaceholder),
          signal: controller.signal,
          isCurrent: isCurrentSession,
        });
        if (!hydrated.success) {
          setItemError(item.mediaId, hydrated.error || t("Could not restore this media."));
          return;
        }
        requestRefresh();
      } catch (error) {
        if (controller.signal.aborted) return;
        setItemError(item.mediaId, error instanceof Error ? error.message : t("Could not restore this media."));
      } finally {
        releaseBusyKey(item.mediaId);
      }
    },
    [applyMediaReconcile, report, acquireBusyKey, releaseBusyKey, requestRefresh, isCurrentSession, setItemError, t],
  );

  const runAutoRecoverAll = useCallback(async () => {
    if (!applyMediaReconcile || !report || classified.autoRecoverable.length === 0) return;
    const targets = classified.autoRecoverable.filter((item) => !busyKeysRef.current.has(item.mediaId));
    if (targets.length === 0) return;
    if (!acquireBusyKey("__auto__")) return;
    const controller = opsAbortRef.current ?? new AbortController();
    opsAbortRef.current = controller;
    try {
      for (const item of targets) {
        busyKeysRef.current.add(item.mediaId);
        setItemError(item.mediaId, null);
      }
      setBusyKeys(new Set(busyKeysRef.current));
      const legacyActions = targets
        .filter(
          (item) =>
            item.reconcileState === "legacy_unsigned_exact" ||
            item.reconcileState === "online_exact",
        )
        .map((item) => ({ mediaId: item.mediaId, action: "auto_upgrade_legacy" }));
      const applied = legacyActions.length > 0 ? await applyMediaReconcile(legacyActions) : undefined;
      const byId = new Map((applied?.result.items ?? report.items).map((row) => [row.mediaId, row]));
      const sources = new Map((applied?.result.project?.mediaLibrary?.items ?? []).map((row) => [row.id, row.omnimuxSource?.id]));
      for (const item of targets) {
        if (!isCurrentSession() || controller.signal.aborted) break;
        const resolved = byId.get(item.mediaId) ?? item;
        const live = useProjectStore.getState().project.mediaLibrary.items.find((row) => row.id === item.mediaId);
        const hydrated = await hydrateProjectMediaFromHost({
          projectId: report.projectId,
          mediaId: item.mediaId,
          sourceId: sources.get(item.mediaId),
          name: resolved.name,
          type: resolved.type,
          currentSha256: resolved.currentSha256,
          canonicalHandle: resolved.canonicalHandle,
          restorePlaceholder: Boolean(live?.isPlaceholder),
          signal: controller.signal,
          isCurrent: isCurrentSession,
        });
        if (!hydrated.success) {
          setItemError(item.mediaId, hydrated.error || t("Could not restore this media."));
        }
      }
      requestRefresh();
    } catch (error) {
      if (controller.signal.aborted) return;
      setLoadState({
        status: "error",
        message: error instanceof Error ? error.message : t("Could not restore media."),
      });
    } finally {
      for (const item of targets) busyKeysRef.current.delete(item.mediaId);
      releaseBusyKey("__auto__");
    }
  }, [applyMediaReconcile, report, classified.autoRecoverable, acquireBusyKey, releaseBusyKey, requestRefresh, isCurrentSession, setItemError, t]);

  const runBindUpstream = useCallback(
    async (item: ReconcileItemReport, intent: "accept_drift" | "rebind_upstream", nodeKey?: string) => {
      if (!applyMediaReconcile || !report) return;
      if (!acquireBusyKey(item.mediaId)) return;
      const controller = opsAbortRef.current ?? new AbortController();
      opsAbortRef.current = controller;
      setItemError(item.mediaId, null);
      try {
        let payload: Record<string, unknown>;
        if (intent === "accept_drift") {
          if (item.suggestedSourceNodeId) {
            payload = {
              mediaId: item.mediaId,
              action: "sync_from_upstream",
              sourceNodeId: item.suggestedSourceNodeId,
              outputIndex: item.suggestedOutputIndex ?? 0,
            };
          } else if (item.canonicalHandle) {
            payload = {
              mediaId: item.mediaId,
              action: "rebind_handle",
              handle: item.canonicalHandle,
            };
          } else {
            setItemError(item.mediaId, t("Could not bind the selected upstream media."));
            return;
          }
        } else {
          const chosen = nodeKey ?? selectedCandidates[item.mediaId];
          if (!chosen) {
            setItemError(item.mediaId, t("Choose an upstream canvas node first."));
            return;
          }
          const sep = chosen.lastIndexOf(":");
          const sourceNodeId = sep >= 0 ? chosen.slice(0, sep) : chosen;
          const outputIndex = sep >= 0 ? Number(chosen.slice(sep + 1)) || 0 : 0;
          payload = { mediaId: item.mediaId, action: "sync_from_upstream", sourceNodeId, outputIndex };
        }
        const applied = await applyMediaReconcile([payload]);
        const updatedReportItem = applied.result.items?.find((row) => row.mediaId === item.mediaId) ?? item;
        const sourceId = applied.result.project?.mediaLibrary?.items?.find((row) => row.id === item.mediaId)?.omnimuxSource?.id;
        const hydrated = await hydrateProjectMediaFromHost({
          projectId: report.projectId,
          mediaId: item.mediaId,
          sourceId,
          name: updatedReportItem.name,
          type: updatedReportItem.type,
          currentSha256: updatedReportItem.currentSha256,
          canonicalHandle: updatedReportItem.canonicalHandle,
          // Explicit drift adoption / upstream rebind permits new content digest while preserving mediaId and clips.
          restorePlaceholder: false,
          signal: controller.signal,
          isCurrent: isCurrentSession,
        });
        if (!hydrated.success) {
          setItemError(item.mediaId, hydrated.error || t("Could not bind the selected upstream media."));
          return;
        }
        requestRefresh();
      } catch (error) {
        if (controller.signal.aborted) return;
        setItemError(item.mediaId, error instanceof Error ? error.message : t("Could not bind the selected upstream media."));
      } finally {
        releaseBusyKey(item.mediaId);
      }
    },
    [applyMediaReconcile, report, selectedCandidates, acquireBusyKey, releaseBusyKey, requestRefresh, isCurrentSession, setItemError, t],
  );

  const runImportUpstream = useCallback(
    async (upstream: UnimportedUpstream) => {
      if (!applyMediaReconcile || !report) return;
      const key = `import:${candidateKey(upstream.sourceNodeId, upstream.outputIndex)}`;
      if (!acquireBusyKey(key)) return;
      const controller = opsAbortRef.current ?? new AbortController();
      opsAbortRef.current = controller;
      setItemError(key, null);
      try {
        const applied = await applyMediaReconcile([
          { action: "import_upstream", sourceNodeId: upstream.sourceNodeId, outputIndex: upstream.outputIndex },
        ]);
        const importedId = applied.result.importedMediaIds?.[0];
        const hostItem = importedId
          ? applied.result.project?.mediaLibrary?.items?.find((row) => row.id === importedId)
          : undefined;
        const reportEntry = importedId
          ? applied.result.items?.find((row) => row.mediaId === importedId)
          : undefined;
        if (!importedId || !hostItem) {
          setItemError(key, t("Could not import the upstream media."));
          return;
        }
        ensureHostPlaceholderInStore(hostItem, isCurrentSession);
        const hydrated = await hydrateProjectMediaFromHost({
          projectId: report.projectId,
          mediaId: importedId,
          sourceId: hostItem.omnimuxSource?.id,
          name: reportEntry?.name ?? upstream.name,
          type: reportEntry?.type ?? upstream.materialType,
          currentSha256: reportEntry?.currentSha256 ?? upstream.currentSha256,
          canonicalHandle: reportEntry?.canonicalHandle ?? upstream.canonicalHandle,
          restorePlaceholder: true,
          signal: controller.signal,
          isCurrent: isCurrentSession,
        });
        if (!hydrated.success) {
          setItemError(key, hydrated.error || t("Could not import the upstream media."));
          return;
        }
        requestRefresh();
      } catch (error) {
        if (controller.signal.aborted) return;
        setItemError(key, error instanceof Error ? error.message : t("Could not import the upstream media."));
      } finally {
        releaseBusyKey(key);
      }
    },
    [applyMediaReconcile, report, acquireBusyKey, releaseBusyKey, requestRefresh, isCurrentSession, setItemError, t],
  );

  const stateBadge = (item: ReconcileItemReport) => {
    switch (item.reconcileState) {
      case "online_exact":
        return { label: t("Ready to restore"), tone: "info" as const };
      case "legacy_unsigned_exact":
        return { label: t("Auto-recoverable"), tone: "info" as const };
      case "source_drifted":
        return { label: t("Upstream updated"), tone: "warn" as const };
      case "legacy_ambiguous":
        return { label: t("Multiple candidates"), tone: "warn" as const };
      default:
        return { label: t("Source missing"), tone: "warn" as const };
    }
  };

  const unimportedCount = report?.unimportedUpstreams.length ?? 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        hideCloseButton
        aria-describedby={undefined}
        className="clip-relink-dialog absolute flex max-w-none flex-col gap-0 overflow-hidden p-0"
        data-testid="canvas-relink-dialog"
        style={style}
        onCloseAutoFocus={(event) => {
          if (!restoreFocus) return;
          event.preventDefault();
          restoreFocus();
        }}
      >
        <div className="clip-relink-header">
          <div className="clip-relink-header-text">
            <DialogTitle>{t("Sync & Relink from Canvas")}</DialogTitle>
          </div>
          <DialogClose asChild>
            <IconButton aria-label={t("Close")} size="sm">
              <X size={16} />
            </IconButton>
          </DialogClose>
        </div>

        {report && (
          <div className="clip-relink-summary">
            <div className="clip-relink-summary-text">
              <span>{t("Online {0}", [classified.online.length])}</span>
              {classified.autoRecoverable.length > 0 && (
                <span>{t("Recoverable {0}", [classified.autoRecoverable.length])}</span>
              )}
              {classified.driftedCount > 0 && (
                <span>{t("Updated {0}", [classified.driftedCount])}</span>
              )}
              {classified.manualCount > 0 && (
                <span>{t("Needs choice {0}", [classified.manualCount])}</span>
              )}
              {unimportedCount > 0 && (
                <span>{t("New upstream {0}", [unimportedCount])}</span>
              )}
            </div>
            <div className="clip-relink-actions">
              <Button
                size="xs"
                variant="outline"
                disabled={busyKeys.size > 0 || isRefreshing}
                leadingIcon={
                  <RefreshCw
                    size={12}
                    className={isRefreshing ? "clip-relink-refresh-icon is-spinning" : "clip-relink-refresh-icon"}
                    aria-hidden="true"
                  />
                }
                onClick={() => setReloadTick((n) => n + 1)}
              >
                {t("Refresh")}
              </Button>
              {classified.autoRecoverable.length > 0 && (
                <Button
                  size="xs"
                  variant="primary"
                  disabled={busyKeys.size > 0 || isRefreshing}
                  onClick={() => void runAutoRecoverAll()}
                >
                  {busyKeys.has("__auto__")
                    ? t("Restoring…")
                    : t("Auto-recover ({0})", [classified.autoRecoverable.length])}
                </Button>
              )}
            </div>
          </div>
        )}

        <div className="clip-relink-body" aria-busy={isRefreshing}>
          {loadState.status === "loading" && !report ? (
            <div className="clip-relink-message" role="status">
              <RefreshCw size={14} className="clip-relink-refresh-icon is-spinning" aria-hidden="true" />
              <span>{t("Inspecting canvas upstream sources…")}</span>
            </div>
          ) : loadState.status === "error" ? (
            <div className="clip-relink-message">
              <span role="alert">{loadState.message}</span>
              <Button size="sm" variant="secondary" onClick={() => setReloadTick((n) => n + 1)}>
                {t("Retry")}
              </Button>
            </div>
          ) : (
            <>
              {classified.actionable.length === 0 && unimportedCount === 0 && classified.online.length === 0 ? (
                <div className="clip-relink-message">
                  <span>{t("No media items in this project yet.")}</span>
                </div>
              ) : null}

              {classified.actionable.length > 0 && (
                <>
                  <div className="clip-relink-section-title">
                    {t("Needs attention ({0})", [classified.actionable.length])}
                  </div>
                  {classified.actionable.map((item) => {
                    const badge = stateBadge(item);
                    const isRowBusy = busyKeys.has(item.mediaId);
                    const isBusy = busyKeys.has("__auto__") || isRowBusy;
                    const rowError = rowErrors[item.mediaId];
                    const matchingCandidates = (
                      item.candidates && item.candidates.length > 0
                        ? item.candidates
                        : report?.upstreamSources ?? []
                    ).filter((cand) => cand.materialType === item.type);
                    const chosenKey = selectedCandidates[item.mediaId] ?? "";

                    return (
                      <div
                        key={item.mediaId}
                        className="clip-relink-row"
                        data-focused={focusedMediaId === item.mediaId ? "true" : undefined}
                        data-reconcile-state={item.reconcileState}
                      >
                        <div className="clip-relink-row-head">
                          <div className="clip-relink-row-info">
                            <div className="clip-relink-row-title" title={item.name}>
                              {item.name}
                            </div>
                          </div>
                          <span className="clip-relink-pill" data-tone={badge.tone}>
                            {badge.label}
                          </span>
                        </div>

                        {(item.reconcileState === "legacy_unsigned_exact" ||
                          item.reconcileState === "online_exact") && (
                          <div className="clip-relink-actions">
                            <Button
                              size="xs"
                              variant="primary"
                              disabled={isBusy}
                              onClick={() => void runRecoverItem(item)}
                            >
                              {isRowBusy ? t("Restoring…") : t("Restore media")}
                            </Button>
                          </div>
                        )}

                        {item.reconcileState === "source_drifted" && (
                          <div className="clip-relink-actions">
                            <Button
                              size="xs"
                              variant="primary"
                              disabled={isBusy}
                              onClick={() => void runBindUpstream(item, "accept_drift")}
                            >
                              {isRowBusy ? t("Updating…") : t("Use latest canvas version")}
                            </Button>
                            {onRequestAssetLibraryRelink && (
                              <Button
                                size="xs"
                                variant="secondary"
                                disabled={isBusy}
                                onClick={() =>
                                  onRequestAssetLibraryRelink({
                                    mediaId: item.mediaId,
                                    name: item.name,
                                    type: item.type,
                                  })
                                }
                              >
                                {t("Replace from Assets…")}
                              </Button>
                            )}
                          </div>
                        )}

                        {(item.reconcileState === "legacy_ambiguous" ||
                          item.reconcileState === "missing_unlinked") && (
                          <>
                            {matchingCandidates.length > 0 && (
                              <div className="clip-relink-candidates" role="radiogroup" aria-label={item.name}>
                                {matchingCandidates.map((cand) => {
                                  const key = candidateKey(cand.sourceNodeId, cand.outputIndex ?? 0);
                                  const selected = chosenKey === key;
                                  const metaParts = [
                                    formatDurationMs(cand.durationMs),
                                  ].filter(Boolean);
                                  return (
                                    <label
                                      key={key}
                                      className="clip-relink-candidate"
                                      data-selected={selected ? "true" : "false"}
                                    >
                                      <span className="clip-relink-candidate-label">
                                        <input
                                          type="radio"
                                          name={`relink-cand-${item.mediaId}`}
                                          checked={selected}
                                          disabled={isBusy}
                                          onChange={() =>
                                            setSelectedCandidates((prev) => ({
                                              ...prev,
                                              [item.mediaId]: key,
                                            }))
                                          }
                                        />
                                        <span>{cand.name || cand.sourceNodeId}</span>
                                      </span>
                                      {metaParts.length > 0 && (
                                        <span className="clip-relink-candidate-meta">
                                          {metaParts.map((part) => (
                                            <span key={part}>{part}</span>
                                          ))}
                                        </span>
                                      )}
                                    </label>
                                  );
                                })}
                              </div>
                            )}
                            <div className="clip-relink-actions">
                              {matchingCandidates.length > 0 && (
                                <Button
                                  size="xs"
                                  variant="primary"
                                  disabled={isBusy || !chosenKey}
                                  onClick={() => void runBindUpstream(item, "rebind_upstream", chosenKey)}
                                >
                                  {isRowBusy ? t("Binding…") : t("Bind selected upstream")}
                                </Button>
                              )}
                              {onRequestAssetLibraryRelink && (
                                <Button
                                  size="xs"
                                  variant="secondary"
                                  disabled={isBusy}
                                  onClick={() =>
                                    onRequestAssetLibraryRelink({
                                      mediaId: item.mediaId,
                                      name: item.name,
                                      type: item.type,
                                    })
                                  }
                                >
                                  {t("Replace from Assets…")}
                                </Button>
                              )}
                            </div>
                          </>
                        )}

                        {rowError && (
                          <p className="clip-relink-row-error" role="alert">
                            {rowError}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </>
              )}

              {report && report.unimportedUpstreams.length > 0 && (
                <>
                  <div className="clip-relink-section-title">
                    {t("New upstream canvas media ({0})", [report.unimportedUpstreams.length])}
                  </div>
                  {report.unimportedUpstreams.map((upstream) => {
                    const key = `import:${candidateKey(upstream.sourceNodeId, upstream.outputIndex)}`;
                    const metaParts = [
                      formatDurationMs(upstream.durationMs),
                    ].filter(Boolean);
                    return (
                      <div key={key} className="clip-relink-row clip-relink-upstream-row" data-upstream-row="true">
                        <div className="clip-relink-row-head">
                          <div className="clip-relink-row-info">
                            <div className="clip-relink-row-title" title={upstream.name}>
                              {upstream.name}
                            </div>
                            {metaParts.length > 0 && (
                              <div className="clip-relink-row-meta">
                                {metaParts.map((part) => (
                                  <span key={part}>{part}</span>
                                ))}
                              </div>
                            )}
                          </div>
                          <Button
                            size="xs"
                            variant="primary"
                            disabled={busyKeys.has("__auto__") || busyKeys.has(key)}
                            onClick={() => void runImportUpstream(upstream)}
                          >
                            {busyKeys.has(key) ? t("Importing…") : t("Import to pool")}
                          </Button>
                        </div>
                        {rowErrors[key] && (
                          <p className="clip-relink-row-error" role="alert">
                            {rowErrors[key]}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </>
              )}

              {classified.online.length > 0 && (
                <>
                  <div className="clip-relink-section-title">
                    {t("Online media ({0})", [classified.online.length])}
                  </div>
                  {classified.online.map((item) => (
                    <div key={item.mediaId} className="clip-relink-row" data-reconcile-state="online_exact">
                      <div className="clip-relink-row-head">
                        <div className="clip-relink-row-info">
                          <div className="clip-relink-row-title" title={item.name}>
                            {item.name}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </div>

        <div className="clip-relink-footer">
          <div className="clip-relink-actions">
            {onFallbackLocalFolder && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busyKeys.size > 0}
                leadingIcon={<FolderOpen size={13} />}
                onClick={() => {
                  onClose();
                  onFallbackLocalFolder();
                }}
              >
                {t("From local folder…")}
              </Button>
            )}
            <DialogClose asChild>
              <Button size="sm" variant="primary">
                {t("Done")}
              </Button>
            </DialogClose>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
