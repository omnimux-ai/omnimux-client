/**
 * VideoCompareConfigPanel — bottom ConfigPanelShell editor for dual-video
 * split-screen comparison (`video_compare`, `compareMode: 'compare'`),
 * replacing `VideoCompareModal`.
 */

import React, { useCallback, useMemo } from 'react';
import { AlertCircle, ArrowLeftRight, ArrowUp, Layers } from 'lucide-react';
import {
  DEFAULT_VIDEO_COMPARE_DUAL_DRAFT,
  VIDEO_COMPARE_MAX_LABEL_LENGTH,
  normalizeVideoCompareDraft,
  validateVideoCompareDualDraft,
  type VideoCompareAudioSource,
  type VideoCompareDualDraft,
  type VideoCompareDurationMode,
  type VideoCompareLayout,
} from '../../../../shared/videoTools/videoCompareContract.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoCompareConfigPanelProps {
  nodeData: MaterialNodeData;
  busy: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onRun: () => void;
}

interface ResolvedCompareClip {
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

function formatClipSub(clip?: ResolvedCompareClip): string {
  if (!clip) return '';
  const dims = clip.width && clip.height ? `${clip.width}×${clip.height}` : '';
  const dur = clip.durationSeconds !== undefined ? `${clip.durationSeconds.toFixed(1)}s` : '';
  return [dims, dur].filter(Boolean).join('  ');
}

function readDualDraft(dataRecord: Record<string, unknown>, fallbackA: string, fallbackB: string): VideoCompareDualDraft {
  const raw = dataRecord.compareDraft;
  if (raw && typeof raw === 'object' && (raw as { mode?: unknown }).mode !== 'reveal_slowmo') {
    const rawRec = raw as Partial<VideoCompareDualDraft>;
    const normalized = normalizeVideoCompareDraft(rawRec);
    if (normalized.mode === 'compare') {
      return {
        ...normalized,
        originalLabel: typeof rawRec.originalLabel === 'string' ? rawRec.originalLabel : fallbackA,
        remakeLabel: typeof rawRec.remakeLabel === 'string' ? rawRec.remakeLabel : fallbackB,
      };
    }
  }
  return {
    ...DEFAULT_VIDEO_COMPARE_DUAL_DRAFT,
    originalLabel: fallbackA,
    remakeLabel: fallbackB,
  };
}

export const VideoCompareConfigPanel: React.FC<VideoCompareConfigPanelProps> = ({
  nodeData,
  busy,
  onUpdateNodeData,
  onRun,
}) => {
  const t = useT();
  const canvasNodes = useCanvasStore((s) => s.nodes);
  const dataRecord = nodeData as Record<string, unknown>;
  const sourceIds = useMemo(
    () => (Array.isArray(dataRecord.sourceVideoNodeIds) ? (dataRecord.sourceVideoNodeIds as string[]) : []),
    [dataRecord.sourceVideoNodeIds],
  );
  const sourcePaths = useMemo(
    () => (Array.isArray(dataRecord.sourceVideoPaths) ? (dataRecord.sourceVideoPaths as string[]) : []),
    [dataRecord.sourceVideoPaths],
  );
  const draft = readDualDraft(dataRecord, t('videoCompare.defaultLabelA'), t('videoCompare.defaultLabelB'));

  const clips = useMemo<ResolvedCompareClip[]>(() => {
    const out: ResolvedCompareClip[] = [];
    for (let i = 0; i < Math.min(2, Math.max(sourceIds.length, sourcePaths.length)); i += 1) {
      const id = sourceIds[i] ?? '';
      const path = sourcePaths[i] ?? '';
      const node = id ? canvasNodes.find((n) => n.id === id) : undefined;
      const nd = node?.data as Record<string, unknown> | undefined;
      const dims = (nd?.dimensions && typeof nd.dimensions === 'object')
        ? (nd.dimensions as { width?: unknown; height?: unknown })
        : undefined;
      out.push({
        nodeId: id || `src_${i + 1}`,
        videoPath: path,
        label: (typeof nd?.label === 'string' && nd.label.trim()) || id || `Clip ${i + 1}`,
        width: readPositiveNumber(dims?.width),
        height: readPositiveNumber(dims?.height),
        durationSeconds: readPositiveNumber(nd?.duration),
      });
    }
    return out;
  }, [canvasNodes, sourceIds, sourcePaths]);

  const clipA = clips[0];
  const clipB = clips[1];

  const handleSwap = useCallback(() => {
    if (clips.length !== 2) return;
    onUpdateNodeData({
      sourceVideoNodeIds: [clips[1]!.nodeId, clips[0]!.nodeId],
      sourceVideoPaths: [clips[1]!.videoPath, clips[0]!.videoPath],
      compareDraft: {
        ...draft,
        originalLabel: draft.remakeLabel,
        remakeLabel: draft.originalLabel,
      },
    });
  }, [clips, draft, onUpdateNodeData]);

  const patchDraft = useCallback(
    (partial: Partial<VideoCompareDualDraft>) => {
      onUpdateNodeData({ compareDraft: { ...draft, ...partial } });
    },
    [draft, onUpdateNodeData],
  );

  const validation = useMemo(
    () => validateVideoCompareDualDraft(clips.length, draft, clipA?.durationSeconds, clipB?.durationSeconds),
    [clipA?.durationSeconds, clipB?.durationSeconds, clips.length, draft],
  );

  const errorKey = !validation.ok
    ? (validation.reason === 'duration_too_long'
        ? 'videoCompare.err.durationTooLong'
        : validation.reason === 'need_two_clips'
          ? 'videoCompare.err.needTwoClips'
          : 'videoCompare.err.invalidParams')
    : null;

  return (
    <div
      className="wf-vcompare-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('videoCompare.dualTitle')}
      data-video-compare-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-vcompare-panel__head">
        <div className="wf-vcompare-panel__title-group">
          <Layers size={14} aria-hidden="true" />
          <span className="wf-vcompare-panel__title">{t('videoCompare.dualTitle')}</span>
        </div>
        <div
          className={`wf-vcompare-panel__schematic wf-vcompare-panel__schematic--${draft.layout}`}
          aria-hidden="true"
          data-testid="wf-vcompare-schematic"
        >
          <span>A</span>
          <span>B</span>
        </div>
      </div>

      <div className="wf-vcompare-panel__pair">
        <div className="wf-vcompare-panel__card" data-testid="wf-vcompare-card-a">
          <div className="wf-vcompare-panel__card-tag">{t('videoCompare.slotA')}</div>
          <div className="wf-vcompare-panel__card-name" title={clipA?.label}>{clipA?.label || '-'}</div>
          {formatClipSub(clipA) && <div className="wf-vcompare-panel__card-sub">{formatClipSub(clipA)}</div>}
        </div>
        <button
          type="button"
          data-testid="wf-vcompare-swap-btn"
          className="wf-vcompare-panel__swap-btn"
          disabled={busy || clips.length !== 2}
          aria-label={t('videoCompare.swap')}
          title={t('videoCompare.swap')}
          onClick={handleSwap}
        >
          <ArrowLeftRight size={14} aria-hidden="true" />
        </button>
        <div className="wf-vcompare-panel__card" data-testid="wf-vcompare-card-b">
          <div className="wf-vcompare-panel__card-tag">{t('videoCompare.slotB')}</div>
          <div className="wf-vcompare-panel__card-name" title={clipB?.label}>{clipB?.label || '-'}</div>
          {formatClipSub(clipB) && <div className="wf-vcompare-panel__card-sub">{formatClipSub(clipB)}</div>}
        </div>
      </div>

      <div className="wf-vcompare-panel__field">
        <div className="wf-vcompare-panel__label-row">{t('videoCompare.layoutLabel')}</div>
        <div className="wf-vcompare-panel__segmented" role="group" aria-label={t('videoCompare.layoutLabel')}>
          {(['side_by_side', 'top_bottom'] as VideoCompareLayout[]).map((item) => (
            <button
              key={item}
              type="button"
              disabled={busy}
              aria-pressed={draft.layout === item}
              className={`wf-vcompare-panel__seg-btn${draft.layout === item ? ' wf-vcompare-panel__seg-btn--active' : ''}`}
              onClick={() => patchDraft({ layout: item })}
            >
              {t(item === 'side_by_side' ? 'videoCompare.layout.sideBySide' : 'videoCompare.layout.topBottom')}
            </button>
          ))}
        </div>
      </div>

      <div className="wf-vcompare-panel__field">
        <div className="wf-vcompare-panel__label-row">{t('videoCompare.durationLabel')}</div>
        <div className="wf-vcompare-panel__segmented" role="group" aria-label={t('videoCompare.durationLabel')}>
          {(['shortest', 'longest'] as VideoCompareDurationMode[]).map((item) => (
            <button
              key={item}
              type="button"
              disabled={busy}
              aria-pressed={draft.durationMode === item}
              className={`wf-vcompare-panel__seg-btn${draft.durationMode === item ? ' wf-vcompare-panel__seg-btn--active' : ''}`}
              onClick={() => patchDraft({ durationMode: item })}
            >
              {t(item === 'shortest' ? 'videoCompare.duration.shortest' : 'videoCompare.duration.longest')}
            </button>
          ))}
        </div>
      </div>

      <div className="wf-vcompare-panel__field">
        <div className="wf-vcompare-panel__label-row">{t('videoCompare.audioLabel')}</div>
        <div className="wf-vcompare-panel__segmented" role="group" aria-label={t('videoCompare.audioLabel')}>
          {(['original', 'remake', 'none'] as VideoCompareAudioSource[]).map((item) => (
            <button
              key={item}
              type="button"
              disabled={busy}
              aria-pressed={draft.audioSource === item}
              className={`wf-vcompare-panel__seg-btn${draft.audioSource === item ? ' wf-vcompare-panel__seg-btn--active' : ''}`}
              onClick={() => patchDraft({ audioSource: item })}
            >
              {t(
                item === 'original'
                  ? 'videoCompare.audio.original'
                  : item === 'remake'
                    ? 'videoCompare.audio.remake'
                    : 'videoCompare.audio.none',
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="wf-video-anchor-switch-row">
        <span className="wf-video-anchor-switch-title">{t('videoCompare.showLabels')}</span>
        <button
          type="button"
          role="switch"
          disabled={busy}
          aria-checked={draft.showLabels}
          aria-label={t('videoCompare.showLabels')}
          className={`wf-video-intro-switch${draft.showLabels ? ' wf-video-intro-switch--on' : ''}`}
          data-testid="wf-vcompare-show-labels"
          onClick={() => patchDraft({ showLabels: !draft.showLabels })}
        >
          <span className="wf-video-intro-switch__thumb" aria-hidden="true" />
        </button>
      </div>

      {draft.showLabels && (
        <div className="wf-vcompare-panel__two-col">
          <label className="wf-vcompare-panel__field">
            <span className="wf-vcompare-panel__label-row">{t('videoCompare.labelA')}</span>
            <input
              type="text"
              disabled={busy}
              data-testid="wf-vcompare-label-a"
              className="wf-vcompare-panel__input"
              maxLength={VIDEO_COMPARE_MAX_LABEL_LENGTH}
              value={draft.originalLabel}
              onChange={(event) => patchDraft({ originalLabel: event.target.value })}
            />
          </label>
          <label className="wf-vcompare-panel__field">
            <span className="wf-vcompare-panel__label-row">{t('videoCompare.labelB')}</span>
            <input
              type="text"
              disabled={busy}
              data-testid="wf-vcompare-label-b"
              className="wf-vcompare-panel__input"
              maxLength={VIDEO_COMPARE_MAX_LABEL_LENGTH}
              value={draft.remakeLabel}
              onChange={(event) => patchDraft({ remakeLabel: event.target.value })}
            />
          </label>
        </div>
      )}

      {!validation.ok && errorKey && (
        <div className="wf-vcompare-panel__alert" role="alert" data-testid="wf-vcompare-alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{t(errorKey)}</span>
        </div>
      )}

      <div className="wf-vcompare-panel__foot">
        <span className="wf-vcompare-panel__foot-readout">{t('videoCompare.confirmDual')}</span>
        <button
          type="button"
          data-testid="wf-vcompare-confirm-btn"
          className="wf-vcompare-panel__submit"
          aria-label={t('videoCompare.confirmDual')}
          title={t('videoCompare.confirmDual')}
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

export default VideoCompareConfigPanel;
