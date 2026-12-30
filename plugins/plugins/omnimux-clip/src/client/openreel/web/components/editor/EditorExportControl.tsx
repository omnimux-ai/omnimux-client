import type { CSSProperties } from "react";
import { Button } from "@openreel/ui";
import { Check, RotateCcw, X } from "lucide-react";
import type { ExportRunnerState } from "../../services/export-runner";
import { EditorHeaderIcon } from "./EditorHeaderIcon";
import { useClipT } from "../../../../i18n/index.js";
import { ClipTooltip } from "../../../../theme/ClipTooltip.jsx";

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
        : disabled ? t("Add media or text to the timeline to export") : t("Export");
  const ariaLabel = status === "exporting" ? t("Cancel export")
    : status === "error" ? t("Retry export")
      : status === "complete" ? t("Saved!")
        : t("Export");
  const isDisabled = status === "complete" || (status === "idle" && disabled);
  if (status === "error" && !compact) {
    return (
      <div className="inline-flex min-w-0 items-center gap-1" style={style}>
        <ClipTooltip label={title} side="bottom">
          <Button
            type="button"
            variant={null}
            size={null}
            className="workspace-export"
            data-editor-export-control=""
            data-export-state={status}
            data-tooltip={title}
            aria-label={ariaLabel}
            onClick={retry}
          >
            <RotateCcw className="editor-export-state-icon" aria-hidden />
            <span className="min-w-0 truncate">{t("Retry")}</span>
          </Button>
        </ClipTooltip>
        <ClipTooltip label={t("Dismiss export error")} side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-tooltip={t("Dismiss export error")}
            aria-label={t("Dismiss export error")}
            onClick={onDismissError}
          >
            <X className="editor-export-state-icon" aria-hidden />
          </Button>
        </ClipTooltip>
      </div>
    );
  }
  return (
    <ClipTooltip label={title} side="bottom" disabled={isDisabled}>
      <Button
        type="button"
        variant={null}
        size={null}
        className={compact ? "mobile-editor-export" : "workspace-export"}
        data-editor-export-control=""
        data-export-state={status}
        data-tooltip={title}
        style={style}
        aria-label={ariaLabel}
        disabled={isDisabled}
        onClick={status === "exporting" ? onCancel : status === "error" ? retry : onOpen}
      >
        {status === "idle" ? <>{!compact && <EditorHeaderIcon kind="export" />}<span className="workspace-export-label">{t("Export")}</span></>
          : status === "exporting" ? <><span className="tabular-nums">{Math.round(state.progress)}%</span>{!compact && <X className="editor-export-state-icon" />}</>
            : status === "error" ? <span className="min-w-0 truncate">{t("Retry")}</span>
              : <>{!compact && <Check className="editor-export-state-icon" />}{compact ? t("Saved") : t("Saved!")}</>}
      </Button>
    </ClipTooltip>
  );
}
