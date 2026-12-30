import { Gauge, LoaderCircle } from "@/icons/lucide-compat";
import { Button } from "@openreel/ui";
import { usePreviewProxyStore } from "../../../stores/preview-proxy-store";
import { toggleProxies } from "../../../services/proxy-ingest";
import { toast } from "../../../stores/notification-store";
import { clipNow, useClipT } from "../../../../../i18n/index.js";
import { ClipTooltip } from "../../../../../theme/ClipTooltip.jsx";

/** Toggle Proxies (Shift+P): decode proxies for preview/scrub/playback, or the full-resolution media. */
export function toggleProxiesWithFeedback(): void {
  const on = toggleProxies();
  toast.info(
    on ? clipNow()("Proxies on") : clipNow()("Proxies off"),
    on ? clipNow()("Preview uses proxies where they exist. Export always uses full resolution.") : clipNow()("Preview decodes the full-resolution media."),
  );
}

/** Program monitor header button for Toggle Proxies. */
export function ProxyToggleButton() {
  const t = useClipT();
  const on = usePreviewProxyStore((state) => state.proxiesOn);
  const ready = usePreviewProxyStore((state) => Object.values(state.entries).filter((entry) => entry.status === "ready").length);
  const busy = usePreviewProxyStore((state) => Object.values(state.entries).some((entry) => entry.status === "queued" || entry.status === "encoding"));
  const modeText = on ? t("preview is using proxies") : t("preview is using full-resolution media");
  const readyText = ready ? t(", {0} ready", [ready]) : "";
  const tooltipLabel = t("Toggle proxies (Shift+P): {0}{1}. Exports always use full resolution.", [modeText, readyText]);
  return (
    <ClipTooltip label={tooltipLabel} side="bottom" wrapTrigger>
      <Button
        variant={on ? "secondary" : "ghost"}
        aria-label={t("Toggle proxies")}
        aria-pressed={on}
        data-testid="toggle-proxies"
        data-proxy-busy={busy ? "true" : undefined}
        onClick={toggleProxiesWithFeedback}
        className={`workspace-preview-guides relative h-7 w-7 p-0 ${on ? "text-accent bg-accent-soft" : ""}`}
      >
        {busy ? <LoaderCircle size={14} className="animate-spin" aria-hidden /> : <Gauge size={14} aria-hidden />}
        {ready > 0 && <span aria-hidden className={`absolute right-0.5 top-0.5 size-1.5 rounded-full ${on ? "bg-accent" : "bg-fg-muted"}`} />}
      </Button>
    </ClipTooltip>
  );
}
