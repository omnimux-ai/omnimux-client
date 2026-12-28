/**
 * VideoCreativeIntroModal — 2-step opaque L2 modal for `创意片头`.
 * Step 1: Scrub frame timestamp + enter intro title.
 * Step 2: Pick 1 of 8 original presets + optional custom style + optional motion video node.
 */

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, Loader2, Sparkles, X } from 'lucide-react';
import type { ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';
import type { ResolvedCloudVideoModel } from '../../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  CREATIVE_INTRO_PRESETS,
  type CreativeIntroPresetId,
} from '../../../../shared/videoTools/creativeIntroPresets.ts';
import { getLocale, useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoCreativeIntroPayload {
  timeSeconds: number;
  title: string;
  presetId: CreativeIntroPresetId;
  customStyle: string;
  includeMotionVideo: boolean;
}

export interface VideoCreativeIntroModalProps {
  open: boolean;
  durationSeconds: number;
  videoUrl?: string;
  imageModel: ResolvedImageEditModel | null;
  videoModel: ResolvedCloudVideoModel | null;
  onConfirm: (payload: VideoCreativeIntroPayload) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}

function formatIntroTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`;
}

export const VideoCreativeIntroModal: React.FC<VideoCreativeIntroModalProps> = ({
  open,
  durationSeconds,
  videoUrl,
  imageModel,
  videoModel,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
  const safeDuration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 10;

  const [step, setStep] = useState<1 | 2>(1);
  const [liveDuration, setLiveDuration] = useState(safeDuration);
  const [timeSeconds, setTimeSeconds] = useState(0);
  const [title, setTitle] = useState('');
  const [presetId, setPresetId] = useState<CreativeIntroPresetId>('smart_match');
  const [customStyle, setCustomStyle] = useState('');
  const [includeMotionVideo, setIncludeMotionVideo] = useState(Boolean(videoModel));
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const runningRef = useRef(false);
  const isMountedRef = useRef(true);
  const safeDurationRef = useRef(safeDuration);
  const videoModelRef = useRef(videoModel);
  safeDurationRef.current = safeDuration;
  videoModelRef.current = videoModel;

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setStep(1);
      setLiveDuration(safeDurationRef.current);
      setTimeSeconds(0);
      setTitle('');
      setPresetId('smart_match');
      setCustomStyle('');
      setIncludeMotionVideo(Boolean(videoModelRef.current));
      setErrorMessage('');
      setSubmitting(false);
      runningRef.current = false;
      const id = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => { cancelAnimationFrame(id); };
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
    dismissOnEscape: !submitting,
    onDismiss: onClose,
  });

  if (!open || typeof document === 'undefined') return null;

  const canAdvance = title.trim().length > 0;
  const canSubmit = Boolean(imageModel) && canAdvance && !submitting;

  const handleScrub = (nextSec: number) => {
    setTimeSeconds(nextSec);
    const el = videoRef.current;
    if (el && el.readyState >= 1) {
      try {
        el.currentTime = nextSec;
      } catch (error) {
        console.debug?.('[VideoCreativeIntroModal] Preview seek failed:', error instanceof Error ? error.message : String(error));
      }
    }
  };

  const handleSubmit = async () => {
    if (runningRef.current || !canSubmit) return;
    runningRef.current = true;
    setSubmitting(true);
    setErrorMessage('');
    try {
      const res = await onConfirm({
        timeSeconds,
        title: title.trim(),
        presetId,
        customStyle: presetId === 'custom' ? customStyle.trim() : '',
        includeMotionVideo: Boolean(videoModel) && includeMotionVideo,
      });
      if (!isMountedRef.current) return;
      if (!res.ok) {
        if (res.error === 'workspace-changed') return;
        setErrorMessage(res.error || t('videoCreativeIntro.captureFailed'));
      }
    } finally {
      runningRef.current = false;
      if (isMountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  return createPortal(
    <div
      className="wf-video-tools-backdrop nodrag nowheel nopan"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(e) => {
        stopToolbarNativeEvent(e);
        if (e.button === 0 && e.target === e.currentTarget && !submitting) onClose();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="wf-video-tools-dialog wf-video-intro-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-intro-title"
        data-video-intro-modal="true"
        data-intro-step={step}
        onMouseDown={stopToolbarNativeEvent}
        onPointerDown={stopToolbarNativeEvent}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wf-video-tools-dialog__header">
          <div className="wf-video-tools-dialog__title-row">
            <Sparkles size={16} aria-hidden="true" />
            <h2 id="wf-video-intro-title" className="wf-video-tools-dialog__title">
              {t('pill.creativeIntro')}
            </h2>
            <span className="wf-video-intro-step-badge">{step} / 2</span>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoTools.common.close')}
            disabled={submitting}
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        {step === 1 ? (
          <div className="wf-video-intro-body">
            <div className="wf-video-intro-preview">
              {videoUrl ? (
                <video
                  ref={videoRef}
                  src={videoUrl}
                  muted
                  playsInline
                  preload="metadata"
                  className="wf-video-intro-video"
                  onLoadedMetadata={(e) => {
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) {
                      setLiveDuration(d);
                      setTimeSeconds((prev) => Math.min(prev, d));
                    }
                  }}
                />
              ) : (
                <div className="wf-video-intro-placeholder">{t('videoCreativeIntro.framePreviewPlaceholder')}</div>
              )}
            </div>

            <div className="wf-video-intro-scrubber">
              <span className="wf-video-intro-time" data-intro-time="true">{formatIntroTimestamp(timeSeconds)}</span>
              <input
                type="range"
                min={0}
                max={Number(liveDuration.toFixed(2))}
                step={0.1}
                value={Math.min(timeSeconds, liveDuration)}
                aria-label={t('videoCreativeIntro.frameLabel')}
                onChange={(e) => handleScrub(Number(e.target.value))}
              />
              <span className="wf-video-intro-time">{formatIntroTimestamp(liveDuration)}</span>
            </div>

            <label className="wf-video-intro-field">
              <span>{t('videoCreativeIntro.titleLabel')}</span>
              <input
                type="text"
                className="wf-video-intro-input"
                data-intro-title-input="true"
                maxLength={60}
                value={title}
                placeholder={t('videoCreativeIntro.titlePlaceholder')}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    onClose();
                  }
                }}
              />
            </label>
          </div>
        ) : (
          <div className="wf-video-intro-body">
            <div className="wf-video-intro-presets" role="radiogroup" aria-label={t('videoCreativeIntro.presetGroupLabel')}>
              {CREATIVE_INTRO_PRESETS.map((preset) => {
                const selected = presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-intro-preset={preset.id}
                    disabled={submitting}
                    className={`wf-video-intro-preset${selected ? ' wf-video-intro-preset--selected' : ''}`}
                    onClick={() => setPresetId(preset.id)}
                  >
                    <span className="wf-video-intro-preset__name">
                      {locale === 'en' ? preset.labelEn : preset.labelZh}
                    </span>
                    <span className="wf-video-intro-preset__desc">
                      {locale === 'en' ? preset.descEn : preset.descZh}
                    </span>
                  </button>
                );
              })}
            </div>

            {presetId === 'custom' && (
              <textarea
                className="wf-video-reshoot-bar__prompt"
                data-intro-custom-style="true"
                rows={2}
                maxLength={500}
                disabled={submitting}
                value={customStyle}
                placeholder={t('videoCreativeIntro.customPlaceholder')}
                aria-label={t('videoCreativeIntro.customLabel')}
                onChange={(e) => setCustomStyle(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Escape' && !submitting && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    onClose();
                  }
                }}
              />
            )}

            <label className="wf-video-intro-checkbox">
              <input
                type="checkbox"
                data-intro-motion-toggle="true"
                disabled={submitting || !videoModel}
                checked={Boolean(videoModel) && includeMotionVideo}
                onChange={(e) => setIncludeMotionVideo(e.target.checked)}
              />
              <span>{t('videoCreativeIntro.includeMotion')}</span>
            </label>
            {!videoModel && (
              <p className="wf-video-intro-note">{t('videoCreativeIntro.motionUnavailable')}</p>
            )}
            {!imageModel && (
              <p className="wf-video-reshoot-bar__notice" role="status" data-intro-image-unavailable="true">
                {t('videoCreativeIntro.imageUnavailable')}
              </p>
            )}
            {errorMessage && (
              <p className="wf-video-reshoot-bar__notice" role="alert" data-intro-error="true">
                {errorMessage}
              </p>
            )}
          </div>
        )}

        <div className="wf-video-tools-dialog__footer">
          {step === 1 ? (
            <>
              <button type="button" className="wf-video-tools-btn wf-video-tools-btn--tonal" onClick={onClose}>
                {t('videoTools.common.cancel')}
              </button>
              <button
                type="button"
                className="wf-video-tools-btn wf-video-tools-btn--primary"
                data-intro-next="true"
                disabled={!canAdvance}
                onClick={() => setStep(2)}
              >
                {t('videoCreativeIntro.nextStep')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="wf-video-tools-btn wf-video-tools-btn--tonal"
                disabled={submitting}
                onClick={() => setStep(1)}
              >
                <ChevronLeft size={14} aria-hidden="true" />
                <span>{t('videoCreativeIntro.prevStep')}</span>
              </button>
              <button
                type="button"
                className="wf-video-tools-btn wf-video-tools-btn--primary"
                data-intro-confirm="true"
                disabled={!canSubmit}
                onClick={() => { void handleSubmit(); }}
              >
                {submitting && <Loader2 size={13} className="wf-slot-well__spin" aria-hidden="true" />}
                <span>{submitting ? t('videoCreativeIntro.capturing') : t('videoCreativeIntro.confirm')}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default VideoCreativeIntroModal;
