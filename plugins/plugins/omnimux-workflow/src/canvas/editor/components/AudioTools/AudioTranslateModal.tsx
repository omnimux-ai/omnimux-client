import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { getLocale, useT } from '../../../i18n';
import {
  DUBBING_LANGUAGES,
  type AudioTranslateFormat,
} from '../../../../shared/audioTools/audioTranslateContract.ts';

export interface AudioTranslateModalProps {
  open: boolean;
  onConfirm: (payload: {
    sourceLanguage?: string;
    targetLanguage: string;
    format: AudioTranslateFormat;
  }) => void;
  onClose: () => void;
}

export const AudioTranslateModal: React.FC<AudioTranslateModalProps> = ({
  open,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const locale = getLocale() === 'en' ? 'en' : 'zh';
  const [sourceLanguage, setSourceLanguage] = useState<string>('');
  const [targetLanguage, setTargetLanguage] = useState<string>(locale === 'en' ? 'zh' : 'en');
  const [format, setFormat] = useState<AudioTranslateFormat>('text');
  const backdropPointerDownRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setSourceLanguage('');
    setTargetLanguage(locale === 'en' ? 'zh' : 'en');
    setFormat('text');
  }, [open, locale]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const modalContent = (
    <div
      className="wf-video-tools-backdrop nodrag nowheel nopan"
      data-testid="wf-audio-translate-modal"
      role="presentation"
      onPointerDown={(e) => {
        e.stopPropagation();
        backdropPointerDownRef.current = e.target === e.currentTarget;
      }}
      onPointerUp={(e) => {
        e.stopPropagation();
        if (backdropPointerDownRef.current && e.target === e.currentTarget) {
          onClose();
        }
        backdropPointerDownRef.current = false;
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <section
        className="wf-video-tools-dialog wf-atrans-card"
        role="dialog"
        aria-modal="true"
        aria-label={t('audioTranslate.modalTitle')}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wf-video-tools-dialog__header">
          <h3 className="wf-video-tools-dialog__title">{t('audioTranslate.modalTitle')}</h3>
          <button
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('audioTranslate.close')}
            onClick={onClose}
          >
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="wf-atrans-body">
          <label className="wf-atrans-field">
            <span className="wf-atrans-label">{t('audioTranslate.sourceLang')}</span>
            <select
              className="wf-atrans-select"
              data-testid="wf-audio-translate-source"
              value={sourceLanguage}
              onChange={(e) => setSourceLanguage(e.target.value)}
            >
              <option value="">{t('audioTranslate.autoDetect')}</option>
              {DUBBING_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {locale === 'en' ? lang.labelEn : lang.labelZh}
                </option>
              ))}
            </select>
          </label>

          <label className="wf-atrans-field">
            <span className="wf-atrans-label">{t('audioTranslate.targetLang')}</span>
            <select
              className="wf-atrans-select"
              data-testid="wf-audio-translate-target"
              value={targetLanguage}
              onChange={(e) => setTargetLanguage(e.target.value)}
            >
              {DUBBING_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {locale === 'en' ? lang.labelEn : lang.labelZh}
                </option>
              ))}
            </select>
          </label>

          <div className="wf-atrans-field">
            <span className="wf-atrans-label">{t('audioTranslate.formatLabel')}</span>
            <div className="wf-atrans-seg" role="group" aria-label={t('audioTranslate.formatLabel')}>
              <button
                type="button"
                className={`wf-atrans-seg-btn${format === 'text' ? ' is-active' : ''}`}
                data-testid="wf-audio-translate-fmt-text"
                aria-pressed={format === 'text'}
                onClick={() => setFormat('text')}
              >
                {t('audioTranslate.formatText')}
              </button>
              <button
                type="button"
                className={`wf-atrans-seg-btn${format === 'srt' ? ' is-active' : ''}`}
                data-testid="wf-audio-translate-fmt-srt"
                aria-pressed={format === 'srt'}
                onClick={() => setFormat('srt')}
              >
                {t('audioTranslate.formatSrt')}
              </button>
            </div>
          </div>
        </div>

        <div className="wf-vlipsync-footer">
          <div className="wf-vlipsync-actions">
            <button type="button" className="wf-vlipsync-btn" onClick={onClose}>
              {t('audioTranslate.cancel')}
            </button>
            <button
              type="button"
              className="wf-vlipsync-btn wf-vlipsync-btn--primary"
              data-testid="wf-audio-translate-confirm"
              onClick={() =>
                onConfirm({
                  ...(sourceLanguage ? { sourceLanguage } : {}),
                  targetLanguage,
                  format,
                })
              }
            >
              {t('audioTranslate.confirm')}
            </button>
          </div>
        </div>
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};
