/**
 * VideoDubbingModal — 2-step opaque L2 modal for `多语种翻配`.
 * Step 1: Target language multi-select (1..8 of 18), voice mode (live catalog),
 *         optional BGM preservation & volume, honest non-lip-redraw notice.
 * Step 2: Review source transcript & edit each translated script before render.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, X } from 'lucide-react';
import {
  DUBBING_DEFAULT_BGM_VOLUME,
  DUBBING_LANGUAGES,
  DUBBING_MAX_LANGUAGES,
  DUBBING_MAX_TEXT_LENGTH,
  getDubbingLanguageLabel,
  type DubVoiceCatalogSelection,
  type DubVoiceMode,
} from '../../../../shared/videoTools/videoDubbingContract.ts';
import type { VideoDubPrepareResult } from '../../../../workflow/videoDubbing/schema.ts';
import { getLocale, useT } from '../../../i18n';
import { CustomSelect } from '../../../ui/CustomSelect';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import type { StartDubbingRenderPayload } from '../../hooks/useVideoDubbingAction';

export interface VideoDubbingModalProps {
  open: boolean;
  label?: string;
  durationSeconds?: number;
  voiceSelection: DubVoiceCatalogSelection;
  onPrepare: (params: {
    targetLangs: string[];
    preserveBgm: boolean;
  }) => Promise<{ ok: true; data: VideoDubPrepareResult } | { ok: false; error: string }>;
  onConfirmRender: (payload: StartDubbingRenderPayload) => Promise<boolean>;
  onClose: () => void;
}

function formatText(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}

export const VideoDubbingModal: React.FC<VideoDubbingModalProps> = ({
  open,
  label,
  durationSeconds,
  voiceSelection,
  onPrepare,
  onConfirmRender,
  onClose,
}) => {
  const t = useT();
  const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
  const [step, setStep] = useState<1 | 2>(1);
  const [selectedLangs, setSelectedLangs] = useState<string[]>(['en']);
  const [voiceMode, setVoiceMode] = useState<DubVoiceMode>(voiceSelection.preferredMode ?? 'clone');
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const [selectedVoice, setSelectedVoice] = useState<string>('');
  const [preserveBgm, setPreserveBgm] = useState<boolean>(true);
  const [bgmVolume, setBgmVolume] = useState<number>(DUBBING_DEFAULT_BGM_VOLUME);
  const [preparing, setPreparing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [prepared, setPrepared] = useState<VideoDubPrepareResult | null>(null);
  const [editedScripts, setEditedScripts] = useState<Record<string, string>>({});

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const backdropMouseDownRef = useRef(false);
  const suppressBackdropClickRef = useRef(false);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const openGenRef = useRef(0);

  const activeModels = voiceMode === 'clone' ? voiceSelection.cloneModels : voiceSelection.ttsModels;
  const activeModel = useMemo(
    () => activeModels.find((m) => m.modelId === selectedModelId) ?? activeModels[0] ?? null,
    [activeModels, selectedModelId],
  );
  const hasAnyVoiceModel = voiceSelection.preferredMode !== null;

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      openGenRef.current += 1;
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const defaultMode = voiceSelection.preferredMode ?? 'clone';
      setStep(1);
      setSelectedLangs(['en']);
      setVoiceMode(defaultMode);
      const defaultModel = defaultMode === 'clone' ? voiceSelection.defaultClone : voiceSelection.defaultTts;
      setSelectedModelId(defaultModel?.modelId ?? '');
      setSelectedVoice(defaultModel?.voiceOptions[0]?.value ?? '');
      backdropMouseDownRef.current = false;
      suppressBackdropClickRef.current = false;
      setPreserveBgm(true);
      setBgmVolume(DUBBING_DEFAULT_BGM_VOLUME);
      setPreparing(false);
      setSubmitting(false);
      setErrorMsg('');
      setPrepared(null);
      setEditedScripts({});
      const raf = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
    if (!open && wasOpen) {
      openGenRef.current += 1;
      if (prevFocusRef.current?.isConnected) {
        prevFocusRef.current.focus();
      }
      prevFocusRef.current = null;
    }
  }, [open, voiceSelection.defaultClone, voiceSelection.defaultTts, voiceSelection.preferredMode]);

  useEffect(() => {
    if (!open) return;
    if (activeModels.length === 0 && voiceSelection.preferredMode && voiceMode !== voiceSelection.preferredMode) {
      const nextMode = voiceSelection.preferredMode;
      const nextList = nextMode === 'clone' ? voiceSelection.cloneModels : voiceSelection.ttsModels;
      setVoiceMode(nextMode);
      setSelectedModelId(nextList[0]?.modelId ?? '');
      setSelectedVoice(nextList[0]?.voiceOptions[0]?.value ?? '');
      return;
    }
    if (activeModels.length > 0 && !activeModels.some((m) => m.modelId === selectedModelId)) {
      setSelectedModelId(activeModels[0]!.modelId);
      setSelectedVoice(activeModels[0]!.voiceOptions[0]?.value ?? '');
    } else if (activeModels.length === 0) {
      setSelectedModelId('');
      setSelectedVoice('');
    }
  }, [activeModels, open, selectedModelId, voiceMode, voiceSelection.cloneModels, voiceSelection.preferredMode, voiceSelection.ttsModels]);

  useCanvasDismissLayer({
    open,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: () => {
      if (!preparing && !submitting) onClose();
    },
  });

  if (!open || typeof document === 'undefined') return null;

  const toggleLang = (code: string) => {
    setErrorMsg('');
    setSelectedLangs((prev) => {
      if (prev.includes(code)) return prev.filter((item) => item !== code);
      if (prev.length >= DUBBING_MAX_LANGUAGES) return prev;
      return [...prev, code];
    });
  };

  const handleSwitchMode = (next: DubVoiceMode) => {
    setVoiceMode(next);
    const list = next === 'clone' ? voiceSelection.cloneModels : voiceSelection.ttsModels;
    setSelectedModelId(list[0]?.modelId ?? '');
    setSelectedVoice(list[0]?.voiceOptions[0]?.value ?? '');
  };

  const handlePrepare = async () => {
    if (!activeModel || selectedLangs.length === 0 || preparing) return;
    const gen = openGenRef.current;
    setPreparing(true);
    setErrorMsg('');
    try {
      const res = await onPrepare({ targetLangs: selectedLangs, preserveBgm });
      if (openGenRef.current !== gen) return;
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      setPrepared(res.data);
      setEditedScripts({ ...res.data.translations });
      setStep(2);
    } finally {
      if (openGenRef.current === gen) {
        setPreparing(false);
      }
    }
  };

  const handleRender = async () => {
    if (!prepared || !activeModel || submitting) return;
    for (const lang of selectedLangs) {
      if (!editedScripts[lang]?.trim()) {
        setErrorMsg(t('videoDub.toast.emptyScript'));
        return;
      }
    }
    const gen = openGenRef.current;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const payload: StartDubbingRenderPayload = {
        targetLangs: selectedLangs,
        translations: editedScripts,
        voiceMode: activeModel.mode,
        modelId: activeModel.modelId,
        ...(selectedVoice ? { voice: selectedVoice } : {}),
        requiresReferenceAudio: activeModel.requiresReferenceAudio,
        ...(activeModel.routing ? { routingGroupId: activeModel.routing.groupId } : {}),
        preserveBgm: prepared.preserveBgm,
        bgmVolume,
        stemToken: prepared.stemToken,
        speechStartSeconds: prepared.speechStartSeconds,
      };
      const ok = await onConfirmRender(payload);
      if (openGenRef.current !== gen) return;
      if (ok) {
        onClose();
      }
    } finally {
      if (openGenRef.current === gen) {
        setSubmitting(false);
      }
    }
  };

  const durationText = typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0
    ? `${durationSeconds.toFixed(1)}s`
    : '';
  const metaParts = [label || t('videoDub.sourceFallback'), durationText, t('videoDub.durationHint')].filter(Boolean);

  const handleSelectDismiss = (reason: 'outside-pointer' | 'escape') => {
    if (reason === 'outside-pointer') {
      // Runs on window capture pointerdown before backdrop.onMouseDown; consume
      // this same gesture so closing an open dropdown never dismisses the modal.
      suppressBackdropClickRef.current = true;
    }
  };

  return createPortal(
    <div
      className="wf-video-dub-backdrop nodrag nopan"
      onMouseDown={(e) => {
        stopToolbarNativeEvent(e);
        if (suppressBackdropClickRef.current) {
          suppressBackdropClickRef.current = false;
          backdropMouseDownRef.current = false;
          return;
        }
        backdropMouseDownRef.current = e.target === e.currentTarget;
      }}
      onPointerDown={stopToolbarNativeEvent}
      onClick={(e) => {
        e.stopPropagation();
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (startedOnBackdrop && e.target === e.currentTarget && !preparing && !submitting) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="wf-video-dub-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-dub-title"
        onMouseDown={(e) => {
          suppressBackdropClickRef.current = false;
          stopToolbarNativeEvent(e);
        }}
      >
        <div className="wf-video-dub-header">
          <div className="wf-video-dub-header__text">
            <h2 id="wf-video-dub-title" className="wf-video-dub-title">{t('videoDub.title')}</h2>
            <div className="wf-video-dub-meta">{metaParts.join(' ')}</div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-dub-close"
            aria-label={t('videoDub.cancel')}
            disabled={preparing || submitting}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="wf-video-dub-body">
          {step === 1 ? (
            <>
              <div className="wf-video-dub-notice">{t('videoDub.noLipRedrawNotice')}</div>
              {!hasAnyVoiceModel && (
                <div className="wf-video-dub-error" role="alert">{t('videoDub.noVoiceModel')}</div>
              )}
              {errorMsg && (
                <div className="wf-video-dub-error" role="alert">{errorMsg}</div>
              )}

              <div className="wf-video-dub-section">
                <div className="wf-video-dub-section__head">
                  <span className="wf-video-dub-section__label">{t('videoDub.targetLangsLabel')}</span>
                  <span className="wf-video-dub-section__hint">
                    {formatText(t('videoDub.selectedCount'), { count: selectedLangs.length, max: DUBBING_MAX_LANGUAGES })}
                  </span>
                </div>
                <div className="wf-video-dub-lang-grid">
                  {DUBBING_LANGUAGES.map((lang) => {
                    const active = selectedLangs.includes(lang.code);
                    const disabled = !active && selectedLangs.length >= DUBBING_MAX_LANGUAGES;
                    return (
                      <button
                        key={lang.code}
                        type="button"
                        data-dub-lang-code={lang.code}
                        className={`wf-video-dub-lang-chip${active ? ' wf-video-dub-lang-chip--active' : ''}`}
                        aria-pressed={active}
                        disabled={disabled || preparing}
                        onClick={() => toggleLang(lang.code)}
                      >
                        <span>{locale === 'en' ? lang.labelEn : lang.labelZh}</span>
                        <span className="wf-video-dub-lang-chip__code">{lang.code}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="wf-video-dub-section">
                <span className="wf-video-dub-section__label">{t('videoDub.voiceModeLabel')}</span>
                <div className="wf-video-dub-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={voiceMode === 'clone'}
                    disabled={voiceSelection.cloneModels.length === 0 || preparing}
                    className={`wf-video-dub-tab${voiceMode === 'clone' ? ' wf-video-dub-tab--active' : ''}`}
                    onClick={() => handleSwitchMode('clone')}
                  >
                    {t('videoDub.mode.clone')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={voiceMode === 'tts'}
                    disabled={voiceSelection.ttsModels.length === 0 || preparing}
                    className={`wf-video-dub-tab${voiceMode === 'tts' ? ' wf-video-dub-tab--active' : ''}`}
                    onClick={() => handleSwitchMode('tts')}
                  >
                    {t('videoDub.mode.tts')}
                  </button>
                </div>
                <div className="wf-video-dub-field">
                  <label htmlFor="wf-dub-model" className="wf-video-dub-section__hint">{t('videoDub.modelLabel')}</label>
                  <CustomSelect
                    id="wf-dub-model"
                    variant="standard"
                    className="wf-video-dub-select-trigger"
                    ariaLabel={t('videoDub.modelLabel')}
                    disabled={activeModels.length === 0 || preparing}
                    value={activeModel?.modelId ?? ''}
                    placeholder={t('videoDub.noModelOption')}
                    options={activeModels.map((m) => ({ value: m.modelId, label: m.label }))}
                    onChange={(nextId) => {
                      setSelectedModelId(nextId);
                      const next = activeModels.find((m) => m.modelId === nextId);
                      setSelectedVoice(next?.voiceOptions[0]?.value ?? '');
                    }}
                    onDismiss={handleSelectDismiss}
                  />
                </div>
                {activeModel && activeModel.voiceOptions.length > 0 && (
                  <div className="wf-video-dub-field">
                    <label htmlFor="wf-dub-voice" className="wf-video-dub-section__hint">{t('videoDub.voiceLabel')}</label>
                    <CustomSelect
                      id="wf-dub-voice"
                      variant="standard"
                      className="wf-video-dub-select-trigger"
                      ariaLabel={t('videoDub.voiceLabel')}
                      disabled={preparing}
                      value={selectedVoice}
                      options={activeModel.voiceOptions.map((v) => ({ value: v.value, label: v.label }))}
                      onChange={(nextVoice) => setSelectedVoice(nextVoice)}
                      onDismiss={handleSelectDismiss}
                    />
                  </div>
                )}
              </div>

              <div className="wf-video-dub-section">
                <div className="wf-video-dub-bgm-card">
                  <div className="wf-video-dub-toggle">
                    <div
                      className="wf-video-dub-toggle__text"
                      onClick={() => {
                        if (!preparing) setPreserveBgm((prev) => !prev);
                      }}
                    >
                      <div id="wf-dub-bgm-label" className="wf-video-dub-toggle__title">{t('videoDub.preserveBgmTitle')}</div>
                      <div className="wf-video-dub-toggle__sub">{t('videoDub.preserveBgmHint')}</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={preserveBgm}
                      aria-labelledby="wf-dub-bgm-label"
                      disabled={preparing}
                      className={`wf-video-dub-switch${preserveBgm ? ' wf-video-dub-switch--on' : ''}`}
                      onClick={() => setPreserveBgm((prev) => !prev)}
                    >
                      <span className="wf-video-dub-switch__thumb" aria-hidden="true" />
                    </button>
                  </div>
                  {preserveBgm && (
                    <div className="wf-video-dub-slider">
                      <span className="wf-video-dub-section__hint">{t('videoDub.bgmVolumeLabel')}</span>
                      <input
                        type="range"
                        aria-label={t('videoDub.bgmVolumeLabel')}
                        min={0}
                        max={100}
                        value={Math.round(bgmVolume * 100)}
                        disabled={preparing}
                        onChange={(e) => setBgmVolume(Number(e.target.value) / 100)}
                      />
                      <span className="wf-video-dub-slider__val">{Math.round(bgmVolume * 100)}%</span>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              {errorMsg && (
                <div className="wf-video-dub-error" role="alert">{errorMsg}</div>
              )}
              <div className="wf-video-dub-section">
                <div className="wf-video-dub-section__head">
                  <span className="wf-video-dub-section__label">{t('videoDub.sourceTextLabel')}</span>
                  <span className="wf-video-dub-section__hint">
                    {[
                      prepared?.detectedLanguage
                        ? formatText(t('videoDub.detectedLang'), { lang: prepared.detectedLanguage })
                        : '',
                      prepared ? formatText(t('videoDub.speechStart'), { sec: prepared.speechStartSeconds }) : '',
                    ].filter(Boolean).join(' ')}
                  </span>
                </div>
                <div className="wf-video-dub-source">{prepared?.sourceText}</div>
              </div>

              <div className="wf-video-dub-section">
                {selectedLangs.map((code) => {
                  const text = editedScripts[code] ?? '';
                  return (
                    <div key={code} className="wf-video-dub-script">
                      <div className="wf-video-dub-section__head">
                        <span className="wf-video-dub-section__label">
                          {getDubbingLanguageLabel(code, locale)} ({code.toUpperCase()})
                        </span>
                        <span className="wf-video-dub-section__hint">
                          {formatText(t('videoDub.charCount'), { count: text.length })}
                        </span>
                      </div>
                      <textarea
                        aria-label={`${getDubbingLanguageLabel(code, locale)} (${code.toUpperCase()})`}
                        className="wf-video-dub-textarea"
                        maxLength={DUBBING_MAX_TEXT_LENGTH}
                        value={text}
                        onChange={(e) => setEditedScripts((prev) => ({ ...prev, [code]: e.target.value }))}
                      />
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="wf-video-dub-footer">
          <span className="wf-video-dub-footer__meta">
            {!hasAnyVoiceModel
              ? t('videoDub.missingModelFooter')
              : step === 1
                ? t('videoDub.step1Footer')
                : t('videoDub.step2Footer')}
          </span>
          <div className="wf-video-dub-footer__actions">
            {step === 2 && (
              <button
                type="button"
                className="wf-video-dub-btn"
                disabled={submitting}
                onClick={() => {
                  setErrorMsg('');
                  setStep(1);
                }}
              >
                {t('videoDub.back')}
              </button>
            )}
            <button
              type="button"
              className="wf-video-dub-btn"
              disabled={preparing || submitting}
              onClick={onClose}
            >
              {t('videoDub.cancel')}
            </button>
            {step === 1 ? (
              <button
                type="button"
                className="wf-video-dub-btn wf-video-dub-btn--primary"
                disabled={!activeModel || selectedLangs.length === 0 || preparing}
                onClick={() => { void handlePrepare(); }}
              >
                {preparing && <Loader2 size={14} className="wf-spin" aria-hidden="true" />}
                {preparing ? t('videoDub.preparingBtn') : t('videoDub.prepareBtn')}
              </button>
            ) : (
              <button
                type="button"
                className="wf-video-dub-btn wf-video-dub-btn--primary"
                disabled={!activeModel || submitting}
                onClick={() => { void handleRender(); }}
              >
                {submitting && <Loader2 size={14} className="wf-spin" aria-hidden="true" />}
                {submitting
                  ? t('videoDub.renderingBtn')
                  : formatText(t('videoDub.renderBtn'), { count: selectedLangs.length })}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};
