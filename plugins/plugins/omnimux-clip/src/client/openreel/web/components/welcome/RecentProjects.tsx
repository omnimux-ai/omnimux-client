import React, { useState, useEffect, useCallback } from "react";
import { Clock, Trash2, Film } from "@/icons/lucide-compat";

import { Button } from "@openreel/ui";

import {
  autoSaveManager,
  checkForRecovery,
  type AutoSaveMetadata,
} from "../../services/auto-save";
import { useProjectStore } from "../../stores/project-store";
import { useAnalytics, AnalyticsEvents } from "../../hooks/useAnalytics";
import { useClipT } from "../../../../i18n/index.js";

const isDesktop =
  typeof window !== "undefined" && window.openreel?.platform === "desktop";

interface RecentProject {
  id: string;
  saveId: string;
  name: string;
  lastModified: number;
}

interface RecentProjectsProps {
  onProjectSelected?: () => void;
}

export const RecentProjects: React.FC<RecentProjectsProps> = ({
  onProjectSelected,
}) => {
  const t = useClipT();
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadingProjectId, setLoadingProjectId] = useState<string | null>(null);
  const [removingProjectId, setRemovingProjectId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const recoverFromAutoSave = useProjectStore(
    (state) => state.recoverFromAutoSave,
  );
  const { track } = useAnalytics();

  useEffect(() => {
    async function loadProjects() {
      try {
        setErrorMsg("");
        const saves = await checkForRecovery(undefined, { throwOnError: true });
        const projectMap = new Map<string, AutoSaveMetadata>();

        for (const save of saves) {
          if (!projectMap.has(save.projectId)) {
            projectMap.set(save.projectId, save);
          }
        }

        const projects: RecentProject[] = Array.from(projectMap.values())
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, 10)
          .map((save) => ({
            id: save.projectId,
            saveId: save.id,
            name: save.projectName,
            lastModified: save.timestamp,
          }));

        setRecentProjects(projects);
      } catch (error) {
        console.error("Failed to load recent projects:", error);
        setErrorMsg(t("Could not load recent projects."));
      } finally {
        setIsLoading(false);
      }
    }

    loadProjects();
  }, [t]);

  const handleSelectProject = useCallback(
    async (project: RecentProject) => {
      setErrorMsg("");
      setLoadingProjectId(project.id);
      try {
        const success = await recoverFromAutoSave(project.saveId);
        if (success) {
          track(AnalyticsEvents.PROJECT_OPENED, {
            source: "recent_projects",
          });
          onProjectSelected?.();
        } else {
          setErrorMsg(t("Could not open project. Try again."));
        }
      } catch (error) {
        console.error("Failed to load project:", error);
        setErrorMsg(t("Could not open project. Try again."));
      } finally {
        setLoadingProjectId(null);
      }
    },
    [recoverFromAutoSave, onProjectSelected, track, t],
  );

  const handleRemoveProject = useCallback(
    async (projectId: string, event: React.MouseEvent) => {
      event.stopPropagation();
      setErrorMsg("");
      setRemovingProjectId(projectId);
      try {
        await autoSaveManager.initialize();
        await autoSaveManager.clearProjectSaves(projectId);
        setRecentProjects((prev) => prev.filter((p) => p.id !== projectId));
        setConfirmRemoveId((curr) => (curr === projectId ? null : curr));
      } catch (error) {
        console.error("Failed to remove recent project:", error);
        setErrorMsg(t("Could not remove project from recent list."));
      } finally {
        setRemovingProjectId(null);
      }
    },
    [t],
  );

  const formatDate = (timestamp: number): string => {
    const date = new Date(timestamp);
    const now = new Date();
    const diffDays = Math.floor(
      (now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24),
    );

    if (diffDays <= 0) return t("Today");
    if (diffDays === 1) return t("Yesterday");
    if (diffDays < 7) return `${diffDays} ${t("days ago")}`;
    if (diffDays < 30) return `${Math.floor(diffDays / 7)} ${t("weeks ago")}`;

    return date.toLocaleDateString();
  };

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <div className="w-8 h-8 border-2 border-primary/30 border-t-primary rounded-full animate-spin mb-4" />
        <span className="font-normal text-sm text-text-secondary">
          {t("Loading recent projects...")}
        </span>
      </div>
    );
  }

  if (recentProjects.length === 0) {
    if (errorMsg) {
      return (
        <div className="flex flex-col items-center justify-center py-16">
          <p role="alert" className="text-sm text-status-error">{errorMsg}</p>
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center py-16">
        <div className="w-14 h-14 rounded-2xl bg-background-tertiary flex items-center justify-center mb-4">
          <Clock size={24} className="text-text-muted" />
        </div>
        <span className="font-medium text-base text-text-primary mb-2">
          {t("No Recent Projects")}
        </span>
        <span className="font-normal text-sm text-text-muted text-center max-w-md">
          {t("Your recently opened projects will appear here. Start a new project or use a template to get started.")}
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {errorMsg ? (
        <p role="alert" className="text-xs text-status-error">{errorMsg}</p>
      ) : null}
      <div className="flex items-center justify-between">
        <span className="font-medium text-sm text-text-primary">
          {t("Recent Projects (")}{recentProjects.length})
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        {recentProjects.map((project) => {
          const isLoadingThis = loadingProjectId === project.id;
          const isConfirmingRemove = confirmRemoveId === project.id;
          return (
            <div
              key={project.id}
              className="group relative flex flex-col bg-background-tertiary rounded-xl border border-border hover:border-primary/40 hover:bg-background-elevated transition-all overflow-hidden"
            >
              <Button variant="ghost" onClick={() => handleSelectProject(project)} type="button" aria-label={t("Open {0}", [project.name])} disabled={isLoadingThis || isConfirmingRemove} className="group/card h-auto min-w-0 whitespace-normal rounded-[7px] border transition-[background-color,border-color,box-shadow,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed border-transparent bg-bg-2 hover:bg-bg-3 p-0 flex flex-col flex-1 text-left disabled:opacity-70">
                <div className="aspect-video w-full bg-background flex items-center justify-center border-b border-border">
                  {isLoadingThis ? (
                    <div className="w-8 h-8 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
                  ) : (
                    <Film size={32} className="text-text-muted/50 group-hover:text-primary/50 transition-colors" />
                  )}
                </div>

                <div className="p-3 flex-1">
                  <span className="font-medium text-sm text-text-primary truncate group-hover:text-primary transition-colors">
                    {project.name}
                  </span>
                  <div className="flex items-center gap-1.5 mt-1.5 text-xs text-text-muted">
                    <Clock size={11} />
                    <span>{formatDate(project.lastModified)}</span>
                  </div>
                </div>
              </Button>

              {isConfirmingRemove ? (
                <div
                  role="group"
                  aria-label={t("Clear auto-saves and remove?")}
                  onClick={(e) => e.stopPropagation()}
                  className="border-t border-border bg-background/95 px-3 py-2.5 flex flex-col gap-2 text-xs"
                >
                  <p className="m-0 text-text-secondary leading-snug whitespace-normal break-words">
                    {t("Clear auto-saves and remove?")}
                  </p>
                  <div className="flex items-center justify-end gap-1.5 flex-wrap">
                    <button
                      type="button"
                      autoFocus
                      disabled={removingProjectId === project.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmRemoveId(null);
                      }}
                      className="px-2 py-1 rounded border border-border text-text-secondary hover:bg-background-elevated"
                    >
                      {t("Cancel")}
                    </button>
                    <button
                      type="button"
                      disabled={removingProjectId === project.id}
                      onClick={(e) => void handleRemoveProject(project.id, e)}
                      className="px-2 py-1 rounded bg-red-500/15 text-red-400 hover:bg-red-500/25 font-medium disabled:opacity-50"
                    >
                      {t("Confirm remove")}
                    </button>
                  </div>
                </div>
              ) : (
                <Button variant="ghost" size="icon-sm" disabled={removingProjectId === project.id} onClick={(e) => { e.stopPropagation(); setConfirmRemoveId(project.id); }} type="button" aria-label={t("Remove from recent")} title={t("Remove from recent")} className="inline-flex shrink-0 items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 h-7 w-7 absolute top-2 right-2 p-1.5 text-text-muted hover:text-red-400 opacity-0 group-hover:opacity-100 transition-all rounded-lg bg-background/80 hover:bg-red-500/10 backdrop-blur-sm">
                  {<Trash2 size={14} aria-hidden />}
                </Button>
              )}
            </div>
          );
        })}
      </div>

      <span className="font-normal text-xs text-text-muted text-center">
        {isDesktop
          ? t("Recent projects are stored locally on this device")
          : t("Recent projects are stored locally in your browser")}
      </span>
    </div>
  );
};
