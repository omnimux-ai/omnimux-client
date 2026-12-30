/**
 * ImageGridSplitOverlay — node-anchored inline grid selector & action bar.
 *
 * Aligns 1:1 with the LibTV grid-split carrier: rounded selectable cells laid
 * directly over the source image card plus a single-row bottom capsule
 * `[× 宫格切分 | 已选择 N 项 | 创建分镜组 | 高清放大 v | 发送到画布]`.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Group, Maximize2, Send, X } from 'lucide-react';
import {
  listImageUpscaleModels,
  type ResolvedImageUpscaleModel,
} from '../../../../shared/imageTools/imageUpscaleContract.ts';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { ImageInlineSlot, useImageInlineSlots } from './ImageInlineSlotsContext';

export interface GridSplitConfirmPayload {
  rows: number;
  cols: number;
  selectedIndices: number[];
  createGroup: boolean;
  upscale?: {
    model: ResolvedImageUpscaleModel;
    validatedParams: Record<string, string>;
  };
}

export interface ImageGridSplitOverlayProps {
  open: boolean;
  rows: number;
  cols: number;
  onConfirm: (payload: GridSplitConfirmPayload) => void;
  onClose: () => void;
}

interface UpscaleOptionItem {
  key: string;
  label: string;
  model: ResolvedImageUpscaleModel;
  resolution?: string;
}

export const ImageGridSplitOverlay: React.FC<ImageGridSplitOverlayProps> = ({
  open,
  rows,
  cols,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const slotsCtx = useImageInlineSlots();
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const totalTiles = Math.max(0, rows * cols);
  const [selectedSet, setSelectedSet] = useState<Set<number>>(
    () => new Set(Array.from({ length: totalTiles }, (_, i) => i)),
  );
  const [menuOpen, setMenuOpen] = useState(false);

  const catalog = useCanvasStore((s) => (open ? s.catalogRuntime : null));
  const upscaleOptions = useMemo<UpscaleOptionItem[]>(() => {
    const models = listImageUpscaleModels(catalog);
    const items: UpscaleOptionItem[] = [];
    for (const model of models) {
      if (model.resolutionOptions.length > 0) {
        for (const opt of model.resolutionOptions) {
          items.push({
            key: `${model.modelId}:${opt.value}`,
            label: `${model.label} ${opt.label}`,
            model,
            resolution: opt.value,
          });
        }
      } else {
        items.push({
          key: `${model.modelId}:default`,
          label: model.label,
          model,
        });
      }
    }
    return items;
  }, [catalog]);

  const selectedIndices = useMemo(() => [...selectedSet].sort((a, b) => a - b), [selectedSet]);
  const selectedCount = selectedIndices.length;
  const disabled = selectedCount === 0;
  const canGroup = selectedCount >= 2;
  const hasUpscale = upscaleOptions.length > 0;

  useEffect(() => {
    if (!open) return;
    setSelectedSet(new Set(Array.from({ length: totalTiles }, (_, i) => i)));
    setMenuOpen(false);
  }, [open, rows, cols, totalTiles]);

  useEffect(() => {
    if (disabled || !hasUpscale) setMenuOpen(false);
  }, [disabled, hasUpscale]);

  // Keep Escape guard pure (read-only); keydown capture listener performs menu dismissal.
  useEffect(() => {
    if (!open || !menuOpen || !slotsCtx) return undefined;
    return slotsCtx.registerEscapeGuard(() => false);
  }, [menuOpen, open, slotsCtx]);

  useEffect(() => {
    if (!open || !menuOpen) return undefined;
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
        setMenuOpen(false);
      }
    };
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuWrapRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [menuOpen, open]);

  if (!open || rows < 1 || cols < 1 || totalTiles < 2) return null;

  const toggleTile = (index: number) => {
    setSelectedSet((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const emitConfirm = (createGroup: boolean, upscale?: GridSplitConfirmPayload['upscale']) => {
    if (disabled) return;
    if (createGroup && !canGroup) return;
    setMenuOpen(false);
    onConfirm({
      rows,
      cols,
      selectedIndices,
      createGroup,
      ...(upscale ? { upscale } : {}),
    });
  };

  return (
    <>
      <ImageInlineSlot slot="overlay">
        <div
          className="wf-imgtool-gridsplit-overlay"
          data-image-gridsplit-overlay="true"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
          }}
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          {Array.from({ length: totalTiles }, (_, index) => {
            const active = selectedSet.has(index);
            const r = Math.floor(index / cols) + 1;
            const c = (index % cols) + 1;
            return (
              <button
                key={index}
                type="button"
                aria-pressed={active}
                aria-label={`${r}-${c}`}
                data-grid-tile-index={index}
                className={`wf-imgtool-gridsplit-cell${active ? ' wf-imgtool-gridsplit-cell--on' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleTile(index);
                }}
              >
                <span className="wf-imgtool-gridsplit-badge" aria-hidden="true">
                  {active ? <Check size={12} /> : null}
                </span>
              </button>
            );
          })}
        </div>
      </ImageInlineSlot>

      <ImageInlineSlot slot="bottom-panel">
        <div
          className="wf-imgtool-inline-capsule wf-imgtool-gridsplit-bar"
          role="toolbar"
          aria-label={t('imgTool.gridSplit.title')}
          data-image-gridsplit-bar="true"
          onPointerDown={stopToolbarNativeEvent}
          onMouseDown={stopToolbarNativeEvent}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="wf-imgtool-chip wf-imgtool-gridsplit-close"
            data-image-gridsplit-close="true"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
            <span>{t('imgTool.gridSplit.title')}</span>
          </button>
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <span className="wf-imgtool-gridsplit-count" data-image-gridsplit-count={selectedCount}>
            {t('imgTool.gridSplit.selectedCount').replace('{count}', String(selectedCount))}
          </span>
          <span className="wf-imgtool-bar-sep" aria-hidden="true" />
          <button
            type="button"
            className="wf-imgtool-chip"
            data-image-gridsplit-group="true"
            disabled={!canGroup}
            onClick={() => emitConfirm(true)}
          >
            <Group size={14} aria-hidden="true" />
            <span>{t('imgTool.gridSplit.createGroup')}</span>
          </button>
          <div ref={menuWrapRef} className="wf-imgtool-gridsplit-menu-wrap">
            <button
              type="button"
              className="wf-imgtool-chip"
              aria-haspopup="menu"
              aria-expanded={menuOpen && hasUpscale && !disabled}
              data-image-gridsplit-upscale="true"
              disabled={disabled || !hasUpscale}
              title={!hasUpscale ? t('imgTool.gridSplit.upscaleUnavailable') : undefined}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              <Maximize2 size={13} aria-hidden="true" />
              <span>{t('imgTool.gridSplit.hdUpscale')}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>
            {menuOpen && hasUpscale && !disabled ? (
              <div
                className="wf-imgtool-gridsplit-menu"
                role="menu"
                data-image-gridsplit-upscale-menu="true"
              >
                {upscaleOptions.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    className="wf-imgtool-gridsplit-menu-item"
                    data-image-gridsplit-upscale-option={item.key}
                    onClick={() => emitConfirm(false, {
                      model: item.model,
                      validatedParams: item.resolution ? { resolution: item.resolution } : {},
                    })}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="wf-imgtool-btn wf-imgtool-btn--primary"
            data-image-gridsplit-send="true"
            disabled={disabled}
            onClick={() => emitConfirm(false)}
          >
            <Send size={13} aria-hidden="true" />
            <span>{t('imgTool.gridSplit.sendToCanvas')}</span>
          </button>
        </div>
      </ImageInlineSlot>
    </>
  );
};
