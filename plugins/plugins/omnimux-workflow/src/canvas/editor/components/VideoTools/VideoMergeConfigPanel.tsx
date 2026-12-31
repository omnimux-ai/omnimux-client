/**
 * VideoMergeConfigPanel — bottom ConfigPanelShell editor for downstream
 * `video_merge` nodes, replacing `VideoMergeModal`.
 */

import React, { useCallback, useMemo } from 'react';
import { AlertCircle, ArrowDown, ArrowUp, Film, Trash2 } from 'lucide-react';
import {
  VIDEO_MERGE_MIN_CLIPS,
  normalizeVideoMergeDraft,
  validateVideoMergeRequestDraft,
  type VideoMergeDraft,
  type VideoMergeMode,
} from '../../../../shared/videoTools/videoMergeContract.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import {
  DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  registerOriginConfigPanel,
  type OriginConfigPanelProps,
} from '../MaterialNode/ConfigPanel/originPanelRegistry';
import { isDerivedTaskActive } from '../../utils/derivedTaskActivity.ts';
import { VIDEO_MERGE_ORIGIN } from '../../utils/planVideoMergeDownstream.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoMergeConfigPanelProps {
  nodeId: string;
  nodeData: MaterialNodeData;
  busy: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onRun: () => void;
}

interface ResolvedClipItem {
  nodeId: string;
  videoPath: string;
  label: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export const VideoMergeConfigPanel: React.FC<VideoMergeConfigPanelProps> = ({
  nodeId,
  nodeData,
  busy,
  onUpdateNodeData,
  onRun,
}) => {
  const t = useT();
  const canvasNodes = useCanvasStore((s) => s.nodes);
  const dataRecord = nodeData as Record<string, unknown>;
  const sourceIds = Array.isArray(dataRecord.sourceVideoNodeIds)
    ? (dataRecord.sourceVideoNodeIds as string[])
    : [];
  const sourcePaths = Array.isArray(dataRecord.sourceVideoPaths)
    ? (dataRecord.sourceVideoPaths as string[])
    : [];
  const draft = normalizeVideoMergeDraft(dataRecord.mergeDraft as Partial<VideoMergeDraft> | undefined);

  const orderedClips = useMemo<ResolvedClipItem[]>(() => {
    const out: ResolvedClipItem[] = [];
    for (let i = 0; i < Math.max(sourceIds.length, sourcePaths.length); i += 1) {
      const id = sourceIds[i] ?? '';
      const path = sourcePaths[i] ?? '';
      const node = id ? canvasNodes.find((n) => n.id === id) : undefined;
      const nd = node?.data as Record<string, unknown> | undefined;
      const dims = (nd?.dimensions && typeof nd.dimensions === 'object')
        ? (nd.dimensions as { width?: unknown; height?: unknown })
        : undefined;
      out.push({
        nodeId: id || `clip_${i + 1}`,
        videoPath: path,
        label: (typeof nd?.label === 'string' && nd.label.trim()) || id || `Clip ${i + 1}`,
        width: readPositiveNumber(dims?.width),
        height: readPositiveNumber(dims?.height),
        durationSeconds: readPositiveNumber(nd?.duration),
      });
    }
    return out;
  }, [canvasNodes, sourceIds, sourcePaths]);

  const moveClip = useCallback((index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (index < 0 || index >= orderedClips.length || target < 0 || target >= orderedClips.length) return;
    const nextIds = orderedClips.map((c) => c.nodeId);
    const nextPaths = orderedClips.map((c) => c.videoPath);
    [nextIds[index], nextIds[target]] = [nextIds[target]!, nextIds[index]!];
    [nextPaths[index], nextPaths[target]] = [nextPaths[target]!, nextPaths[index]!];
    onUpdateNodeData({ sourceVideoNodeIds: nextIds, sourceVideoPaths: nextPaths });
  }, [onUpdateNodeData, orderedClips]);

  const removeClip = useCallback((index: number) => {
    if (orderedClips.length <= VIDEO_MERGE_MIN_CLIPS) return;
    if (index < 0 || index >= orderedClips.length) return;
    const removedId = orderedClips[index]!.nodeId;
    const nextIds = orderedClips.filter((_, i) => i !== index).map((c) => c.nodeId);
    const nextPaths = orderedClips.filter((_, i) => i !== index).map((c) => c.videoPath);
    const store = useCanvasStore.getState();
    const detachEdgeIds = removedId && !nextIds.includes(removedId)
      ? store.edges.filter((e) => e.source === removedId && e.target === nodeId).map((e) => e.id)
      : [];
    if (store.nodes.some((n) => n.id === nodeId)) {
      const applied = store.applyCanvasInputMutation(
        {
          ...(detachEdgeIds.length ? { removeEdgeIds: detachEdgeIds } : {}),
          nodePatches: [{
            nodeId,
            data: { sourceVideoNodeIds: nextIds, sourceVideoPaths: nextPaths },
          }],
        },
        { undoStep: true },
      );
      if (applied && applied.status !== 'allowed') return;
    } else {
      onUpdateNodeData({ sourceVideoNodeIds: nextIds, sourceVideoPaths: nextPaths });
    }
  }, [nodeId, onUpdateNodeData, orderedClips.length, sourceIds, sourcePaths]);

  const setMode = useCallback((nextMode: VideoMergeMode) => {
    onUpdateNodeData({ mergeDraft: { ...draft, mode: nextMode } });
  }, [draft, onUpdateNodeData]);

  const toggleKeepAudio = useCallback(() => {
    onUpdateNodeData({ mergeDraft: { ...draft, keepAudio: !draft.keepAudio } });
  }, [draft, onUpdateNodeData]);

  const knownTotalDuration = useMemo(() => {
    if (orderedClips.length === 0) return undefined;
    const allKnown = orderedClips.every((c) => c.durationSeconds !== undefined);
    if (!allKnown) return undefined;
    return orderedClips.reduce((sum, c) => sum + (c.durationSeconds ?? 0), 0);
  }, [orderedClips]);

  const validation = useMemo(
    () => validateVideoMergeRequestDraft(orderedClips.length, draft, knownTotalDuration),
    [draft, knownTotalDuration, orderedClips.length],
  );

  const modeHint = draft.mode === 'auto'
    ? t('videoMerge.modeHint.auto')
    : t('videoMerge.modeHint.copy');

  return (
    <div
      className="wf-vmerge-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('videoMerge.title')}
      data-video-merge-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-vmerge-panel__head">
        <div className="wf-vmerge-panel__title-group">
          <Film size={14} aria-hidden="true" />
          <span className="wf-vmerge-panel__title">{t('videoMerge.title')}</span>
        </div>
        <div className="wf-vmerge-panel__summary">
          <span data-testid="wf-vmerge-clip-count">
            {t('videoMerge.clipCount').replace('{count}', String(orderedClips.length))}
          </span>
          {knownTotalDuration !== undefined && (
            <span className="wf-vmerge-panel__total" data-testid="wf-vmerge-total-duration">
              {t('videoMerge.totalDuration').replace('{sec}', knownTotalDuration.toFixed(1))}
            </span>
          )}
        </div>
      </div>

      <ul className="wf-vmerge-panel__list" role="list">
        {orderedClips.map((clip, idx) => {
          const dims = clip.width && clip.height ? `${clip.width}×${clip.height}` : '';
          const dur = clip.durationSeconds !== undefined ? `${clip.durationSeconds.toFixed(1)}s` : '';
          const sub = [dims, dur].filter(Boolean).join('  ');
          return (
            <li key={`${clip.nodeId}_${idx}`} className="wf-vmerge-panel__item" data-testid="wf-vmerge-item">
              <span className="wf-vmerge-panel__index">{idx + 1}</span>
              <div className="wf-vmerge-panel__meta">
                <div className="wf-vmerge-panel__name" title={clip.label}>{clip.label}</div>
                {sub && <div className="wf-vmerge-panel__sub">{sub}</div>}
              </div>
              <div className="wf-vmerge-panel__actions">
                <button
                  type="button"
                  className="wf-vmerge-panel__icon-btn"
                  aria-label={t('videoMerge.moveUp')}
                  title={t('videoMerge.moveUp')}
                  disabled={busy || idx === 0}
                  onClick={() => moveClip(idx, -1)}
                >
                  <ArrowUp size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="wf-vmerge-panel__icon-btn"
                  aria-label={t('videoMerge.moveDown')}
                  title={t('videoMerge.moveDown')}
                  disabled={busy || idx === orderedClips.length - 1}
                  onClick={() => moveClip(idx, 1)}
                >
                  <ArrowDown size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="wf-vmerge-panel__icon-btn"
                  aria-label={t('videoMerge.removeClip')}
                  title={t('videoMerge.removeClip')}
                  disabled={busy || orderedClips.length <= VIDEO_MERGE_MIN_CLIPS}
                  onClick={() => removeClip(idx)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="wf-vmerge-panel__field">
        <div className="wf-vmerge-panel__label-row">
          <span>{t('videoMerge.modeLabel')}</span>
          <span className="wf-vmerge-panel__hint">{modeHint}</span>
        </div>
        <div className="wf-vmerge-panel__segmented" role="group" aria-label={t('videoMerge.modeLabel')}>
          <button
            type="button"
            disabled={busy}
            aria-pressed={draft.mode === 'auto'}
            className={`wf-vmerge-panel__seg-btn${draft.mode === 'auto' ? ' wf-vmerge-panel__seg-btn--active' : ''}`}
            onClick={() => setMode('auto')}
          >
            {t('videoMerge.mode.auto')}
          </button>
          <button
            type="button"
            disabled={busy}
            aria-pressed={draft.mode === 'copy'}
            className={`wf-vmerge-panel__seg-btn${draft.mode === 'copy' ? ' wf-vmerge-panel__seg-btn--active' : ''}`}
            onClick={() => setMode('copy')}
          >
            {t('videoMerge.mode.copy')}
          </button>
        </div>
      </div>

      <div className="wf-video-anchor-switch-row">
        <span className="wf-video-anchor-switch-title">{t('videoMerge.keepAudioLabel')}</span>
        <button
          type="button"
          role="switch"
          disabled={busy}
          aria-checked={draft.keepAudio}
          aria-label={t('videoMerge.keepAudioLabel')}
          className={`wf-video-intro-switch${draft.keepAudio ? ' wf-video-intro-switch--on' : ''}`}
          data-testid="wf-vmerge-keep-audio"
          onClick={toggleKeepAudio}
        >
          <span className="wf-video-intro-switch__thumb" aria-hidden="true" />
        </button>
      </div>

      {!validation.ok && (
        <div className="wf-vmerge-panel__alert" role="alert" data-testid="wf-vmerge-alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span>
            {t(
              validation.reason === 'too_few_clips'
                ? 'videoMerge.err.tooFewClips'
                : validation.reason === 'too_many_clips'
                  ? 'videoMerge.err.tooManyClips'
                  : validation.reason === 'invalid_mode'
                    ? 'videoMerge.err.invalidMode'
                    : draft.mode === 'copy'
                      ? 'videoMerge.err.tooLongCopy'
                      : 'videoMerge.err.tooLongAuto',
            )}
          </span>
        </div>
      )}

      <div className="wf-vmerge-panel__foot">
        <span className="wf-vmerge-panel__foot-readout">{t('videoMerge.confirm')}</span>
        <button
          type="button"
          data-testid="wf-vmerge-confirm-btn"
          className="wf-vmerge-panel__submit"
          aria-label={t('videoMerge.confirm')}
          title={t('videoMerge.confirm')}
          disabled={busy || !validation.ok}
          onClick={() => {
            if (busy || !validation.ok) return;
            onRun();
          }}
        >
          <ArrowUp size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default VideoMergeConfigPanel;

const VideoMergeOriginPanel: React.FC<OriginConfigPanelProps> = ({
  nodeId,
  nodeData,
  execBusy,
  onUpdateNodeData,
  onTriggerDerivedAction,
}) => (
  <VideoMergeConfigPanel
    nodeId={nodeId}
    nodeData={nodeData}
    busy={execBusy || isDerivedTaskActive(VIDEO_MERGE_ORIGIN, nodeId)}
    onUpdateNodeData={onUpdateNodeData}
    onRun={() => { onTriggerDerivedAction?.(); }}
  />
);

registerOriginConfigPanel({
  origin: VIDEO_MERGE_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: VideoMergeOriginPanel,
});
