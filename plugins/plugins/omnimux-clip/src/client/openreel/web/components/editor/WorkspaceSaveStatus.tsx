import { useEffect, useState } from "react";
import { CloudOff, LoaderCircle } from "lucide-react";
import { EditorHeaderIcon } from "./EditorHeaderIcon";
import { autoSaveManager } from "../../services/auto-save";
import { useProjectStore } from "../../stores/project-store";
import { useSettingsStore } from "../../stores/settings-store";
import { useClipT } from "../../../../i18n/index.js";
import { ClipTooltip } from "../../../../theme/ClipTooltip.jsx";

export function WorkspaceSaveStatus() {
  const t = useClipT();
  const enabled = useSettingsStore((s) => s.autoSave);
  const [status, setStatus] = useState<"saved" | "pending" | "error">(() =>
    autoSaveManager.hasUnsavedChanges(
      useProjectStore.getState().getFullProject(),
    )
      ? "pending"
      : "saved",
  );
  useEffect(() => {
    const unsubscribe = useProjectStore.subscribe((state, previous) => {
      if (state.project !== previous.project) setStatus("pending");
    });
    const saved = () => setStatus("saved");
    const failed = () => setStatus("error");
    autoSaveManager.on("saved", saved);
    autoSaveManager.on("error", failed);
    return () => {
      unsubscribe();
      autoSaveManager.off("saved", saved);
      autoSaveManager.off("error", failed);
    };
  }, []);
  const label =
    status === "error"
      ? "Save failed"
      : status === "pending"
        ? enabled
          ? "Saving…"
          : "Unsaved"
        : "Saved";
  const statusText = t(label);
  const detailText = enabled
    ? t("Projects are saved locally on this device")
    : t("Auto-save is off");
  const isZh = statusText !== label;
  const tooltipText =
    status === "error"
      ? statusText
      : isZh
        ? `${statusText}（${detailText}）`
        : `${statusText} (${detailText})`;
  return (
    <ClipTooltip label={tooltipText} side="bottom">
      <span
        role="status"
        data-save-status={status}
        data-tooltip={tooltipText}
        aria-label={statusText}
        tabIndex={0}
        className="workspace-project-meta workspace-saved"
      >
        {status === "error" ? (
          <CloudOff aria-hidden="true" />
        ) : status === "pending" && enabled ? (
          <LoaderCircle className="animate-spin" aria-hidden="true" />
        ) : (
          <EditorHeaderIcon kind="saved" />
        )}
        <span className="workspace-saved-label">{statusText}</span>
      </span>
    </ClipTooltip>
  );
}
