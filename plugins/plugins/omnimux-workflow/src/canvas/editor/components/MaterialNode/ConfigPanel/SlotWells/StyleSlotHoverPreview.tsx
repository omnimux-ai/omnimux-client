/**
 * StyleSlotHoverPreview — Opaque hover preview card for an attached 47px style slot well.
 * Displays full style prompt context, style title, replace, and remove actions.
 */

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Wand2 } from 'lucide-react';
import { useT } from '../../../../../i18n';
import type { NodeStyleRef } from '../../../../../../shared/graph/styleContext.ts';
import { calculatePopoverPosition } from '../cfg/viewportPositioner.ts';
import type { PopoverPosition } from '../cfg/types.ts';

interface StyleSlotHoverPreviewProps {
  anchor: HTMLElement;
  styleRef: NodeStyleRef;
  disabled?: boolean;
  onReplace?: () => void;
  onRemove?: () => void;
  onReturnFocus?: (anchor: HTMLElement) => void;
  onClose: () => void;
}

export default function StyleSlotHoverPreview({
  anchor,
  styleRef,
  disabled = false,
  onReplace,
  onRemove,
  onReturnFocus,
  onClose,
}: StyleSlotHoverPreviewProps) {
  const t = useT();
  const panelRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<PopoverPosition | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);

  useEffect(() => {
    setCoverFailed(false);
  }, [styleRef.coverUrl]);

  useEffect(() => {
    let frame = 0;
    let previous = '';
    const update = () => {
      if (!anchor.isConnected) {
        onClose();
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const sig = `${rect.x}:${rect.y}:${rect.width}:${rect.height}:${window.innerWidth}:${window.innerHeight}`;
      if (sig !== previous) {
        previous = sig;
        setPosition(calculatePopoverPosition(rect, { width: window.innerWidth, height: window.innerHeight }, 264, 'center'));
      }
      frame = requestAnimationFrame(update);
    };
    update();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
    };
    const move = (event: PointerEvent) => {
      const target = event.target as Node;
      if (anchor.contains(target) || panelRef.current?.contains(target)) cancel();
      else if (!timer) timer = setTimeout(onClose, 180);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
        if (onReturnFocus) onReturnFocus(anchor);
        else anchor.focus();
      }
    };
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!anchor.contains(target) && !panelRef.current?.contains(target)) {
        onClose();
      }
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', key, true);
    return () => {
      cancelAnimationFrame(frame);
      cancel();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [anchor, onClose, onReturnFocus]);

  if (!position || typeof document === 'undefined') return null;

  const available = Math.max(
    120,
    Math.min(
      position.maxHeight,
      position.placement === 'top'
        ? window.innerHeight - (position.bottom ?? 0) - 12
        : window.innerHeight - (position.top ?? 0) - 12,
    ),
  );

  return createPortal(
    <div
      ref={panelRef}
      className="wf-slot-hover-preview wf-style-slot-preview nodrag nowheel"
      data-testid="wf-style-slot-preview"
      role="dialog"
      aria-label={styleRef.name}
      style={{
        position: 'fixed',
        left: position.left,
        width: position.width,
        maxHeight: available,
        ...(position.placement === 'top' ? { bottom: position.bottom } : { top: position.top }),
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="wf-slot-hover-preview__card wf-style-slot-preview__card">
        <div className="wf-style-slot-preview__head">
          {styleRef.coverUrl && !coverFailed ? (
            <img
              className="wf-style-slot-preview__thumb"
              src={styleRef.coverUrl}
              alt={styleRef.name}
              onError={() => setCoverFailed(true)}
            />
          ) : (
            <span className="wf-style-slot-preview__thumb-fallback" aria-hidden="true">
              <Wand2 size={14} />
            </span>
          )}
          <div className="wf-style-slot-preview__titles">
            <div className="wf-slot-hover-preview__title">{styleRef.name}</div>
            <div className="wf-style-slot-preview__badge">{t('styleLib.promptHeading')}</div>
          </div>
        </div>

        <div className="wf-style-slot-preview__prompt" data-testid="wf-style-slot-preview-prompt">
          {styleRef.promptText}
        </div>

        {!disabled && (onReplace || onRemove) ? (
          <div className="wf-style-slot-preview__actions">
            {onReplace ? (
              <button
                type="button"
                className="wf-slot-well__replace-pill nodrag"
                data-testid="wf-style-slot-replace"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                  onReplace();
                }}
              >
                {t('styleLib.slotReplace')}
              </button>
            ) : null}
            {onRemove ? (
              <button
                type="button"
                className="wf-slot-well__replace-pill nodrag"
                data-testid="wf-style-slot-remove"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                  onRemove();
                }}
              >
                {t('styleLib.slotRemove')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
