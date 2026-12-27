import { useEffect, useRef, useState } from "react";
import type { CaptionTranslationProgress } from "@openreel/core";
import { Button, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@openreel/ui";
import { backgroundTasks } from "@openreel/core/tasks/task-registry";
import { createProjectTaskGuard } from "../../services/project-task-guard";
import { toast } from "../../stores/notification-store";
import { detectTranslator, languageName, makeTranslator, type TranslatorAvailability } from "../../services/caption-translator";
import { translateCaptionTrackCommand } from "../../services/transcript-commands";
import { clipNow, useClipT } from "../../../../i18n/index.js";
import { getHostLocaleSnapshot, useHostLocale } from "../../../../useHostLocale.js";

export const TRANSLATION_LANGUAGES = [
  "en", "es", "fr", "de", "it", "pt", "nl", "sv", "pl", "tr", "ru", "uk", "ar", "hi", "bn", "id", "vi", "th", "ja", "ko", "zh", "zh-Hant",
] as const;

function localeTag(snapshot: string | { active?: string }) {
  return (typeof snapshot === "string" ? snapshot : snapshot?.active ?? "zh").replaceAll("_", "-");
}

interface Props {
  /** Source track id ("" is the default track). */
  trackId: string;
  trackLanguage?: string;
  cueCount: number;
  onTranslated: (trackId: string) => void;
}

/** Translate the active caption track into a new track in another language. */
export function CaptionTranslateSection({ trackId, trackLanguage, cueCount, onTranslated }: Props) {
  const t = useClipT();
  const locale = localeTag(useHostLocale());
  const [target, setTarget] = useState("es");
  const [source, setSource] = useState(trackLanguage ?? "");
  const [availability, setAvailability] = useState<TranslatorAvailability | null>(null);
  const [progress, setProgress] = useState<CaptionTranslationProgress | null>(null);
  const [download, setDownload] = useState<number | null>(null);
  const controller = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const running = progress !== null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controller.current?.abort();
    };
  }, []);

  useEffect(() => setSource(trackLanguage ?? ""), [trackLanguage, trackId]);

  useEffect(() => {
    let live = true;
    setAvailability(null);
    void detectTranslator({ sourceLanguage: source.trim() || undefined, targetLanguage: target }).then((a) => {
      if (live) setAvailability(a);
    });
    return () => {
      live = false;
    };
  }, [source, target]);

  useEffect(() => () => controller.current?.abort(), []);

  const start = async () => {
    if (!availability || availability.engine === null) return;
    const guard = createProjectTaskGuard();
    const abort = new AbortController();
    controller.current = abort;
    setProgress({ done: 0, total: cueCount });
    setDownload(null);
    try {
      const outcome = await backgroundTasks.track(
        {
          id: `caption-translate:${guard.projectId}:${trackId}:${target}`,
          kind: "transcription",
          source: "captions",
          title: t("Caption translation"),
        },
        async (ctx) => {
          const combined = AbortSignal.any([abort.signal, guard.signal, ctx.signal]);
          const translator = makeTranslator((fraction) => {
            if (mountedRef.current && guard.isSameProject() && !combined.aborted) {
              setDownload(fraction);
              ctx.progress(fraction, "Downloading language pack");
            }
          });
          return translateCaptionTrackCommand({
            sourceTrackId: trackId,
            targetLanguage: target,
            translator: { translate: (texts, o) => translator.translate(texts, { ...o, sourceLanguage: o.sourceLanguage ?? (source.trim() || undefined) }) },
            signal: combined,
            onProgress: (p) => {
              if (mountedRef.current && guard.isSameProject() && !combined.aborted) {
                setProgress(p);
                ctx.progress(p.total > 0 ? p.done / p.total : null);
              }
            },
          });
        },
      );
      if (!mountedRef.current || !guard.isSameProject()) return;
      if (outcome.success && outcome.trackId) {
        toast.success(clipNow()("Translated {0} captions to {1}", [outcome.added, languageName(target, localeTag(getHostLocaleSnapshot()))]), clipNow()("The translation is kept out of the picture so languages do not overlap. Use Show this track in the picture to display it. Undo removes the new track."));
        onTranslated(outcome.trackId);
      } else if (outcome.cancelled) {
        toast.info(clipNow()("Translation cancelled"), clipNow()("Nothing was added."));
      } else {
        toast.error(clipNow()("Translation failed"), clipNow()(outcome.message));
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (mountedRef.current && guard.isSameProject()) {
        toast.error(clipNow()("Translation failed"), error instanceof Error ? clipNow()(error.message) : undefined);
      }
    } finally {
      guard.dispose();
      controller.current = null;
      if (mountedRef.current) {
        setProgress(null);
        setDownload(null);
      }
    }
  };

  const unavailable = availability?.state === "unavailable" ? availability.reason : null;
  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <section aria-label={t("Caption translation")} className="space-y-1.5 rounded-md border border-border bg-bg-1 p-2">
      <div className="flex items-center gap-1.5 text-[11px] text-fg-2">
        <Input
          aria-label={t("Source language")}
          placeholder={t("From (en…)")}
          value={source}
          disabled={running}
          onChange={(e) => setSource(e.currentTarget.value)}
          onKeyDown={(e) => e.stopPropagation()}
          className="h-7 w-20 shrink-0 text-[11px]"
        />
        <span aria-hidden>→</span>
        <Select value={target} onValueChange={setTarget} disabled={running}>
          <SelectTrigger aria-label={t("Target language")} className="h-7 min-w-0 flex-1 text-[11px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TRANSLATION_LANGUAGES.map((code) => (
              <SelectItem key={code} value={code}>
                {languageName(code, locale)} ({code})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {unavailable ? (
        <p role="status" data-testid="translate-unavailable" className="text-[11px] text-fg-3">
          {t(unavailable)}
        </p>
      ) : (
        <p className="text-[10px] text-fg-3" data-testid="translate-engine">
          {availability && availability.state !== "unavailable" ? t("Translator: {0} · {1}", [t("Browser"), t(availability.label)]) : t("Checking translators…")}
        </p>
      )}
      {running ? (
        <div className="space-y-1" role="status" aria-live="polite">
          <div className="h-1.5 overflow-hidden rounded-full bg-bg-3" aria-hidden>
            <div className="h-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
          </div>
          <div className="flex items-center justify-between text-[10px] text-fg-3">
            <span data-testid="translate-progress">
              {download !== null && download < 1
                ? t("Downloading language pack {0}%", [Math.round(download * 100)])
                : t("{0} / {1} captions", [progress?.done ?? 0, progress?.total ?? 0])}
            </span>
            <Button type="button" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => controller.current?.abort()}>
              {t("Cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          className="h-7 w-full text-[11px]"
          disabled={!availability || availability.engine === null || target === source.trim() || cueCount === 0}
          onClick={() => void start()}
        >
          {t("Translate to {0}", [languageName(target, locale)])}
        </Button>
      )}
    </section>
  );
}
