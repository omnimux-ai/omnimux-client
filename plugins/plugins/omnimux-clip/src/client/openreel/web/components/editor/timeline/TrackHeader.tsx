import React, { useState, useRef, useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  Trash2,
  Pencil,
  AlignLeft,
  Link2,
  Unlink,
  RefreshCw,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
  Lock,
  LockOpen,
  SquarePlay,
  Music,
  Type,
  Image,
  Shapes,
} from "@/icons/lucide-compat";
import {
  Button, Input, ContextMenu, ContextMenuTrigger, ContextMenuContent,
  ContextMenuItem, ContextMenuCheckboxItem, ContextMenuLabel, ContextMenuSeparator,
  Popover, PopoverTrigger, PopoverContent,
} from "@openreel/ui";
import type { Track } from "@openreel/core";
import {
  getTrackItems,
  isSyncLocked,
  trackHasAudioItems,
  trackHasVisualItems,
} from "@openreel/core";
import { useProjectStore } from "../../../stores/project-store";
import { toast } from "../../../stores/notification-store";
import { useTimelineStore } from "../../../stores/timeline-store";
import { useEditorWorkspaceStore } from "../../../stores/editor-workspace-store";
import { useCompactEditor } from "../../../hooks/useCompactEditor";
import { getTrackInfo } from "./utils";
import {
  resolveTrackDisplayKind,
  getTrackKindLabelKey,
  getTrackKindShortKey,
  isDefaultTrackName,
  resolveTrackSourcePatchKind,
  type TrackDisplayKind,
} from "./track-badge";
import { clipNow } from "../../../../../i18n/index.js";
import { useClipT } from "../../../../../i18n/index.js";

const TRACK_KIND_ICON: Record<TrackDisplayKind, React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>> = {
  video: SquarePlay,
  audio: Music,
  text: Type,
  image: Image,
  graphics: Shapes,
};

interface TrackHeaderProps {
  track: Track;
  index: number;
  onDragStart: (e: React.DragEvent, trackId: string) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent, targetTrackId: string) => void;
  onDragEnd: () => void;
  keyframeCount?: number;
  active?: boolean;
  audioDivider?: boolean;
}

export const TrackHeader: React.FC<TrackHeaderProps> = React.memo(function TrackHeader({
  track,
  index,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  active = false,
  audioDivider = false,
}) {
  const t = useClipT();
  const compact = useCompactEditor();
  const {
    lockTrack,
    hideTrack,
    muteTrack,
    soloTrack,
    setTrackSoloSafe,
    removeTrack,
    consolidateTrack,
    groupTracks,
    setTrackSyncLock,
    project,
  } = useProjectStore(useShallow((state) => ({
    lockTrack: state.lockTrack,
    hideTrack: state.hideTrack,
    muteTrack: state.muteTrack,
    soloTrack: state.soloTrack,
    setTrackSoloSafe: state.setTrackSoloSafe,
    removeTrack: state.removeTrack,
    consolidateTrack: state.consolidateTrack,
    groupTracks: state.groupTracks,
    setTrackSyncLock: state.setTrackSyncLock,
    project: state.project,
  })));
  const trackHeight = useTimelineStore((state) => {
    const height = state.getTrackHeight(track.id, track.type, track.name);
    return compact ? Math.max(48, height) : height;
  });

  const displayKind = resolveTrackDisplayKind(project, track);
  // Keep track targeting keyed on raw track.type so Shift+T and targetedTrackIds
  // stay visible and toggleable even on role-overridden or content-inferred rows.
  const rawTargetKind = track.type === "audio" ? "audio" : track.type === "video" || track.type === "image" ? "video" : null;
  // Premiere-style source patching: hide contradictory V/A button on unpatched
  // role-overridden or non-visual rows, while keeping it visible to clear an active patch.
  const patchKind = resolveTrackSourcePatchKind(track.type, displayKind);
  const isTarget = useEditorWorkspaceStore((state) => rawTargetKind !== null && state.targetTracks[rawTargetKind] === track.id);
  const showSourcePatchButton = rawTargetKind !== null && (patchKind !== null || isTarget);
  const activePatchKind = patchKind ?? rawTargetKind;
  const setTargetTrack = useEditorWorkspaceStore((state) => state.setTargetTrack);
  const toggleTarget = () => { if (activePatchKind) setTargetTrack(activePatchKind, isTarget ? null : track.id); };
  // Premiere track targeting (Extract, Lift, Add Edit, Paste and Match Frame act on targeted tracks).
  const isTargeted = useEditorWorkspaceStore((state) => state.targetedTrackIds.includes(track.id));
  const toggleTrackTargeted = useEditorWorkspaceStore((state) => state.toggleTrackTargeted);
  const showGainLine = useTimelineStore((state) => state.gainLineTracks[track.id] === true);
  const setGainLineVisible = useTimelineStore((state) => state.setGainLineVisible);
  const showAutomationLanes = useTimelineStore((state) => state.automationLaneTracks[track.id] === true);
  const setAutomationLanesVisible = useTimelineStore((state) => state.setAutomationLanesVisible);
  const syncLocked = isSyncLocked(track);
  const toggleSyncLock = () => void setTrackSyncLock(track.id, !syncLocked);

  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(track.name);
  const renameSession = useRef<{ projectId: string; name: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Audio Track Mixer routing: a track playing into a bus shows where its signal goes.
  const outputBus = track.output ? project.timeline.audioBuses?.find((bus) => bus.id === track.output) : undefined;
  const sendCount = track.sends?.length ?? 0;

  const trackInfo = getTrackInfo(track, index);
  const trackLabel = track.name || t(trackInfo.label);
  const trackKindLabel = t(getTrackKindLabelKey(displayKind, track.role));
  const trackKindShort = t(getTrackKindShortKey(displayKind, track.role));
  const TrackKindIcon = TRACK_KIND_ICON[displayKind];
  const customTrackName = isDefaultTrackName(track.name) ? "" : track.name.trim();
  const deleteConfirmLabel = customTrackName || trackKindShort;
  const trackItemCount = React.useMemo(
    () => getTrackItems(project, track.id).length,
    [project, track.id],
  );
  const isAudio = track.type === "audio" || displayKind === "audio" || trackHasAudioItems(project, track.id);
  const isVisual = displayKind !== "audio" || trackHasVisualItems(project, track.id);
  const canMute = displayKind === "audio" || displayKind === "video" || track.type === "audio" || isAudio;
  const hasSoloedAudioTrack = project.timeline.tracks.some(
    (candidate) =>
      trackHasAudioItems(project, candidate.id) && candidate.solo,
  );
  const effectivelyMuted =
    isAudio && (track.muted || (hasSoloedAudioTrack && !track.solo));
  const rowDimmed = track.hidden || ((track.type === "audio" || displayKind === "audio") && effectivelyMuted);
  const showTrackLabel = isRenaming || Boolean(outputBus || sendCount > 0);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  useEffect(() => {
    if (track.locked || trackItemCount === 0) {
      setDeleteConfirmOpen(false);
    }
  }, [track.locked, trackItemCount]);

  const groupCandidates = project.timeline.tracks.filter(
    (candidate) =>
      candidate.id !== track.id &&
      (!track.groupId || candidate.groupId !== track.groupId),
  );

  const handleRemoveTrack = async () => {
    if (track.locked) return;
    setDeleteConfirmOpen(false);
    await removeTrack(track.id);
  };

  const handleRemoveGaps = async () => {
    const result = await consolidateTrack(track.id);
    if (!result.success) toast.warning(clipNow()("Remove Gaps"), result.error?.message ?? clipNow()("The gaps could not be removed."));
  };

  // Only enable "Remove Gaps" if there's actually a gap on this track.
  const hasGaps = React.useMemo(() => {
    const sorted = getTrackItems(project, track.id);
    if (sorted.length === 0) return false;
    if (sorted[0].startTime > 0.0001) return true;
    for (let i = 1; i < sorted.length; i++) {
      const prevEnd = sorted[i - 1].startTime + sorted[i - 1].duration;
      if (sorted[i].startTime - prevEnd > 0.0001) return true;
    }
    return false;
  }, [project, track.id]);

  const startRename = () => {
    renameSession.current = { projectId: project.id, name: track.name };
    setRenameValue(track.name);
    setIsRenaming(true);
  };

  const commitRename = () => {
    const session = renameSession.current;
    renameSession.current = null;
    setIsRenaming(false);
    const name = renameValue.trim();
    const state = useProjectStore.getState();
    const current = state.project.timeline.tracks.find(item => item.id === track.id);
    if (session && state.project.id === session.projectId && current?.name === session.name
      && name && name !== current.name) void state.renameTrack(track.id, name);
  };

  const cancelRename = () => {
    renameSession.current = null;
    setRenameValue(track.name);
    setIsRenaming(false);
  };

  useEffect(() => {
    if (isRenaming) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [isRenaming]);

  const trackContextActions = (
    <>
      {(canMute || isAudio) && (
        <>
          {canMute && (
            <ContextMenuCheckboxItem
              checked={track.muted}
              onCheckedChange={checked => void muteTrack(track.id, checked === true)}
            >
              {t("Mute {0}", [trackLabel])}
            </ContextMenuCheckboxItem>
          )}
          {isAudio && (
            <>
              <ContextMenuCheckboxItem
                checked={track.solo}
                onCheckedChange={checked => void soloTrack(track.id, checked === true)}
              >
                {t("Solo {0}", [trackLabel])}
              </ContextMenuCheckboxItem>
              <ContextMenuCheckboxItem
                checked={track.soloSafe === true}
                onCheckedChange={checked => void setTrackSoloSafe(track.id, checked === true)}
              >
                {t("Solo Safe {0}", [trackLabel])}
              </ContextMenuCheckboxItem>
            </>
          )}
          <ContextMenuSeparator />
        </>
      )}
      <ContextMenuItem onSelect={startRename}>
        <Pencil size={14} aria-hidden />
        {t("Rename Track")}
      </ContextMenuItem>
      <ContextMenuItem disabled={!hasGaps} onSelect={() => void handleRemoveGaps()}>
        <AlignLeft size={14} aria-hidden />
        {t("Remove Gaps")}
      </ContextMenuItem>
      {track.groupId && (
        <ContextMenuItem onSelect={() => void groupTracks(track.id)}>
          <Unlink size={14} aria-hidden />
          {t("Ungroup Track")}
        </ContextMenuItem>
      )}
      {groupCandidates.length > 0 && (
        <>
          <ContextMenuSeparator />
          <ContextMenuLabel className="text-xs">{t("Move & trim together")}</ContextMenuLabel>
          {groupCandidates.map(candidate => (
            <ContextMenuItem key={candidate.id} onSelect={() => void groupTracks(track.id, candidate.id)}>
              <Link2 size={14} aria-hidden />
              {t("Group with")} {candidate.name}
            </ContextMenuItem>
          ))}
        </>
      )}
      <ContextMenuSeparator />
      {rawTargetKind && (
        <ContextMenuCheckboxItem checked={isTargeted} onCheckedChange={() => toggleTrackTargeted(track.id)}>
          {t("Track Target (Shift+T)")}
        </ContextMenuCheckboxItem>
      )}
      <ContextMenuCheckboxItem checked={syncLocked} onCheckedChange={toggleSyncLock}>
        {t("Sync Lock (Shift+Y)")}
      </ContextMenuCheckboxItem>
      <ContextMenuSeparator />
      {isAudio && (
        <>
          <ContextMenuCheckboxItem checked={showGainLine} onCheckedChange={() => setGainLineVisible(track.id, !showGainLine)}>
            {t("Show Clip Keyframes")}
          </ContextMenuCheckboxItem>
          <ContextMenuCheckboxItem
            checked={showAutomationLanes}
            onCheckedChange={() => setAutomationLanesVisible(track.id, !showAutomationLanes)}
          >
            {t("Show Volume and Pan Automation")}
          </ContextMenuCheckboxItem>
        </>
      )}
      <ContextMenuItem disabled={track.locked} onSelect={() => void handleRemoveTrack()}>
        <Trash2 size={14} aria-hidden />
        {t("Delete Track")}
      </ContextMenuItem>
    </>
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
      <div
        data-timeline-track-header
        role="group"
        aria-label={`${trackLabel} track`}
        tabIndex={isRenaming ? -1 : 0}
        data-track-kind={displayKind}
        data-header-audio={displayKind === "audio" ? "true" : undefined}
        data-audio-divider={audioDivider ? "true" : undefined}
        data-active={active ? "true" : undefined}
        data-locked={track.locked ? "true" : undefined}
        data-renaming={isRenaming ? "true" : undefined}
        draggable={!compact && !isRenaming && !deleteConfirmOpen}
        onDragStart={(e) => onDragStart(e, track.id)}
        onDragOver={onDragOver}
        onDrop={(e) => onDrop(e, track.id)}
        onDragEnd={onDragEnd}
        style={{ height: trackHeight }}
        className={`workspace-track-header border-b border-border flex items-center gap-1 relative group transition-colors cursor-grab active:cursor-grabbing ${
          rowDimmed ? "opacity-60" : ""
        } ${
          track.locked ? "bg-bg-2/50" : "bg-bg-1"
        }`}
      >
          {rawTargetKind ? (
            <button
              type="button"
              className="workspace-track-badge"
              data-testid="track-type-badge"
              data-track-kind={displayKind}
              data-track-targeted={isTargeted ? "true" : undefined}
              aria-label={t("Track target {0}", [trackKindLabel])}
              aria-pressed={isTargeted}
              title={trackKindLabel}
              onClick={(e) => {
                e.stopPropagation();
                toggleTrackTargeted(track.id);
              }}
            >
              <TrackKindIcon aria-hidden />
            </button>
          ) : (
            <span
              className="workspace-track-badge"
              data-testid="track-type-badge"
              data-track-kind={displayKind}
              role="img"
              aria-label={trackKindLabel}
              title={trackKindLabel}
            >
              <TrackKindIcon aria-hidden />
            </span>
          )}
          {showTrackLabel && (
            <div className="workspace-track-label min-w-0 flex-1">
              {isRenaming ? (
                <Input
                  ref={inputRef}
                  aria-label={t("Track name")}
                  className="h-7 w-full text-xs"
                  value={renameValue}
                  onChange={event => setRenameValue(event.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename();
                    if (e.key === "Escape") cancelRename();
                    e.stopPropagation();
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : null}
              {(outputBus || sendCount > 0) && (
                <span
                  className="block truncate text-[10px] leading-tight text-fg-muted"
                  data-clip-pro-only="true"
                  data-testid={`track-output-badge-${track.id}`}
                  title={t("Output: {0}{1}", [outputBus?.name ?? "Master", sendCount ? `, ${sendCount} send${sendCount === 1 ? "" : "s"}` : ""])}
                >
                  {"\u2192 "}{outputBus?.name ?? t("Master")}{sendCount ? ` +${sendCount}` : ""}
                </span>
              )}
            </div>
          )}

          <div className="workspace-track-controls flex items-center shrink-0">
            {track.groupId && (
              <Link2
                size={12}
                data-clip-pro-only="true"
                className="text-accent shrink-0"
                aria-label={t("Track is grouped")}
              />
            )}
            {showSourcePatchButton && activePatchKind && (
              <Button variant="ghost" size="sm"
                type="button"
                data-clip-pro-only="true"
                data-track-target={isTarget ? "true" : undefined}
                aria-label={isTarget ? t("Untarget {0}", [trackLabel]) : t("Target {0}", [trackLabel])}
                aria-pressed={isTarget}
                title={isTarget ? "Source patch: the Source monitor's " + activePatchKind + " goes to this track. Click to clear" : "Patch the Source monitor's " + activePatchKind + " to this track"}
                className={`flex h-[18px] min-w-[18px] items-center justify-center rounded px-1 py-0 text-[9px] leading-[1.4] font-black transition-colors ${
                  isTarget ? "bg-accent text-accent-fg" : "text-fg-muted hover:bg-hover hover:text-fg-2"
                }`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleTarget();
                }}
              >
                {activePatchKind === "audio" ? "A" : "V"}
              </Button>
            )}
            <Button variant="ghost" size="sm"
              type="button"
              data-testid="track-lock-btn"
              data-track-action="lock"
              data-active={track.locked ? "true" : undefined}
              aria-label={track.locked ? t("Unlock track") : t("Lock track")}
              aria-pressed={track.locked}
              title={track.locked ? t("Unlock track") : t("Lock track")}
              className="clip-track-action-btn h-auto w-auto p-0 text-xs font-normal leading-[1.4] transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                lockTrack(track.id, !track.locked);
              }}
            >
              {track.locked ? <Lock aria-hidden /> : <LockOpen aria-hidden />}
            </Button>
            {isVisual ? (
              <Button variant="ghost" size="sm"
                type="button"
                data-testid="track-hide-btn"
                data-track-action="hide"
                data-active={track.hidden ? "true" : undefined}
                aria-label={track.hidden ? t("Show track") : t("Hide track")}
                aria-pressed={track.hidden}
                title={track.hidden ? t("Show track") : t("Hide track")}
                className="clip-track-action-btn h-auto w-auto p-0 text-xs font-normal leading-[1.4] text-fg-muted hover:text-fg-2 transition-colors"
                onClick={(e) => {
                  e.stopPropagation();
                  hideTrack(track.id, !track.hidden);
                }}
              >
                {track.hidden ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              </Button>
            ) : (
              <span className="clip-track-action-spacer" aria-hidden="true" />
            )}
            {canMute ? (
              <Button variant="ghost" size="sm"
                type="button"
                data-testid="track-mute-btn"
                data-track-action="mute"
                data-active={track.muted ? "true" : undefined}
                aria-label={track.muted ? t("Unmute {0}", [trackLabel]) : t("Mute {0}", [trackLabel])}
                aria-pressed={track.muted}
                title={track.muted ? t("Unmute track") : t("Mute track")}
                className={`clip-track-action-btn h-auto w-auto p-0 text-xs font-normal leading-[1.4] transition-colors ${
                  track.muted ? "text-destructive" : "text-fg-muted hover:text-fg-2"
                }`}
                onClick={(e) => {
                  e.stopPropagation();
                  muteTrack(track.id, !track.muted);
                }}
              >
                {track.muted ? <VolumeX aria-hidden /> : <Volume2 aria-hidden />}
              </Button>
            ) : (
              <span className="clip-track-action-spacer" aria-hidden="true" />
            )}
            {(track.type === "audio" || displayKind === "audio") && (
              <Button variant="ghost" size="sm"
                type="button"
                data-clip-pro-only="true"
                aria-label={track.solo ? t("Clear solo {0}", [trackLabel]) : t("Solo {0}", [trackLabel])}
                aria-pressed={track.solo}
                title={track.solo ? t("Clear solo") : t("Solo track")}
                className={`flex h-[18px] min-w-[18px] items-center justify-center rounded px-1 py-0 text-[9px] leading-[1.4] font-black transition-colors ${
                  track.solo
                    ? "bg-status-warning text-black"
                    : "text-fg-muted hover:bg-hover hover:text-fg-2"
                }`}
                onClick={(e) => {
                  e.stopPropagation();
                  soloTrack(track.id, !track.solo);
                }}
              >
                S
              </Button>
            )}
            <Button variant="ghost" size="sm"
              type="button"
              data-clip-pro-only="true"
              data-sync-lock={syncLocked ? "on" : "off"}
              aria-label={t("Sync lock {0}", [trackLabel])}
              aria-pressed={syncLocked}
              title={syncLocked ? t("Sync Lock on: ripple edits keep this track in sync. Click to turn off (Shift+Y)") : t("Sync Lock off: ripple edits leave this track in place. Click to turn on (Shift+Y)")}
              className={`h-auto w-auto p-0 text-xs font-normal leading-[1.4] transition-colors ${
                syncLocked ? "text-accent" : "text-fg-muted opacity-60 hover:text-fg-2"
              } [&_svg]:size-[11px]`}
              onClick={(e) => {
                e.stopPropagation();
                toggleSyncLock();
              }}
            >
              <RefreshCw aria-hidden />
            </Button>
            {!track.locked && trackItemCount > 0 ? (
              <Popover open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    data-testid="track-delete-btn"
                    data-track-action="delete"
                    data-active={deleteConfirmOpen ? "true" : undefined}
                    aria-label={`${t("Delete Track")} ${deleteConfirmLabel}`}
                    title={t("Delete Track")}
                    className="clip-track-action-btn h-auto w-auto p-0 text-xs font-normal leading-[1.4] text-fg-muted hover:text-fg-2 transition-colors"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  side="right"
                  align="center"
                  data-testid="track-delete-confirm-popover"
                  className="clip-track-delete-popover w-[236px] p-3 bg-bg-1 border border-border-strong text-fg"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <p className="clip-track-delete-popover-title">
                    {t("Delete {0} track?", [deleteConfirmLabel])}
                  </p>
                  <p className="clip-track-delete-popover-desc">
                    {t(
                      trackItemCount === 1
                        ? "This removes {0} clip on this track. You can undo with Cmd+Z."
                        : "This removes {0} clips on this track. You can undo with Cmd+Z.",
                      [String(trackItemCount)],
                    )}
                  </p>
                  <div className="clip-track-delete-popover-actions">
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      data-testid="track-delete-confirm-cancel"
                      className="clip-track-delete-popover-cancel h-7 border px-2.5 text-xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteConfirmOpen(false);
                      }}
                    >
                      {t("Cancel")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      data-testid="track-delete-confirm-submit"
                      className="clip-track-delete-popover-submit h-7 border-0 px-2.5 text-xs font-semibold bg-destructive text-destructive-foreground"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemoveTrack();
                      }}
                    >
                      {t("Delete track")}
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={track.locked}
                data-testid="track-delete-btn"
                data-track-action="delete"
                aria-label={track.locked ? t("Unlock track to delete") : `${t("Delete Track")} ${deleteConfirmLabel}`}
                title={track.locked ? t("Unlock track to delete") : t("Delete Track")}
                className="clip-track-action-btn h-auto w-auto p-0 text-xs font-normal leading-[1.4] text-fg-muted hover:text-fg-2 transition-colors"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleRemoveTrack();
                }}
              >
                <Trash2 aria-hidden />
              </Button>
            )}
          </div>
      </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-[220px] [&_[role=menuitem]]:gap-2 [&_[role=menuitem]]:text-xs"
        onCloseAutoFocus={event => { if (renameSession.current) event.preventDefault(); }}
        onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
        {trackContextActions}
      </ContextMenuContent>
    </ContextMenu>
  );
});
