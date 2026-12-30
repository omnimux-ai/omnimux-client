import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  formatPromptTokenDisplayLabel,
  formatPromptTokenTitle,
  mediaTypeDisplayNoun,
} from './prompt-ref-format.js';
export { filterSlotMentionCandidates } from './prompt-token-compiler.js';

function MediaGlyph({ type }) {
  if (type === 'video') {
    return (
      <svg className="omx-mention-item__icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="5" width="14" height="14" rx="2" />
        <path d="m16 10 6-3v10l-6-3z" />
      </svg>
    );
  }
  if (type === 'audio') {
    return (
      <svg className="omx-mention-item__icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
      </svg>
    );
  }
  return (
    <svg className="omx-mention-item__icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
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
      <img
        src={candidate.mediaUrl}
        alt=""
        className="omx-mention-item__thumb"
        onError={() => setFailed(true)}
      />
    );
  }
  if (candidate.materialType === 'video' && (candidate.posterUrl || candidate.mediaUrl) && !failed) {
    if (candidate.posterUrl) {
      return (
        <img
          src={candidate.posterUrl}
          alt=""
          className="omx-mention-item__thumb"
          onError={() => setFailed(true)}
        />
      );
    }
    return (
      <video
        src={candidate.mediaUrl}
        muted
        playsInline
        preload="metadata"
        className="omx-mention-item__thumb"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span className="omx-mention-item__icon-box">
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
      <mark className="omx-mention-item__match">{label.slice(idx, idx + trimmed.length)}</mark>
      {label.slice(idx + trimmed.length)}
    </>
  );
}

function computePopoverStyle(position) {
  if (typeof window === 'undefined') return { top: 0, left: 0, width: 280, maxHeight: 280 };
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const width = Math.min(280, Math.max(180, vw - 24));
  const left = Math.max(12, Math.min(position.x, vw - width - 12));
  const lineTop = Number.isFinite(position.y) ? position.y : 0;
  const lineBottom = Number.isFinite(position.bottom) ? position.bottom : lineTop + 22;
  const spaceAbove = Math.max(0, lineTop - 16);
  const spaceBelow = Math.max(0, vh - lineBottom - 16);
  const openAbove = spaceAbove >= spaceBelow || spaceBelow < 180;
  if (openAbove) {
    return {
      left,
      width,
      bottom: Math.max(12, vh - lineTop + 6),
      maxHeight: Math.min(320, Math.max(120, spaceAbove)),
    };
  }
  return {
    left,
    width,
    top: Math.max(12, lineBottom + 6),
    maxHeight: Math.min(320, Math.max(120, spaceBelow)),
  };
}

export function SlotMentionPopover({
  open,
  position,
  query,
  items,
  activeIndex,
  hasAnySlots,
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
  const style = computePopoverStyle(position);

  return createPortal(
    <div
      ref={rootRef}
      className="omx-mention-popover"
      role="listbox"
      aria-label="当前参考素材"
      style={style}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <div className="omx-mention-popover__header">当前参考素材</div>
      {!hasAnySlots && !trimmedQuery ? (
        <div className="omx-mention-popover__empty-block">
          <div className="omx-mention-popover__empty">暂无参考素材</div>
          {typeof onOpenAddAsset === 'function' ? (
            <button // exempt-ui01: 联想菜单空态添加素材按钮
              type="button"
              className="omx-mention-popover__action"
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
        <div className="omx-mention-popover__empty">没有匹配的素材</div>
      ) : (
        items.map((item, idx) => {
          const selected = idx === activeIndex;
          const primaryLabel = formatPromptTokenDisplayLabel(item, 'zh');
          const secondaryText = item.label && item.label !== primaryLabel ? item.label : '';
          const badge = item.roleLabel || mediaTypeDisplayNoun(item.materialType, 'zh');
          return (
            <button // exempt-ui01: 联想菜单候选单项
              key={`${item.nodeId}:${item.slotIndex}`}
              type="button"
              role="option"
              aria-selected={selected}
              title={formatPromptTokenTitle(item, 'zh')}
              className={`omx-mention-item${selected ? ' omx-mention-item--highlighted' : ''}`}
              onMouseEnter={() => onHighlightIndex?.(idx)}
              onClick={() => onSelect?.(item)}
            >
              <CandidateThumb candidate={item} />
              <span className="omx-mention-item__text">
                <span className="omx-mention-item__name">
                  <HighlightLabel label={primaryLabel} query={trimmedQuery} />
                </span>
                {secondaryText ? (
                  <small>
                    <HighlightLabel label={secondaryText} query={trimmedQuery} />
                  </small>
                ) : null}
              </span>
              {badge ? <span className="omx-mention-item__badge">{badge}</span> : null}
            </button>
          );
        })
      )}
    </div>,
    document.body,
  );
}

export default SlotMentionPopover;
