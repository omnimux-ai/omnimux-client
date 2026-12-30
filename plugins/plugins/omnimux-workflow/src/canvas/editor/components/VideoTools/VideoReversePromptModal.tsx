/**
 * VideoReversePromptModal — canvas-anchored floating L2 config card for `提示词反推`.
 * Exposes identity handling mode (`character_lock` / `describe_anonymous` / `structure_only`)
 * and optional product/prop swap text (sanitized and data-fenced server-side).
 */

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Sparkles, X } from 'lucide-react';
import {
  MAX_REVERSE_PROMPT_PRODUCT_SWAP_LEN,
  VIDEO_REVERSE_PROMPT_IDENTITY_MODES,
  type VideoReversePromptIdentityMode,
} from '../../../../shared/videoTools/reversePromptContract.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { useAnchorCardPlacement } from './videoAnchorCardPosition';

export interface VideoReversePromptOptions {
  identityMode: VideoReversePromptIdentityMode;
  productOrPropSwap?: string;
}

export interface VideoReversePromptModalProps {
  open: boolean;
  durationSeconds?: number;
  width?: number;
  height?: number;
  anchorRef?: React.RefObject<HTMLElement | null>;
  videoUrl?: string;
  onConfirm: (options: VideoReversePromptOptions) => void;
  onClose: () => void;
}

const IDENTITY_LABEL_KEYS: Record<VideoReversePromptIdentityMode, string> = {
  character_lock: 'reversePromptVideo.modal.modeLock',
  describe_anonymous: 'reversePromptVideo.modal.modeAnonymous',
  structure_only: 'reversePromptVideo.modal.modeStructure',
};

const IDENTITY_HINT_KEYS: Record<VideoReversePromptIdentityMode, string> = {
  character_lock: 'reversePromptVideo.modal.hintLock',
  describe_anonymous: 'reversePromptVideo.modal.hintAnonymous',
  structure_only: 'reversePromptVideo.modal.hintStructure',
};

function formatMeta(durationSeconds?: number, width?: number, height?: number): string {
  const parts: string[] = [];
  if (typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    parts.push(`${durationSeconds.toFixed(1)}s`);
  }
  if (
    typeof width === 'number' && Number.isFinite(width) && width > 0
    && typeof height === 'number' && Number.isFinite(height) && height > 0
  ) {
    parts.push(`${Math.round(width)}×${Math.round(height)}`);
  }
  return parts.join(' / ');
}

export const VideoReversePromptModal: React.FC<VideoReversePromptModalProps> = ({
  open,
  durationSeconds,
  width,
  height,
  anchorRef,
  videoUrl,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [identityMode, setIdentityMode] = useState<VideoReversePromptIdentityMode>('character_lock');
  const [productOrPropSwap, setProductOrPropSwap] = useState('');
  const cardRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const backdropMouseDownRef = useRef(false);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const placement = useAnchorCardPlacement({
    open,
    anchorRef,
    cardRef,
    estimatedWidth: 360,
    estimatedHeight: 470,
  });
  const isAnchored = placement.mode === 'anchored';

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setIdentityMode('character_lock');
      setProductOrPropSwap('');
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

  useCanvasDismissLayer({
    open,
    containsTarget: (target) => Boolean(cardRef.current?.contains(target)),
    dismissOnOutsidePointerDown: isAnchored,
    dismissOnEscape: true,
    onDismiss: onClose,
  });

  if (!open || typeof document === 'undefined') return null;

  const metaText = formatMeta(durationSeconds, width, height);

  const cardNode = (
    <div
      ref={cardRef}
      className={`wf-video-anchor-card wf-video-reverse-card nodrag nowheel nopan${isAnchored ? ' wf-video-anchor-card--in-shell' : ''}`}
      role="dialog"
      aria-modal={isAnchored ? 'false' : 'true'}
      aria-labelledby="wf-video-reverse-title"
      data-video-reverse-prompt-modal="true"
      data-anchor-mode={placement.mode}
      data-anchor-side={placement.side}
      onMouseDown={(event) => {
        backdropMouseDownRef.current = false;
        stopToolbarNativeEvent(event);
      }}
      onPointerDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-video-anchor-card__header">
        <h2 id="wf-video-reverse-title" className="wf-video-anchor-card__title">
          <Sparkles size={15} aria-hidden="true" />
          <span>{t('reversePromptVideo.modal.title')}</span>
        </h2>
        <div className="wf-video-anchor-card__head-right">
          {metaText ? (
            <span className="wf-video-anchor-card__meta">{metaText}</span>
          ) : null}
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
              <Sparkles size={22} />
            </div>
          )}
        </div>
      </div>

      <div className="wf-video-anchor-card__section">
        <span className="wf-video-anchor-card__label">{t('reversePromptVideo.modal.identityLabel')}</span>
        <div className="wf-video-anchor-card__chips" role="group" aria-label={t('reversePromptVideo.modal.identityLabel')}>
          {VIDEO_REVERSE_PROMPT_IDENTITY_MODES.map((item) => {
            const active = identityMode === item;
            return (
              <button
                key={item}
                type="button"
                className={`wf-video-anchor-chip${active ? ' wf-video-anchor-chip--selected' : ''}`}
                aria-pressed={active}
                data-reverse-identity-mode={item}
                onClick={() => setIdentityMode(item)}
              >
                {active ? <Check size={13} aria-hidden="true" /> : null}
                <span>{t(IDENTITY_LABEL_KEYS[item])}</span>
              </button>
            );
          })}
        </div>
        <p className="wf-video-anchor-hint" data-reverse-identity-hint="true">
          {t(IDENTITY_HINT_KEYS[identityMode])}
        </p>
      </div>

      <div className="wf-video-anchor-card__section">
        <label className="wf-video-anchor-card__label" htmlFor="wf-video-reverse-swap-input">
          {t('reversePromptVideo.modal.productSwapLabel')}
        </label>
        <input
          id="wf-video-reverse-swap-input"
          type="text"
          className="wf-video-intro-input"
          maxLength={MAX_REVERSE_PROMPT_PRODUCT_SWAP_LEN}
          value={productOrPropSwap}
          placeholder={t('reversePromptVideo.modal.productSwapPlaceholder')}
          data-reverse-product-swap="true"
          onChange={(event) => setProductOrPropSwap(event.target.value)}
        />
      </div>

      <button
        type="button"
        className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-anchor-confirm"
        data-reverse-confirm="true"
        onClick={() => {
          const trimmedSwap = productOrPropSwap.trim();
          onConfirm({
            identityMode,
            ...(trimmedSwap ? { productOrPropSwap: trimmedSwap } : {}),
          });
          onClose();
        }}
      >
        {t('reversePromptVideo.modal.confirm')}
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
      onMouseDown={isAnchored ? undefined : (event) => {
        stopToolbarNativeEvent(event);
        backdropMouseDownRef.current = event.button === 0 && event.target === event.currentTarget;
      }}
      onClick={isAnchored ? undefined : (event) => {
        event.stopPropagation();
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (startedOnBackdrop && event.target === event.currentTarget) {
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
