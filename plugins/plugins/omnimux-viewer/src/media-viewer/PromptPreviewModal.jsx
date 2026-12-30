import React, { useEffect, useRef, useState } from 'react';
import {
  Button,
  CopyButton,
  IconButton,
  IconChevronLeftOutline14,
  IconCloseOutline16,
  IconRightUpOutline14,
} from 'dsh-ui-kit';

function tr(t, key, fallback) {
  const val = typeof t === 'function' ? t(key) : '';
  return val && val !== key ? val : fallback;
}

export function PromptPreviewModal({
  items = [],
  index = -1,
  onIndexChange,
  onClose,
  onUsePrompt,
  t,
}) {
  const open = index >= 0 && index < items.length;
  const item = open ? items[index] : null;
  const [brokenUrl, setBrokenUrl] = useState('');
  const dialogRef = useRef(null);
  const restoreFocusRef = useRef(null);
  const skipRestoreFocusRef = useRef(false);

  useEffect(() => {
    setBrokenUrl('');
  }, [item?.id, item?.coverUrl]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    skipRestoreFocusRef.current = false;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = setTimeout(() => {
      const dialog = dialogRef.current;
      const closeBtn = dialog?.querySelector?.('[data-omx-prompt-preview-close="true"]');
      if (closeBtn instanceof HTMLElement) closeBtn.focus();
      else if (dialog instanceof HTMLElement) dialog.focus();
    }, 0);
    return () => {
      clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      const prev = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (!skipRestoreFocusRef.current && prev && typeof prev.focus === 'function') prev.focus();
      skipRestoreFocusRef.current = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose?.();
        return;
      }
      if (event.key === 'Tab') {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusables = [...dialog.querySelectorAll('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')];
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === 'ArrowLeft' && index > 0) {
        event.preventDefault();
        onIndexChange?.(index - 1);
        return;
      }
      if (event.key === 'ArrowRight' && index < items.length - 1) {
        event.preventDefault();
        onIndexChange?.(index + 1);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, index, items.length, onClose, onIndexChange]);

  if (!open || !item) return null;

  const canPrev = index > 0;
  const canNext = index < items.length - 1;
  const mediaBroken = brokenUrl === item.coverUrl;
  const previewUnavailable = tr(t, 'mediaViewer.previewUnavailable', '预览不可用');

  return (
    <div
      className="omx-pl-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={tr(t, 'mediaViewer.promptLibrary.previewLabel', '提示词预览')}
      data-omx-prompt-preview-modal="true"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <div className="omx-pl-modal-dialog" ref={dialogRef} tabIndex={-1}>
        <div className="omx-pl-modal-media">
          {canPrev ? (
            <div className="omx-pl-modal-nav omx-pl-modal-nav--prev">
              <IconButton
                variant="secondary"
                size="sm"
                aria-label={tr(t, 'mediaViewer.promptLibrary.prev', '上一条')}
                onClick={() => onIndexChange?.(index - 1)}
              >
                <IconChevronLeftOutline14 />
              </IconButton>
            </div>
          ) : null}

          {item.mediaType === 'video' && item.videoUrl ? (
            <video
              key={item.id}
              src={item.videoUrl}
              poster={item.coverUrl}
              controls
              playsInline
              preload="metadata"
              referrerPolicy="no-referrer"
            />
          ) : mediaBroken ? (
            <div className="omx-pl-card__broken">{previewUnavailable}</div>
          ) : (
            <img
              key={item.id}
              src={item.coverUrl}
              alt={item.title}
              referrerPolicy="no-referrer"
              onError={() => setBrokenUrl(item.coverUrl)}
            />
          )}

          {canNext ? (
            <div className="omx-pl-modal-nav omx-pl-modal-nav--next">
              <IconButton
                variant="secondary"
                size="sm"
                aria-label={tr(t, 'mediaViewer.promptLibrary.next', '下一条')}
                onClick={() => onIndexChange?.(index + 1)}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m6 4 4 4-4 4" />
                </svg>
              </IconButton>
            </div>
          ) : null}

          <span className="omx-pl-modal-index">{index + 1} / {items.length}</span>
        </div>

        <div className="omx-pl-modal-info">
          <div className="omx-pl-modal-header">
            <div className="omx-pl-modal-heading">
              <div className="omx-pl-modal-model">{item.modelLabel}</div>
              <h2 className="omx-pl-modal-title">{item.title}</h2>
            </div>
            <IconButton
              variant="ghost"
              size="sm"
              aria-label={tr(t, 'action.close', '关闭')}
              data-omx-prompt-preview-close="true"
              onClick={() => onClose?.()}
            >
              <IconCloseOutline16 />
            </IconButton>
          </div>

          <div className="omx-pl-modal-scroll">
            {item.description ? (
              <p className="omx-pl-modal-desc">{item.description}</p>
            ) : null}
            <div>
              <div className="omx-pl-modal-prompt-label">
                {tr(t, 'mediaViewer.promptLibrary.promptLabel', '提示词')}
              </div>
              <pre className="omx-pl-modal-prompt">{item.prompt}</pre>
            </div>
          </div>

          <div className="omx-pl-modal-actions">
            <Button
              variant="primary"
              size="sm"
              data-omx-prompt-use-btn="true"
              onClick={() => {
                skipRestoreFocusRef.current = true;
                onUsePrompt?.(item);
              }}
            >
              {tr(t, 'mediaViewer.promptLibrary.usePrompt', '使用此提示词')}
            </Button>
            <CopyButton
              text={item.prompt}
              variant="secondary"
              size="sm"
              label={tr(t, 'mediaViewer.promptLibrary.copyPrompt', '复制提示词')}
              copiedLabel={tr(t, 'mediaViewer.promptLibrary.copied', '已复制')}
            />
            {item.sourceUrl ? (
              <a
                className="omx-pl-modal-source"
                href={item.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>{tr(t, 'mediaViewer.promptLibrary.openSource', '查看原帖')}</span>
                <IconRightUpOutline14 />
              </a>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
