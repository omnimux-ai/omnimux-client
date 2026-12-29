import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, GripVertical, Plus, RotateCcw, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { listPinnableImageTools, getImageToolMeta } from '../../../../shared/imageTools/registry.ts';
import {
  addPinnedToolId,
  removePinnedToolId,
  reorderPinnedToolIds,
  resetPinnedToolIds,
} from '../../../../shared/imageTools/toolbarPreferences.ts';
import { MAX_PINNED_IMAGE_TOOLS, type ImageToolId } from '../../../../shared/imageTools/types.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { getImageToolOverlayPortalRoot } from './overlayPortal.ts';

export interface CustomizeToolbarModalProps {
  open: boolean;
  pinnedIds: readonly ImageToolId[];
  onSave: (nextPinnedIds: ImageToolId[]) => void;
  onClose: () => void;
}

export const CustomizeToolbarModal: React.FC<CustomizeToolbarModalProps> = ({
  open,
  pinnedIds,
  onSave,
  onClose,
}) => {
  const t = useT();
  const [draft, setDraft] = useState<ImageToolId[]>([...pinnedIds]);
  const [pickerSlotOpen, setPickerSlotOpen] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const dragIndexRef = React.useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft([...pinnedIds]);
    setPickerSlotOpen(false);
    dragIndexRef.current = null;
    setDragIndex(null);
    setOverIndex(null);
  }, [open, pinnedIds]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  useEffect(() => {
    if (pickerSlotOpen && draft.length >= MAX_PINNED_IMAGE_TOOLS) {
      setPickerSlotOpen(false);
    }
  }, [draft.length, pickerSlotOpen]);

  if (!open) return null;

  const portalRoot = getImageToolOverlayPortalRoot();
  if (!portalRoot) return null;

  const allPinnable = listPinnableImageTools();
  const availableToAdd = allPinnable.filter((item) => !draft.includes(item.id));
  const emptyCount = Math.max(0, MAX_PINNED_IMAGE_TOOLS - draft.length);

  return createPortal(
    <div
      className="wf-imgtool-backdrop wf-canvas-root nodrag nowheel nopan"
      role="dialog"
      aria-modal="true"
      aria-label={t('imgTool.customize.title')}
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={onClose}
    >
      <div
        className="wf-imgtool-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="wf-imgtool-modal__head">
          <div>
            <h3 className="wf-imgtool-modal__title">{t('imgTool.customize.title')}</h3>
            <p className="wf-imgtool-modal__desc">{t('imgTool.customize.desc')}</p>
          </div>
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.common.close')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="wf-imgtool-slot-stage">
          <div className="wf-imgtool-slot-pill-preview">
            <div className="wf-imgtool-slot-row">
              {draft.map((id, idx) => {
                const meta = getImageToolMeta(id);
                if (!meta) return null;
                const isDragging = dragIndex === idx;
                const isDropTarget = dragIndex !== null && dragIndex !== idx && overIndex === idx;
                const chipClass = [
                  'wf-imgtool-slot-chip',
                  isDragging ? 'wf-imgtool-slot-chip--dragging' : '',
                  isDropTarget ? 'wf-imgtool-slot-chip--drop-target' : '',
                ].filter(Boolean).join(' ');
                return (
                  <div
                    key={id}
                    className={chipClass}
                    draggable
                    data-tool-id={id}
                    onDragStart={(event) => {
                      const target = event.target as HTMLElement | null;
                      if (target?.closest('button')) {
                        event.preventDefault();
                        return;
                      }
                      dragIndexRef.current = idx;
                      setDragIndex(idx);
                      setOverIndex(idx);
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', id);
                    }}
                    onDragEnter={(event) => {
                      if (dragIndexRef.current === null) return;
                      event.preventDefault();
                      if (overIndex !== idx) setOverIndex(idx);
                    }}
                    onDragOver={(event) => {
                      if (dragIndexRef.current === null && !event.dataTransfer.types?.includes('text/plain')) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      if (overIndex !== idx) setOverIndex(idx);
                    }}
                    onDragLeave={(event) => {
                      const related = event.relatedTarget as Node | null;
                      if (related && event.currentTarget.contains(related)) return;
                      if (related && overIndex === idx) setOverIndex(null);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const draggedId = event.dataTransfer.getData('text/plain');
                      const fromIdx = dragIndexRef.current ?? (draggedId ? draft.indexOf(draggedId as ImageToolId) : -1);
                      if (fromIdx >= 0 && fromIdx !== idx) {
                        setDraft((prev) => reorderPinnedToolIds(prev, fromIdx, idx));
                      }
                      dragIndexRef.current = null;
                      setDragIndex(null);
                      setOverIndex(null);
                    }}
                    onDragEnd={() => {
                      dragIndexRef.current = null;
                      setDragIndex(null);
                      setOverIndex(null);
                    }}
                  >
                    <span className="wf-imgtool-slot-chip__grip" aria-hidden="true">
                      <GripVertical size={12} />
                    </span>
                    <span>{t(meta.labelKey)}</span>
                    <div className="wf-imgtool-slot-chip__actions">
                      <button
                        type="button"
                        draggable={false}
                        className="wf-imgtool-chip-btn"
                        disabled={idx === 0}
                        title={t('imgTool.customize.moveLeft')}
                        aria-label={t('imgTool.customize.moveLeft')}
                        onClick={() => setDraft((prev) => reorderPinnedToolIds(prev, idx, idx - 1))}
                      >
                        <ArrowLeft size={12} />
                      </button>
                      <button
                        type="button"
                        draggable={false}
                        className="wf-imgtool-chip-btn"
                        disabled={idx === draft.length - 1}
                        title={t('imgTool.customize.moveRight')}
                        aria-label={t('imgTool.customize.moveRight')}
                        onClick={() => setDraft((prev) => reorderPinnedToolIds(prev, idx, idx + 1))}
                      >
                        <ArrowRight size={12} />
                      </button>
                      <button
                        type="button"
                        draggable={false}
                        className="wf-imgtool-chip-btn"
                        title={t('imgTool.customize.remove')}
                        aria-label={t('imgTool.customize.remove')}
                        onClick={() => setDraft((prev) => removePinnedToolId(prev, id))}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}

              {Array.from({ length: emptyCount }).map((_, idx) => (
                <button
                  key={`empty-${idx}`}
                  type="button"
                  className="wf-imgtool-slot-empty"
                  disabled={availableToAdd.length === 0}
                  onClick={() => setPickerSlotOpen((prev) => !prev)}
                >
                  <Plus size={13} />
                  <span>{t('imgTool.customize.add')}</span>
                </button>
              ))}

              <span className="wf-imgtool-slot-more-tail" aria-hidden="true">
                {t('imgTool.customize.morePreview')}
              </span>
            </div>
          </div>

          <p className="wf-imgtool-modal__hint">{t('imgTool.customize.dragHint')}</p>

          {pickerSlotOpen && availableToAdd.length > 0 && (
            <div className="wf-imgtool-add-list" role="menu">
              {availableToAdd.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  className="wf-imgtool-add-item"
                  onClick={() => {
                    setDraft((prev) => addPinnedToolId(prev, item.id));
                  }}
                >
                  <Plus size={13} />
                  <span>{t(item.labelKey)}</span>
                </button>
              ))}
            </div>
          )}

          {pickerSlotOpen && availableToAdd.length === 0 && (
            <p className="wf-imgtool-modal__hint">{t('imgTool.customize.allPinned')}</p>
          )}
        </div>

        <div className="wf-imgtool-modal__foot">
          <button
            type="button"
            className="wf-imgtool-btn wf-imgtool-btn--ghost"
            onClick={() => {
              setDraft(resetPinnedToolIds());
              setPickerSlotOpen(false);
            }}
          >
            <RotateCcw size={13} />
            <span>{t('imgTool.customize.reset')}</span>
          </button>
          <div className="wf-imgtool-modal__foot-right">
            <button type="button" className="wf-imgtool-btn" onClick={onClose}>
              {t('imgTool.common.cancel')}
            </button>
            <button
              type="button"
              className="wf-imgtool-btn wf-imgtool-btn--primary"
              onClick={() => {
                onSave(draft);
                onClose();
              }}
            >
              {t('imgTool.common.save')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    portalRoot,
  );
};
