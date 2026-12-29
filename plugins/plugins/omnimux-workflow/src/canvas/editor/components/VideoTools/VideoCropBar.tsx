/**
 * VideoCropBar — compact floating control bar rendered below a video node
 * during inline crop mode. Shows cancel, ratio presets, live W x H readout,
 * audio keep/mute toggle, and confirm action.
 */

import React from 'react';
import { Check, Volume2, VolumeX, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import type { CropNormalizedRect } from '../../utils/planVideoCropDownstream.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import {
  CROP_ASPECT_PRESETS,
  computeEvenDisplayDims,
  type CropAspectPresetId,
} from './videoCropGeometry';

export interface VideoCropBarProps {
  crop: CropNormalizedRect;
  preset: CropAspectPresetId;
  keepAudio: boolean;
  sourceWidth?: number;
  sourceHeight?: number;
  onSelectPreset: (presetId: CropAspectPresetId, ratio: number | null) => void;
  onToggleKeepAudio: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export const VideoCropBar: React.FC<VideoCropBarProps> = ({
  crop,
  preset,
  keepAudio,
  sourceWidth,
  sourceHeight,
  onSelectPreset,
  onToggleKeepAudio,
  onConfirm,
  onCancel,
}) => {
  const t = useT();

  useCanvasDismissLayer({
    open: true,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: onCancel,
  });

  const dims = computeEvenDisplayDims(crop, sourceWidth, sourceHeight);
  const readout = dims
    ? `${dims.width} x ${dims.height}`
    : `${Math.round(crop.width * 100)}% x ${Math.round(crop.height * 100)}%`;

  return (
    <div
      className="wf-video-crop-bar wf-video-darkroom-bar nodrag nowheel nopan"
      data-video-crop-bar="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-video-crop-bar__row">
        <button
          type="button"
          className="wf-video-darkroom-icon-btn"
          aria-label={t('videoTools.common.cancel')}
          title={t('videoTools.common.cancel')}
          onClick={onCancel}
        >
          <X size={14} aria-hidden="true" />
        </button>

        <span className="wf-video-crop-bar__readout" data-crop-bar-readout="true">
          {readout}
        </span>

        <div className="wf-video-crop-bar__presets" role="group" aria-label={t('videoCrop.presetsLabel')}>
          {CROP_ASPECT_PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`wf-video-crop-bar__preset${preset === item.id ? ' wf-video-crop-bar__preset--active' : ''}`}
              aria-pressed={preset === item.id}
              data-crop-preset={item.id}
              onClick={() => onSelectPreset(item.id, item.ratio)}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>

        <div className="wf-video-crop-bar__actions">
          <button
            type="button"
            className={`wf-video-darkroom-icon-btn${!keepAudio ? ' wf-video-darkroom-icon-btn--muted' : ''}`}
            aria-label={keepAudio ? t('clipTrim.keepAudio') : t('clipTrim.muteAudio')}
            title={keepAudio ? t('clipTrim.keepAudio') : t('clipTrim.muteAudio')}
            aria-pressed={keepAudio}
            data-crop-audio-toggle="true"
            onClick={onToggleKeepAudio}
          >
            {keepAudio ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
          </button>

          <button
            type="button"
            className="wf-video-tools-btn wf-video-tools-btn--darkroom-ink wf-video-crop-bar__confirm"
            data-crop-confirm="true"
            onClick={onConfirm}
          >
            <Check size={13} aria-hidden="true" />
            <span>{t('videoCrop.confirm')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default VideoCropBar;
