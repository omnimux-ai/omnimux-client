import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Brush, Crosshair, Move, Pencil, Sparkles, Square, Trash2, Undo2, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import {
  listImageEditModels,
  resolveImageEditModel,
} from '../../../../shared/imageTools/catalogResolver.ts';
import type { ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';
import {
  compileElementEditPrompt,
  createBoxElementMark,
  createBrushElementMark,
  createPointElementMark,
  listIncompleteMarkIds,
  removeElementMark,
  renumberElementMarks,
  updateElementMark,
  type ElementEditMark,
  type ElementMarkShape,
  type ElementPoint,
} from '../../../../shared/imageTools/elementEditModel.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { ImageInlineSlot, useImageInlineSlots } from './ImageInlineSlotsContext';
import { compositeElementGuideBlob } from './elementGuideCompositor.ts';

export interface ElementEditSubmitPayload {
  prompt: string;
  model: ResolvedImageEditModel;
  guideBlob: Blob;
  guideWidth: number;
  guideHeight: number;
  useDualRef: boolean;
}

export interface ElementEditOverlayProps {
  open: boolean;
  imageUrl?: string;
  onSubmit: (payload: ElementEditSubmitPayload) => void;
  onError: (message: string) => void;
  onClose: () => void;
}

export const ElementEditOverlay: React.FC<ElementEditOverlayProps> = ({
  open,
  imageUrl,
  onSubmit,
  onError,
  onClose,
}) => {
  const t = useT();
  const slotsCtx = useImageInlineSlots();
  const catalog = useCanvasStore((state) => (open ? state.catalogRuntime : null));
  const models = useMemo(() => listImageEditModels(catalog), [catalog]);

  const [tool, setTool] = useState<ElementMarkShape>('point');
  const [marks, setMarks] = useState<ElementEditMark[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draggingMoveId, setDraggingMoveId] = useState<string | null>(null);
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [draftBrush, setDraftBrush] = useState<ElementPoint[] | null>(null);
  const [selectedModelId, setSelectedModelId] = useState('');
  const [showIncomplete, setShowIncomplete] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const startRef = useRef<ElementPoint | null>(null);
  const brushRef = useRef<ElementPoint[]>([]);
  const seqRef = useRef(0);
  const busyRef = useRef(false);
  const confirmGenRef = useRef(0);
  const confirmAbortRef = useRef<AbortController | null>(null);

  const invalidatePendingConfirm = () => {
    confirmGenRef.current += 1;
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = null;
    busyRef.current = false;
  };

  useEffect(() => {
    invalidatePendingConfirm();
    if (!open) return undefined;
    setTool('point');
    setMarks([]);
    setActiveId(null);
    setDraggingMoveId(null);
    setDraftBox(null);
    setDraftBrush(null);
    setShowIncomplete(false);
    setSubmitting(false);
    startRef.current = null;
    brushRef.current = [];
    return () => invalidatePendingConfirm();
  }, [imageUrl, open]);

  useEffect(() => {
    if (!open) return;
    const valid = selectedModelId && models.some((m) => m.modelId === selectedModelId);
    if (!valid) {
      setSelectedModelId(resolveImageEditModel(catalog)?.modelId ?? '');
    }
  }, [catalog, models, open, selectedModelId]);

  // Keep Escape guard pure (read-only); capture listener cancels pending move target first.
  useEffect(() => {
    if (!open || !draggingMoveId || !slotsCtx) return undefined;
    return slotsCtx.registerEscapeGuard(() => false);
  }, [draggingMoveId, open, slotsCtx]);

  useEffect(() => {
    if (!open || !draggingMoveId) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape'
        && !event.isComposing
        && event.keyCode !== 229
        && !event.repeat
      ) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        setDraggingMoveId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [draggingMoveId, open]);

  useEffect(() => {
    const clear = () => {
      startRef.current = null;
      brushRef.current = [];
      setDraftBox(null);
      setDraftBrush(null);
      setDraggingMoveId(null);
    };
    window.addEventListener('blur', clear);
    window.addEventListener('pointercancel', clear);
    return () => {
      window.removeEventListener('blur', clear);
      window.removeEventListener('pointercancel', clear);
    };
  }, []);

  if (!open || !imageUrl) return null;

  const activeModel = resolveImageEditModel(catalog, selectedModelId || undefined);
  const incompleteIds = listIncompleteMarkIds(marks);
  const activeMark = marks.find((m) => m.id === activeId) ?? null;

  const toPoint = (clientX: number, clientY: number): ElementPoint | null => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    return {
      x: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
    };
  };

  const handleClose = () => {
    invalidatePendingConfirm();
    onClose();
  };

  const handleUndo = () => {
    if (marks.length === 0) return;
    const removed = marks[marks.length - 1]!;
    const next = renumberElementMarks(marks.slice(0, -1));
    setMarks(next);
    if (activeId === removed.id) {
      setActiveId(next[next.length - 1]?.id ?? null);
    }
    if (draggingMoveId === removed.id) {
      setDraggingMoveId(null);
    }
  };

  const handleRemoveMark = (id: string) => {
    setMarks((prev) => removeElementMark(prev, id));
    if (activeId === id) setActiveId(null);
    if (draggingMoveId === id) setDraggingMoveId(null);
  };

  const handleSubmit = async () => {
    if (!activeModel || marks.length === 0 || busyRef.current) return;
    if (incompleteIds.length > 0) {
      setShowIncomplete(true);
      setActiveId(incompleteIds[0] ?? null);
      return;
    }
    const gen = confirmGenRef.current + 1;
    confirmGenRef.current = gen;
    const controller = new AbortController();
    confirmAbortRef.current = controller;
    busyRef.current = true;
    setSubmitting(true);
    try {
      const useDualRef = activeModel.maxReferences === null || activeModel.maxReferences >= 2;
      const { blob, width, height } = await compositeElementGuideBlob(imageUrl, marks, controller.signal);
      if (controller.signal.aborted || confirmGenRef.current !== gen) return;
      const prompt = compileElementEditPrompt(marks, useDualRef);
      onSubmit({
        prompt,
        model: activeModel,
        guideBlob: blob,
        guideWidth: width,
        guideHeight: height,
        useDualRef,
      });
    } catch (error) {
      if (controller.signal.aborted || confirmGenRef.current !== gen) return;
      if (error instanceof Error && error.name === 'AbortError') return;
      onError(error instanceof Error && error.message ? error.message : t('imgTool.elEdit.failed'));
    } finally {
      if (confirmGenRef.current === gen) {
        confirmAbortRef.current = null;
        busyRef.current = false;
        setSubmitting(false);
      }
    }
  };

  return (
    <>
      <ImageInlineSlot slot="top-bar">
        <div
          className="wf-imgtool-inline-capsule wf-imgtool-inline-wrap-bar"
          role="toolbar"
          aria-label={t('imgTool.elEdit.title')}
          data-image-element-edit-toolbar="true"
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.common.close')}
            onClick={handleClose}
          >
            <X size={15} />
          </button>
          <span className="wf-imgtool-mask-title">{t('imgTool.elEdit.title')}</span>
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <button
            type="button"
            aria-pressed={tool === 'point'}
            className={`wf-imgtool-chip${tool === 'point' ? ' wf-imgtool-chip--on' : ''}`}
            onClick={() => { setDraggingMoveId(null); setTool('point'); }}
          >
            <Crosshair size={13} />
            <span>{t('imgTool.elEdit.point')}</span>
          </button>
          <button
            type="button"
            aria-pressed={tool === 'box'}
            className={`wf-imgtool-chip${tool === 'box' ? ' wf-imgtool-chip--on' : ''}`}
            onClick={() => { setDraggingMoveId(null); setTool('box'); }}
          >
            <Square size={13} />
            <span>{t('imgTool.elEdit.box')}</span>
          </button>
          <button
            type="button"
            aria-pressed={tool === 'brush'}
            className={`wf-imgtool-chip${tool === 'brush' ? ' wf-imgtool-chip--on' : ''}`}
            onClick={() => { setDraggingMoveId(null); setTool('brush'); }}
          >
            <Brush size={13} />
            <span>{t('imgTool.elEdit.brush')}</span>
          </button>
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.elEdit.undo')}
            disabled={marks.length === 0}
            onClick={handleUndo}
          >
            <Undo2 size={14} />
          </button>
        </div>
      </ImageInlineSlot>

      <ImageInlineSlot slot="overlay">
        <div
          ref={stageRef}
          className="wf-imgtool-annotate-inline-board"
          data-image-element-edit-overlay="true"
          onPointerDown={(event) => {
            stopToolbarNativeEvent(event);
            if (event.button !== 0) return;
            const pt = toPoint(event.clientX, event.clientY);
            if (!pt) return;
            if (draggingMoveId) {
              setMarks((prev) => updateElementMark(prev, draggingMoveId, { action: 'move', targetPos: pt }));
              setDraggingMoveId(null);
              return;
            }
            event.preventDefault();
            if (tool === 'point') {
              seqRef.current += 1;
              const next = createPointElementMark(`el_${seqRef.current}`, pt, marks.length);
              setMarks((prev) => renumberElementMarks([...prev, next]));
              setActiveId(next.id);
              setShowIncomplete(false);
              return;
            }
            startRef.current = pt;
            if (tool === 'box') {
              setDraftBox({ x: pt.x, y: pt.y, w: 0, h: 0 });
            } else {
              brushRef.current = [pt];
              setDraftBrush([pt]);
            }
            if (typeof event.currentTarget.setPointerCapture === 'function') {
              try {
                event.currentTarget.setPointerCapture(event.pointerId);
              } catch (err) {
                console.warn('[omnimux-workflow/elEdit] setPointerCapture failed', err);
              }
            }
          }}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
          onPointerMove={(event) => {
            const start = startRef.current;
            if (!start) return;
            if (event.buttons === 0) {
              startRef.current = null;
              brushRef.current = [];
              setDraftBox(null);
              setDraftBrush(null);
              return;
            }
            const pt = toPoint(event.clientX, event.clientY);
            if (!pt) return;
            if (tool === 'box') {
              setDraftBox({
                x: Math.min(start.x, pt.x),
                y: Math.min(start.y, pt.y),
                w: Math.abs(pt.x - start.x),
                h: Math.abs(pt.y - start.y),
              });
            } else if (tool === 'brush') {
              const next = [...brushRef.current, pt];
              brushRef.current = next;
              setDraftBrush(next);
            }
          }}
          onPointerUp={(event) => {
            if (event.button !== 0) return;
            const start = startRef.current;
            startRef.current = null;
            if (!start) return;
            const pt = toPoint(event.clientX, event.clientY);
            if (tool === 'box' && pt) {
              seqRef.current += 1;
              const created = createBoxElementMark(`el_${seqRef.current}`, start, pt, marks.length);
              if (created) {
                setMarks((prev) => renumberElementMarks([...prev, created]));
                setActiveId(created.id);
                setShowIncomplete(false);
              }
            } else if (tool === 'brush' && brushRef.current.length > 0) {
              seqRef.current += 1;
              const created = createBrushElementMark(`el_${seqRef.current}`, brushRef.current, marks.length);
              if (created) {
                setMarks((prev) => renumberElementMarks([...prev, created]));
                setActiveId(created.id);
                setShowIncomplete(false);
              }
            }
            brushRef.current = [];
            setDraftBox(null);
            setDraftBrush(null);
          }}
          onLostPointerCapture={() => {
            startRef.current = null;
            brushRef.current = [];
            setDraftBox(null);
            setDraftBrush(null);
          }}
        >
          {marks.length === 0 && !draftBox && !draftBrush ? (
            <div className="wf-imgtool-el-empty">{t('imgTool.elEdit.emptyHint')}</div>
          ) : null}

          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="wf-imgtool-annotate-svg" aria-hidden="true">
            {marks.map((mark) => {
              if (mark.shape === 'box' && mark.box) {
                return (
                  <rect
                    key={`box_${mark.id}`}
                    x={mark.box.x * 100}
                    y={mark.box.y * 100}
                    width={mark.box.w * 100}
                    height={mark.box.h * 100}
                    className={`wf-imgtool-el-outline${mark.action === 'move' ? ' wf-imgtool-el-outline--move' : ''}`}
                  />
                );
              }
              if (mark.shape === 'brush' && mark.points && mark.points.length >= 2) {
                const d = mark.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${(p.x * 100).toFixed(2)} ${(p.y * 100).toFixed(2)}`).join(' ');
                return (
                  <path
                    key={`path_${mark.id}`}
                    d={d}
                    className={`wf-imgtool-el-stroke${mark.action === 'move' ? ' wf-imgtool-el-stroke--move' : ''}`}
                  />
                );
              }
              return null;
            })}
            {marks.map((mark) => (
              mark.action === 'move' && mark.targetPos ? (
                <line
                  key={`arrow_${mark.id}`}
                  x1={mark.anchor.x * 100}
                  y1={mark.anchor.y * 100}
                  x2={mark.targetPos.x * 100}
                  y2={mark.targetPos.y * 100}
                  className="wf-imgtool-el-arrow"
                />
              ) : null
            ))}
            {draftBox ? (
              <rect
                x={draftBox.x * 100}
                y={draftBox.y * 100}
                width={draftBox.w * 100}
                height={draftBox.h * 100}
                className="wf-imgtool-el-outline"
              />
            ) : null}
            {draftBrush && draftBrush.length >= 2 ? (
              <path
                d={draftBrush.map((p, i) => `${i === 0 ? 'M' : 'L'}${(p.x * 100).toFixed(2)} ${(p.y * 100).toFixed(2)}`).join(' ')}
                className="wf-imgtool-el-stroke"
              />
            ) : null}
          </svg>

          {marks.map((mark) => (
            <button
              key={mark.id}
              type="button"
              aria-label={`#${mark.index}`}
              aria-pressed={activeId === mark.id}
              className={`wf-imgtool-el-pin${mark.action === 'move' ? ' wf-imgtool-el-pin--move' : ''}${activeId === mark.id ? ' wf-imgtool-el-pin--on' : ''}`}
              style={{ left: `${mark.anchor.x * 100}%`, top: `${mark.anchor.y * 100}%` }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (draggingMoveId && draggingMoveId !== mark.id) setDraggingMoveId(null);
                setActiveId(mark.id);
              }}
            >
              {mark.index}
            </button>
          ))}

          {activeMark ? (
            <div
              className="wf-imgtool-el-action-pill"
              style={{
                left: `clamp(min(104px, 50%), ${(activeMark.anchor.x * 100).toFixed(2)}%, max(50%, calc(100% - 104px)))`,
                top: activeMark.anchor.y > 0.72
                  ? `clamp(8px, calc(${(activeMark.anchor.y * 100).toFixed(2)}% - 44px), calc(100% - 42px))`
                  : `clamp(8px, calc(${(activeMark.anchor.y * 100).toFixed(2)}% + 14px), calc(100% - 42px))`,
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                aria-pressed={activeMark.action === 'modify'}
                className={`wf-imgtool-chip${activeMark.action === 'modify' ? ' wf-imgtool-chip--on' : ''}`}
                onClick={() => {
                  setDraggingMoveId(null);
                  setMarks((prev) => updateElementMark(prev, activeMark.id, { action: 'modify' }));
                }}
              >
                <Pencil size={12} />
                <span>{t('imgTool.elEdit.modify')}</span>
              </button>
              <button
                type="button"
                aria-pressed={activeMark.action === 'move'}
                className={`wf-imgtool-chip${activeMark.action === 'move' ? ' wf-imgtool-chip--on' : ''}`}
                onClick={() => {
                  setMarks((prev) => updateElementMark(prev, activeMark.id, { action: 'move' }));
                  setDraggingMoveId(activeMark.id);
                }}
              >
                <Move size={12} />
                <span>{t('imgTool.elEdit.move')}</span>
              </button>
              <button
                type="button"
                className="wf-imgtool-icon-btn"
                aria-label={`${t('imgTool.elEdit.remove')} ${activeMark.index}`}
                onClick={() => handleRemoveMark(activeMark.id)}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ) : null}
        </div>
      </ImageInlineSlot>

      <ImageInlineSlot slot="bottom-panel">
        <div
          className="wf-imgtool-action-card wf-imgtool-inline-action-card"
          data-image-element-edit-panel="true"
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          {marks.length === 0 ? (
            <div className="wf-imgtool-el-empty-head">
              <span className="wf-imgtool-el-empty-head__title">{t('imgTool.elEdit.panelTitle')}</span>
              <span className="wf-imgtool-el-empty-head__status">{t('imgTool.elEdit.emptyStatus')}</span>
            </div>
          ) : (
            <div className="wf-imgtool-el-list" role="list">
              {marks.map((mark) => {
                const incomplete = showIncomplete && incompleteIds.includes(mark.id);
                return (
                  <div
                    key={mark.id}
                    role="listitem"
                    className={`wf-imgtool-el-row${incomplete ? ' wf-imgtool-el-row--warn' : ''}`}
                  >
                    <span className={`wf-imgtool-el-num${mark.action === 'move' ? ' wf-imgtool-el-num--move' : ''}`}>{mark.index}</span>
                    {mark.action === 'modify' ? (
                      <input
                        type="text"
                        value={mark.instruction ?? ''}
                        aria-label={`${t('imgTool.elEdit.modifyPlaceholder')} ${mark.index}`}
                        placeholder={t('imgTool.elEdit.modifyPlaceholder')}
                        className="wf-imgtool-el-input"
                        onChange={(e) => setMarks((prev) => updateElementMark(prev, mark.id, { instruction: e.target.value }))}
                      />
                    ) : (
                      <span className="wf-imgtool-el-move-hint">
                        {mark.targetPos
                          ? t('imgTool.elEdit.moveTargetReady')
                          : draggingMoveId === mark.id
                            ? t('imgTool.elEdit.moveClickHint')
                            : t('imgTool.elEdit.moveUnset')}
                      </span>
                    )}
                    <button
                      type="button"
                      className="wf-imgtool-icon-btn"
                      aria-label={`${t('imgTool.elEdit.remove')} ${mark.index}`}
                      onClick={() => handleRemoveMark(mark.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          <div className="wf-imgtool-action-card__row">
            <div className="wf-imgtool-action-card__params">
              {models.length > 0 ? (
                <select
                  className="wf-imgtool-select"
                  aria-label={t('imgTool.common.modelSelect')}
                  value={activeModel?.modelId ?? ''}
                  onChange={(e) => setSelectedModelId(e.target.value)}
                >
                  {models.map((m) => (
                    <option key={m.modelId} value={m.modelId}>{m.label}</option>
                  ))}
                </select>
              ) : (
                <span className="wf-imgtool-error-inline">{t('imgTool.common.noEditModel')}</span>
              )}
            </div>
            <button
              type="button"
              className="wf-imgtool-btn wf-imgtool-btn--primary"
              disabled={!activeModel || marks.length === 0 || submitting}
              onClick={() => void handleSubmit()}
            >
              <Sparkles size={14} />
              <span>{t('imgTool.elEdit.submit')}</span>
            </button>
          </div>
        </div>
      </ImageInlineSlot>
    </>
  );
};
