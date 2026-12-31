/**
 * ImageUpscaleConfigPanel — dedicated ConfigPanelShell panel for downstream
 * `image_hd_upscale` image cards (width 420px, zero prompt input).
 *
 * Reads live `image_upscale` catalog models and declared parameters, syncs
 * edits into `nodeData.params`, and triggers generation via `onGenerate()`.
 */

import React, { useCallback, useId, useMemo } from 'react';
import { ArrowUp, Maximize2 } from 'lucide-react';
import {
  createInitialImageUpscaleDraft,
  listImageUpscaleModels,
  pruneImageUpscaleDraftForModel,
  validateImageUpscaleSelection,
  type ImageUpscaleDraft,
  type ResolvedImageUpscaleModel,
} from '../../../../../../shared/imageTools/imageUpscaleContract.ts';
import { useT } from '../../../../../i18n';
import { stopToolbarNativeEvent } from '../../../toolbarPointerGuard';
import type { OriginConfigPanelProps } from '../originPanelRegistry';
import { CustomSelect } from '../../../../../ui/CustomSelect';

function readDraft(params: Record<string, unknown>): ImageUpscaleDraft {
  return {
    ...(typeof params.resolution === 'string' && params.resolution.trim()
      ? { resolution: params.resolution.trim() }
      : {}),
    ...(typeof params.outputFormat === 'string' && params.outputFormat.trim()
      ? { outputFormat: params.outputFormat.trim() }
      : {}),
  };
}

function buildParams(
  baseParams: Record<string, unknown>,
  model: ResolvedImageUpscaleModel,
  draft: ImageUpscaleDraft,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...baseParams };
  delete next.resolution;
  delete next.outputFormat;
  delete next.routing;
  next.model = model.modelId;
  next.operation = 'image_upscale';
  if (model.routing) next.routing = model.routing;
  if (draft.resolution) next.resolution = draft.resolution;
  if (draft.outputFormat) next.outputFormat = draft.outputFormat;
  return next;
}

export const ImageUpscaleConfigPanel: React.FC<OriginConfigPanelProps> = ({
  nodeData,
  catalog,
  onUpdateNodeData,
  onGenerate,
  execBusy,
  isSubmitting = false,
}) => {
  const t = useT();
  const idPrefix = useId();
  const modelSelectId = `${idPrefix}-model`;
  const controlsDisabled = execBusy || isSubmitting;
  const params = useMemo(
    () => (nodeData.params && typeof nodeData.params === 'object' ? (nodeData.params as Record<string, unknown>) : {}),
    [nodeData.params],
  );
  const models = useMemo(() => listImageUpscaleModels(catalog), [catalog]);
  const storedModelId = typeof params.model === 'string' ? params.model.trim() : '';
  const exactModel = useMemo(
    () => (storedModelId ? models.find((m) => m.modelId === storedModelId) ?? null : null),
    [models, storedModelId],
  );
  const isStaleModel = Boolean(storedModelId && !exactModel && models.length > 0);
  const activeModel = exactModel ?? (storedModelId ? null : models[0] ?? null);
  const draft = useMemo(
    () => (!storedModelId && activeModel
      ? { ...createInitialImageUpscaleDraft(activeModel), ...readDraft(params) }
      : readDraft(params)),
    [activeModel, params, storedModelId],
  );
  const validation = useMemo(
    () => validateImageUpscaleSelection(activeModel, draft),
    [activeModel, draft],
  );

  const handleSelectModel = useCallback(
    (modelId: string) => {
      const nextModel = models.find((m) => m.modelId === modelId) ?? null;
      if (!nextModel) return;
      const pruned = pruneImageUpscaleDraftForModel(draft, nextModel);
      if (nextModel.defaultResolution && !pruned.resolution) {
        pruned.resolution = nextModel.defaultResolution;
      }
      if (nextModel.defaultOutputFormat && !pruned.outputFormat) {
        pruned.outputFormat = nextModel.defaultOutputFormat;
      }
      onUpdateNodeData({ params: buildParams(params, nextModel, pruned) });
    },
    [draft, models, onUpdateNodeData, params],
  );

  const patchDraft = useCallback(
    (partial: Partial<ImageUpscaleDraft>) => {
      if (!activeModel) return;
      const nextDraft: ImageUpscaleDraft = { ...draft, ...partial };
      onUpdateNodeData({ params: buildParams(params, activeModel, nextDraft) });
    },
    [activeModel, draft, onUpdateNodeData, params],
  );

  const canSubmit = Boolean(activeModel) && validation.ok && !controlsDisabled;
  const readoutParts: string[] = [];
  if (draft.resolution) readoutParts.push(draft.resolution);
  if (draft.outputFormat) readoutParts.push(draft.outputFormat.toUpperCase());

  return (
    <div
      className="wf-imgtool-special-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('imgTool.hdUpscale.title')}
      data-image-upscale-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-imgtool-special-panel__head">
        <div className="wf-imgtool-upscale-title-row">
          <Maximize2 size={14} aria-hidden="true" />
          <span className="wf-imgtool-special-panel__title">{t('imgTool.hdUpscale.title')}</span>
        </div>
        <span className="wf-imgtool-special-panel__hint">{t('imgTool.hdUpscale.keepRatioHint')}</span>
      </div>

      {models.length === 0 ? (
        <div className="wf-imgtool-upscale-banner" role="alert" data-image-upscale-unavailable="true">
          {t('imgTool.hdUpscale.unavailable')}
        </div>
      ) : (
        <div className="wf-imgtool-special-panel__body">
          <div className="wf-imgtool-upscale-section">
            <label htmlFor={modelSelectId} className="wf-imgtool-upscale-label">
              {t('imgTool.hdUpscale.modelLabel')}
            </label>
            {models.length === 1 && activeModel ? (
              <div className="wf-imgtool-upscale-model-pill" data-image-upscale-model={activeModel.modelId}>
                {activeModel.label}
              </div>
            ) : (
              <CustomSelect<string>
                id={modelSelectId}
                ariaLabel={t('imgTool.hdUpscale.modelLabel')}
                variant="standard"
                className="wf-imgtool-special-select"
                triggerProps={{ 'data-image-upscale-model-select': 'true' }}
                value={activeModel?.modelId ?? ''}
                placeholder={t('imgTool.common.selectModel')}
                disabled={controlsDisabled}
                popupMatchSelectWidth
                options={models.map((m) => ({ value: m.modelId, label: m.label }))}
                onChange={handleSelectModel}
              />
            )}
          </div>

          {isStaleModel && (
            <div className="wf-imgtool-upscale-banner" role="alert" data-image-upscale-stale-model="true">
              {t('imgTool.common.staleModel')}
            </div>
          )}

          {activeModel && activeModel.resolutionOptions.length > 0 && (
            <div className="wf-imgtool-upscale-section">
              <span className="wf-imgtool-upscale-label">{t('imgTool.hdUpscale.resolutionLabel')}</span>
              <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('imgTool.hdUpscale.resolutionLabel')}>
                {!activeModel.defaultResolution && (
                  <button
                    type="button"
                    disabled={controlsDisabled}
                    aria-pressed={!draft.resolution}
                    className={`wf-imgtool-upscale-chip${!draft.resolution ? ' wf-imgtool-upscale-chip--active' : ''}`}
                    onClick={() => patchDraft({ resolution: undefined })}
                  >
                    {t('imgTool.hdUpscale.defaultOption')}
                  </button>
                )}
                {activeModel.resolutionOptions.map((opt) => {
                  const active = draft.resolution === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={controlsDisabled}
                      aria-pressed={active}
                      data-image-upscale-res={opt.value}
                      className={`wf-imgtool-upscale-chip${active ? ' wf-imgtool-upscale-chip--active' : ''}`}
                      onClick={() => patchDraft({ resolution: opt.value })}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activeModel && activeModel.outputFormatOptions.length > 0 && (
            <div className="wf-imgtool-upscale-section">
              <span className="wf-imgtool-upscale-label">{t('imgTool.hdUpscale.formatLabel')}</span>
              <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('imgTool.hdUpscale.formatLabel')}>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  aria-pressed={!draft.outputFormat}
                  className={`wf-imgtool-upscale-chip${!draft.outputFormat ? ' wf-imgtool-upscale-chip--active' : ''}`}
                  onClick={() => patchDraft({ outputFormat: undefined })}
                >
                  {t('imgTool.hdUpscale.defaultOption')}
                </button>
                {activeModel.outputFormatOptions.map((opt) => {
                  const active = draft.outputFormat === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={controlsDisabled}
                      aria-pressed={active}
                      data-image-upscale-fmt={opt.value}
                      className={`wf-imgtool-upscale-chip${active ? ' wf-imgtool-upscale-chip--active' : ''}`}
                      onClick={() => patchDraft({ outputFormat: opt.value })}
                    >
                      {opt.label.toUpperCase()}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activeModel && !validation.ok && (
            <div className="wf-imgtool-upscale-banner" role="alert" data-image-upscale-error="true">
              {t('imgTool.hdUpscale.invalidParams')}
            </div>
          )}
        </div>
      )}

      <div className="wf-imgtool-special-panel__foot">
        <span className="wf-imgtool-upscale-note">{readoutParts.join(' ')}</span>
        <button
          type="button"
          className="wf-imgtool-upscale-btn wf-imgtool-upscale-btn--primary"
          data-image-upscale-submit="true"
          disabled={!canSubmit}
          onClick={() => {
            if (!canSubmit || !activeModel) return;
            if (!storedModelId) {
              onUpdateNodeData({ params: buildParams(params, activeModel, draft) });
            }
            onGenerate();
          }}
        >
          <ArrowUp size={14} aria-hidden="true" />
          <span>{t('imgTool.common.generate')}</span>
        </button>
      </div>
    </div>
  );
};

export default ImageUpscaleConfigPanel;
