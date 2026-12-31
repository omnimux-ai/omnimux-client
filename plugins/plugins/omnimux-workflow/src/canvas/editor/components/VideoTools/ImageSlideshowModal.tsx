/**
 * ImageSlideshowModal — opaque L2 modal for composing multiple local images
 * into a video with optional looping background music.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DurationControl } from 'dsh-ui-kit/duration-control';
import { AlertCircle, ArrowDown, ArrowUp, Trash2, X } from 'lucide-react';
import {
  DEFAULT_IMAGE_SLIDESHOW_DRAFT,
  IMAGE_SLIDESHOW_ASPECT_RATIOS,
  IMAGE_SLIDESHOW_DURATION_PRESETS,
  IMAGE_SLIDESHOW_MIN_IMAGES,
  IMAGE_SLIDESHOW_RESOLUTIONS,
  IMAGE_SLIDESHOW_TRANSITIONS,
  estimateSlideshowDurationSeconds,
  validateImageSlideshowDraft,
  type ImageSlideshowAspectRatio,
  type ImageSlideshowAudioSummary,
  type ImageSlideshowDraft,
  type ImageSlideshowImageSummary,
  type ImageSlideshowResolution,
  type ImageSlideshowTransition,
} from '../../../../shared/videoTools/imageSlideshowContract.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface ImageSlideshowModalProps {
  open: boolean;
  images: readonly ImageSlideshowImageSummary[];
  audioCandidates: readonly ImageSlideshowAudioSummary[];
  initialAudioNodeId?: string;
  onConfirm: (
    orderedImages: ImageSlideshowImageSummary[],
    selectedAudio: ImageSlideshowAudioSummary | null,
    draft: ImageSlideshowDraft,
  ) => void;
  onClose: () => void;
}

const TRANSITION_LABEL_KEY: Record<ImageSlideshowTransition, string> = {
  none: 'imageSlideshow.transition.none',
  fade: 'imageSlideshow.transition.fade',
  slide_left: 'imageSlideshow.transition.slideLeft',
  slide_right: 'imageSlideshow.transition.slideRight',
  zoom: 'imageSlideshow.transition.zoom',
};

const RATIO_LABEL_KEY: Record<ImageSlideshowAspectRatio, string> = {
  auto: 'imageSlideshow.ratio.auto',
  '16:9': '16:9',
  '9:16': '9:16',
  '1:1': '1:1',
  '4:3': '4:3',
  '3:4': '3:4',
};

export const ImageSlideshowModal: React.FC<ImageSlideshowModalProps> = ({
  open,
  images,
  audioCandidates,
  initialAudioNodeId,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [orderedImages, setOrderedImages] = useState<ImageSlideshowImageSummary[]>([]);
  const [durInput, setDurInput] = useState<string>(String(DEFAULT_IMAGE_SLIDESHOW_DRAFT.durationPerImage));
  const [transitionType, setTransitionType] = useState<ImageSlideshowTransition>(DEFAULT_IMAGE_SLIDESHOW_DRAFT.transitionType);
  const [aspectRatio, setAspectRatio] = useState<ImageSlideshowAspectRatio>(DEFAULT_IMAGE_SLIDESHOW_DRAFT.aspectRatio);
  const [resolution, setResolution] = useState<ImageSlideshowResolution>(DEFAULT_IMAGE_SLIDESHOW_DRAFT.resolution);
  const [selectedAudioId, setSelectedAudioId] = useState<string>('');
  const [volumePct, setVolumePct] = useState<number>(100);

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const backdropDownRef = useRef(false);
  const focusFrameRef = useRef<number | null>(null);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOrderedImages([...images]);
      setDurInput(String(DEFAULT_IMAGE_SLIDESHOW_DRAFT.durationPerImage));
      setTransitionType(DEFAULT_IMAGE_SLIDESHOW_DRAFT.transitionType);
      setAspectRatio(DEFAULT_IMAGE_SLIDESHOW_DRAFT.aspectRatio);
      setResolution(DEFAULT_IMAGE_SLIDESHOW_DRAFT.resolution);
      const validPreselect = initialAudioNodeId && audioCandidates.some((a) => a.nodeId === initialAudioNodeId)
        ? initialAudioNodeId
        : '';
      setSelectedAudioId(validPreselect);
      setVolumePct(100);
      if (focusFrameRef.current !== null) cancelAnimationFrame(focusFrameRef.current);
      focusFrameRef.current = requestAnimationFrame(() => {
        focusFrameRef.current = null;
        closeBtnRef.current?.focus();
      });
      return;
    }
    if (!open && wasOpen) {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current);
        focusFrameRef.current = null;
      }
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [audioCandidates, images, initialAudioNodeId, open]);

  useEffect(() => () => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current);
      focusFrameRef.current = null;
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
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

  const moveImage = useCallback((index: number, delta: -1 | 1) => {
    setOrderedImages((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const temp = next[index]!;
      next[index] = next[target]!;
      next[target] = temp;
      return next;
    });
  }, []);

  const removeImage = useCallback((index: number) => {
    setOrderedImages((prev) => {
      if (prev.length <= IMAGE_SLIDESHOW_MIN_IMAGES) return prev;
      return prev.filter((_, i) => i !== index);
    });
  }, []);

  const parsedDur = durInput.trim() === '' ? NaN : Number(durInput);
  const selectedAudio = useMemo(
    () => (selectedAudioId ? audioCandidates.find((a) => a.nodeId === selectedAudioId) ?? null : null),
    [audioCandidates, selectedAudioId],
  );
  const audioVolume = volumePct / 100;

  const validation = useMemo(
    () =>
      validateImageSlideshowDraft(
        orderedImages.length,
        {
          durationPerImage: parsedDur,
          resolution,
          aspectRatio,
          transitionType,
          audioVolume,
        },
        Boolean(selectedAudio),
      ),
    [aspectRatio, audioVolume, orderedImages.length, parsedDur, resolution, selectedAudio, transitionType],
  );

  const estimatedDuration = useMemo(
    () => estimateSlideshowDurationSeconds(orderedImages.length, parsedDur, transitionType),
    [orderedImages.length, parsedDur, transitionType],
  );

  const handleSubmit = useCallback(() => {
    const res = validateImageSlideshowDraft(
      orderedImages.length,
      {
        durationPerImage: parsedDur,
        resolution,
        aspectRatio,
        transitionType,
        audioVolume,
      },
      Boolean(selectedAudio),
    );
    if (!res.ok) return;
    onConfirm(orderedImages, selectedAudio, res.draft);
  }, [aspectRatio, audioVolume, onConfirm, orderedImages, parsedDur, resolution, selectedAudio, transitionType]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="wf-video-tools-backdrop"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(event) => {
        stopToolbarNativeEvent(event);
        backdropDownRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        stopToolbarNativeEvent(event);
        const shouldClose = backdropDownRef.current && event.target === event.currentTarget;
        backdropDownRef.current = false;
        if (shouldClose) onClose();
      }}
    >
      <section
        className="wf-video-tools-dialog wf-vslideshow-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-image-slideshow-title"
        onClick={stopToolbarNativeEvent}
      >
        <div className="wf-video-tools-dialog__header">
          <h2 className="wf-video-tools-dialog__title" id="wf-image-slideshow-title">
            {t('imageSlideshow.title')}
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('imageSlideshow.close')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="wf-vslideshow-body">
          <div className="wf-vslideshow-field">
            <div className="wf-vslideshow-summary">
              <span data-testid="wf-vslideshow-count">
                {t('imageSlideshow.imageCount').replace('{count}', String(orderedImages.length))}
              </span>
              {estimatedDuration !== null && (
                <span className="wf-vslideshow-est" data-testid="wf-vslideshow-est">
                  {t('imageSlideshow.estDuration').replace('{sec}', estimatedDuration.toFixed(1))}
                </span>
              )}
            </div>
            <ul className="wf-vslideshow-list" role="list">
              {orderedImages.map((img, idx) => {
                const dims = img.width && img.height ? `${img.width}×${img.height}` : '';
                return (
                  <li key={img.nodeId} className="wf-vslideshow-item" data-testid="wf-vslideshow-item">
                    <span className="wf-vslideshow-index">{idx + 1}</span>
                    <div className="wf-vslideshow-meta">
                      <div className="wf-vslideshow-name" title={img.label}>{img.label}</div>
                      {dims && <div className="wf-vslideshow-sub">{dims}</div>}
                    </div>
                    <div className="wf-vslideshow-actions">
                      <button
                        type="button"
                        className="wf-vslideshow-icon-btn"
                        aria-label={t('imageSlideshow.moveUp')}
                        title={t('imageSlideshow.moveUp')}
                        disabled={idx === 0}
                        onClick={() => moveImage(idx, -1)}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="wf-vslideshow-icon-btn"
                        aria-label={t('imageSlideshow.moveDown')}
                        title={t('imageSlideshow.moveDown')}
                        disabled={idx === orderedImages.length - 1}
                        onClick={() => moveImage(idx, 1)}
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="wf-vslideshow-icon-btn"
                        aria-label={t('imageSlideshow.removeImage')}
                        title={t('imageSlideshow.removeImage')}
                        disabled={orderedImages.length <= IMAGE_SLIDESHOW_MIN_IMAGES}
                        onClick={() => removeImage(idx)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="wf-vslideshow-field">
            <div className="wf-vslideshow-label-row">{t('imageSlideshow.durationLabel')}</div>
            <div className="wf-vslideshow-dur-row">
              <div className="wf-vslideshow-grid-4" role="group" aria-label={t('imageSlideshow.durationLabel')}>
                {IMAGE_SLIDESHOW_DURATION_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={parsedDur === preset}
                    className={`wf-vslideshow-pill-btn${parsedDur === preset ? ' wf-vslideshow-pill-btn--active' : ''}`}
                    onClick={() => setDurInput(String(preset))}
                  >
                    {preset}s
                  </button>
                ))}
              </div>
              <DurationControl
                layout="inline"
                min={0.5}
                max={30}
                step={0.5}
                value={Number.isFinite(parsedDur) ? parsedDur : DEFAULT_IMAGE_SLIDESHOW_DRAFT.durationPerImage}
                unit="s"
                showLimits
                inputTestId="wf-vslideshow-dur-input"
                ariaLabel={t('imageSlideshow.durationLabel')}
                onChange={(next) => setDurInput(String(next))}
              />
            </div>
          </div>

          <div className="wf-vslideshow-field">
            <div className="wf-vslideshow-label-row">{t('imageSlideshow.transitionLabel')}</div>
            <div className="wf-vslideshow-grid-5" role="group" aria-label={t('imageSlideshow.transitionLabel')}>
              {IMAGE_SLIDESHOW_TRANSITIONS.map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={transitionType === item}
                  className={`wf-vslideshow-pill-btn${transitionType === item ? ' wf-vslideshow-pill-btn--active' : ''}`}
                  onClick={() => setTransitionType(item)}
                >
                  {t(TRANSITION_LABEL_KEY[item])}
                </button>
              ))}
            </div>
          </div>

          <div className="wf-vslideshow-field">
            <div className="wf-vslideshow-label-row">{t('imageSlideshow.ratioLabel')}</div>
            <div className="wf-vslideshow-grid-6" role="group" aria-label={t('imageSlideshow.ratioLabel')}>
              {IMAGE_SLIDESHOW_ASPECT_RATIOS.map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={aspectRatio === item}
                  className={`wf-vslideshow-pill-btn${aspectRatio === item ? ' wf-vslideshow-pill-btn--active' : ''}`}
                  onClick={() => setAspectRatio(item)}
                >
                  {item === 'auto' ? t(RATIO_LABEL_KEY[item]) : item}
                </button>
              ))}
            </div>
          </div>

          <div className="wf-vslideshow-field">
            <div className="wf-vslideshow-label-row">{t('imageSlideshow.resolutionLabel')}</div>
            <div className="wf-vslideshow-grid-4" role="group" aria-label={t('imageSlideshow.resolutionLabel')}>
              {IMAGE_SLIDESHOW_RESOLUTIONS.map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={resolution === item}
                  className={`wf-vslideshow-pill-btn${resolution === item ? ' wf-vslideshow-pill-btn--active' : ''}`}
                  onClick={() => setResolution(item)}
                >
                  {item === '4k' ? '4K' : item}
                </button>
              ))}
            </div>
          </div>

          <label className="wf-vslideshow-field">
            <span className="wf-vslideshow-label-row">{t('imageSlideshow.audioLabel')}</span>
            <select
              data-testid="wf-vslideshow-audio-select"
              className="wf-vslideshow-select"
              value={selectedAudioId}
              onChange={(event) => setSelectedAudioId(event.target.value)}
            >
              <option value="">{t('imageSlideshow.noAudio')}</option>
              {audioCandidates.map((aud) => (
                <option key={aud.nodeId} value={aud.nodeId}>
                  {typeof aud.durationSeconds === 'number' && aud.durationSeconds > 0
                    ? `${aud.label} (${aud.durationSeconds.toFixed(1)}s)`
                    : aud.label}
                </option>
              ))}
            </select>
          </label>

          {selectedAudio && (
            <label className="wf-vslideshow-vol-row" data-testid="wf-vslideshow-volume-row">
              <div className="wf-vslideshow-label-row">
                <span>{t('imageSlideshow.volumeLabel')}</span>
                <span className="wf-vslideshow-val">{volumePct}%</span>
              </div>
              <input
                type="range"
                data-testid="wf-vslideshow-volume-range"
                min={10}
                max={200}
                step={10}
                value={volumePct}
                onChange={(event) => setVolumePct(Number(event.target.value))}
              />
            </label>
          )}

          {!validation.ok && (
            <div className="wf-vslideshow-alert" role="alert" data-testid="wf-vslideshow-alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>
                {t(
                  validation.reason === 'too_few_images'
                    ? 'imageSlideshow.err.tooFewImages'
                    : validation.reason === 'too_many_images'
                      ? 'imageSlideshow.err.tooManyImages'
                      : validation.reason === 'invalid_duration'
                        ? 'imageSlideshow.err.invalidDuration'
                        : validation.reason === 'total_too_long'
                          ? 'imageSlideshow.err.totalTooLong'
                          : validation.reason === 'invalid_volume'
                            ? 'imageSlideshow.err.invalidVolume'
                            : 'imageSlideshow.err.invalidParams',
                )}
              </span>
            </div>
          )}
        </div>

        <div className="wf-vslideshow-footer">
          <button type="button" className="wf-vslideshow-btn" onClick={onClose}>
            {t('imageSlideshow.cancel')}
          </button>
          <button
            type="button"
            data-testid="wf-vslideshow-confirm-btn"
            className="wf-vslideshow-btn wf-vslideshow-btn--primary"
            disabled={!validation.ok}
            onClick={handleSubmit}
          >
            {t('imageSlideshow.confirm')}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
};
