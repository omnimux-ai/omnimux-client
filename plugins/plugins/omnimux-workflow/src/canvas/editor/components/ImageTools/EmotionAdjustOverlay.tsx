import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Smile, X } from 'lucide-react';
import { getLocale, useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { listImageEditModels, resolveImageEditModel } from '../../../../shared/imageTools/catalogResolver.ts';
import type { ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';
import {
  DEFAULT_EMOTION_COL,
  DEFAULT_EMOTION_ROW,
  EMOTION_GRID_SIZE,
  EMOTION_MATRIX,
  compileEmotionPrompt,
  getEmotionCell,
  moveEmotionCoord,
  normalizeFaceBox,
  type NormalizedFaceBox,
} from '../../../../shared/imageTools/emotionMatrix.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { ImageInlineSlot } from './ImageInlineSlotsContext';
import { EmotionFacePreview } from './EmotionFacePreview';

export interface EmotionAdjustOverlayProps {
  open: boolean;
  imageUrl?: string;
  onSubmit: (payload: { prompt: string; model: ResolvedImageEditModel }) => void;
  onClose: () => void;
}

type EmotionStep = 'select_face' | 'adjust';

export const EmotionAdjustOverlay: React.FC<EmotionAdjustOverlayProps> = ({
  open,
  imageUrl,
  onSubmit,
  onClose,
}) => {
  const t = useT();
  const locale = getLocale();
  const catalog = useCanvasStore((state) => (open ? state.catalogRuntime : null));
  const models = useMemo(() => listImageEditModels(catalog), [catalog]);

  const [step, setStep] = useState<EmotionStep>('select_face');
  const [row, setRow] = useState(DEFAULT_EMOTION_ROW);
  const [col, setCol] = useState(DEFAULT_EMOTION_COL);
  const [hoverCoord, setHoverCoord] = useState<{ row: number; col: number } | null>(null);
  const [faceBox, setFaceBox] = useState<NormalizedFaceBox | null>(null);
  const [draftBox, setDraftBox] = useState<NormalizedFaceBox | null>(null);
  const [selectedModelId, setSelectedModelId] = useState('');

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const cellRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    setStep('select_face');
    setRow(DEFAULT_EMOTION_ROW);
    setCol(DEFAULT_EMOTION_COL);
    setHoverCoord(null);
    setFaceBox(null);
    setDraftBox(null);
    dragStartRef.current = null;
  }, [imageUrl, open]);

  useEffect(() => {
    if (!open) return;
    const valid = selectedModelId && models.some((m) => m.modelId === selectedModelId);
    if (!valid) {
      setSelectedModelId(resolveImageEditModel(catalog)?.modelId ?? '');
    }
  }, [catalog, models, open, selectedModelId]);

  useEffect(() => {
    const clearDrag = () => {
      dragStartRef.current = null;
      setDraftBox(null);
    };
    window.addEventListener('blur', clearDrag);
    window.addEventListener('pointercancel', clearDrag);
    return () => {
      window.removeEventListener('blur', clearDrag);
      window.removeEventListener('pointercancel', clearDrag);
    };
  }, []);

  if (!open || !imageUrl) return null;

  const activeModel = resolveImageEditModel(catalog, selectedModelId || undefined);
  const activeCell = getEmotionCell(hoverCoord?.row ?? row, hoverCoord?.col ?? col);
  const selectedCell = getEmotionCell(row, col);
  const activeLabel = locale === 'en' ? activeCell.en : activeCell.zh;

  const toNormalized = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
    };
  };

  const handleMatrixKeyDown = (event: React.KeyboardEvent, cellRow: number, cellCol: number) => {
    let next: { row: number; col: number } | null = null;
    if (event.key === 'ArrowUp') next = moveEmotionCoord(cellRow, cellCol, -1, 0);
    else if (event.key === 'ArrowDown') next = moveEmotionCoord(cellRow, cellCol, 1, 0);
    else if (event.key === 'ArrowLeft') next = moveEmotionCoord(cellRow, cellCol, 0, -1);
    else if (event.key === 'ArrowRight') next = moveEmotionCoord(cellRow, cellCol, 0, 1);
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    setRow(next.row);
    setCol(next.col);
    setHoverCoord(null);
    cellRefs.current[next.row * EMOTION_GRID_SIZE + next.col]?.focus();
  };

  const shownBox = draftBox ?? faceBox;

  return (
    <>
      {step === 'select_face' ? (
        <ImageInlineSlot slot="top-bar">
          <div
            className="wf-imgtool-inline-capsule wf-imgtool-inline-wrap-bar"
            role="toolbar"
            aria-label={t('imgTool.emotion.title')}
            data-image-emotion-toolbar="true"
            onPointerDown={stopToolbarNativeEvent}
            onMouseDown={stopToolbarNativeEvent}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="wf-imgtool-icon-btn"
              aria-label={t('imgTool.common.close')}
              onClick={onClose}
            >
              <X size={15} />
            </button>
            <span className="wf-imgtool-mask-title">{t('imgTool.emotion.title')}</span>
            <span className="wf-imgtool-bar-sep" aria-hidden="true" />
            <span className="wf-imgtool-emotion-inline-hint">{t('imgTool.emotion.selectHint')}</span>
            <button
              type="button"
              className="wf-imgtool-btn wf-imgtool-btn--primary"
              data-image-emotion-skip="true"
              onClick={() => {
                setFaceBox(null);
                setStep('adjust');
              }}
            >
              {t('imgTool.emotion.skipFaceSelect')}
            </button>
          </div>
        </ImageInlineSlot>
      ) : null}

      <ImageInlineSlot slot="overlay">
        {step === 'select_face' ? (
          <div
            ref={stageRef}
            className="wf-imgtool-annotate-inline-board"
            data-image-emotion-overlay="select_face"
            onPointerDown={(event) => {
              stopToolbarNativeEvent(event);
              if (event.button !== 0) return;
              event.preventDefault();
              const pt = toNormalized(event.clientX, event.clientY);
              if (!pt) return;
              dragStartRef.current = pt;
              setDraftBox(null);
              if (typeof event.currentTarget.setPointerCapture === 'function') {
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch (err) {
                  console.warn('[omnimux-workflow/emotion] setPointerCapture failed', err);
                }
              }
            }}
            onMouseDown={stopToolbarNativeEvent}
            onClick={(e) => e.stopPropagation()}
            onPointerMove={(event) => {
              const start = dragStartRef.current;
              if (!start) return;
              if (event.buttons === 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
                dragStartRef.current = null;
                setDraftBox(null);
                return;
              }
              const pt = toNormalized(event.clientX, event.clientY);
              if (!pt) return;
              setDraftBox(normalizeFaceBox(start.x, start.y, pt.x, pt.y));
            }}
            onPointerUp={(event) => {
              if (event.button !== 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
              const start = dragStartRef.current;
              dragStartRef.current = null;
              if (!start) return;
              const pt = toNormalized(event.clientX, event.clientY);
              const nextBox = pt ? normalizeFaceBox(start.x, start.y, pt.x, pt.y) : null;
              setDraftBox(null);
              if (nextBox) {
                setFaceBox(nextBox);
                setStep('adjust');
              }
            }}
            onLostPointerCapture={() => {
              dragStartRef.current = null;
              setDraftBox(null);
            }}
          >
            {shownBox ? (
              <div
                className="wf-imgtool-emotion-facebox"
                style={{
                  left: `${shownBox.x * 100}%`,
                  top: `${shownBox.y * 100}%`,
                  width: `${shownBox.w * 100}%`,
                  height: `${shownBox.h * 100}%`,
                }}
              />
            ) : null}
          </div>
        ) : faceBox ? (
          <div className="wf-imgtool-outpaint-inline-stage" data-image-emotion-overlay="adjust">
            <div
              className="wf-imgtool-emotion-facebox"
              style={{
                left: `${faceBox.x * 100}%`,
                top: `${faceBox.y * 100}%`,
                width: `${faceBox.w * 100}%`,
                height: `${faceBox.h * 100}%`,
              }}
            />
          </div>
        ) : null}
      </ImageInlineSlot>

      {step === 'adjust' ? (
        <ImageInlineSlot slot="bottom-panel">
          <div
            className="wf-imgtool-inline-panel wf-imgtool-inline-editor-card"
            role="region"
            aria-label={t('imgTool.emotion.title')}
            data-image-emotion-panel="true"
            onPointerDown={stopToolbarNativeEvent}
            onMouseDown={stopToolbarNativeEvent}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="wf-imgtool-modal__head">
              <h3 className="wf-imgtool-modal__title">{t('imgTool.emotion.title')}</h3>
              <button
                type="button"
                className="wf-imgtool-icon-btn"
                aria-label={t('imgTool.common.close')}
                onClick={onClose}
              >
                <X size={16} />
              </button>
            </div>

            <div className="wf-imgtool-emotion-grid wf-imgtool-inline-emotion-grid">
              <div className="wf-imgtool-emotion-left">
                <EmotionFacePreview
                  cell={activeCell}
                  label={activeLabel}
                  imageUrl={imageUrl}
                  faceBox={faceBox}
                />
                <button
                  type="button"
                  className="wf-imgtool-chip"
                  onClick={() => setStep('select_face')}
                >
                  {t('imgTool.emotion.reselectFace')}
                </button>
              </div>

              <div className="wf-imgtool-emotion-matrix-wrap">
                <span className="wf-imgtool-emotion-axis wf-imgtool-emotion-axis--top">{t('imgTool.emotion.axisAroused')}</span>
                <div className="wf-imgtool-emotion-matrix-mid">
                  <span className="wf-imgtool-emotion-axis">{t('imgTool.emotion.axisDistant')}</span>
                  <div
                    className="wf-imgtool-emotion-matrix"
                    role="group"
                    aria-label={t('imgTool.emotion.matrixLabel')}
                    onMouseLeave={() => setHoverCoord(null)}
                  >
                    {EMOTION_MATRIX.map((cell, idx) => {
                      const isSelected = cell.row === row && cell.col === col;
                      const cellLabel = locale === 'en' ? cell.en : cell.zh;
                      return (
                        <button
                          key={`${cell.row}:${cell.col}`}
                          ref={(el) => { cellRefs.current[idx] = el; }}
                          type="button"
                          aria-label={cellLabel}
                          aria-pressed={isSelected}
                          title={cellLabel}
                          className={`wf-imgtool-emotion-dot${isSelected ? ' wf-imgtool-emotion-dot--on' : ''}`}
                          onMouseEnter={() => setHoverCoord({ row: cell.row, col: cell.col })}
                          onFocus={() => setHoverCoord({ row: cell.row, col: cell.col })}
                          onBlur={() => setHoverCoord(null)}
                          onClick={() => {
                            setRow(cell.row);
                            setCol(cell.col);
                            setHoverCoord(null);
                          }}
                          onKeyDown={(e) => handleMatrixKeyDown(e, cell.row, cell.col)}
                        >
                          <span className="wf-imgtool-emotion-dot-core" />
                        </button>
                      );
                    })}
                  </div>
                  <span className="wf-imgtool-emotion-axis">{t('imgTool.emotion.axisWarm')}</span>
                </div>
                <span className="wf-imgtool-emotion-axis wf-imgtool-emotion-axis--bottom">{t('imgTool.emotion.axisCalm')}</span>
              </div>
            </div>

            <div className="wf-imgtool-modal__foot">
              <button
                type="button"
                className="wf-imgtool-btn wf-imgtool-btn--ghost"
                onClick={() => {
                  setRow(DEFAULT_EMOTION_ROW);
                  setCol(DEFAULT_EMOTION_COL);
                  setHoverCoord(null);
                }}
              >
                <RotateCcw size={13} />
                <span>{t('imgTool.emotion.reset')}</span>
              </button>

              <div className="wf-imgtool-modal__foot-right">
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
                <button
                  type="button"
                  className="wf-imgtool-btn wf-imgtool-btn--primary"
                  disabled={!activeModel}
                  onClick={() => {
                    if (!activeModel) return;
                    onSubmit({
                      prompt: compileEmotionPrompt(selectedCell, faceBox),
                      model: activeModel,
                    });
                  }}
                >
                  <Smile size={14} />
                  <span>{t('imgTool.emotion.submit')}</span>
                </button>
              </div>
            </div>
          </div>
        </ImageInlineSlot>
      ) : null}
    </>
  );
};
