import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, FileJson, FileText, ImageIcon, Music, Video } from 'lucide-react';
import type { MaterialType } from '../../../../shared/canvasTypes.ts';
import {
  formatPromptTokenDisplayLabel,
  formatPromptTokenTitle,
  isNumberedMediaType,
  slottedRefSearchAliases,
  type PromptRefLocale,
} from '../../../../shared/graph/promptRefFormat.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer.ts';
import { calculatePopoverPosition } from '../MaterialNode/ConfigPanel/cfg/viewportPositioner.ts';
import { mentionReasonKey, type ReferenceCandidate } from './referenceCandidates.ts';

export interface MentionPopoverProps {
  open: boolean;
  position: { x: number; y: number; bottom?: number } | null;
  anchorElement?: HTMLElement | null;
  query: string;
  current: ReferenceCandidate[];
  canvas: ReferenceCandidate[];
  onSelect: (token: ReferenceCandidate) => void;
  onOpenResourcePicker?: () => void;
  onClose: () => void;
}

const CATEGORY_ORDER: readonly MaterialType[] = ['image', 'video', 'audio', 'text', 'document'];

function MaterialGlyph({ type, size = 14 }: { type: MaterialType; size?: number }) {
  const Icon = type === 'text'
    ? FileText
    : type === 'video'
      ? Video
      : type === 'audio'
        ? Music
        : type === 'document'
          ? FileJson
          : ImageIcon;
  return <Icon size={size} strokeWidth={1.75} className="wf-mention-item__icon" aria-hidden="true" />;
}

function CandidateIcon({ candidate }: { candidate: ReferenceCandidate }) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => { setImgFailed(false); }, [candidate.mediaUrl]);

  if (candidate.mediaUrl && candidate.materialType === 'image' && !imgFailed) {
    return (
      <img
        src={candidate.mediaUrl}
        alt=""
        className="wf-mention-item__thumb"
        onError={() => setImgFailed(true)}
      />
    );
  }
  if (candidate.mediaUrl && candidate.materialType === 'video' && !imgFailed) {
    return (
      <video
        src={candidate.mediaUrl}
        muted
        playsInline
        preload="metadata"
        className="wf-mention-item__thumb"
        onError={() => setImgFailed(true)}
      />
    );
  }
  return (
    <span className="wf-mention-item__icon-box">
      <MaterialGlyph type={candidate.materialType} size={14} />
    </span>
  );
}

function HighlightLabel({ label, query }: { label: string; query: string }) {
  const trimmed = query.trim();
  if (!trimmed) return <>{label}</>;
  const idx = label.toLocaleLowerCase().indexOf(trimmed.toLocaleLowerCase());
  if (idx < 0) return <>{label}</>;
  const before = label.slice(0, idx);
  const match = label.slice(idx, idx + trimmed.length);
  const after = label.slice(idx + trimmed.length);
  return (
    <>
      {before}
      <mark className="wf-mention-item__match">{match}</mark>
      {after}
    </>
  );
}

/** Body portals escape the panel clip and ReactFlow's transformed coordinate system. */
export default function MentionPopover({
  open,
  position,
  anchorElement,
  query,
  current,
  canvas,
  onSelect,
  onOpenResourcePicker,
  onClose,
}: MentionPopoverProps) {
  const t = useT();
  const locale: PromptRefLocale = t('node.type.image') === 'Image' ? 'en' : 'zh';
  const [category, setCategory] = useState<MaterialType | null>(null);
  const originRef = useRef<{ x: number; y: number } | null>(null);
  const [index, setIndex] = useState(0);
  const [inSubmenu, setInSubmenu] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const categoryRowRefs = useRef<Partial<Record<MaterialType, HTMLButtonElement | null>>>({});
  const [subStyle, setSubStyle] = useState<React.CSSProperties>({});
  const [subSide, setSubSide] = useState<'right' | 'left'>('right');

  const trimmedQuery = query.trim();
  const matches = useMemo(() => {
    const q = trimmedQuery.toLocaleLowerCase();
    const compactQ = q.replace(/\s+/g, '');
    return (item: ReferenceCandidate) => {
      if (!q) return true;
      if (item.label.toLocaleLowerCase().includes(q)) return true;
      if (item.previewText && item.previewText.toLocaleLowerCase().includes(q)) return true;
      if (item.connected && isNumberedMediaType(item.materialType) && item.slotIndex >= 0) {
        const display = formatPromptTokenDisplayLabel(item, locale).toLocaleLowerCase();
        if (display.includes(q) || display.replace(/\s+/g, '').includes(compactQ)) return true;
        const aliases = slottedRefSearchAliases(item.materialType, item.slotIndex);
        if (aliases.some((alias) => alias.toLocaleLowerCase().includes(compactQ))) return true;
      }
      return false;
    };
  }, [trimmedQuery, locale]);

  const references = useMemo(() => current.filter(matches), [current, matches]);

  const canvasFilteredByType = useMemo(() => {
    const map = new Map<MaterialType, ReferenceCandidate[]>();
    for (const type of CATEGORY_ORDER) {
      map.set(type, canvas.filter((item) => item.materialType === type && matches(item)));
    }
    return map;
  }, [canvas, matches]);

  const visibleCategories = useMemo(
    () => CATEGORY_ORDER.filter((type) => (canvasFilteredByType.get(type)?.length ?? 0) > 0),
    [canvasFilteredByType],
  );

  const children = useMemo(
    () => (category ? (canvasFilteredByType.get(category) ?? []) : []),
    [category, canvasFilteredByType],
  );

  const rootCount = references.length + visibleCategories.length;
  const hasAnyCanvasInGraph = canvas.length > 0;
  const choose = (item: ReferenceCandidate | undefined) => { if (item && !item.reasonCode) onSelect(item); };

  useEffect(() => {
    setIndex(0);
    setCategory(null);
    setInSubmenu(false);
  }, [open, query]);

  // 仅当锚点编辑器发生实质位移（>2px，如画布平移/缩放）时关闭，避免亚像素重排误杀
  useEffect(() => {
    if (!open) return;
    const editor = anchorElement ?? (document.activeElement as HTMLElement | null);
    const rect = editor?.getBoundingClientRect();
    originRef.current = rect ? { x: rect.x, y: rect.y } : null;
    let frame = 0;
    const track = () => {
      const currentRect = editor?.getBoundingClientRect();
      const origin = originRef.current;
      if (
        currentRect
        && origin
        && (Math.abs(currentRect.x - origin.x) > 2 || Math.abs(currentRect.y - origin.y) > 2)
      ) {
        onClose();
        return;
      }
      frame = requestAnimationFrame(track);
    };
    if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(track);
    return () => { if (frame) cancelAnimationFrame(frame); };
  }, [open, position, anchorElement, onClose]);

  useLayoutEffect(() => {
    if (!category || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const rowRect = categoryRowRefs.current[category]?.getBoundingClientRect();
    const anchorTop = rowRect && rowRect.height > 0 ? rowRect.top - 4 : rect.top;
    const width = Math.min(280, window.innerWidth - 24);
    const maxHeight = Math.min(360, window.innerHeight - 24);
    const height = Math.min(subRef.current?.scrollHeight ?? 300, maxHeight);
    const rightFits = rect.right + width + 4 <= window.innerWidth - 12;
    setSubSide(rightFits ? 'right' : 'left');
    setSubStyle({
      position: 'fixed',
      width,
      left: rightFits ? rect.right + 4 : Math.max(12, rect.left - width - 4),
      top: Math.max(12, Math.min(anchorTop, window.innerHeight - height - 12)),
      maxHeight,
    });
  }, [category, query, children.length, position]);

  useCanvasDismissLayer({
    open: Boolean(open && position),
    containsTarget: (target) => Boolean(rootRef.current?.contains(target) || subRef.current?.contains(target)),
    onDismiss: () => onClose(),
    dismissOnEscape: false,
  });

  useEffect(() => {
    if (!open) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter', 'Tab', 'Escape'].includes(event.key)) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      const count = inSubmenu ? children.length : rootCount;
      // 无可选项时不吞掉用户输入键位（如在无匹配关键词后按回车换行）
      if (count === 0) {
        if (event.key === 'Enter' || event.key === 'Tab') onClose();
        return;
      }

      if (event.key === 'ArrowLeft') {
        if (!inSubmenu) return;
        event.preventDefault();
        event.stopPropagation();
        const catIdx = category ? visibleCategories.indexOf(category) : 0;
        setIndex(references.length + Math.max(0, catIdx));
        setInSubmenu(false);
        setCategory(null);
        return;
      }

      if (event.key === 'ArrowRight' && !inSubmenu && index < references.length) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!inSubmenu) setCategory(null);
        setIndex((previous) => (previous + (event.key === 'ArrowDown' ? 1 : -1) + count) % count);
      } else if (!inSubmenu && index >= references.length) {
        const nextCategory = visibleCategories[index - references.length];
        if (nextCategory) {
          setCategory(nextCategory);
          setInSubmenu(true);
          setIndex(0);
        }
      } else if (event.key !== 'ArrowRight') {
        choose(inSubmenu ? children[index] : references[index]);
      }
    };
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('resize', onClose);
    return () => { window.removeEventListener('keydown', keydown, true); window.removeEventListener('resize', onClose); };
  }, [open, onClose, onSelect, references, children, visibleCategories, rootCount, index, inSubmenu, category]);

  useEffect(() => {
    const root = inSubmenu ? subRef.current : rootRef.current;
    root?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [index, inSubmenu]);

  if (!open || !position || typeof document === 'undefined') return null;

  const lineBottom = position.bottom ?? position.y + 22;
  const placement = calculatePopoverPosition(
    {
      top: position.y,
      bottom: lineBottom,
      left: position.x,
      right: position.x,
      width: 0,
      height: Math.max(0, lineBottom - position.y),
    },
    { width: window.innerWidth, height: window.innerHeight },
    280,
  );
  const style: React.CSSProperties = {
    position: 'fixed',
    left: placement.left,
    width: placement.width,
    maxHeight: Math.max(
      0,
      Math.min(
        400,
        placement.maxHeight,
        placement.placement === 'top'
          ? window.innerHeight - (placement.bottom ?? 0) - 12
          : window.innerHeight - (placement.top ?? 0) - 12,
      ),
    ),
    ...(placement.placement === 'top' ? { bottom: placement.bottom } : { top: placement.top }),
  };

  const renderCandidate = (item: ReferenceCandidate, itemIndex: number, submenu: boolean) => {
    const selected = inSubmenu === submenu && index === itemIndex;
    const isNumberedCurrentMedia = !submenu && isNumberedMediaType(item.materialType) && item.slotIndex >= 0;
    const primaryLabel = isNumberedCurrentMedia
      ? formatPromptTokenDisplayLabel(item, locale)
      : item.label;
    const statusText = item.reasonCode
      ? t(mentionReasonKey(item.reasonCode))
      : item.availability !== 'ready'
        ? t(item.availability === 'waiting' ? 'mention.waiting' : 'mention.unavailable')
        : undefined;
    const secondaryText = isNumberedCurrentMedia
      ? (statusText
          ? (item.label && item.label !== primaryLabel ? `${item.label} (${statusText})` : statusText)
          : (item.label && item.label !== primaryLabel ? item.label : undefined))
      : (statusText ?? item.previewText);
    const badge = item.roleLabel ?? (submenu ? undefined : t(`node.type.${item.materialType}`));
    const titleText = isNumberedCurrentMedia ? formatPromptTokenTitle(item, locale) : item.label;

    return (
      <button
        key={`${item.nodeId}:${item.slotIndex}`}
        type="button"
        role="option"
        aria-selected={selected}
        aria-disabled={Boolean(item.reasonCode)}
        title={titleText}
        className={`wf-mention-item ${selected ? 'wf-mention-item--highlighted' : ''}`}
        onMouseEnter={() => {
          setInSubmenu(submenu);
          setIndex(itemIndex);
          if (!submenu) setCategory(null);
        }}
        onClick={() => choose(item)}
      >
        <CandidateIcon candidate={item} />
        <span className="wf-mention-item__text">
          <span className="wf-mention-item__name">
            <HighlightLabel label={primaryLabel} query={trimmedQuery} />
          </span>
          {secondaryText ? (
            <small>
              <HighlightLabel label={secondaryText} query={trimmedQuery} />
            </small>
          ) : null}
        </span>
        {badge ? <span className="wf-mention-item__badge">{badge}</span> : null}
      </button>
    );
  };

  const completelyEmptyNoQuery = !trimmedQuery && references.length === 0 && visibleCategories.length === 0;
  const completelyEmptySearch = Boolean(trimmedQuery) && references.length === 0 && visibleCategories.length === 0;

  return createPortal(
    <>
      <div
        ref={rootRef}
        className="wf-mention-popover nodrag nowheel"
        role="listbox"
        aria-label={t('mention.current')}
        style={style}
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
      >
        {completelyEmptyNoQuery ? (
          <div className="wf-mention-popover__empty-block">
            <div className="wf-mention-popover__empty">{t('mention.emptyCanvas')}</div>
            {onOpenResourcePicker ? (
              <button
                type="button"
                className="wf-mention-popover__action"
                onClick={() => {
                  onClose();
                  onOpenResourcePicker();
                }}
              >
                {t('mention.addAsset')}
              </button>
            ) : null}
          </div>
        ) : completelyEmptySearch ? (
          <div className="wf-mention-popover__empty">{t('mention.noMatches')}</div>
        ) : (
          <>
            {(references.length > 0 || !trimmedQuery) ? (
              <>
                <div className="wf-mention-popover__header">{t('mention.current')}</div>
                {references.length > 0 ? (
                  references.map((item, itemIndex) => renderCandidate(item, itemIndex, false))
                ) : (
                  <div className="wf-mention-popover__empty">{t('mention.empty')}</div>
                )}
              </>
            ) : null}
            {visibleCategories.length > 0 ? (
              <>
                <div
                  className={`wf-mention-popover__header${references.length > 0 || !trimmedQuery ? ' wf-mention-popover__divider' : ''}`}
                >
                  {t('mention.canvas')}
                </div>
                {visibleCategories.map((type, offset) => {
                  const selected = !inSubmenu && index === references.length + offset;
                  const expanded = category === type;
                  const count = canvasFilteredByType.get(type)?.length ?? 0;
                  return (
                    <button
                      key={type}
                      ref={(el) => { categoryRowRefs.current[type] = el; }}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      aria-haspopup="listbox"
                      aria-expanded={expanded}
                      className={`wf-mention-item${selected || expanded ? ' wf-mention-item--highlighted' : ''}`}
                      onMouseEnter={() => {
                        setCategory(type);
                        setInSubmenu(false);
                        setIndex(references.length + offset);
                      }}
                      onClick={() => {
                        setCategory(type);
                        setInSubmenu(true);
                        setIndex(0);
                      }}
                    >
                      <span className="wf-mention-item__icon-box">
                        <MaterialGlyph type={type} size={14} />
                      </span>
                      <span className="wf-mention-item__name">{t(`node.type.${type}`)}</span>
                      <span className="wf-mention-item__count">{count}</span>
                      <ChevronRight size={14} className="wf-mention-item__chevron" aria-hidden="true" />
                    </button>
                  );
                })}
              </>
            ) : null}
          </>
        )}
      </div>
      {category && (
        <div
          ref={subRef}
          className="wf-mention-popover wf-mention-submenu nodrag nowheel"
          data-side={subSide}
          style={subStyle}
          role="listbox"
          aria-label={t(`node.type.${category}`)}
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => event.stopPropagation()}
          onWheel={(event) => event.stopPropagation()}
        >
          <div className="wf-mention-popover__header">{t(`node.type.${category}`)}</div>
          {children.length ? (
            children.map((item, itemIndex) => renderCandidate(item, itemIndex, true))
          ) : (
            <div className="wf-mention-popover__empty">{t('mention.noMatches')}</div>
          )}
        </div>
      )}
    </>,
    document.body,
  );
}
