/**
 * VideoCreativeIntroModal — unified left-controls / right-darkroom split studio for `创意片头`.
 * Left rail: segmented tabs (`片名设计` / `文字动效`), title input, 8 visual CSS-typographic
 * preset cards, custom style input, accessible `role="switch"` motion toggle, quick frame jumps,
 * and persistent CTA footer.
 * Right pane: 16:9 darkroom live preview stage with overlaid typography, entrance motion replay,
 * and compact timestamp scrubber.
 */

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Sparkles, X } from 'lucide-react';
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

type StudioTab = 'design' | 'motion';
type PreviewMotion = 'fade' | 'lift' | 'push';

const PRESET_SAMPLE_SPECIMENS: Record<CreativeIntroPresetId, { zh: string; en: string }> = {
  smart_match: { zh: '智能', en: 'AUTO' },
  minimal_editorial: { zh: 'MINIMAL', en: 'MINIMAL' },
  chinese_calligraphy: { zh: '墨 韵', en: 'INK' },
  literary_handwriting: { zh: 'Script', en: 'Script' },
  anime_impact: { zh: '燃 魂', en: 'ANIME' },
  cyber_scifi: { zh: 'CYBER', en: 'CYBER' },
  gothic_fantasy: { zh: '苍 穹', en: 'MYTH' },
  custom: { zh: '自定义', en: 'CUSTOM' },
};

const PREVIEW_MOTIONS: readonly { id: PreviewMotion; labelKey: string }[] = [
  { id: 'fade', labelKey: 'videoCreativeIntro.previewMotionFade' },
  { id: 'lift', labelKey: 'videoCreativeIntro.previewMotionLift' },
  { id: 'push', labelKey: 'videoCreativeIntro.previewMotionPush' },
];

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

  const [activeTab, setActiveTab] = useState<StudioTab>('design');
  const [liveDuration, setLiveDuration] = useState(safeDuration);
  const [timeSeconds, setTimeSeconds] = useState(0);
  const [title, setTitle] = useState('');
  const [presetId, setPresetId] = useState<CreativeIntroPresetId>('smart_match');
  const [customStyle, setCustomStyle] = useState('');
  const [includeMotionVideo, setIncludeMotionVideo] = useState(Boolean(videoModel));
  const [previewMotion, setPreviewMotion] = useState<PreviewMotion>('fade');
  const [previewAnimKey, setPreviewAnimKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const backdropMouseDownRef = useRef(false);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const runningRef = useRef(false);
  const isMountedRef = useRef(true);
  const safeDurationRef = useRef(safeDuration);
  const videoModelRef = useRef(videoModel);
  const timeSecondsRef = useRef(timeSeconds);
  safeDurationRef.current = safeDuration;
  videoModelRef.current = videoModel;
  timeSecondsRef.current = timeSeconds;

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setActiveTab('design');
      setLiveDuration(safeDurationRef.current);
      setTimeSeconds(0);
      setTitle('');
      setPresetId('smart_match');
      setCustomStyle('');
      setIncludeMotionVideo(Boolean(videoModelRef.current));
      setPreviewMotion('fade');
      setPreviewAnimKey(0);
      backdropMouseDownRef.current = false;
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

  const trimmedTitle = title.trim();
  const canSubmit = Boolean(imageModel) && trimmedTitle.length > 0 && !submitting;
  const motionEnabled = Boolean(videoModel) && includeMotionVideo;
  const displayPreviewTitle = trimmedTitle || t('videoCreativeIntro.previewSampleTitle');

  const handleScrub = (nextSec: number) => {
    const clamped = Math.max(0, Math.min(liveDuration, Number.isFinite(nextSec) ? nextSec : 0));
    setTimeSeconds(clamped);
    const el = videoRef.current;
    if (el && el.readyState >= 1) {
      try {
        el.currentTime = clamped;
      } catch (error) {
        console.debug?.('[VideoCreativeIntroModal] Preview seek failed:', error instanceof Error ? error.message : String(error));
      }
    }
  };

  const handleSelectPreset = (nextId: CreativeIntroPresetId) => {
    setPresetId(nextId);
    setPreviewAnimKey((prev) => prev + 1);
  };

  const handleSelectPreviewMotion = (nextMotion: PreviewMotion) => {
    setPreviewMotion(nextMotion);
    setPreviewAnimKey((prev) => prev + 1);
  };

  const handleToggleMotionVideo = () => {
    if (submitting || !videoModel) return;
    setIncludeMotionVideo((prev) => !prev);
  };

  const handleSubmit = async () => {
    if (runningRef.current || !canSubmit) return;
    runningRef.current = true;
    setSubmitting(true);
    setErrorMessage('');
    try {
      const res = await onConfirm({
        timeSeconds,
        title: trimmedTitle,
        presetId,
        customStyle: presetId === 'custom' ? customStyle.trim() : '',
        includeMotionVideo: motionEnabled,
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

  const quickFrameStops = [
    { id: 'start', labelKey: 'videoCreativeIntro.frameStart', ratio: 0 },
    { id: 'quarter', labelKey: 'videoCreativeIntro.frameQuarter', ratio: 0.25 },
    { id: 'middle', labelKey: 'videoCreativeIntro.frameMiddle', ratio: 0.5 },
  ] as const;

  let activeQuickFrameId: string | null = null;
  let minQuickDiff = Infinity;
  for (const stop of quickFrameStops) {
    const targetSec = Number((liveDuration * stop.ratio).toFixed(1));
    const diff = Math.abs(timeSeconds - targetSec);
    if (diff <= 0.15 && diff < minQuickDiff) {
      minQuickDiff = diff;
      activeQuickFrameId = stop.id;
    }
  }

  return createPortal(
    <div
      className="wf-video-tools-backdrop nodrag nowheel nopan"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(e) => {
        stopToolbarNativeEvent(e);
        backdropMouseDownRef.current = e.button === 0 && e.target === e.currentTarget;
      }}
      onClick={(e) => {
        e.stopPropagation();
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (startedOnBackdrop && e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        className="wf-video-tools-dialog wf-video-intro-studio"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-intro-title"
        data-video-intro-modal="true"
        data-intro-tab={activeTab}
        onMouseDown={(e) => {
          backdropMouseDownRef.current = false;
          stopToolbarNativeEvent(e);
        }}
        onPointerDown={stopToolbarNativeEvent}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wf-video-intro-sidebar__head">
          <div className="wf-video-tools-dialog__title-row">
            <Sparkles size={16} aria-hidden="true" />
            <h2 id="wf-video-intro-title" className="wf-video-tools-dialog__title">
              {t('pill.creativeIntro')}
            </h2>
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

        <section className="wf-video-intro-stage-pane" aria-label={t('pill.creativeIntro')}>
          <div className="wf-video-intro-stage">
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
                    const clamped = Math.max(0, Math.min(timeSecondsRef.current, d));
                    setTimeSeconds(clamped);
                    if (Math.abs(e.currentTarget.currentTime - clamped) > 0.05) {
                      try {
                        e.currentTarget.currentTime = clamped;
                      } catch (error) {
                        console.debug?.('[VideoCreativeIntroModal] Initial metadata seek failed:', error instanceof Error ? error.message : String(error));
                      }
                    }
                  }
                }}
              />
            ) : (
              <div className="wf-video-intro-stage__backdrop" aria-hidden="true" />
            )}

            <div className="wf-video-intro-stage__scrim" aria-hidden="true" />
            <div
              key={`${presetId}-${previewMotion}-${previewAnimKey}`}
              className={`wf-video-intro-stage__title-layer wf-video-intro-stage__title--motion-${previewMotion}`}
              data-intro-preview-preset={presetId}
              data-intro-preview-motion={previewMotion}
              data-intro-live-title="true"
            >
              <span
                className={`wf-video-intro-stage__title wf-video-intro-stage__title--${presetId}${trimmedTitle ? '' : ' wf-video-intro-stage__title--placeholder'}`}
              >
                {displayPreviewTitle}
              </span>
            </div>
          </div>

          <div className="wf-video-intro-stage-controls">
            <div className="wf-video-intro-scrubber">
              <span className="wf-video-intro-time" data-intro-time="true">
                {formatIntroTimestamp(timeSeconds)}
              </span>
              <input
                type="range"
                min={0}
                max={Number(liveDuration.toFixed(2))}
                step={0.1}
                value={Math.min(timeSeconds, liveDuration)}
                aria-label={t('videoCreativeIntro.frameLabel')}
                disabled={submitting}
                onChange={(e) => handleScrub(Number(e.target.value))}
              />
              <span className="wf-video-intro-time">{formatIntroTimestamp(liveDuration)}</span>
            </div>

            <div
              className="wf-video-intro-motion-pills"
              role="group"
              aria-label={t('videoCreativeIntro.previewMotionLabel')}
            >
              {PREVIEW_MOTIONS.map((item) => {
                const active = previewMotion === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    data-intro-preview-motion-btn={item.id}
                    className={`wf-video-intro-dark-pill${active ? ' wf-video-intro-dark-pill--active' : ''}`}
                    onClick={() => handleSelectPreviewMotion(item.id)}
                  >
                    {t(item.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        <div className="wf-video-intro-tabs-wrap">
          <div className="wf-video-intro-tabs" role="tablist" aria-label={t('pill.creativeIntro')}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'design'}
              data-intro-tab-btn="design"
              className={`wf-video-intro-tab${activeTab === 'design' ? ' wf-video-intro-tab--active' : ''}`}
              onClick={() => setActiveTab('design')}
            >
              {t('videoCreativeIntro.tabDesign')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'motion'}
              data-intro-tab-btn="motion"
              className={`wf-video-intro-tab${activeTab === 'motion' ? ' wf-video-intro-tab--active' : ''}`}
              onClick={() => setActiveTab('motion')}
            >
              {t('videoCreativeIntro.tabMotion')}
            </button>
          </div>
        </div>

        <div className="wf-video-intro-sidebar__body">
          {activeTab === 'design' ? (
            <>
              <label className="wf-video-intro-field">
                <span>{t('videoCreativeIntro.titleLabel')}</span>
                <input
                  type="text"
                  className="wf-video-intro-input"
                  data-intro-title-input="true"
                  maxLength={60}
                  disabled={submitting}
                  value={title}
                  placeholder={t('videoCreativeIntro.titlePlaceholder')}
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Escape' && !submitting && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      onClose();
                    }
                  }}
                />
              </label>

              <div className="wf-video-intro-section">
                <span className="wf-video-intro-section__label">
                  {t('videoCreativeIntro.styleGalleryLabel')}
                </span>
                <div
                  className="wf-video-intro-presets"
                  role="radiogroup"
                  aria-label={t('videoCreativeIntro.presetGroupLabel')}
                >
                  {CREATIVE_INTRO_PRESETS.map((preset) => {
                    const selected = presetId === preset.id;
                    const specimen = PRESET_SAMPLE_SPECIMENS[preset.id];
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-intro-preset={preset.id}
                        title={locale === 'en' ? preset.descEn : preset.descZh}
                        disabled={submitting}
                        className={`wf-video-intro-preset${selected ? ' wf-video-intro-preset--selected' : ''}`}
                        onClick={() => handleSelectPreset(preset.id)}
                      >
                        <span
                          className={`wf-video-intro-preset__sample wf-video-intro-preset__sample--${preset.id}`}
                          aria-hidden="true"
                        >
                          {locale === 'en' ? specimen.en : specimen.zh}
                        </span>
                        <span className="wf-video-intro-preset__name">
                          {locale === 'en' ? preset.labelEn : preset.labelZh}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {presetId === 'custom' && (
                <textarea
                  className="wf-video-intro-custom"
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
            </>
          ) : (
            <>
              <div className="wf-video-intro-motion-card">
                <div className="wf-video-intro-motion-row">
                  <div
                    className={`wf-video-intro-motion-text${submitting || !videoModel ? ' wf-video-intro-motion-text--disabled' : ''}`}
                    onClick={handleToggleMotionVideo}
                  >
                    <span id="wf-video-intro-motion-label" className="wf-video-intro-motion-title">
                      {t('videoCreativeIntro.includeMotion')}
                    </span>
                    <span className="wf-video-intro-motion-sub">
                      {videoModel
                        ? t('videoCreativeIntro.motionHint')
                        : t('videoCreativeIntro.motionUnavailable')}
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={motionEnabled}
                    aria-labelledby="wf-video-intro-motion-label"
                    data-intro-motion-toggle="true"
                    disabled={submitting || !videoModel}
                    className={`wf-video-intro-switch${motionEnabled ? ' wf-video-intro-switch--on' : ''}`}
                    onClick={handleToggleMotionVideo}
                  >
                    <span className="wf-video-intro-switch__thumb" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="wf-video-intro-section">
                <div className="wf-video-intro-section__head">
                  <span className="wf-video-intro-section__label">
                    {t('videoCreativeIntro.frameQuickLabel')}
                  </span>
                  <span className="wf-video-intro-frame-badge">
                    {formatIntroTimestamp(timeSeconds)}
                  </span>
                </div>
                <div className="wf-video-intro-quick-frames">
                  {quickFrameStops.map((stop) => {
                    const targetSec = Number((liveDuration * stop.ratio).toFixed(1));
                    const active = activeQuickFrameId === stop.id;
                    return (
                      <button
                        key={stop.id}
                        type="button"
                        aria-pressed={active}
                        data-intro-quick-frame={stop.id}
                        disabled={submitting}
                        className={`wf-video-intro-quick-btn${active ? ' wf-video-intro-quick-btn--active' : ''}`}
                        onClick={() => handleScrub(targetSec)}
                      >
                        {t(stop.labelKey)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="wf-video-intro-sidebar__foot">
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
          <button
            type="button"
            className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-intro-confirm"
            data-intro-confirm="true"
            disabled={!canSubmit}
            onClick={() => { void handleSubmit(); }}
          >
            {submitting && <Loader2 size={13} className="wf-slot-well__spin" aria-hidden="true" />}
            <span>{submitting ? t('videoCreativeIntro.capturing') : t('videoCreativeIntro.confirm')}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default VideoCreativeIntroModal;
