/**
 * VideoReshootConfigPanel — two-tier bottom ConfigPanelShell editor for
 * downstream `video_reshoot` nodes, replacing the source-anchored inline bar.
 *
 * Tier 1: `VideoRangeScrubber` for full-clip or sub-range selection synced with
 *         the draft node's source video preview.
 * Tier 2: Live model badge, reshoot prompt input, explicit unavailable notice,
 *         and submit button.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUp, Loader2, RefreshCw } from 'lucide-react';
import type { ResolvedCloudVideoModel } from '../../../../shared/videoTools/cloudVideoToolCatalog.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { useT } from '../../../i18n';
import type { VideoReshootParams } from '../../utils/planVideoReshootDownstream.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { VideoRangeScrubber } from './VideoRangeScrubber';

export interface VideoReshootConfigPanelProps {
  nodeData: MaterialNodeData;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  resolvedModel: ResolvedCloudVideoModel | null;
  submitting?: boolean;
  execBusy?: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onSeekPreview?: (seconds: number) => void;
  onConfirm: (params: VideoReshootParams) => void;
}

const MIN_SPAN = 0.1;

function readPositiveNumber(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= MIN_SPAN ? raw : fallback;
}

export const VideoReshootConfigPanel: React.FC<VideoReshootConfigPanelProps> = ({
  nodeData,
  videoRef,
  resolvedModel,
  submitting = false,
  execBusy = false,
  onUpdateNodeData,
  onSeekPreview,
  onConfirm,
}) => {
  const t = useT();
  const dataRecord = nodeData as Record<string, unknown>;
  const busy = submitting || execBusy;

  const [liveDuration, setLiveDuration] = useState<number | undefined>(() => {
    const d = videoRef?.current?.duration;
    return typeof d === 'number' && Number.isFinite(d) && d >= MIN_SPAN ? d : undefined;
  });

  useEffect(() => {
    const el = videoRef?.current;
    if (!el) return;
    const sync = () => {
      if (Number.isFinite(el.duration) && el.duration >= MIN_SPAN) {
        setLiveDuration(el.duration);
      }
    };
    sync();
    el.addEventListener('loadedmetadata', sync);
    el.addEventListener('durationchange', sync);
    return () => {
      el.removeEventListener('loadedmetadata', sync);
      el.removeEventListener('durationchange', sync);
    };
  }, [videoRef]);

  const storedDuration = readPositiveNumber(dataRecord.sourceDurationSeconds ?? dataRecord.duration, 10);
  const safeDuration = Number((liveDuration ?? storedDuration).toFixed(2));
  const rawStart = typeof dataRecord.reshootStartSeconds === 'number' && Number.isFinite(dataRecord.reshootStartSeconds)
    ? dataRecord.reshootStartSeconds
    : 0;
  const rawEnd = typeof dataRecord.reshootEndSeconds === 'number' && Number.isFinite(dataRecord.reshootEndSeconds)
    ? dataRecord.reshootEndSeconds
    : safeDuration;
  const start = Math.max(0, Math.min(rawStart, Math.max(0, safeDuration - MIN_SPAN)));
  const end = Math.max(start + MIN_SPAN, Math.min(rawEnd || safeDuration, safeDuration));
  const prompt = typeof nodeData.prompt === 'string' ? nodeData.prompt : '';

  const handleRangeChange = useCallback(
    (nextStart: number, nextEnd: number) => {
      onUpdateNodeData({
        reshootStartSeconds: nextStart,
        reshootEndSeconds: nextEnd,
      } as Partial<MaterialNodeData>);
    },
    [onUpdateNodeData],
  );

  const canConfirm = Boolean(resolvedModel) && !busy && end - start >= MIN_SPAN - 1e-6;

  return (
    <div
      className="wf-video-reshoot-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('pill.clipReshoot')}
      data-video-reshoot-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-video-reshoot-panel__head">
        <RefreshCw size={14} aria-hidden="true" />
        <span className="wf-video-reshoot-bar__title">{t('pill.clipReshoot')}</span>
        {resolvedModel ? (
          <span className="wf-video-reshoot-bar__model" data-reshoot-model={resolvedModel.modelId}>
            {resolvedModel.label}
          </span>
        ) : (
          <span className="wf-video-reshoot-bar__model wf-video-reshoot-bar__model--unavailable">
            {t('videoReshoot.noModelShort')}
          </span>
        )}
      </div>

      <VideoRangeScrubber
        duration={safeDuration}
        start={start}
        end={end}
        disabled={busy}
        startAriaLabel={t('clipTrim.startLabel')}
        endAriaLabel={t('clipTrim.endLabel')}
        onChange={handleRangeChange}
        onSeekPreview={onSeekPreview}
      />

      <div className="wf-video-reshoot-panel__bottom">
        <textarea
          className="wf-video-reshoot-bar__prompt wf-video-reshoot-panel__prompt"
          rows={2}
          maxLength={2000}
          disabled={busy}
          value={prompt}
          placeholder={t('videoReshoot.promptPlaceholder')}
          aria-label={t('videoReshoot.promptLabel')}
          data-reshoot-prompt="true"
          onChange={(e) => onUpdateNodeData({ prompt: e.target.value })}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <button
          type="button"
          className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-reshoot-panel__submit"
          data-reshoot-confirm="true"
          aria-label={submitting ? t('videoReshoot.trimming') : t('videoReshoot.runGenerate')}
          title={submitting ? t('videoReshoot.trimming') : t('videoReshoot.runGenerate')}
          disabled={!canConfirm}
          onClick={() => {
            if (!canConfirm) return;
            onConfirm({ startSeconds: start, endSeconds: end, durationSeconds: safeDuration, prompt });
          }}
        >
          {submitting
            ? <Loader2 size={15} className="wf-slot-well__spin" aria-hidden="true" />
            : <ArrowUp size={15} aria-hidden="true" />}
        </button>
      </div>

      {!resolvedModel ? (
        <p className="wf-video-reshoot-bar__notice" role="status" data-reshoot-unavailable="true">
          {t('videoReshoot.unavailableModel')}
        </p>
      ) : null}
    </div>
  );
};

export default VideoReshootConfigPanel;
