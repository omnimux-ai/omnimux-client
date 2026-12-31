/**
 * VideoSlowmoCompareConfigPanel — bottom ConfigPanelShell editor for downstream
 * `video_compare` (`reveal_slowmo`) nodes, replacing `VideoSlowmoCompareModal`.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowUp, Clock3 } from 'lucide-react';
import {
  VIDEO_COMPARE_FRAME_HOLD_PRESETS,
  VIDEO_COMPARE_FREEZE_PRESETS,
  VIDEO_COMPARE_ZOOM_PRESETS,
  buildDefaultRevealSlowmoDraft,
  estimateRevealSlowmoDurationSeconds,
  normalizeVideoCompareDraft,
  validateVideoCompareSlowmoDraft,
  type VideoCompareSlowmoDraft,
} from '../../../../shared/videoTools/videoCompareContract.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { useT } from '../../../i18n';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoSlowmoCompareConfigPanelProps {
  nodeData: MaterialNodeData;
  busy: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onRun: () => void;
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function readPersistedDraft(dataRecord: Record<string, unknown>, sourceDuration?: number): VideoCompareSlowmoDraft {
  const raw = dataRecord.compareDraft;
  if (raw && typeof raw === 'object' && (raw as { mode?: unknown }).mode === 'reveal_slowmo') {
    const normalized = normalizeVideoCompareDraft(raw as Partial<VideoCompareSlowmoDraft>, sourceDuration);
    if (normalized.mode === 'reveal_slowmo') return normalized;
  }
  return buildDefaultRevealSlowmoDraft(sourceDuration);
}

export const VideoSlowmoCompareConfigPanel: React.FC<VideoSlowmoCompareConfigPanelProps> = ({
  nodeData,
  busy,
  onUpdateNodeData,
  onRun,
}) => {
  const t = useT();
  const dataRecord = nodeData as Record<string, unknown>;
  const sourceDuration = readPositiveNumber(dataRecord.sourceVideoDuration);
  const dimsObj = (dataRecord.sourceVideoDimensions && typeof dataRecord.sourceVideoDimensions === 'object')
    ? (dataRecord.sourceVideoDimensions as { width?: unknown; height?: unknown })
    : undefined;
  const sourceWidth = readPositiveNumber(dimsObj?.width);
  const sourceHeight = readPositiveNumber(dimsObj?.height);
  const draft = readPersistedDraft(dataRecord, sourceDuration);

  const [startInput, setStartInput] = useState<string>(() => String(draft.revealStartSeconds));
  const [endInput, setEndInput] = useState<string>(() => String(draft.revealEndSeconds));
  const [leadInput, setLeadInput] = useState<string>(() => String(draft.leadInSeconds));
  const [reactInput, setReactInput] = useState<string>(() => String(draft.reactionSeconds));

  const lastRef = useRef({
    revealStartSeconds: draft.revealStartSeconds,
    revealEndSeconds: draft.revealEndSeconds,
    leadInSeconds: draft.leadInSeconds,
    reactionSeconds: draft.reactionSeconds,
  });

  useEffect(() => {
    if (lastRef.current.revealStartSeconds !== draft.revealStartSeconds) {
      lastRef.current.revealStartSeconds = draft.revealStartSeconds;
      setStartInput(String(draft.revealStartSeconds));
    }
    if (lastRef.current.revealEndSeconds !== draft.revealEndSeconds) {
      lastRef.current.revealEndSeconds = draft.revealEndSeconds;
      setEndInput(String(draft.revealEndSeconds));
    }
    if (lastRef.current.leadInSeconds !== draft.leadInSeconds) {
      lastRef.current.leadInSeconds = draft.leadInSeconds;
      setLeadInput(String(draft.leadInSeconds));
    }
    if (lastRef.current.reactionSeconds !== draft.reactionSeconds) {
      lastRef.current.reactionSeconds = draft.reactionSeconds;
      setReactInput(String(draft.reactionSeconds));
    }
  }, [draft.leadInSeconds, draft.reactionSeconds, draft.revealEndSeconds, draft.revealStartSeconds]);

  const parsedDraft = useMemo<VideoCompareSlowmoDraft>(() => ({
    ...draft,
    revealStartSeconds: startInput.trim() === '' ? Number.NaN : Number(startInput),
    revealEndSeconds: endInput.trim() === '' ? Number.NaN : Number(endInput),
    leadInSeconds: leadInput.trim() === '' ? Number.NaN : Number(leadInput),
    reactionSeconds: reactInput.trim() === '' ? Number.NaN : Number(reactInput),
  }), [draft, endInput, leadInput, reactInput, startInput]);

  const validation = useMemo(
    () => validateVideoCompareSlowmoDraft(parsedDraft, sourceDuration),
    [parsedDraft, sourceDuration],
  );

  const estimatedDuration = useMemo(
    () => (validation.ok ? estimateRevealSlowmoDurationSeconds(validation.draft, sourceDuration, 30) : null),
    [sourceDuration, validation],
  );

  const commitField = useCallback(
    (field: 'revealStartSeconds' | 'revealEndSeconds' | 'leadInSeconds' | 'reactionSeconds', raw: string) => {
      if (field === 'revealStartSeconds') setStartInput(raw);
      else if (field === 'revealEndSeconds') setEndInput(raw);
      else if (field === 'leadInSeconds') setLeadInput(raw);
      else setReactInput(raw);

      const parsed = raw.trim() === '' ? Number.NaN : Number(raw);
      if (Number.isFinite(parsed)) {
        lastRef.current[field] = parsed;
        onUpdateNodeData({ compareDraft: { ...draft, [field]: parsed } });
      }
    },
    [draft, onUpdateNodeData],
  );

  const patchPreset = useCallback(
    (partial: Partial<VideoCompareSlowmoDraft>) => {
      onUpdateNodeData({ compareDraft: { ...draft, ...partial } });
    },
    [draft, onUpdateNodeData],
  );

  const dims = sourceWidth && sourceHeight ? `${sourceWidth}×${sourceHeight}` : '';
  const srcDur = sourceDuration ? `${sourceDuration.toFixed(1)}s` : '';
  const est = estimatedDuration !== null
    ? t('videoCompare.estOutput').replace('{sec}', estimatedDuration.toFixed(1))
    : '';
  const summary = [dims, srcDur, est].filter(Boolean).join('  ');

  const errorKey = !validation.ok
    ? (validation.reason === 'duration_too_long'
        ? 'videoCompare.err.durationTooLong'
        : validation.reason === 'span_too_long'
          ? 'videoCompare.err.spanTooLong'
          : validation.reason === 'exceeds_duration'
            ? 'videoCompare.err.exceedsDuration'
            : validation.reason === 'invalid_range'
              ? 'videoCompare.err.invalidRange'
              : 'videoCompare.err.invalidParams')
    : null;

  return (
    <div
      className="wf-vslowmo-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('videoCompare.slowmoTitle')}
      data-video-slowmo-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-vslowmo-panel__head">
        <div className="wf-vslowmo-panel__title-group">
          <Clock3 size={14} aria-hidden="true" />
          <span className="wf-vslowmo-panel__title">{t('videoCompare.slowmoTitle')}</span>
        </div>
        {summary && (
          <span className="wf-vslowmo-panel__meta" data-testid="wf-vslowmo-summary">
            {summary}
          </span>
        )}
      </div>

      <div className="wf-vslowmo-panel__two-col">
        <label className="wf-vslowmo-panel__field">
          <span className="wf-vslowmo-panel__label">{t('videoCompare.startSeconds')}</span>
          <input
            type="number"
            data-testid="wf-vslowmo-start"
            className="wf-vslowmo-panel__input"
            disabled={busy}
            step="0.1"
            min="0"
            value={startInput}
            onChange={(event) => commitField('revealStartSeconds', event.target.value)}
          />
        </label>
        <label className="wf-vslowmo-panel__field">
          <span className="wf-vslowmo-panel__label">{t('videoCompare.endSeconds')}</span>
          <input
            type="number"
            data-testid="wf-vslowmo-end"
            className="wf-vslowmo-panel__input"
            disabled={busy}
            step="0.1"
            min="0.1"
            value={endInput}
            onChange={(event) => commitField('revealEndSeconds', event.target.value)}
          />
        </label>
      </div>

      <div className="wf-vslowmo-panel__field">
        <div className="wf-vslowmo-panel__label-row">
          <span>{t('videoCompare.frameHoldLabel')}</span>
          <span className="wf-vslowmo-panel__val">{draft.frameHoldSeconds.toFixed(2)}s</span>
        </div>
        <div className="wf-vslowmo-panel__presets" role="group" aria-label={t('videoCompare.frameHoldLabel')}>
          {VIDEO_COMPARE_FRAME_HOLD_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={busy}
              aria-pressed={draft.frameHoldSeconds === preset}
              className={`wf-vslowmo-panel__preset${draft.frameHoldSeconds === preset ? ' wf-vslowmo-panel__preset--active' : ''}`}
              onClick={() => patchPreset({ frameHoldSeconds: preset })}
            >
              {preset}s
            </button>
          ))}
        </div>
      </div>

      <div className="wf-vslowmo-panel__field">
        <div className="wf-vslowmo-panel__label-row">
          <span>{t('videoCompare.freezeLabel')}</span>
          <span className="wf-vslowmo-panel__val">
            {draft.freezeSeconds === 0 ? t('videoCompare.freezeNone') : `${draft.freezeSeconds.toFixed(1)}s`}
          </span>
        </div>
        <div className="wf-vslowmo-panel__presets" role="group" aria-label={t('videoCompare.freezeLabel')}>
          {VIDEO_COMPARE_FREEZE_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={busy}
              aria-pressed={draft.freezeSeconds === preset}
              className={`wf-vslowmo-panel__preset${draft.freezeSeconds === preset ? ' wf-vslowmo-panel__preset--active' : ''}`}
              onClick={() => patchPreset({ freezeSeconds: preset })}
            >
              {preset === 0 ? t('videoCompare.freezeNone') : `${preset}s`}
            </button>
          ))}
        </div>
      </div>

      <div className="wf-vslowmo-panel__field">
        <div className="wf-vslowmo-panel__label-row">
          <span>{t('videoCompare.zoomLabel')}</span>
          <span className="wf-vslowmo-panel__val">{draft.zoomFactor}x</span>
        </div>
        <div className="wf-vslowmo-panel__presets" role="group" aria-label={t('videoCompare.zoomLabel')}>
          {VIDEO_COMPARE_ZOOM_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={busy}
              aria-pressed={draft.zoomFactor === preset}
              className={`wf-vslowmo-panel__preset${draft.zoomFactor === preset ? ' wf-vslowmo-panel__preset--active' : ''}`}
              onClick={() => patchPreset({ zoomFactor: preset })}
            >
              {preset}x
            </button>
          ))}
        </div>
      </div>

      <div className="wf-vslowmo-panel__two-col">
        <label className="wf-vslowmo-panel__field">
          <span className="wf-vslowmo-panel__label">{t('videoCompare.leadInSeconds')}</span>
          <input
            type="number"
            data-testid="wf-vslowmo-lead"
            className="wf-vslowmo-panel__input"
            disabled={busy}
            step="0.1"
            min="0"
            max="10"
            value={leadInput}
            onChange={(event) => commitField('leadInSeconds', event.target.value)}
          />
        </label>
        <label className="wf-vslowmo-panel__field">
          <span className="wf-vslowmo-panel__label">{t('videoCompare.reactionSeconds')}</span>
          <input
            type="number"
            data-testid="wf-vslowmo-react"
            className="wf-vslowmo-panel__input"
            disabled={busy}
            step="0.1"
            min="0"
            max="10"
            value={reactInput}
            onChange={(event) => commitField('reactionSeconds', event.target.value)}
          />
        </label>
      </div>

      {!validation.ok && errorKey && (
        <div className="wf-vslowmo-panel__alert" role="alert" data-testid="wf-vslowmo-alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{t(errorKey)}</span>
        </div>
      )}

      <div className="wf-vslowmo-panel__foot">
        <span className="wf-vslowmo-panel__foot-readout">
          {est || t('videoCompare.slowmoTitle')}
        </span>
        <button
          type="button"
          data-testid="wf-vslowmo-confirm-btn"
          className="wf-video-tools-btn wf-video-tools-btn--primary wf-vslowmo-panel__submit"
          aria-label={t('videoCompare.confirmSlowmo')}
          title={t('videoCompare.confirmSlowmo')}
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

export default VideoSlowmoCompareConfigPanel;
