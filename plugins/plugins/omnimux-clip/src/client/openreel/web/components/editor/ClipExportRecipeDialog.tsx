import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@openreel/ui";
import { useClipT } from "../../../../i18n/index.js";
import { useClipEditorActions } from "../../../../live/EditorSeat.jsx";
import { CLIP_API_PREFIX } from "../../../../host/projectApi.js";

interface RecipeSummaryRow {
  assetId: string;
  name: string;
  etag?: string;
}

interface ExtractStats {
  segmentCount: number;
  slotCount: number;
  checkCount: number;
  durationSec: number;
  aspect: string;
}

interface ExtractPreviewResponse {
  recipe?: { name?: string; summary?: string };
  stats?: ExtractStats;
  warnings?: string[];
  code?: string;
  error?: string;
  message?: string;
}

function formatApiError(data: { code?: string; error?: string; message?: string } | null, t: (k: string, args?: unknown[]) => string) {
  const code = data?.code || data?.error || "";
  if (code === "recipe-extract-empty") return t("Add clips to the timeline before saving a recipe.");
  if (code === "recipe-conflict") return t("This recipe changed or duplicates an existing name. Review your choice and try again.");
  if (code === "asset-library-unavailable") return t("Asset library service is currently unavailable.");
  return data?.message || t("Could not export recipe from timeline.");
}

export function ClipExportRecipeDialog({
  isOpen,
  onClose,
  projectId,
  defaultProjectName,
}: {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  defaultProjectName?: string;
}) {
  const t = useClipT();
  const { flushProject } = useClipEditorActions();
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<"create" | "update">("create");
  const [existingRecipes, setExistingRecipes] = useState<RecipeSummaryRow[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState("");
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [stats, setStats] = useState<ExtractStats | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState("");
  const [savedName, setSavedName] = useState("");

  const selectedTarget = useMemo(
    () => existingRecipes.find((item) => item.assetId === selectedAssetId) ?? null,
    [existingRecipes, selectedAssetId],
  );

  useEffect(() => {
    if (!isOpen || !projectId) return;
    let canceled = false;
    setLoadingPreview(true);
    setSaving(false);
    setErrorMsg("");
    setSavedName("");
    setWarnings([]);
    setStats(null);
    setMode("create");
    setName((defaultProjectName || "").slice(0, 40));
    setSummary("");

    void (async () => {
      try {
        if (typeof flushProject === "function") {
          await flushProject().catch(() => {});
        }
        const [previewRes, listRes] = await Promise.all([
          fetch(`${CLIP_API_PREFIX}/projects/${encodeURIComponent(projectId)}/export-recipe`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dryRun: true }),
          }),
          fetch(`${CLIP_API_PREFIX}/recipes?limit=50`, { credentials: "include" }),
        ]);

        if (canceled) return;
        const previewJson = (await previewRes.json().catch(() => ({}))) as ExtractPreviewResponse;
        if (listRes.ok) {
          const listJson = (await listRes.json().catch(() => ({}))) as { recipes?: RecipeSummaryRow[] };
          const validRows = (listJson.recipes || []).filter((item) => item.assetId && item.name && item.etag);
          setExistingRecipes(validRows);
          if (validRows.length > 0) setSelectedAssetId(validRows[0].assetId);
        }

        if (!previewRes.ok) {
          setErrorMsg(formatApiError(previewJson, t));
          return;
        }
        if (previewJson.stats) setStats(previewJson.stats);
        if (Array.isArray(previewJson.warnings)) setWarnings(previewJson.warnings);
        setName(String(previewJson.recipe?.name || defaultProjectName || "").slice(0, 40));
        setSummary(String(previewJson.recipe?.summary || ""));
      } catch {
        if (!canceled) setErrorMsg(t("Could not export recipe from timeline."));
      } finally {
        if (!canceled) setLoadingPreview(false);
      }
    })();

    return () => {
      canceled = true;
    };
  }, [isOpen, projectId, defaultProjectName, flushProject, t]);

  const effectiveName = mode === "update" && selectedTarget ? selectedTarget.name : name.trim();
  const canSubmit = !loadingPreview && !saving && Boolean(stats) && effectiveName.length > 0 && (mode === "create" || Boolean(selectedTarget?.etag));

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    setErrorMsg("");
    try {
      if (typeof flushProject === "function") {
        await flushProject().catch(() => {});
      }
      const payload: Record<string, unknown> = {
        name: effectiveName,
        summary: summary.trim() || undefined,
      };
      if (mode === "update" && selectedTarget) {
        payload.assetId = selectedTarget.assetId;
        payload.expectedEtag = selectedTarget.etag;
      }
      const res = await fetch(`${CLIP_API_PREFIX}/projects/${encodeURIComponent(projectId)}/export-recipe`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as { name?: string; code?: string; error?: string; message?: string };
      if (!res.ok) {
        setErrorMsg(formatApiError(json, t));
        return;
      }
      setSavedName(json.name || effectiveName);
    } catch {
      setErrorMsg(t("Could not export recipe from timeline."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-w-md bg-bg-1 text-fg border-border" data-testid="clip-export-recipe-dialog">
        <DialogHeader>
          <DialogTitle>{t("Save timeline as recipe")}</DialogTitle>
          <DialogDescription>
            {t("Extract segments, replaceable slots, and checks into a reusable recipe asset.")}
          </DialogDescription>
        </DialogHeader>

        {loadingPreview ? (
          <div className="py-6 text-center text-xs text-fg-2">{t("Extracting timeline structure...")}</div>
        ) : savedName ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-bg-2 p-3 text-xs text-fg" data-testid="export-recipe-saved">
              {t("Recipe saved as \"{0}\". You can reference it with @ in chat.", [savedName])}
            </div>
            <DialogFooter>
              <Button type="button" onClick={onClose}>{t("Done")}</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSave} className="space-y-3">
            {stats && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-testid="export-recipe-stats">
                <div className="rounded-md border border-border bg-bg-2 px-2.5 py-2">
                  <div className="text-xs font-semibold text-fg">{stats.aspect}</div>
                  <div className="text-[11px] text-fg-3">{t("Aspect")}</div>
                </div>
                <div className="rounded-md border border-border bg-bg-2 px-2.5 py-2">
                  <div className="text-xs font-semibold text-fg">{stats.durationSec}s</div>
                  <div className="text-[11px] text-fg-3">{t("Duration")}</div>
                </div>
                <div className="rounded-md border border-border bg-bg-2 px-2.5 py-2">
                  <div className="text-xs font-semibold text-fg">{stats.segmentCount}</div>
                  <div className="text-[11px] text-fg-3">{t("Segments")}</div>
                </div>
                <div className="rounded-md border border-border bg-bg-2 px-2.5 py-2">
                  <div className="text-xs font-semibold text-fg">{stats.slotCount}</div>
                  <div className="text-[11px] text-fg-3">{t("Slots")}</div>
                </div>
              </div>
            )}

            {existingRecipes.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="export-recipe-mode" className="text-xs text-fg-2">{t("Save mode")}</Label>
                <select
                  id="export-recipe-mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value === "update" ? "update" : "create")}
                  className="h-8 w-full rounded-md border border-border bg-bg-2 px-2 text-xs text-fg"
                >
                  <option value="create">{t("Create new recipe")}</option>
                  <option value="update">{t("Update existing recipe")}</option>
                </select>
              </div>
            )}

            {mode === "update" && existingRecipes.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="export-recipe-target" className="text-xs text-fg-2">{t("Target recipe")}</Label>
                <select
                  id="export-recipe-target"
                  value={selectedAssetId}
                  onChange={(e) => setSelectedAssetId(e.target.value)}
                  className="h-8 w-full rounded-md border border-border bg-bg-2 px-2 text-xs text-fg"
                >
                  {existingRecipes.map((item) => (
                    <option key={item.assetId} value={item.assetId}>{item.name}</option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="export-recipe-name" className="text-xs text-fg-2">{t("Recipe name")}</Label>
              <Input
                id="export-recipe-name"
                value={effectiveName}
                maxLength={40}
                disabled={mode === "update"}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="export-recipe-summary" className="text-xs text-fg-2">{t("Summary")}</Label>
              <textarea
                id="export-recipe-summary"
                rows={2}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                className="w-full rounded-md border border-border bg-bg-2 px-2.5 py-1.5 text-xs text-fg focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            {warnings.length > 0 && (
              <div className="rounded-md border border-border bg-bg-2 px-3 py-2 text-[11px] text-status-warning space-y-1" data-testid="export-recipe-warnings">
                {warnings.map((w, idx) => (
                  <div key={idx}>{w}</div>
                ))}
              </div>
            )}

            {errorMsg && (
              <p role="alert" className="rounded-md border border-border bg-bg-2 px-3 py-2 text-xs text-status-error" data-testid="export-recipe-error">
                {errorMsg}
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
              <Button type="submit" disabled={!canSubmit}>{saving ? t("Saving...") : t("Save recipe")}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
