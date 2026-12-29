import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, Sparkles, X } from 'lucide-react';
import { useT } from '../../../i18n';
import { useCanvasStore } from '../../../store/canvasStore';
import { listImageEditModels, resolveImageEditModel } from '../../../../shared/imageTools/catalogResolver.ts';
import type { ResolvedImageEditModel } from '../../../../shared/imageTools/types.ts';
import {
  applyMultiAnglePreset,
  compileMultiAnglePrompt,
  createDefaultMultiAngleParams,
  MAX_MULTI_ANGLE_PROMPT_LEN,
  MULTI_ANGLE_PRESETS,
  type MultiAngleParams,
  type MultiAngleShotScale,
} from '../../../../shared/imageTools/multiAnglePrompt.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';
import { getImageToolOverlayPortalRoot } from './overlayPortal.ts';
import { ImageToolToggleSwitch } from './ImageToolToggleSwitch';
import { MultiAngleSphereGizmo } from './MultiAngleSphereGizmo';

export interface MultiAnglePanelProps {
  open: boolean;
  imageUrl?: string;
  onSubmit: (payload: { prompt: string; model: ResolvedImageEditModel }) => void;
  onClose: () => void;
}

const SCALES: readonly { id: MultiAngleShotScale; labelKey: string }[] = [
  { id: 'close', labelKey: 'imgTool.multiAngle.scaleClose' },
  { id: 'medium', labelKey: 'imgTool.multiAngle.scaleMedium' },
  { id: 'wide', labelKey: 'imgTool.multiAngle.scaleWide' },
];

function scaleToIndex(scale: MultiAngleShotScale): number {
  const idx = SCALES.findIndex((item) => item.id === scale);
  return idx >= 0 ? idx : 1;
}

export const MultiAnglePanel: React.FC<MultiAnglePanelProps> = ({
  open,
  imageUrl,
  onSubmit,
  onClose,
}) => {
  const t = useT();
  const catalog = useCanvasStore((state) => state.catalogRuntime);
  const models = useMemo(() => listImageEditModels(catalog), [catalog]);
  const [params, setParams] = useState<MultiAngleParams>(() => createDefaultMultiAngleParams());
  const [selectedModelId, setSelectedModelId] = useState<string>('');

  const backdropDownRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setParams(createDefaultMultiAngleParams());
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
      aria-label={t('imgTool.multiAngle.title')}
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
          <h3 className="wf-imgtool-modal__title">{t('imgTool.multiAngle.title')}</h3>
          <button
            type="button"
            className="wf-imgtool-icon-btn"
            aria-label={t('imgTool.common.close')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="wf-imgtool-chip-row" role="group" aria-label={t('imgTool.multiAngle.presetsLabel')}>
          {MULTI_ANGLE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              aria-pressed={params.preset === preset.id}
              className={`wf-imgtool-chip${params.preset === preset.id ? ' wf-imgtool-chip--on' : ''}`}
              onClick={() => setParams((prev) => applyMultiAnglePreset(prev, preset.id))}
            >
              {t(preset.labelKey as 'imgTool.multiAngle.presetCustom')}
            </button>
          ))}
        </div>

        <div className="wf-imgtool-editor-grid">
          <MultiAngleSphereGizmo
            imageUrl={imageUrl}
            azimuthDeg={params.azimuthDeg}
            elevationDeg={params.elevationDeg}
            shotScale={params.shotScale}
            ariaLabel={t('imgTool.multiAngle.gizmoLabel')}
            onChange={({ azimuthDeg, elevationDeg }) => setParams((prev) => ({
              ...prev,
              preset: 'custom',
              azimuthDeg,
              elevationDeg,
            }))}
          />

          <div className="wf-imgtool-controls">
            <label className="wf-imgtool-field">
              <span className="wf-imgtool-field__head">
                <span>{t('imgTool.multiAngle.azimuth')}</span>
                <span className="wf-imgtool-num">{params.azimuthDeg}°</span>
              </span>
              <input
                type="range"
                min={0}
                max={345}
                step={15}
                value={params.azimuthDeg}
                className="wf-imgtool-slider"
                onChange={(e) => setParams((prev) => ({
                  ...prev,
                  preset: 'custom',
                  azimuthDeg: Number(e.target.value),
                }))}
              />
            </label>

            <label className="wf-imgtool-field">
              <span className="wf-imgtool-field__head">
                <span>{t('imgTool.multiAngle.elevation')}</span>
                <span className="wf-imgtool-num">{params.elevationDeg > 0 ? `+${params.elevationDeg}` : params.elevationDeg}°</span>
              </span>
              <input
                type="range"
                min={-90}
                max={90}
                step={15}
                value={params.elevationDeg}
                className="wf-imgtool-slider"
                onChange={(e) => setParams((prev) => ({
                  ...prev,
                  preset: 'custom',
                  elevationDeg: Number(e.target.value),
                }))}
              />
            </label>

            <div className="wf-imgtool-field">
              <span className="wf-imgtool-field__head">
                <span>{t('imgTool.multiAngle.scale')}</span>
                <span className="wf-imgtool-num">
                  {t((SCALES[scaleToIndex(params.shotScale)]?.labelKey ?? 'imgTool.multiAngle.scaleMedium') as 'imgTool.multiAngle.scaleClose')}
                </span>
              </span>
              <input
                type="range"
                min={0}
                max={2}
                step={1}
                value={scaleToIndex(params.shotScale)}
                aria-label={t('imgTool.multiAngle.scale')}
                aria-valuetext={t((SCALES[scaleToIndex(params.shotScale)]?.labelKey ?? 'imgTool.multiAngle.scaleMedium') as 'imgTool.multiAngle.scaleClose')}
                className="wf-imgtool-slider"
                onChange={(e) => {
                  const next = SCALES[Number(e.target.value)]?.id ?? 'medium';
                  setParams((prev) => ({ ...prev, shotScale: next }));
                }}
              />
              <div className="wf-imgtool-scale-ticks" role="group" aria-label={t('imgTool.multiAngle.scale')}>
                {SCALES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={params.shotScale === item.id}
                    className={`wf-imgtool-scale-tick${params.shotScale === item.id ? ' wf-imgtool-scale-tick--on' : ''}`}
                    onClick={() => setParams((prev) => ({ ...prev, shotScale: item.id }))}
                  >
                    {t(item.labelKey as 'imgTool.multiAngle.scaleClose')}
                  </button>
                ))}
              </div>
            </div>

            <ImageToolToggleSwitch
              checked={params.customPromptEnabled}
              label={t('imgTool.multiAngle.promptToggle')}
              testId="multi-angle-prompt-switch"
              onChange={(checked) => setParams((prev) => ({ ...prev, customPromptEnabled: checked }))}
            />
            {params.customPromptEnabled ? (
              <textarea
                rows={2}
                maxLength={MAX_MULTI_ANGLE_PROMPT_LEN}
                value={params.customPrompt}
                placeholder={t('imgTool.multiAngle.promptPlaceholder')}
                className="wf-imgtool-textarea"
                onChange={(e) => setParams((prev) => ({ ...prev, customPrompt: e.target.value }))}
              />
            ) : null}
          </div>
        </div>

        <div className="wf-imgtool-modal__foot">
          <button
            type="button"
            className="wf-imgtool-btn wf-imgtool-btn--ghost"
            onClick={() => setParams(createDefaultMultiAngleParams())}
          >
            <RotateCcw size={13} />
            <span>{t('imgTool.multiAngle.reset')}</span>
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
                onSubmit({ prompt: compileMultiAnglePrompt(params), model: activeModel });
              }}
            >
              <Sparkles size={14} />
              <span>{t('imgTool.multiAngle.submit')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    portalRoot,
  );
};
