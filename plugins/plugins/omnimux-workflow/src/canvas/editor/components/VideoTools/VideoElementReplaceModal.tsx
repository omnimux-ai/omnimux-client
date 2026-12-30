/**
 * VideoElementReplaceModal — canvas-anchored floating L2 config card for
 * `元素替换` / `动作迁移`. Keeps the source video visible beside the card on
 * desktop and gracefully falls back to centered modal mode when narrow or unanchored.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, Check, Film, X } from 'lucide-react';
import type { ResolvedCloudVideoModel } from '../../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  ELEMENT_REPLACE_QUICK_TEMPLATES,
  type ElementReplaceMode,
  type ReferenceImageCandidate,
} from '../../../../shared/videoTools/elementReplaceContract.ts';
import { getLocale, useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { useAnchorCardPlacement } from './videoAnchorCardPosition';

export interface VideoElementReplaceModalProps {
  open: boolean;
  durationSeconds?: number;
  width?: number;
  height?: number;
  anchorRef?: React.RefObject<HTMLElement | null>;
  videoUrl?: string;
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
  anchorRef,
  videoUrl,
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
  const cardRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const backdropMouseDownRef = useRef(false);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const placement = useAnchorCardPlacement({
    open,
    anchorRef,
    cardRef,
    estimatedWidth: 380,
    estimatedHeight: 680,
  });
  const isAnchored = placement.mode === 'anchored';

  const activeModel = models[mode];
  const maxRefs = activeModel?.maxImageRefs ?? null;
  const candidateIdSet = useMemo(() => new Set(candidates.map((c) => c.id)), [candidates]);
  const liveSelectedIds = useMemo(() => {
    const kept = selectedIds.filter((id) => candidateIdSet.has(id));
    return maxRefs !== null ? kept.slice(0, maxRefs) : kept;
  }, [candidateIdSet, maxRefs, selectedIds]);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setMode('element_replace');
      setSelectedIds([]);
      setDescription('');
      backdropMouseDownRef.current = false;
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
    if (liveSelectedIds.length !== selectedIds.length) {
      setSelectedIds(liveSelectedIds);
    }
  }, [liveSelectedIds, selectedIds.length]);

  useCanvasDismissLayer({
    open,
    containsTarget: (target) => Boolean(cardRef.current?.contains(target)),
    dismissOnOutsidePointerDown: isAnchored,
    dismissOnEscape: true,
    onDismiss: onClose,
  });

  const handleSelectMode = useCallback(
    (tab: ElementReplaceMode) => {
      setMode(tab);
      const nextMax = models[tab]?.maxImageRefs ?? null;
      setSelectedIds((prev) => {
        const kept = prev.filter((id) => candidateIdSet.has(id));
        return nextMax !== null ? kept.slice(0, nextMax) : kept;
      });
    },
    [candidateIdSet, models],
  );

  const toggleImage = useCallback(
    (imgId: string) => {
      setSelectedIds((prev) => {
        const kept = prev.filter((id) => candidateIdSet.has(id));
        if (kept.includes(imgId)) return kept.filter((id) => id !== imgId);
        if (maxRefs !== null && kept.length >= maxRefs) return kept;
        return [...kept, imgId];
      });
    },
    [candidateIdSet, maxRefs],
  );

  if (!open || typeof document === 'undefined') return null;

  const metaParts: string[] = [];
  if (typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    metaParts.push(`${durationSeconds.toFixed(1)}s`);
  }
  if (
    typeof width === 'number' && Number.isFinite(width) && width > 0
    && typeof height === 'number' && Number.isFinite(height) && height > 0
  ) {
    metaParts.push(`${Math.round(width)}×${Math.round(height)}`);
  }
  const templates = ELEMENT_REPLACE_QUICK_TEMPLATES[mode];
  const atCap = maxRefs !== null && liveSelectedIds.length >= maxRefs;
  const canConfirm = Boolean(activeModel) && liveSelectedIds.length > 0;

  const cardNode = (
    <div
      ref={cardRef}
      className={`wf-video-anchor-card wf-video-elrep-card-panel nodrag nowheel nopan${isAnchored ? ' wf-video-anchor-card--in-shell' : ''}`}
      role="dialog"
      aria-modal={isAnchored ? 'false' : 'true'}
      aria-labelledby="wf-video-elrep-title"
      data-video-elrep-modal="true"
      data-anchor-mode={placement.mode}
      data-anchor-side={placement.side}
      onMouseDown={(e) => {
        backdropMouseDownRef.current = false;
        stopToolbarNativeEvent(e);
      }}
      onPointerDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >

      <div className="wf-video-anchor-card__header">
        <h2 id="wf-video-elrep-title" className="wf-video-anchor-card__title">
          <ArrowLeftRight size={15} aria-hidden="true" />
          <span>{t('pill.elementReplace')}</span>
        </h2>
        <div className="wf-video-anchor-card__head-right">
          {metaParts.length > 0 && (
            <span className="wf-video-anchor-card__meta">{metaParts.join(' / ')}</span>
          )}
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
      </div>

      <div className="wf-video-anchor-card__preview-tray">
        <div className="wf-video-anchor-card__preview-frame">
          {videoUrl ? (
            <video
              src={videoUrl}
              muted
              playsInline
              preload="metadata"
              className="wf-video-anchor-card__video"
            />
          ) : (
            <div className="wf-video-anchor-card__preview-fallback" aria-hidden="true">
              <Film size={22} />
            </div>
          )}
        </div>
      </div>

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
              onClick={() => handleSelectMode(tab)}
            >
              {tab === 'element_replace' ? t('videoElRep.tabReplace') : t('videoElRep.tabMotion')}
            </button>
          );
        })}
      </div>

      <div className="wf-video-elrep-section">
        <div className="wf-video-elrep-section__head">
          <span>{t('videoElRep.pickRefs')}</span>
          <span className="wf-video-elrep-count" data-elrep-count="true">
            {maxRefs !== null
              ? `${liveSelectedIds.length} / ${maxRefs}`
              : String(liveSelectedIds.length)}
          </span>
        </div>

        {candidates.length === 0 ? (
          <p className="wf-video-elrep-empty" data-elrep-empty="true">
            {t('videoElRep.emptyCanvasImages')}
          </p>
        ) : (
          <div className="wf-video-elrep-grid">
            {candidates.map((cand) => {
              const isSelected = liveSelectedIds.includes(cand.id);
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
              className="wf-video-anchor-chip wf-video-anchor-chip--compact"
              onClick={() => setDescription(locale === 'en' ? tpl.promptEn : tpl.promptZh)}
            >
              {locale === 'en' ? tpl.labelEn : tpl.labelZh}
            </button>
          ))}
        </div>
        <textarea
          className="wf-video-anchor-textarea"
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

      <button
        type="button"
        className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-anchor-confirm"
        data-elrep-confirm="true"
        disabled={!canConfirm}
        onClick={() => onConfirm({ mode, selectedImageIds: liveSelectedIds, description })}
      >
        {t('videoElRep.confirm')}
      </button>
    </div>
  );

  return createPortal(
    <div
      className={isAnchored
        ? 'wf-video-anchor-shell nodrag nowheel nopan'
        : 'wf-video-anchor-backdrop nodrag nowheel nopan'}
      role={isAnchored ? undefined : 'presentation'}
      style={isAnchored ? { left: placement.left, top: placement.top } : undefined}
      onPointerDown={isAnchored ? undefined : stopToolbarNativeEvent}
      onMouseDown={isAnchored ? undefined : (e) => {
        stopToolbarNativeEvent(e);
        backdropMouseDownRef.current = e.button === 0 && e.target === e.currentTarget;
      }}
      onClick={isAnchored ? undefined : (e) => {
        e.stopPropagation();
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (startedOnBackdrop && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      {isAnchored ? (
        <span
          className={`wf-video-anchor-card__connector wf-video-anchor-card__connector--${placement.side}`}
          style={{ top: placement.connectorOffsetY }}
          aria-hidden="true"
        />
      ) : null}
      {cardNode}
    </div>,
    document.body,
  );
};

export default VideoElementReplaceModal;
