/**
 * VideoBreakdownDraftCard — in-card dimension selector for newly created
 * draft `video_frame_breakdown` TableNodes, replacing VideoBreakdownModal.
 */

import React from 'react';
import { Check, Film } from 'lucide-react';
import {
  VIDEO_BREAKDOWN_DIMENSIONS,
  type VideoBreakdownDimension,
} from '../../../../shared/videoTools/breakdownContract.ts';
import { useT } from '../../../i18n';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoBreakdownDraftCardProps {
  dimensions: readonly VideoBreakdownDimension[];
  busy?: boolean;
  onToggleDimension: (dim: VideoBreakdownDimension) => void;
  onStart: () => void;
}

const DIM_LABEL_KEYS: Record<VideoBreakdownDimension, string> = {
  shots: 'breakdownVideo.dim.shots',
  motion: 'breakdownVideo.dim.motion',
  music: 'breakdownVideo.dim.music',
};

export const VideoBreakdownDraftCard: React.FC<VideoBreakdownDraftCardProps> = ({
  dimensions,
  busy = false,
  onToggleDimension,
  onStart,
}) => {
  const t = useT();
  const canStart = !busy && dimensions.length > 0;

  return (
    <div
      className="wf-video-breakdown-draft nodrag nowheel nopan"
      role="region"
      aria-label={t('breakdownVideo.modal.title')}
      data-video-breakdown-draft="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="wf-video-breakdown-draft__head">
        <Film size={15} aria-hidden="true" />
        <span className="wf-video-breakdown-draft__title">{t('breakdownVideo.modal.title')}</span>
      </div>

      <span className="wf-video-breakdown-draft__label">
        {t('breakdownVideo.modal.dimensionsLabel')}
      </span>

      <div
        className="wf-video-anchor-card__chips"
        role="group"
        aria-label={t('breakdownVideo.modal.dimensionsLabel')}
      >
        {VIDEO_BREAKDOWN_DIMENSIONS.map((dim) => {
          const active = dimensions.includes(dim);
          return (
            <button
              key={dim}
              type="button"
              disabled={busy}
              className={`wf-video-anchor-chip${active ? ' wf-video-anchor-chip--selected' : ''}`}
              aria-pressed={active}
              data-breakdown-dim={dim}
              onClick={() => onToggleDimension(dim)}
            >
              {active ? <Check size={13} aria-hidden="true" /> : null}
              <span>{t(DIM_LABEL_KEYS[dim])}</span>
            </button>
          );
        })}
      </div>

      {dimensions.length === 0 ? (
        <p className="wf-video-tools-empty-hint" data-breakdown-empty-hint="true">
          {t('breakdownVideo.minDimension')}
        </p>
      ) : null}

      <button
        type="button"
        className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-breakdown-draft__confirm"
        data-breakdown-confirm="true"
        disabled={!canStart}
        onClick={() => {
          if (!canStart) return;
          onStart();
        }}
      >
        {t('breakdownVideo.modal.confirm')}
      </button>
    </div>
  );
};

export default VideoBreakdownDraftCard;
