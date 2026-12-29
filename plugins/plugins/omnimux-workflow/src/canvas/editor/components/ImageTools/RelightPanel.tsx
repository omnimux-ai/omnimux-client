import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, Sun, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { listImageEditModels, resolveImageEditModel } from '../../../../shared/imageTools/catalogResolver.ts';
import type { ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';
import {
  applyRelightDirection,
  compileRelightPrompt,
  createDefaultRelightParams,
  RELIGHT_COLORS,
  RELIGHT_DIRECTIONS,
  type RelightParams,
} from '../../../../shared/imageTools/relightPrompt.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { getImageToolOverlayPortalRoot } from './overlayPortal.ts';
import { RelightSphereGizmo } from './RelightSphereGizmo';

export interface RelightPanelProps {
  open: boolean;
  imageUrl?: string;
  onSubmit: (payload: { prompt: string; model: ResolvedImageEditModel }) => void;
  onClose: () => void;
}

export const RelightPanel: React.FC<RelightPanelProps> = ({
  open,
  imageUrl,
  onSubmit,
  onClose,
}) => {
  const t = useT();
  const catalog = useCanvasStore((state) => state.catalogRuntime);
  const models = useMemo(() => listImageEditModels(catalog), [catalog]);
  const [params, setParams] = useState<RelightParams>(() => createDefaultRelightParams());
  const [selectedModelId, setSelectedModelId] = useState<string>('');

  const backdropDownRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setParams(createDefaultRelightParams());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const valid = selectedModelId && models.some((m) => m.modelId === selectedModelId);
    if (!valid) {
      setSelectedModelId(resolveImageEditModel(catalog)?.modelId ?? '');
    }
  }, [catalog, models, open, selectedModelId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, open]);

  if (!open || !imageUrl) return null;

  const activeModel = resolveImageEditModel(catalog, selectedModelId || undefined);
  const portalRoot = getImageToolOverlayPortalRoot();
  if (!portalRoot) return null;

  return createPortal(
    <div
      className="wf-imgtool-backdrop wf-canvas-root nodrag nowheel nopan"
      role="dialog"
      aria-modal="true"
      aria-label={t('imgTool.relight.title')}
      onPointerDown={(event) => {
        backdropDownRef.current = event.target === event.currentTarget;
        stopToolbarNativeEvent(event);
      }}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => {
        if (event.target === event.currentTarget && backdropDownRef.current) onClose();
        backdropDownRef.current = false;
      }}
    >
      <div className="wf-imgtool-editor-card" onClick={(event) => event.stopPropagation()}>
        <div className="wf-imgtool-modal__head">
          <div>
            <h3 className="wf-imgtool-modal__title">{t('imgTool.relight.title')}</h3>
            <p className="wf-imgtool-modal__desc">{t('imgTool.relight.desc')}</p>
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

        <div className="wf-imgtool-editor-grid">
          <div className="wf-imgtool-relight-left">
            <div className="wf-imgtool-chip-row" role="group" aria-label={t('imgTool.relight.viewMode')}>
              <button
                type="button"
                aria-pressed={params.viewMode === 'perspective'}
                className={`wf-imgtool-chip${params.viewMode === 'perspective' ? ' wf-imgtool-chip--on' : ''}`}
                onClick={() => setParams((prev) => ({ ...prev, viewMode: 'perspective' }))}
              >
                {t('imgTool.relight.viewPerspective')}
              </button>
              <button
                type="button"
                aria-pressed={params.viewMode === 'front'}
                className={`wf-imgtool-chip${params.viewMode === 'front' ? ' wf-imgtool-chip--on' : ''}`}
                onClick={() => setParams((prev) => ({ ...prev, viewMode: 'front' }))}
              >
                {t('imgTool.relight.viewFront')}
              </button>
            </div>
            <RelightSphereGizmo
              imageUrl={imageUrl}
              viewMode={params.viewMode}
              azimuthDeg={params.azimuthDeg}
              elevationDeg={params.elevationDeg}
              color={params.color}
              brightness={params.brightness}
              ariaLabel={t('imgTool.relight.gizmoLabel')}
              onChange={({ azimuthDeg, elevationDeg }) => setParams((prev) => ({
                ...prev,
                direction: 'custom',
                azimuthDeg,
                elevationDeg,
              }))}
            />
          </div>

          <div className="wf-imgtool-controls">
            <label className="wf-imgtool-toggle">
              <input
                type="checkbox"
                checked={params.smartMode}
                onChange={(e) => setParams((prev) => ({ ...prev, smartMode: e.target.checked }))}
              />
              <span>{t('imgTool.relight.smartMode')}</span>
            </label>

            <label className="wf-imgtool-field">
              <span className="wf-imgtool-field__head">
                <span>{t('imgTool.relight.brightness')}</span>
                <span className="wf-imgtool-num">{params.brightness}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={100}
                value={params.brightness}
                className="wf-imgtool-slider"
                onChange={(e) => setParams((prev) => ({ ...prev, brightness: Number(e.target.value) }))}
              />
            </label>

            <div className="wf-imgtool-field">
              <span className="wf-imgtool-field__head">
                <span>{t('imgTool.relight.color')}</span>
              </span>
              <div className="wf-imgtool-swatches">
                {RELIGHT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={params.color === c.hex}
                    aria-label={t(c.labelKey as 'imgTool.relight.colorNeutral')}
                    className={`wf-imgtool-swatch${params.color === c.hex ? ' wf-imgtool-swatch--on' : ''}`}
                    style={c.hex ? { backgroundColor: c.hex } : undefined}
                    onClick={() => setParams((prev) => ({ ...prev, color: c.hex }))}
                  />
                ))}
              </div>
            </div>

            <div className="wf-imgtool-field">
              <span className="wf-imgtool-field__head">
                <span>{t('imgTool.relight.direction')}</span>
              </span>
              <div className="wf-imgtool-relight-dirs">
                {RELIGHT_DIRECTIONS.map((dir) => (
                  <button
                    key={dir.id}
                    type="button"
                    aria-pressed={params.direction === dir.id}
                    className={`wf-imgtool-chip${params.direction === dir.id ? ' wf-imgtool-chip--on' : ''}`}
                    onClick={() => setParams((prev) => applyRelightDirection(prev, dir.id))}
                  >
                    {t(dir.labelKey as 'imgTool.relight.dirLeft')}
                  </button>
                ))}
              </div>
            </div>

            <label className="wf-imgtool-toggle">
              <input
                type="checkbox"
                checked={params.rimLight}
                onChange={(e) => setParams((prev) => ({ ...prev, rimLight: e.target.checked }))}
              />
              <span>{t('imgTool.relight.rimLight')}</span>
            </label>
          </div>
        </div>

        <div className="wf-imgtool-modal__foot">
          <button
            type="button"
            className="wf-imgtool-btn wf-imgtool-btn--ghost"
            onClick={() => setParams(createDefaultRelightParams())}
          >
            <RotateCcw size={13} />
            <span>{t('imgTool.relight.reset')}</span>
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
                onSubmit({ prompt: compileRelightPrompt(params), model: activeModel });
              }}
            >
              <Sun size={14} />
              <span>{t('imgTool.relight.submit')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    portalRoot,
  );
};
