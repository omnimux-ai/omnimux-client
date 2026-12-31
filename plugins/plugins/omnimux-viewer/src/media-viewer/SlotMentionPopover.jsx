import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  formatPromptTokenDisplayLabel,
  formatPromptTokenTitle,
} from './prompt-ref-format.js';
import {
  computePopoverPlacement,
  isOpaqueHashFilename,
  resolveCandidateRoleLabel,
  resolveCandidateSecondaryText,
} from './mention-popover-helpers.js';
export { filterSlotMentionCandidates } from './prompt-token-compiler.js';
export {
  computePopoverPlacement,
  isOpaqueHashFilename,
  resolveCandidateRoleLabel,
  resolveCandidateSecondaryText,
};

function buildPopoverStyle(placementInfo) {
  return {
    '--omx-mv-mention-left': `${placementInfo.left}px`,
    '--omx-mv-mention-width': `${placementInfo.width}px`,
    '--omx-mv-mention-top': placementInfo.placement === 'bottom' ? `${placementInfo.top}px` : 'auto',
    '--omx-mv-mention-bottom': placementInfo.placement === 'top' ? `${placementInfo.bottom}px` : 'auto',
    '--omx-mv-mention-max-height': `${placementInfo.maxHeight}px`,
  };
}

function MediaGlyph({ type }) {
  if (type === 'video') {
    return (
      <svg className="omx-mv-mention-item__icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="5" width="14" height="14" rx="2" />
        <path d="m16 10 6-3v10l-6-3z" />
      </svg>
    );
  }
  if (type === 'audio') {
    return (
      <svg className="omx-mv-mention-item__icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
      </svg>
    );
  }
  return (
    <svg className="omx-mv-mention-item__icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    </svg>
  );
}

function ReturnGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="9 10 4 15 9 20" />
      <path d="M20 4v7a4 4 0 0 1-4 4H4" />
    </svg>
  );
}

function CandidateThumb({ candidate }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [candidate.mediaUrl, candidate.posterUrl]);

  if (candidate.materialType === 'image' && candidate.mediaUrl && !failed) {
    return (
      <span className="omx-mv-mention-item__thumb-wrap">
        <img
          src={candidate.mediaUrl}
          alt=""
          className="omx-mv-mention-item__thumb"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }
  if (candidate.materialType === 'video' && (candidate.posterUrl || candidate.mediaUrl) && !failed) {
    if (candidate.posterUrl) {
      return (
        <span className="omx-mv-mention-item__thumb-wrap">
          <img
            src={candidate.posterUrl}
            alt=""
            className="omx-mv-mention-item__thumb"
            onError={() => setFailed(true)}
          />
        </span>
      );
    }
    return (
      <span className="omx-mv-mention-item__thumb-wrap">
        <video
          src={candidate.mediaUrl}
          muted
          playsInline
          preload="metadata"
          className="omx-mv-mention-item__thumb"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }
  return (
    <span className="omx-mv-mention-item__icon-box">
      <MediaGlyph type={candidate.materialType} />
    </span>
  );
}

function HighlightLabel({ label, query }) {
  const trimmed = String(query ?? '').trim();
  if (!trimmed) return label;
  const idx = label.toLocaleLowerCase().indexOf(trimmed.toLocaleLowerCase());
  if (idx < 0) return label;
  return (
    <>
      {label.slice(0, idx)}
      <mark className="omx-mv-mention-item__match">{label.slice(idx, idx + trimmed.length)}</mark>
      {label.slice(idx + trimmed.length)}
    </>
  );
}

export function SlotMentionPopover({
  open,
  position,
  query,
  items,
  activeIndex,
  hasAnySlots,
  listboxId,
  onHighlightIndex,
  onSelect,
  onOpenAddAsset,
  onClose,
}) {
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (rootRef.current && rootRef.current.contains(event.target)) return;
      onClose?.();
    };
    const onResize = () => onClose?.();
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('resize', onResize);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex, items.length]);

  if (!open || !position || typeof document === 'undefined' || !document.body) return null;

  const trimmedQuery = String(query ?? '').trim();
  const placementInfo = computePopoverPlacement(position);
  const style = buildPopoverStyle(placementInfo);

  return createPortal(
    <div
      ref={rootRef}
      id={listboxId}
      className="omx-mv-mention-popover"
      data-placement={placementInfo.placement}
      role="listbox"
      aria-label="当前参考素材"
      style={style}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <div className="omx-mv-mention-popover__header">当前参考素材</div>
      <div className="omx-mv-mention-popover__list">
        {!hasAnySlots && !trimmedQuery ? (
          <div className="omx-mv-mention-popover__empty-block">
            <div className="omx-mv-mention-popover__empty">暂无参考素材</div>
            {typeof onOpenAddAsset === 'function' ? (
              <button // exempt-ui01: 联想菜单空态添加素材按钮
                type="button"
                className="omx-mv-mention-popover__action"
                onClick={() => {
                  onClose?.();
                  onOpenAddAsset();
                }}
              >
                添加素材
              </button>
            ) : null}
          </div>
        ) : items.length === 0 ? (
          <div className="omx-mv-mention-popover__empty">没有匹配的素材</div>
        ) : (
          items.map((item, idx) => {
            const selected = idx === activeIndex;
            const primaryLabel = formatPromptTokenDisplayLabel(item, 'zh');
            const secondaryText = resolveCandidateSecondaryText(item, primaryLabel, trimmedQuery);
            const roleLabel = resolveCandidateRoleLabel(item);
            const optionId = listboxId ? `${listboxId}-opt-${idx}` : undefined;
            return (
              <button // exempt-ui01: 联想菜单候选单项
                key={`${item.nodeId}:${item.slotIndex}`}
                id={optionId}
                type="button"
                role="option"
                aria-selected={selected}
                title={formatPromptTokenTitle(item, 'zh')}
                className={`omx-mv-mention-item${selected ? ' omx-mv-mention-item--highlighted' : ''}`}
                onMouseEnter={() => onHighlightIndex?.(idx)}
                onClick={() => onSelect?.(item)}
              >
                <CandidateThumb candidate={item} />
                <span className="omx-mv-mention-item__text">
                  <span className="omx-mv-mention-item__name">
                    <HighlightLabel label={primaryLabel} query={trimmedQuery} />
                  </span>
                  {secondaryText ? (
                    <span className="omx-mv-mention-item__meta">
                      <HighlightLabel label={secondaryText} query={trimmedQuery} />
                    </span>
                  ) : null}
                </span>
                {roleLabel ? <span className="omx-mv-mention-item__role">{roleLabel}</span> : null}
                <span className="omx-mv-mention-item__kbd" aria-hidden="true">
                  <ReturnGlyph />
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>,
    document.body,
  );
}

export default SlotMentionPopover;
