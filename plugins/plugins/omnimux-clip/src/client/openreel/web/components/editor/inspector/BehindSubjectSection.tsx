import React, { useCallback, useState, useEffect, useRef } from "react";
import { backgroundTasks } from "@openreel/core/tasks/task-registry";
import { createProjectTaskGuard } from "../../../services/project-task-guard";

import { Loader2 } from "@/icons/lucide-compat";
import { InspectorToggle } from "./shell/InspectorControls";
import { useEngineStore } from "../../../stores/engine-store";
import { useProjectStore } from "../../../stores/project-store";
import { getPersonSegmentationEngine } from "@openreel/core";
import { useClipT } from "../../../../../i18n/index.js";

interface BehindSubjectSectionProps {
  clipId: string;
}

export const BehindSubjectSection: React.FC<BehindSubjectSectionProps> = ({
  clipId,
}) => {
  const t = useClipT();
  const getTitleEngine = useEngineStore((state) => state.getTitleEngine);
  const updateTextBehindSubject = useProjectStore(
    (state) => state.updateTextBehindSubject,
  );
  const modifiedAt = useProjectStore((state) => state.project.modifiedAt);
  const [isLoading, setIsLoading] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const clipIdRef = useRef(clipId);
  clipIdRef.current = clipId;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const engine = getTitleEngine();
    const textClip = engine?.getTextClip(clipId);
    setEnabled(textClip?.behindSubject ?? false);
  }, [clipId, getTitleEngine, modifiedAt]);

  const handleToggle = useCallback(
    async (checked: boolean) => {
      const engine = getTitleEngine();
      if (!engine) return;

      setError(null);
      setEnabled(checked);

      if (!checked) {
        updateTextBehindSubject(clipId, false);
        return;
      }

      const segEngine = getPersonSegmentationEngine();
      if (!segEngine.isInitialized()) {
        const guard = createProjectTaskGuard();
        const expectedClipId = clipId;
        setIsLoading(true);
        try {
          await backgroundTasks.track(
            {
              id: `behind-subject:${guard.projectId}:${expectedClipId}`,
              kind: "analysis",
              source: "behind-subject",
              title: t("Place Behind Subject"),
            },
            async (ctx) => {
              await segEngine.initialize();
              guard.assertSameProject();
              if (ctx.signal.aborted) throw new DOMException("Cancelled", "AbortError");
            },
          );
          if (!mountedRef.current || !guard.isSameProject() || clipIdRef.current !== expectedClipId) return;
        } catch (modelError) {
          if (modelError instanceof DOMException && modelError.name === "AbortError") return;
          console.warn(
            "[BehindSubject] Person model initialization failed:",
            modelError,
          );
          if (mountedRef.current && guard.isSameProject() && clipIdRef.current === expectedClipId) {
            setError("Failed to load AI model. Check your connection.");
            updateTextBehindSubject(clipId, false);
            setEnabled(false);
          }
          return;
        } finally {
          guard.dispose();
          if (mountedRef.current) setIsLoading(false);
        }
      }

      if (mountedRef.current && clipIdRef.current === clipId) {
        updateTextBehindSubject(clipId, true);
      }
    },
    [clipId, getTitleEngine, t, updateTextBehindSubject],
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex flex-1 flex-col gap-0.5">
          <span className="text-[12px] leading-5 text-fg font-normal block">
            {t("Place Behind Subject")}
          </span>
          <span className="text-fg-2 font-normal block text-[9px]">
            {t("Text appears behind people in the video")}
          </span>
        </div>
        {isLoading ? (
          <Loader2 size={14} className="animate-spin text-primary" />
        ) : (
          <InspectorToggle
            ariaLabel="Place Behind Subject"
            checked={enabled}
            onChange={handleToggle}
          />
        )}
      </div>
      {isLoading && (
        <span className="text-fg-2 font-normal text-[9px]">
          {t("Loading AI model...")}
        </span>
      )}
      {error && (
        <span className="font-normal text-[9px] text-red-400">
          {error}
        </span>
      )}
    </div>
  );
};
