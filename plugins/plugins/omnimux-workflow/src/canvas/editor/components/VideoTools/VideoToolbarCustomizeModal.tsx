/**
 * VideoToolbarCustomizeModal — 5-slot pinned toolbar editor for video nodes.
 *
 * Supports pointer drag-and-drop reorder, accessible move up/down buttons,
 * removing slots, adding tools from the registry pool, resetting to defaults,
 * and Escape dismissal with focus restoration.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, GripVertical, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import {
  DEFAULT_PINNED_VIDEO_TOOLS,
  MAX_PINNED_VIDEO_TOOLS,
  getPinnableVideoTools,
  getVideoToolDef,
  type VideoToolId,
} from '../../../../shared/videoTools/registry.ts';
import {
  addPinnedTool,
  movePinnedTool,
  removePinnedTool,
} from '../../../../shared/videoTools/preferences.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoToolbarCustomizeModalProps {
  open: boolean;
  pinnedTools: readonly VideoToolId[];
  onSave: (nextPinned: VideoToolId[]) => void;
  onClose: () => void;
  renderToolIcon?: (iconKey: string) => React.ReactNode;
}

export const VideoToolbarCustomizeModal: React.FC<VideoToolbarCustomizeModalProps> = ({
  open,
  pinnedTools,
  onSave,
  onClose,
  renderToolIcon,
}) => {
  const t = useT();
  const [draft, setDraft] = useState<VideoToolId[]>([...pinnedTools]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const latestPinnedRef = useRef<readonly VideoToolId[]>(pinnedTools);
  latestPinnedRef.current = pinnedTools;

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setDraft([...latestPinnedRef.current]);
      setDragIndex(null);
      setDragOverIndex(null);
      const id = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => {
        cancelAnimationFrame(id);
      };
    }
    if (!open && wasOpen) {
      if (prevFocusRef.current?.isConnected) {
        prevFocusRef.current.focus();
      }
      prevFocusRef.current = null;
    }
  }, [open]);

  useCanvasDismissLayer({
    open,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: onClose,
  });

  const candidates = useMemo(() => {
    const pinnedSet = new Set(draft);
    return getPinnableVideoTools().filter((def) => !pinnedSet.has(def.id));
  }, [draft]);

  const emptySlotCount = Math.max(0, MAX_PINNED_VIDEO_TOOLS - draft.length);
  const canSave = draft.length > 0;

  const handleMove = useCallback((from: number, to: number) => {
    setDraft((prev) => movePinnedTool(prev, from, to));
  }, []);

  const handleRemove = useCallback((toolId: VideoToolId) => {
    setDraft((prev) => removePinnedTool(prev, toolId));
  }, []);

  const handleAdd = useCallback((toolId: VideoToolId) => {
    setDraft((prev) => addPinnedTool(prev, toolId));
  }, []);

  const handleReset = useCallback(() => {
    setDraft([...DEFAULT_PINNED_VIDEO_TOOLS]);
  }, []);

  const handleSave = useCallback(() => {
    if (draft.length === 0) return;
    onSave([...draft]);
    onClose();
  }, [draft, onClose, onSave]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="wf-video-tools-backdrop nodrag nowheel nopan"
      role="presentation"
      onMouseDown={(event) => {
        stopToolbarNativeEvent(event);
        if (event.target === event.currentTarget) onClose();
      }}
      onPointerDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div
        className="wf-video-tools-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('videoTools.customize.title')}
        data-video-toolbar-customize="true"
      >
        <div className="wf-video-tools-dialog__header">
          <div>
            <h2 className="wf-video-tools-dialog__title">{t('videoTools.customize.title')}</h2>
            <p className="wf-video-tools-dialog__desc">{t('videoTools.customize.desc')}</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoTools.common.close')}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="wf-video-tools-slots" role="list" aria-label={t('videoTools.customize.pinnedLabel')}>
          {draft.map((toolId, index) => {
            const def = getVideoToolDef(toolId);
            if (!def) return null;
            return (
              <div
                key={toolId}
                role="listitem"
                draggable
                className={`wf-video-tools-slot-row${dragOverIndex === index ? ' wf-video-tools-slot-row--dragover' : ''}`}
                data-pinned-slot-id={toolId}
                onDragStart={() => setDragIndex(index)}
                onDragOver={(event) => {
                  event.preventDefault();
                  if (dragOverIndex !== index) setDragOverIndex(index);
                }}
                onDragLeave={() => {
                  if (dragOverIndex === index) setDragOverIndex(null);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragIndex !== null && dragIndex !== index) {
                    handleMove(dragIndex, index);
                  }
                  setDragIndex(null);
                  setDragOverIndex(null);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setDragOverIndex(null);
                }}
              >
                <div className="wf-video-tools-slot-lead">
                  <GripVertical size={14} className="wf-floating-top-pill__icon" aria-hidden="true" />
                  <span className="wf-video-tools-slot-index">{index + 1}</span>
                  {renderToolIcon?.(def.iconKey)}
                  <span className="wf-video-tools-slot-name">{t(def.labelKey)}</span>
                </div>
                <div className="wf-video-tools-slot-actions">
                  <button
                    type="button"
                    className="wf-video-tools-icon-btn"
                    disabled={index === 0}
                    aria-label={t('videoTools.customize.moveUp')}
                    title={t('videoTools.customize.moveUp')}
                    onClick={() => handleMove(index, index - 1)}
                  >
                    <ArrowUp size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="wf-video-tools-icon-btn"
                    disabled={index === draft.length - 1}
                    aria-label={t('videoTools.customize.moveDown')}
                    title={t('videoTools.customize.moveDown')}
                    onClick={() => handleMove(index, index + 1)}
                  >
                    <ArrowDown size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="wf-video-tools-icon-btn"
                    aria-label={t('videoTools.customize.remove')}
                    title={t('videoTools.customize.remove')}
                    onClick={() => handleRemove(toolId)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}

          {Array.from({ length: emptySlotCount }).map((_, idx) => (
            <div
              key={`empty-${idx}`}
              role="listitem"
              className="wf-video-tools-slot-row wf-video-tools-slot-row--empty"
            >
              <span className="wf-video-tools-slot-index">{draft.length + idx + 1}</span>
              <span>{t('videoTools.customize.emptySlot')}</span>
            </div>
          ))}
        </div>

        <div className="wf-video-tools-candidates">
          <div className="wf-video-tools-section-label">{t('videoTools.customize.availableLabel')}</div>
          {candidates.length === 0 ? (
            <p className="wf-video-tools-empty-hint">{t('videoTools.customize.allPinned')}</p>
          ) : (
            <div className="wf-video-tools-chip-grid">
              {candidates.map((def) => (
                <button
                  key={def.id}
                  type="button"
                  className="wf-video-tools-chip"
                  disabled={draft.length >= MAX_PINNED_VIDEO_TOOLS}
                  data-candidate-tool-id={def.id}
                  onClick={() => handleAdd(def.id)}
                >
                  <Plus size={13} aria-hidden="true" />
                  {renderToolIcon?.(def.iconKey)}
                  <span>{t(def.labelKey)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="wf-video-tools-dialog__footer">
          <button
            type="button"
            className="wf-video-tools-btn wf-video-tools-btn--ghost"
            onClick={handleReset}
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>{t('videoTools.customize.reset')}</span>
          </button>
          <div className="wf-video-tools-footer-right">
            <button
              type="button"
              className="wf-video-tools-btn wf-video-tools-btn--tonal"
              onClick={onClose}
            >
              {t('videoTools.common.cancel')}
            </button>
            <button
              type="button"
              className="wf-video-tools-btn wf-video-tools-btn--primary"
              disabled={!canSave}
              onClick={handleSave}
            >
              {t('videoTools.customize.save')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default VideoToolbarCustomizeModal;
