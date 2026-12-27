/**
 * VideoElementReplaceModal — opaque L2 modal for `元素替换` / `动作迁移`.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, Check, X } from 'lucide-react';
import type { ResolvedCloudVideoModel } from '../../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  ELEMENT_REPLACE_QUICK_TEMPLATES,
  type ElementReplaceMode,
  type ReferenceImageCandidate,
} from '../../../../shared/videoTools/elementReplaceContract.ts';
import { getLocale, useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoElementReplaceModalProps {
  open: boolean;
  durationSeconds?: number;
  width?: number;
  height?: number;
  candidates: readonly ReferenceImageCandidate[];
  models: Record<ElementReplaceMode, ResolvedCloudVideoModel | null>;
  onConfirm: (payload: {
    mode: ElementReplaceMode;
    selectedImageIds: string[];
    description: string;
  }) => void;
  onClose: () => void;
}

export const VideoElementReplaceModal: React.FC<VideoElementReplaceModalProps> = ({
  open,
  durationSeconds,
  width,
  height,
  candidates,
  models,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
  const [mode, setMode] = useState<ElementReplaceMode>('element_replace');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [description, setDescription] = useState('');
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const activeModel = models[mode];
  const maxRefs = activeModel?.maxImageRefs ?? null;

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setMode('element_replace');
      setSelectedIds([]);
      setDescription('');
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

  useEffect(() => {
    if (maxRefs !== null && selectedIds.length > maxRefs) {
      setSelectedIds((prev) => prev.slice(0, maxRefs));
    }
  }, [maxRefs, selectedIds.length]);

  useCanvasDismissLayer({
    open,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: onClose,
  });

  const toggleImage = useCallback(
    (imgId: string) => {
      setSelectedIds((prev) => {
        if (prev.includes(imgId)) return prev.filter((id) => id !== imgId);
        if (maxRefs !== null && prev.length >= maxRefs) return prev;
        return [...prev, imgId];
      });
    },
    [maxRefs],
  );

  if (!open || typeof document === 'undefined') return null;

  const metaParts: string[] = [];
  if (typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    metaParts.push(`${durationSeconds.toFixed(1)}s`);
  }
  if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) {
    metaParts.push(`${width}×${height}`);
  }
  const templates = ELEMENT_REPLACE_QUICK_TEMPLATES[mode];
  const atCap = maxRefs !== null && selectedIds.length >= maxRefs;
  const canConfirm = Boolean(activeModel) && selectedIds.length > 0;

  return createPortal(
    <div
      className="wf-video-tools-backdrop nodrag nowheel nopan"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(e) => {
        stopToolbarNativeEvent(e);
        if (e.target === e.currentTarget) onClose();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="wf-video-tools-dialog wf-video-elrep-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-elrep-title"
        data-video-elrep-modal="true"
        onMouseDown={stopToolbarNativeEvent}
        onPointerDown={stopToolbarNativeEvent}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wf-video-tools-dialog__header">
          <div className="wf-video-tools-dialog__title-row">
            <ArrowLeftRight size={16} aria-hidden="true" />
            <h2 id="wf-video-elrep-title" className="wf-video-tools-dialog__title">
              {t('pill.elementReplace')}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoTools.common.close')}
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="wf-video-elrep-meta-row">
          <div className="wf-video-elrep-tabs" role="tablist" aria-label={t('videoElRep.modeLabel')}>
            {(['element_replace', 'motion_transfer'] as const).map((tab) => {
              const selected = mode === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-elrep-tab={tab}
                  className={`wf-video-elrep-tab${selected ? ' wf-video-elrep-tab--active' : ''}`}
                  onClick={() => setMode(tab)}
                >
                  {tab === 'element_replace' ? t('videoElRep.tabReplace') : t('videoElRep.tabMotion')}
                </button>
              );
            })}
          </div>
          {metaParts.length > 0 && (
            <span className="wf-video-elrep-meta">{metaParts.join(' / ')}</span>
          )}
          {activeModel ? (
            <span className="wf-video-reshoot-bar__model" data-elrep-model={activeModel.modelId}>
              {activeModel.label}
            </span>
          ) : (
            <span className="wf-video-reshoot-bar__model wf-video-reshoot-bar__model--unavailable">
              {t('videoElRep.noModelShort')}
            </span>
          )}
        </div>

        <div className="wf-video-elrep-section">
          <div className="wf-video-elrep-section__head">
            <span>{t('videoElRep.pickRefs')}</span>
            <span className="wf-video-elrep-count" data-elrep-count="true">
              {maxRefs !== null
                ? `${selectedIds.length} / ${maxRefs}`
                : String(selectedIds.length)}
            </span>
          </div>

          {candidates.length === 0 ? (
            <p className="wf-video-elrep-empty" data-elrep-empty="true">
              {t('videoElRep.emptyCanvasImages')}
            </p>
          ) : (
            <div className="wf-video-elrep-grid">
              {candidates.map((cand) => {
                const isSelected = selectedIds.includes(cand.id);
                const disabled = !isSelected && atCap;
                return (
                  <button
                    key={cand.id}
                    type="button"
                    aria-pressed={isSelected}
                    disabled={disabled}
                    data-elrep-img={cand.id}
                    className={`wf-video-elrep-card${isSelected ? ' wf-video-elrep-card--selected' : ''}`}
                    onClick={() => toggleImage(cand.id)}
                  >
                    <img src={cand.url} alt={cand.label} className="wf-video-elrep-card__img" />
                    <span className="wf-video-elrep-card__label">{cand.label}</span>
                    {isSelected && (
                      <span className="wf-video-elrep-card__check" aria-hidden="true">
                        <Check size={12} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="wf-video-elrep-section">
          <div className="wf-video-elrep-templates">
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="wf-video-tools-chip"
                onClick={() => setDescription(locale === 'en' ? tpl.promptEn : tpl.promptZh)}
              >
                {locale === 'en' ? tpl.labelEn : tpl.labelZh}
              </button>
            ))}
          </div>
          <textarea
            className="wf-video-reshoot-bar__prompt"
            rows={2}
            maxLength={2000}
            value={description}
            placeholder={t('videoElRep.promptPlaceholder')}
            aria-label={t('videoElRep.promptLabel')}
            onChange={(e) => setDescription(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                onClose();
              }
            }}
          />
        </div>

        {!activeModel && (
          <p className="wf-video-reshoot-bar__notice" role="status" data-elrep-unavailable="true">
            {mode === 'motion_transfer'
              ? t('videoElRep.unavailableMotionModel')
              : t('videoElRep.unavailableReplaceModel')}
          </p>
        )}

        <div className="wf-video-tools-dialog__footer">
          <button type="button" className="wf-video-tools-btn wf-video-tools-btn--tonal" onClick={onClose}>
            {t('videoTools.common.cancel')}
          </button>
          <button
            type="button"
            className="wf-video-tools-btn wf-video-tools-btn--primary"
            data-elrep-confirm="true"
            disabled={!canConfirm}
            onClick={() => onConfirm({ mode, selectedImageIds: selectedIds, description })}
          >
            {t('videoElRep.confirm')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default VideoElementReplaceModal;
