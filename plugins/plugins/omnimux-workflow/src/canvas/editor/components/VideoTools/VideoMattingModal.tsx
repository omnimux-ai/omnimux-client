/**
 * VideoMattingModal — opaque L2 modal for local portrait (MODNet ONNX)
 * and chroma-key (FFmpeg) video matting (`smart-matting`).
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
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

export interface VideoMattingModalProps {
  open: boolean;
  label?: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  onConfirm: (draft: VideoMattingDraft) => void;
  onClose: () => void;
}

const BACKGROUNDS: readonly VideoMattingBackground[] = ['transparent', 'green', 'color', 'blur', 'mask'];
const MODES: readonly VideoMattingMode[] = ['fast', 'quality'];

export const VideoMattingModal: React.FC<VideoMattingModalProps> = ({
  open,
  label,
  durationSeconds,
  width,
  height,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [draft, setDraft] = useState<VideoMattingDraft>({ ...DEFAULT_VIDEO_MATTING_DRAFT });
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setDraft({ ...DEFAULT_VIDEO_MATTING_DRAFT });
      const frame = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => { cancelAnimationFrame(frame); };
    }
    if (!open && wasOpen) {
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => () => {
    if (wasOpenRef.current && prevFocusRef.current?.isConnected) {
      prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, []);

  useCanvasDismissLayer({
    open,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: onClose,
  });

  const patch = useCallback((partial: Partial<VideoMattingDraft>) => {
    setDraft((prev) => ({ ...prev, ...partial }));
  }, []);

  const handleEngine = useCallback((engine: VideoMattingEngine) => {
    patch({ engine });
  }, [patch]);

  const handleSubmit = useCallback(() => {
    const res = validateVideoMattingDraft(draft);
    if (!res.ok) return;
    onConfirm(res.draft);
  }, [draft, onConfirm]);

  if (!open || typeof document === 'undefined') return null;

  const isValid = validateVideoMattingDraft(draft).ok;
  const dimsText = width && height ? `${width} × ${height}` : '';
  const durText = typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0
    ? `${durationSeconds.toFixed(1)}s`
    : '';
  const metaText = [dimsText, durText].filter(Boolean).join(' ');
  const isTransparent = draft.background === 'transparent';

  return createPortal(
    <div
      className="wf-video-tools-backdrop"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(event) => {
        stopToolbarNativeEvent(event);
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="wf-video-tools-dialog wf-video-matting-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-matting-title"
        onClick={stopToolbarNativeEvent}
      >
        <div className="wf-video-tools-dialog__header">
          <div>
            <h2 className="wf-video-tools-dialog__title" id="wf-video-matting-title">
              {t('videoMatting.title')}
            </h2>
            <p className="wf-video-tools-dialog__desc">{t('videoMatting.desc')}</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoMatting.cancel')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="wf-video-matting-body">
          <div className="wf-video-upscale-source">
            <div className="wf-video-upscale-source__badge">{t('videoMatting.sourceBadge')}</div>
            <div className="wf-video-upscale-source__meta">
              <div className="wf-video-upscale-source__name">{label || t('videoMatting.sourceFallback')}</div>
              {metaText && <div className="wf-video-upscale-source__sub">{metaText}</div>}
            </div>
          </div>

          <div className="wf-video-matting-segmented" role="tablist" aria-label={t('videoMatting.engineLabel')}>
            <button
              type="button"
              role="tab"
              aria-selected={draft.engine === 'portrait'}
              className={`wf-video-matting-seg-btn${draft.engine === 'portrait' ? ' wf-video-matting-seg-btn--active' : ''}`}
              onClick={() => handleEngine('portrait')}
            >
              {t('videoMatting.engine.portrait')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={draft.engine === 'chroma'}
              className={`wf-video-matting-seg-btn${draft.engine === 'chroma' ? ' wf-video-matting-seg-btn--active' : ''}`}
              onClick={() => handleEngine('chroma')}
            >
              {t('videoMatting.engine.chroma')}
            </button>
          </div>

          {draft.engine === 'portrait' ? (
            <div className="wf-video-upscale-section">
              <div className="wf-video-tools-section-label">{t('videoMatting.modeLabel')}</div>
              <div className="wf-video-tools-chip-grid">
                {MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`wf-video-tools-chip${draft.mode === m ? ' wf-video-tools-chip--selected' : ''}`}
                    aria-pressed={draft.mode === m}
                    onClick={() => patch({ mode: m })}
                  >
                    {t(`videoMatting.mode.${m}`)}
                  </button>
                ))}
              </div>
              <p className="wf-video-matting-note">{t('videoMatting.portraitHint')}</p>
            </div>
          ) : (
            <div className="wf-video-upscale-section">
              <div className="wf-video-tools-section-label">{t('videoMatting.keyColorLabel')}</div>
              <div className="wf-video-matting-swatches">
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
                <span className="wf-video-matting-hex">{draft.keyColor}</span>
              </div>

              <label className="wf-video-matting-slider">
                <span className="wf-video-matting-slider__head">
                  <span>{t('videoMatting.similarityLabel')}</span>
                  <span className="wf-video-matting-slider__val">{draft.similarity.toFixed(2)}</span>
                </span>
                <input
                  type="range"
                  min={0.01}
                  max={0.6}
                  step={0.01}
                  value={draft.similarity}
                  onChange={(e) => patch({ similarity: Number(e.target.value) })}
                />
              </label>

              <label className="wf-video-matting-slider">
                <span className="wf-video-matting-slider__head">
                  <span>{t('videoMatting.blendLabel')}</span>
                  <span className="wf-video-matting-slider__val">{draft.blend.toFixed(2)}</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={0.5}
                  step={0.01}
                  value={draft.blend}
                  onChange={(e) => patch({ blend: Number(e.target.value) })}
                />
              </label>

              <label className="wf-video-intro-checkbox">
                <input
                  type="checkbox"
                  checked={draft.despill}
                  onChange={(e) => patch({ despill: e.target.checked })}
                />
                <span>{t('videoMatting.despillLabel')}</span>
              </label>
            </div>
          )}

          <div className="wf-video-upscale-section">
            <div className="wf-video-tools-section-label">{t('videoMatting.backgroundLabel')}</div>
            <div className="wf-video-tools-chip-grid">
              {BACKGROUNDS.map((bg) => (
                <button
                  key={bg}
                  type="button"
                  className={`wf-video-tools-chip${draft.background === bg ? ' wf-video-tools-chip--selected' : ''}`}
                  aria-pressed={draft.background === bg}
                  onClick={() => patch({ background: bg })}
                >
                  {t(`videoMatting.bg.${bg}`)}
                </button>
              ))}
            </div>
            <p className="wf-video-matting-note">
              {isTransparent ? t('videoMatting.formatWebmHint') : t('videoMatting.formatMp4Hint')}
            </p>
          </div>

          {draft.background === 'color' && (
            <div className="wf-video-upscale-section">
              <div className="wf-video-tools-section-label">{t('videoMatting.bgColorLabel')}</div>
              <div className="wf-video-matting-swatches">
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
                <span className="wf-video-matting-hex">{draft.backgroundColor}</span>
              </div>
            </div>
          )}

          {draft.background === 'blur' && (
            <label className="wf-video-matting-slider">
              <span className="wf-video-matting-slider__head">
                <span>{t('videoMatting.blurAmountLabel')}</span>
                <span className="wf-video-matting-slider__val">{draft.blurAmount}</span>
              </span>
              <input
                type="range"
                min={1}
                max={40}
                step={1}
                value={draft.blurAmount}
                onChange={(e) => patch({ blurAmount: Number(e.target.value) })}
              />
            </label>
          )}

          <label className="wf-video-matting-slider">
            <span className="wf-video-matting-slider__head">
              <span>{t('videoMatting.edgeBlurLabel')}</span>
              <span className="wf-video-matting-slider__val">{draft.edgeBlur.toFixed(1)}</span>
            </span>
            <input
              type="range"
              min={0}
              max={12}
              step={0.5}
              value={draft.edgeBlur}
              onChange={(e) => patch({ edgeBlur: Number(e.target.value) })}
            />
          </label>

          <label className="wf-video-intro-checkbox">
            <input
              type="checkbox"
              checked={draft.keepAudio}
              onChange={(e) => patch({ keepAudio: e.target.checked })}
            />
            <span>{t('videoMatting.keepAudioLabel')}</span>
          </label>
        </div>

        <div className="wf-video-tools-dialog__footer wf-video-upscale-footer">
          <span className="wf-video-upscale-note">
            {isTransparent ? t('videoMatting.footerWebm') : t('videoMatting.footerMp4')}
          </span>
          <div className="wf-video-tools-footer-right">
            <button type="button" className="wf-video-tools-btn wf-video-tools-btn--ghost" onClick={onClose}>
              {t('videoMatting.cancel')}
            </button>
            <button
              type="button"
              className="wf-video-tools-btn wf-video-tools-btn--primary"
              disabled={!isValid}
              onClick={handleSubmit}
            >
              {t('videoMatting.confirm')}
            </button>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  );
};
