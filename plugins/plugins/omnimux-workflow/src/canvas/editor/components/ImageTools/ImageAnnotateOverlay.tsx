import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Pencil, Redo2, Square, Trash2, Type, Undo2, X } from 'lucide-react';
import { useT } from '../../../i18n';
import {
  ANNOTATE_COLORS,
  ANNOTATE_FONT_FAMILY,
  DEFAULT_ANNOTATE_STROKE_WIDTH,
  MAX_ANNOTATE_STROKE_WIDTH,
  MAX_ANNOTATE_TEXT_LEN,
  MIN_ANNOTATE_STROKE_WIDTH,
  type AnnotateTool,
  type AnnotationHistoryState,
  type AnnotationItem,
  clamp01,
  clearAnnotations,
  createInitialAnnotationState,
  pushAnnotation,
  redoAnnotation,
  undoAnnotation,
} from '../../../../shared/imageTools/annotateModel.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { getImageToolOverlayPortalRoot } from './overlayPortal.ts';

export interface ImageAnnotateOverlayProps {
  open: boolean;
  imageUrl?: string;
  label?: string;
  onSave: (items: AnnotationItem[]) => void;
  onClose: () => void;
}

export const ImageAnnotateOverlay: React.FC<ImageAnnotateOverlayProps> = ({
  open,
  imageUrl,
  label,
  onSave,
  onClose,
}) => {
  const t = useT();
  const [tool, setTool] = useState<AnnotateTool>('brush');
  const [color, setColor] = useState<string>(ANNOTATE_COLORS[0]!.hex);
  const [strokeWidth, setStrokeWidth] = useState<number>(DEFAULT_ANNOTATE_STROKE_WIDTH);
  const [history, setHistory] = useState<AnnotationHistoryState>(() => createInitialAnnotationState());
  const [draftItem, setDraftItem] = useState<AnnotationItem | null>(null);
  const [textEntry, setTextEntry] = useState<{ x: number; y: number; value: string } | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const draftRef = useRef<AnnotationItem | null>(null);
  const textEntryRef = useRef<{ x: number; y: number; value: string } | null>(null);
  const nextIdRef = useRef(0);
  const genId = useCallback((prefix: string) => `${prefix}_${++nextIdRef.current}`, []);

  useEffect(() => { draftRef.current = draftItem; }, [draftItem]);
  useEffect(() => { textEntryRef.current = textEntry; }, [textEntry]);

  const hasTextEntry = Boolean(textEntry);
  const textEntryX = textEntry?.x ?? 0;
  const textEntryY = textEntry?.y ?? 0;

  useEffect(() => {
    if (hasTextEntry) textInputRef.current?.focus();
  }, [hasTextEntry, textEntryX, textEntryY]);

  useEffect(() => {
    if (!open) return;
    setHistory(createInitialAnnotationState());
    draftRef.current = null;
    textEntryRef.current = null;
    setDraftItem(null);
    setTextEntry(null);
    setTool('brush');
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
      setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
    } else {
      setNaturalSize(null);
    }
  }, [open, imageUrl]);

  useEffect(() => {
    if (!open) return;
    const clearDraft = () => { draftRef.current = null; setDraftItem(null); };
    window.addEventListener('blur', clearDraft);
    return () => window.removeEventListener('blur', clearDraft);
  }, [open]);

  const buildPendingTextItem = useCallback((entry: { x: number; y: number; value: string } | null): AnnotationItem | null => {
    if (!entry) return null;
    const trimmed = entry.value.trim();
    if (!trimmed) return null;
    return {
      id: genId('txt'),
      type: 'text',
      color,
      strokeWidth,
      x: entry.x,
      y: entry.y,
      text: trimmed,
    };
  }, [color, genId, strokeWidth]);

  const commitText = useCallback(() => {
    const prev = textEntryRef.current;
    if (!prev) return;
    textEntryRef.current = null;
    setTextEntry(null);
    const pending = buildPendingTextItem(prev);
    if (pending) setHistory((h) => pushAnnotation(h, pending));
  }, [buildPendingTextItem]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (hasTextEntry) { textEntryRef.current = null; setTextEntry(null); }
        else onClose();
      } else if (
        (event.metaKey || event.ctrlKey)
        && !event.altKey
        && event.key.toLowerCase() === 'z'
        && !hasTextEntry
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) setHistory((prev) => redoAnnotation(prev));
        else setHistory((prev) => undoAnnotation(prev));
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [hasTextEntry, onClose, open]);

  if (!open || !imageUrl) return null;

  const getNormPoint = (event: React.PointerEvent) => {
    const box = boardRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return { x: 0, y: 0 };
    return {
      x: clamp01((event.clientX - box.left) / box.width),
      y: clamp01((event.clientY - box.top) / box.height),
    };
  };

  const finalizeDraft = () => {
    const prev = draftRef.current;
    if (!prev) return;
    draftRef.current = null;
    setDraftItem(null);
    const item: AnnotationItem = prev.type === 'rect'
      ? {
        ...prev,
        x: prev.width < 0 ? prev.x + prev.width : prev.x,
        y: prev.height < 0 ? prev.y + prev.height : prev.y,
        width: Math.abs(prev.width),
        height: Math.abs(prev.height),
      }
      : prev;
    setHistory((h) => pushAnnotation(h, item));
  };

  const handlePointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0 || !naturalSize) return;
    event.stopPropagation();
    const pt = getNormPoint(event);
    if (tool === 'text') {
      event.preventDefault();
      if (textEntryRef.current) commitText();
      const next = { x: pt.x, y: pt.y, value: '' };
      textEntryRef.current = next;
      setTextEntry(next);
      return;
    }
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch (error) {
      console.warn('[omnimux-workflow/annotate] setPointerCapture skipped:', error);
    }
    if (tool === 'brush') {
      const item: AnnotationItem = {
        id: genId('br'),
        type: 'brush',
        color,
        strokeWidth,
        points: [pt],
      };
      draftRef.current = item;
      setDraftItem(item);
    } else {
      const item: AnnotationItem = {
        id: genId('rc'),
        type: 'rect',
        color,
        strokeWidth,
        x: pt.x,
        y: pt.y,
        width: 0,
        height: 0,
      };
      draftRef.current = item;
      setDraftItem(item);
    }
  };

  const handlePointerMove = (event: React.PointerEvent) => {
    if (!draftRef.current) return;
    if (event.buttons === 0) {
      finalizeDraft();
      return;
    }
    event.stopPropagation();
    const pt = getNormPoint(event);
    const prev = draftRef.current;
    const next: AnnotationItem = prev.type === 'brush'
      ? { ...prev, points: [...prev.points, pt] }
      : prev.type === 'rect'
        ? { ...prev, width: pt.x - prev.x, height: pt.y - prev.y }
        : prev;
    draftRef.current = next;
    setDraftItem(next);
  };

  const handleSaveClick = () => {
    const pending = buildPendingTextItem(textEntryRef.current ?? textEntry);
    const nextState = pending ? pushAnnotation(history, pending) : history;
    if (nextState.items.length === 0) return;
    textEntryRef.current = null;
    setTextEntry(null);
    onSave(nextState.items);
  };

  const keepFocusOut = (event: React.MouseEvent) => event.preventDefault();
  const activeSwatch = ANNOTATE_COLORS.find((c) => c.hex === color) ?? ANNOTATE_COLORS[0]!;
  const hasPendingText = Boolean(textEntry?.value.trim());
  const canSave = history.items.length > 0 || hasPendingText;
  const renderedItems = draftItem ? [...history.items, draftItem] : history.items;
  const strokeScale = naturalSize ? Math.max(1, Math.max(naturalSize.w, naturalSize.h) / 600) : 1;
  const inputStyle: React.CSSProperties | undefined = textEntry
    ? {
      ...(textEntry.x > 0.72 ? { right: `${(1 - textEntry.x) * 100}%` } : { left: `${textEntry.x * 100}%` }),
      ...(textEntry.y > 0.85 ? { bottom: `${(1 - textEntry.y) * 100}%` } : { top: `${textEntry.y * 100}%` }),
      color: activeSwatch.hex,
      backgroundColor: activeSwatch.inputBg,
    }
    : undefined;

  const portalRoot = getImageToolOverlayPortalRoot();
  if (!portalRoot) return null;

  return createPortal(
    <div
      className="wf-imgtool-backdrop wf-canvas-root nodrag nowheel nopan"
      role="dialog"
      aria-modal="true"
      aria-label={t('imgTool.annotate.title')}
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={onClose}
    >
      <div className="wf-imgtool-crop-dialog" onClick={(event) => event.stopPropagation()}>
        <div className="wf-imgtool-crop-bar">
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.common.close')}
            onMouseDown={keepFocusOut}
            onClick={onClose}
          >
            <X size={16} />
          </button>
          <button
            type="button"
            aria-pressed={tool === 'brush'}
            className={`wf-imgtool-chip${tool === 'brush' ? ' wf-imgtool-chip--on' : ''}`}
            onMouseDown={keepFocusOut}
            onClick={() => { textEntryRef.current = null; setTool('brush'); setTextEntry(null); }}
          >
            <Pencil size={13} />
            <span>{t('imgTool.annotate.brush')}</span>
          </button>
          <button
            type="button"
            aria-pressed={tool === 'rect'}
            className={`wf-imgtool-chip${tool === 'rect' ? ' wf-imgtool-chip--on' : ''}`}
            onMouseDown={keepFocusOut}
            onClick={() => { textEntryRef.current = null; setTool('rect'); setTextEntry(null); }}
          >
            <Square size={13} />
            <span>{t('imgTool.annotate.rect')}</span>
          </button>
          <button
            type="button"
            aria-pressed={tool === 'text'}
            className={`wf-imgtool-chip${tool === 'text' ? ' wf-imgtool-chip--on' : ''}`}
            onMouseDown={keepFocusOut}
            onClick={() => setTool('text')}
          >
            <Type size={13} />
            <span>{t('imgTool.annotate.text')}</span>
          </button>
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <div className="wf-imgtool-swatches" role="group" aria-label={t('imgTool.annotate.color')}>
            {ANNOTATE_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-pressed={color === c.hex}
                className={`wf-imgtool-swatch${color === c.hex ? ' wf-imgtool-swatch--on' : ''}`}
                aria-label={t(c.labelKey as 'imgTool.annotate.colorRed')}
                style={{ backgroundColor: c.hex }}
                onMouseDown={keepFocusOut}
                onClick={() => setColor(c.hex)}
              />
            ))}
          </div>
          <input
            type="range"
            min={MIN_ANNOTATE_STROKE_WIDTH}
            max={MAX_ANNOTATE_STROKE_WIDTH}
            value={strokeWidth}
            aria-label={t('imgTool.annotate.strokeWidth')}
            className="wf-imgtool-range"
            onChange={(event) => setStrokeWidth(Number(event.target.value))}
          />
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            disabled={history.items.length === 0}
            aria-label={t('imgTool.annotate.undo')}
            onMouseDown={keepFocusOut}
            onClick={() => setHistory((prev) => undoAnnotation(prev))}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            disabled={history.redoStack.length === 0}
            aria-label={t('imgTool.annotate.redo')}
            onMouseDown={keepFocusOut}
            onClick={() => setHistory((prev) => redoAnnotation(prev))}
          >
            <Redo2 size={14} />
          </button>
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            disabled={history.items.length === 0 && !hasPendingText}
            aria-label={t('imgTool.annotate.clear')}
            onMouseDown={keepFocusOut}
            onClick={() => { textEntryRef.current = null; setTextEntry(null); setHistory(clearAnnotations()); }}
          >
            <Trash2 size={14} />
          </button>
          <button
            type="button"
            className="wf-imgtool-btn wf-imgtool-btn--primary"
            disabled={!canSave}
            onMouseDown={keepFocusOut}
            onClick={handleSaveClick}
          >
            <Check size={14} />
            <span>{t('imgTool.annotate.save')}</span>
          </button>
        </div>

        <div className="wf-imgtool-crop-stage-wrap">
          <div
            ref={boardRef}
            className="wf-imgtool-annotate-board"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finalizeDraft}
            onPointerCancel={() => { draftRef.current = null; setDraftItem(null); }}
            onLostPointerCapture={() => { draftRef.current = null; setDraftItem(null); }}
          >
            <img
              ref={imgRef}
              src={imageUrl}
              alt={label || t('imgTool.annotate.title')}
              draggable={false}
              className="wf-imgtool-crop-img"
              onLoad={(event) => {
                const el = event.currentTarget;
                if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                  setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
                }
              }}
            />
            {naturalSize ? (
              <svg
                viewBox={`0 0 ${naturalSize.w} ${naturalSize.h}`}
                preserveAspectRatio="xMidYMid meet"
                className="wf-imgtool-annotate-svg"
              >
                {renderedItems.map((item) => {
                  if (item.type === 'brush') {
                    const d = item.points
                      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x * naturalSize.w} ${p.y * naturalSize.h}`)
                      .join(' ');
                    return (
                      <path
                        key={item.id}
                        d={d}
                        fill="none"
                        stroke={item.color}
                        strokeWidth={item.strokeWidth * strokeScale}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    );
                  }
                  if (item.type === 'rect') {
                    const rx = item.width < 0 ? item.x + item.width : item.x;
                    const ry = item.height < 0 ? item.y + item.height : item.y;
                    return (
                      <rect
                        key={item.id}
                        x={rx * naturalSize.w}
                        y={ry * naturalSize.h}
                        width={Math.abs(item.width) * naturalSize.w}
                        height={Math.abs(item.height) * naturalSize.h}
                        fill="none"
                        stroke={item.color}
                        strokeWidth={item.strokeWidth * strokeScale}
                        strokeLinejoin="miter"
                      />
                    );
                  }
                  return (
                    <text
                      key={item.id}
                      x={item.x * naturalSize.w}
                      y={item.y * naturalSize.h}
                      fill={item.color}
                      dominantBaseline="hanging"
                      fontFamily={ANNOTATE_FONT_FAMILY}
                      fontSize={Math.round(Math.max(16, item.strokeWidth * 4.5 * strokeScale))}
                      fontWeight="600"
                    >
                      {item.text}
                    </text>
                  );
                })}
              </svg>
            ) : null}
            {textEntry ? (
              <input
                ref={textInputRef}
                type="text"
                autoFocus
                maxLength={MAX_ANNOTATE_TEXT_LEN}
                value={textEntry.value}
                placeholder={t('imgTool.annotate.textPlaceholder')}
                className="wf-imgtool-annotate-input"
                style={inputStyle}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onChange={(event) => {
                  const val = event.target.value;
                  if (textEntryRef.current) textEntryRef.current = { ...textEntryRef.current, value: val };
                  setTextEntry((prev) => (prev ? { ...prev, value: val } : null));
                }}
                onBlur={commitText}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'Enter') commitText();
                  if (event.key === 'Escape') { textEntryRef.current = null; setTextEntry(null); }
                }}
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>,
    portalRoot,
  );
};
