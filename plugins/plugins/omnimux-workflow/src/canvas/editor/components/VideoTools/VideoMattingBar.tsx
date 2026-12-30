/**
 * VideoMattingBar — compact inline bar rendered beneath the source video node
 * (`VideoNodeInlineToolHost`, `kind: 'matting'`), replacing the legacy centered
 * modal while preserving all local portrait / chroma-key matting parameters.
 */

import React, { useCallback, useId, useMemo, useState } from 'react';
import {
  ArrowUp,
  ScanFace,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  CHROMA_KEY_SWATCHES,
  DEFAULT_VIDEO_MATTING_DRAFT,
  MATTING_BG_SWATCHES,
  validateVideoMattingDraft,
  type VideoMattingBackground,
  type VideoMattingDraft,
  type VideoMattingEngine,
  type VideoMattingMode,
} from '../../../../shared/videoTools/videoMattingContract.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoMattingBarProps {
  onConfirm: (draft: VideoMattingDraft) => void;
  onCancel: () => void;
}

const ENGINES: readonly VideoMattingEngine[] = ['portrait', 'chroma'];
const MODES: readonly VideoMattingMode[] = ['fast', 'quality'];
const BACKGROUNDS: readonly VideoMattingBackground[] = ['transparent', 'green', 'color', 'blur', 'mask'];

export const VideoMattingBar: React.FC<VideoMattingBarProps> = ({
  onConfirm,
  onCancel,
}) => {
  const t = useT();
  const drawerId = useId();
  const [draft, setDraft] = useState<VideoMattingDraft>({ ...DEFAULT_VIDEO_MATTING_DRAFT });
  const [tuningOpen, setTuningOpen] = useState(false);

  useCanvasDismissLayer({
    open: true,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: onCancel,
  });

  const patch = useCallback((partial: Partial<VideoMattingDraft>) => {
    setDraft((prev) => ({ ...prev, ...partial }));
  }, []);

  const validation = useMemo(() => validateVideoMattingDraft(draft), [draft]);
  const isValid = validation.ok;

  const handleSubmit = useCallback(() => {
    if (!validation.ok) return;
    onConfirm(validation.draft);
  }, [onConfirm, validation]);

  const isTransparent = draft.background === 'transparent';

  return (
    <div
      className={`wf-video-matting-bar wf-video-darkroom-bar nodrag nowheel nopan${tuningOpen ? ' wf-video-matting-bar--expanded' : ''}`}
      role="region"
      aria-label={t('videoMatting.title')}
      data-video-matting-bar="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-video-matting-bar__row">
        <button
          type="button"
          className="wf-video-darkroom-icon-btn"
          aria-label={t('videoMatting.cancel')}
          title={t('videoMatting.cancel')}
          onClick={onCancel}
        >
          <X size={14} aria-hidden="true" />
        </button>

        <span className="wf-video-sub-bar__label">
          <ScanFace size={13} aria-hidden="true" />
          <span>{t('videoMatting.title')}</span>
        </span>

        <div
          className="wf-video-sub-bar__methods"
          role="group"
          aria-label={t('videoMatting.engineLabel')}
        >
          {ENGINES.map((engine) => {
            const active = draft.engine === engine;
            return (
              <button
                key={engine}
                type="button"
                className={`wf-video-sub-bar__method${active ? ' wf-video-sub-bar__method--active' : ''}`}
                aria-pressed={active}
                data-matting-engine={engine}
                onClick={() => patch({ engine })}
              >
                {t(`videoMatting.engine.${engine}`)}
              </button>
            );
          })}
        </div>

        <div className="wf-video-sub-bar__actions">
          <button
            type="button"
            className={`wf-video-darkroom-icon-btn${tuningOpen ? ' wf-video-darkroom-icon-btn--active' : ''}`}
            aria-label={t('videoMatting.tuneToggle')}
            title={t('videoMatting.tuneToggle')}
            aria-expanded={tuningOpen}
            aria-controls={drawerId}
            data-matting-tune="true"
            onClick={() => setTuningOpen((prev) => !prev)}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
          </button>

          <button
            type="button"
            className={`wf-video-darkroom-icon-btn${!draft.keepAudio ? ' wf-video-darkroom-icon-btn--muted' : ''}`}
            aria-label={t('videoMatting.keepAudioLabel')}
            title={t('videoMatting.keepAudioLabel')}
            aria-pressed={draft.keepAudio}
            data-matting-audio="true"
            onClick={() => patch({ keepAudio: !draft.keepAudio })}
          >
            {draft.keepAudio ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
          </button>

          <button
            type="button"
            className="wf-video-tools-btn wf-video-tools-btn--darkroom-ink wf-video-matting-bar__confirm"
            disabled={!isValid}
            aria-label={t('videoMatting.confirm')}
            title={t('videoMatting.confirm')}
            data-matting-confirm="true"
            onClick={handleSubmit}
          >
            <ArrowUp size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="wf-video-matting-bar__subrow">
        <div
          className="wf-video-sub-bar__methods wf-video-matting-bar__bgs"
          role="group"
          aria-label={t('videoMatting.backgroundLabel')}
        >
          {BACKGROUNDS.map((bg) => {
            const active = draft.background === bg;
            return (
              <button
                key={bg}
                type="button"
                className={`wf-video-sub-bar__method${active ? ' wf-video-sub-bar__method--active' : ''}`}
                aria-pressed={active}
                data-matting-bg={bg}
                onClick={() => patch({ background: bg })}
              >
                {t(`videoMatting.bg.${bg}`)}
              </button>
            );
          })}
        </div>
        <span className="wf-video-matting-bar__meta">
          {isTransparent ? t('videoMatting.footerWebm') : t('videoMatting.footerMp4')}
        </span>
      </div>

      {tuningOpen ? (
        <div id={drawerId} className="wf-video-matting-bar__drawer" data-matting-drawer="true">
          {draft.engine === 'portrait' ? (
            <div className="wf-video-matting-bar__group">
              <span className="wf-video-matting-bar__label">{t('videoMatting.modeLabel')}</span>
              <div className="wf-video-sub-bar__methods" role="group" aria-label={t('videoMatting.modeLabel')}>
                {MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`wf-video-sub-bar__method${draft.mode === m ? ' wf-video-sub-bar__method--active' : ''}`}
                    aria-pressed={draft.mode === m}
                    data-matting-mode={m}
                    onClick={() => patch({ mode: m })}
                  >
                    {t(`videoMatting.mode.${m}`)}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="wf-video-matting-bar__group wf-video-matting-bar__group--wrap">
              <span className="wf-video-matting-bar__label">{t('videoMatting.keyColorLabel')}</span>
              <div className="wf-video-matting-swatches" role="group" aria-label={t('videoMatting.keyColorLabel')}>
                {CHROMA_KEY_SWATCHES.map((swatch) => (
                  <button
                    key={swatch.id}
                    type="button"
                    className={`wf-video-matting-swatch${draft.keyColor === swatch.hex ? ' wf-video-matting-swatch--active' : ''}`}
                    style={{ backgroundColor: swatch.hex }}
                    aria-label={t(swatch.labelKey)}
                    aria-pressed={draft.keyColor === swatch.hex}
                    onClick={() => patch({ keyColor: swatch.hex })}
                  />
                ))}
                <input
                  type="color"
                  className="wf-video-matting-color-input"
                  aria-label={t('videoMatting.customKeyColor')}
                  value={draft.keyColor}
                  onChange={(e) => patch({ keyColor: e.target.value.toLowerCase() })}
                />
              </div>

              <label className="wf-video-matting-bar__slider">
                <span>{t('videoMatting.similarityLabel')}</span>
                <input
                  type="range"
                  min={0.01}
                  max={0.6}
                  step={0.01}
                  value={draft.similarity}
                  data-matting-similarity="true"
                  onChange={(e) => patch({ similarity: Number(e.target.value) })}
                />
                <span className="wf-video-matting-slider__val">{draft.similarity.toFixed(2)}</span>
              </label>

              <label className="wf-video-matting-bar__slider">
                <span>{t('videoMatting.blendLabel')}</span>
                <input
                  type="range"
                  min={0}
                  max={0.5}
                  step={0.01}
                  value={draft.blend}
                  onChange={(e) => patch({ blend: Number(e.target.value) })}
                />
                <span className="wf-video-matting-slider__val">{draft.blend.toFixed(2)}</span>
              </label>

              <label className="wf-video-matting-bar__check">
                <input
                  type="checkbox"
                  checked={draft.despill}
                  data-matting-despill="true"
                  onChange={(e) => patch({ despill: e.target.checked })}
                />
                <span>{t('videoMatting.despillLabel')}</span>
              </label>
            </div>
          )}

          {draft.background === 'color' ? (
            <div className="wf-video-matting-bar__group">
              <span className="wf-video-matting-bar__label">{t('videoMatting.bgColorLabel')}</span>
              <div className="wf-video-matting-swatches" role="group" aria-label={t('videoMatting.bgColorLabel')}>
                {MATTING_BG_SWATCHES.map((swatch) => (
                  <button
                    key={swatch.id}
                    type="button"
                    className={`wf-video-matting-swatch${draft.backgroundColor === swatch.hex ? ' wf-video-matting-swatch--active' : ''}`}
                    style={{ backgroundColor: swatch.hex }}
                    aria-label={t(swatch.labelKey)}
                    aria-pressed={draft.backgroundColor === swatch.hex}
                    onClick={() => patch({ backgroundColor: swatch.hex })}
                  />
                ))}
                <input
                  type="color"
                  className="wf-video-matting-color-input"
                  aria-label={t('videoMatting.customBgColor')}
                  value={draft.backgroundColor}
                  onChange={(e) => patch({ backgroundColor: e.target.value.toLowerCase() })}
                />
              </div>
            </div>
          ) : null}

          {draft.background === 'blur' ? (
            <label className="wf-video-matting-bar__slider">
              <span>{t('videoMatting.blurAmountLabel')}</span>
              <input
                type="range"
                min={1}
                max={40}
                step={1}
                value={draft.blurAmount}
                onChange={(e) => patch({ blurAmount: Number(e.target.value) })}
              />
              <span className="wf-video-matting-slider__val">{draft.blurAmount}</span>
            </label>
          ) : null}

          <div className="wf-video-matting-bar__foot">
            <label className="wf-video-matting-bar__slider">
              <span>{t('videoMatting.edgeBlurLabel')}</span>
              <input
                type="range"
                min={0}
                max={12}
                step={0.5}
                value={draft.edgeBlur}
                data-matting-edge-blur="true"
                onChange={(e) => patch({ edgeBlur: Number(e.target.value) })}
              />
              <span className="wf-video-matting-slider__val">{draft.edgeBlur.toFixed(1)}</span>
            </label>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default VideoMattingBar;
