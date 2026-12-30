/**
 * VideoSubtitleRemoveBar — compact inline bar rendered below a video card for
 * both `智能去字幕` (auto) and `框选去字幕` (box) modes.
 */

import React from 'react';
import { Check, Eraser, Redo2, RotateCcw, Undo2, Volume2, VolumeX, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import type {
  SubtitleCleanMethod,
  SubtitleRemoveMode,
} from '../../../../workflow/videoCleanRegion/schema.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

const SUBTITLE_CLEAN_METHODS: readonly { id: SubtitleCleanMethod; labelKey: string }[] = [
  { id: 'auto', labelKey: 'removeSubtitle.methodAuto' },
  { id: 'delogo', labelKey: 'removeSubtitle.methodDelogo' },
  { id: 'blur', labelKey: 'removeSubtitle.methodBlur' },
];

export interface VideoSubtitleRemoveBarProps {
  mode: SubtitleRemoveMode;
  method?: SubtitleCleanMethod;
  boxCount: number;
  canUndo: boolean;
  canRedo: boolean;
  keepAudio: boolean;
  onSelectMethod?: (method: SubtitleCleanMethod) => void;
  onUndo: () => void;
  onRedo: () => void;
  onClear: () => void;
  onToggleKeepAudio: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export const VideoSubtitleRemoveBar: React.FC<VideoSubtitleRemoveBarProps> = ({
  mode,
  method = 'auto',
  boxCount,
  canUndo,
  canRedo,
  keepAudio,
  onSelectMethod,
  onUndo,
  onRedo,
  onClear,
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

  const canConfirm = mode === 'auto' || boxCount > 0;

  return (
    <div
      className="wf-video-sub-bar wf-video-darkroom-bar nodrag nowheel nopan"
      data-video-sub-bar={mode}
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-video-sub-bar__row">
        <button
          type="button"
          className="wf-video-darkroom-icon-btn"
          aria-label={t('videoTools.common.cancel')}
          title={t('videoTools.common.cancel')}
          onClick={onCancel}
        >
          <X size={14} aria-hidden="true" />
        </button>

        <span className="wf-video-sub-bar__label">
          <Eraser size={13} aria-hidden="true" />
          <span>{mode === 'auto' ? t('removeSubtitle.autoTitle') : t('removeSubtitle.boxTitle')}</span>
          {mode === 'box' && boxCount > 0 ? (
            <span className="wf-video-sub-bar__count" data-sub-box-count="true">
              {boxCount}
            </span>
          ) : null}
        </span>

        <div
          className="wf-video-sub-bar__methods"
          role="group"
          aria-label={t('removeSubtitle.methodLabel')}
        >
          {SUBTITLE_CLEAN_METHODS.map((item) => {
            const active = method === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`wf-video-sub-bar__method${active ? ' wf-video-sub-bar__method--active' : ''}`}
                aria-pressed={active}
                data-sub-method={item.id}
                onClick={() => onSelectMethod?.(item.id)}
              >
                {t(item.labelKey)}
              </button>
            );
          })}
        </div>

        <div className="wf-video-sub-bar__actions">
          {mode === 'box' ? (
            <>
              <button
                type="button"
                className="wf-video-darkroom-icon-btn"
                aria-label={t('removeSubtitle.undo')}
                title={t('removeSubtitle.undo')}
                disabled={!canUndo}
                data-sub-undo="true"
                onClick={onUndo}
              >
                <Undo2 size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="wf-video-darkroom-icon-btn"
                aria-label={t('removeSubtitle.redo')}
                title={t('removeSubtitle.redo')}
                disabled={!canRedo}
                data-sub-redo="true"
                onClick={onRedo}
              >
                <Redo2 size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="wf-video-darkroom-icon-btn"
                aria-label={t('removeSubtitle.reset')}
                title={t('removeSubtitle.reset')}
                disabled={boxCount === 0}
                data-sub-reset="true"
                onClick={onClear}
              >
                <RotateCcw size={14} aria-hidden="true" />
              </button>
            </>
          ) : null}

          <button
            type="button"
            className={`wf-video-darkroom-icon-btn${!keepAudio ? ' wf-video-darkroom-icon-btn--muted' : ''}`}
            aria-label={keepAudio ? t('clipTrim.keepAudio') : t('clipTrim.muteAudio')}
            title={keepAudio ? t('clipTrim.keepAudio') : t('clipTrim.muteAudio')}
            aria-pressed={keepAudio}
            data-sub-audio-toggle="true"
            onClick={onToggleKeepAudio}
          >
            {keepAudio ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
          </button>

          <button
            type="button"
            className="wf-video-tools-btn wf-video-tools-btn--darkroom-ink wf-video-sub-bar__confirm"
            disabled={!canConfirm}
            data-sub-confirm="true"
            onClick={onConfirm}
          >
            <Check size={13} aria-hidden="true" />
            <span>{t('removeSubtitle.confirm')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default VideoSubtitleRemoveBar;
