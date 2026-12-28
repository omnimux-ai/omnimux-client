import type { CSSProperties } from "react";
import { Button } from "@openreel/ui";
import { Check, RotateCcw, X } from "lucide-react";
import type { ExportRunnerState } from "../../services/export-runner";
import { EditorHeaderIcon } from "./EditorHeaderIcon";
import { useClipT } from "../../../../i18n/index.js";

export function EditorExportControl({ state, disabled, compact = false, style, onOpen, onCancel, onDismissError }: {
  state: ExportRunnerState;
  disabled: boolean;
  compact?: boolean;
  style?: CSSProperties;
  onOpen: () => void;
  onCancel: () => void;
  onDismissError: () => void;
}) {
  const t = useClipT();
  const status = state.isExporting ? "exporting" : state.error ? "error" : state.complete ? "complete" : "idle";
  const retry = () => { onDismissError(); onOpen(); };
  const title = status === "error" ? t(state.error!)
    : status === "exporting" ? t("Cancel export ({0}%)", [Math.round(state.progress)])
      : status === "complete" ? t("Export saved")
        : disabled ? t("Add media or text to the timeline to export") : t("Choose export settings");
  if (status === "error" && !compact) {
    return (
      <div className="inline-flex min-w-0 items-center gap-1" style={style}>
        <Button
          type="button"
          variant={null}
          size={null}
          className="workspace-export"
          data-editor-export-control=""
          data-export-state={status}
          title={title}
          aria-label={t("Retry export")}
          onClick={retry}
        >
          <RotateCcw className="editor-export-state-icon" aria-hidden />
          <span className="min-w-0 truncate">{t("Retry")}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title={t("Dismiss export error")}
          aria-label={t("Dismiss export error")}
          onClick={onDismissError}
        >
          <X className="editor-export-state-icon" aria-hidden />
        </Button>
      </div>
    );
  }
  return <Button
    type="button"
    variant={null}
    size={null}
    className={compact ? "mobile-editor-export" : "workspace-export"}
    data-editor-export-control=""
    data-export-state={status}
    style={style}
    title={title}
    aria-label={status === "exporting" ? t("Cancel export") : status === "error" ? t("Retry export") : undefined}
    disabled={status === "complete" || (status === "idle" && disabled)}
    onClick={status === "exporting" ? onCancel : status === "error" ? retry : onOpen}
  >
    {status === "idle" ? <>{!compact && <EditorHeaderIcon kind="export" />}{t("Export")}</>
      : status === "exporting" ? <><span className="tabular-nums">{Math.round(state.progress)}%</span>{!compact && <X className="editor-export-state-icon" />}</>
        : status === "error" ? <span className="min-w-0 truncate">{t("Retry")}</span>
          : <>{!compact && <Check className="editor-export-state-icon" />}{compact ? t("Saved") : t("Saved!")}</>}
  </Button>;
}
