import React, { useState, useCallback, useEffect, useRef } from "react";
import { Button } from "@openreel/ui";
import { Card } from "@openreel/ui";

import { Video, Download } from "@/icons/lucide-compat";
import { PropertySlider } from "./shell/PropertySlider";
import { InspectorToggle } from "./shell/InspectorControls";
import type { Clip } from "@openreel/core";
import { getVidstabEngine, type VidstabProgress } from "@openreel/core";
import { backgroundTasks } from "@openreel/core/tasks/task-registry";
import { useProjectStore } from "../../../stores/project-store";
import { createProjectTaskGuard } from "../../../services/project-task-guard";
import { useClipT } from "../../../../../i18n/index.js";

interface StabilizationSectionProps {
  clip: Clip;
}

export const StabilizationSection: React.FC<StabilizationSectionProps> = ({
  clip,
}) => {
  const t = useClipT();
  const { getMediaItem } = useProjectStore();
  const [processing, setProcessing] = useState(false);
  const [stage, setStage] = useState<VidstabProgress["stage"] | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const stabilization = clip.stabilization ?? {
    enabled: false,
    strength: 50,
    cropMode: "auto" as const,
    analyzed: false,
  };

  const vidstabEngine = getVidstabEngine();
  const isStabilized = vidstabEngine.hasStabilized(clip.id);

  const updateStabilization = useCallback(
    (updates: Partial<typeof stabilization>) => {
      const newStabilization = { ...stabilization, ...updates };
      void useProjectStore.getState().executeAction({
        type: "clip/setStabilization",
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        params: { clipId: clip.id, stabilization: newStabilization },
      });
    },
    [clip.id, stabilization],
  );

  const handleStabilize = useCallback(async () => {
    const mediaItem = getMediaItem(clip.mediaId);
    if (!mediaItem?.blob) return;

    const guard = createProjectTaskGuard();
    setProcessing(true);
    setProgress(0);
    setError(null);
    setStage("downloading");

    try {
      await backgroundTasks.track(
        {
          id: `stabilization:${guard.projectId}:${clip.id}`,
          kind: "analysis",
          source: "stabilization",
          title: t("Stabilize"),
        },
        async (ctx) => {
          const update = (p: VidstabProgress) => {
            if (!mountedRef.current || !guard.isSameProject() || ctx.signal.aborted) return;
            setStage(p.stage);
            setProgress(Math.round(p.progress * 100));
            ctx.progress(p.progress, p.stage);
          };
          await vidstabEngine.load(update);
          guard.assertSameProject();
          if (ctx.signal.aborted) throw new DOMException("Cancelled", "AbortError");

          if (mountedRef.current && guard.isSameProject()) {
            setStage("detecting");
            setProgress(0);
          }

          await vidstabEngine.stabilize(
            clip.id,
            mediaItem.blob!,
            {
              strength: stabilization.strength,
              cropMode: stabilization.cropMode,
              analysisInterval: 1,
            },
            update,
            { inPoint: clip.inPoint, outPoint: clip.outPoint },
          );
          guard.assertSameProject();
          if (ctx.signal.aborted) throw new DOMException("Cancelled", "AbortError");
        },
      );
      if (mountedRef.current && guard.isSameProject()) {
        updateStabilization({ enabled: true, analyzed: true });
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("Stabilization failed:", error);
      if (mountedRef.current && guard.isSameProject()) {
        setStage(null);
        setError(error instanceof Error ? error.message : "Stabilization failed");
      }
    } finally {
      guard.dispose();
      if (mountedRef.current) {
        setProcessing(false);
        setStage(null);
      }
    }
  }, [
    clip.id,
    clip.mediaId,
    clip.inPoint,
    clip.outPoint,
    getMediaItem,
    vidstabEngine,
    stabilization.strength,
    stabilization.cropMode,
    t,
    updateStabilization,
  ]);

  const handleToggle = useCallback(
    (enabled: boolean) => {
      if (enabled && !isStabilized) {
        handleStabilize();
        return;
      }
      updateStabilization({ enabled });
    },
    [isStabilized, handleStabilize, updateStabilization],
  );

  const handleStrengthChange = useCallback(
    (value: number[]) => {
      const strength = value[0];
      if (isStabilized) {
        vidstabEngine.removeStabilized(clip.id);
        updateStabilization({
          strength,
          analyzed: false,
          enabled: false,
        });
        return;
      }
      updateStabilization({ strength });
    },
    [clip.id, isStabilized, vidstabEngine, updateStabilization],
  );

  const stageLabel = (() => {
    switch (stage) {
      case "downloading":
        return "Downloading stabilization engine...";
      case "detecting":
        return "Analyzing motion...";
      case "stabilizing":
        return "Stabilizing video...";
      default:
        return "";
    }
  })();

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-fg font-normal flex items-center gap-2 text-sm">
          <Video className="h-4 w-4" />
          {t("Stabilize")}
        </span>
        <InspectorToggle
          ariaLabel="Enable stabilization"
          checked={stabilization.enabled && isStabilized}
          onChange={handleToggle}
          isDisabled={processing}
        />
      </div>

      <PropertySlider
        label={t("Strength")}
        value={stabilization.strength}
        min={10}
        max={100}
        step={5}
        onChange={(value: number) => handleStrengthChange([value])}
        isDisabled={processing}
        formatValue={(value) => `${Math.round(value)}%`}
      />

      {!vidstabEngine.isLoaded() && !processing && !isStabilized && (
        <Card className="min-w-0 rounded-[7px] shadow-none text-fg p-2 flex items-center gap-2 border border-border/60 bg-muted/40"
        >
          <Download className="h-3.5 w-3.5 shrink-0" />
          <span className="text-fg-2 font-normal text-[11px]">
            {t("First use requires a one-time download (~65 MB)")}
          </span>
        </Card>
      )}

      {processing && stage && (
        <Card className="min-w-0 rounded-[7px] border shadow-none border-transparent bg-bg-2 text-fg p-2 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-fg-2 font-normal text-xs">
              {stageLabel}
            </span>
            <span className="text-fg-2 font-normal text-xs">
              {progress}%
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
        </Card>
      )}

      {error && !processing && (
        <Card className="min-w-0 rounded-[7px] shadow-none text-fg p-2 border border-destructive/50 bg-destructive/10">
          <span className="font-normal text-[11px] text-destructive">
          {error}
          </span>
        </Card>
      )}

      {isStabilized && !processing && (
        <Button onClick={handleStabilize} type="button" aria-label={t("Re-stabilize")} className="inline-flex min-w-0 items-center gap-1.5 rounded-[7px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 h-7 px-2.5 text-[12px] border border-border bg-bg-2 text-fg-2 hover:bg-bg-3 hover:text-fg w-full justify-center">
          <span className="truncate">{t("Re-stabilize")}</span>
        </Button>
      )}
    </div>
  );
};
