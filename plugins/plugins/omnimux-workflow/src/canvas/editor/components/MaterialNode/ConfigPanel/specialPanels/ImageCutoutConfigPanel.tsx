/**
 * ImageCutoutConfigPanel — dedicated ConfigPanelShell panel for downstream
 * `image_remove_background` transparent-PNG cards (width 420px).
 *
 * Reads live cutout catalog models declaring `background: 'transparent'`,
 * keeps an optional subject hint synced with `nodeData.prompt`, and submits
 * through `onGenerate()`.
 */

import React, { useCallback, useId, useMemo } from 'react';
import { ArrowUp, Scissors } from 'lucide-react';
import {
  buildImageCutoutPrompt,
  createInitialImageCutoutDraft,
  listImageCutoutModels,
  pruneImageCutoutDraftForModel,
  validateImageCutoutSelection,
  type ImageCutoutDraft,
  type ResolvedImageCutoutModel,
} from '../../../../../../shared/imageTools/imageCutoutContract.ts';
import { useT } from '../../../../../i18n';
import { stopToolbarNativeEvent } from '../../../toolbarPointerGuard';
import type { OriginConfigPanelProps } from '../originPanelRegistry';

function readDraft(params: Record<string, unknown>): ImageCutoutDraft {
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
  model: ResolvedImageCutoutModel,
  draft: ImageCutoutDraft,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...baseParams };
  delete next.resolution;
  delete next.outputFormat;
  delete next.routing;
  next.model = model.modelId;
  next.operation = model.operationId;
  next.background = 'transparent';
  if (model.routing) next.routing = model.routing;
  if (draft.resolution) next.resolution = draft.resolution;
  if (draft.outputFormat) next.outputFormat = draft.outputFormat;
  return next;
}

export const ImageCutoutConfigPanel: React.FC<OriginConfigPanelProps> = ({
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
  const subjectInputId = `${idPrefix}-subject`;
  const controlsDisabled = execBusy || isSubmitting;
  const params = useMemo(
    () => (nodeData.params && typeof nodeData.params === 'object' ? (nodeData.params as Record<string, unknown>) : {}),
    [nodeData.params],
  );
  const models = useMemo(() => listImageCutoutModels(catalog), [catalog]);
  const storedModelId = typeof params.model === 'string' ? params.model.trim() : '';
  const exactModel = useMemo(
    () => (storedModelId ? models.find((m) => m.modelId === storedModelId) ?? null : null),
    [models, storedModelId],
  );
  const isStaleModel = Boolean(storedModelId && !exactModel && models.length > 0);
  const activeModel = exactModel ?? (storedModelId ? null : models[0] ?? null);
  const draft = useMemo(
    () => (!storedModelId && activeModel
      ? { ...createInitialImageCutoutDraft(activeModel), ...readDraft(params) }
      : readDraft(params)),
    [activeModel, params, storedModelId],
  );
  const rawSubjectHint = (nodeData as { cutoutSubjectHint?: unknown }).cutoutSubjectHint;
  const subjectHint = typeof rawSubjectHint === 'string' ? rawSubjectHint : '';
  const validation = useMemo(
    () => validateImageCutoutSelection(activeModel, draft),
    [activeModel, draft],
  );

  const handleSelectModel = useCallback(
    (modelId: string) => {
      const nextModel = models.find((m) => m.modelId === modelId) ?? null;
      if (!nextModel) return;
      const pruned = pruneImageCutoutDraftForModel(draft, nextModel);
      const initial = createInitialImageCutoutDraft(nextModel);
      const nextDraft: ImageCutoutDraft = {
        ...(pruned.resolution ? { resolution: pruned.resolution } : initial.resolution ? { resolution: initial.resolution } : {}),
        ...(pruned.outputFormat ? { outputFormat: pruned.outputFormat } : initial.outputFormat ? { outputFormat: initial.outputFormat } : {}),
      };
      onUpdateNodeData({ params: buildParams(params, nextModel, nextDraft) });
    },
    [draft, models, onUpdateNodeData, params],
  );

  const patchDraft = useCallback(
    (partial: Partial<ImageCutoutDraft>) => {
      if (!activeModel) return;
      onUpdateNodeData({ params: buildParams(params, activeModel, { ...draft, ...partial }) });
    },
    [activeModel, draft, onUpdateNodeData, params],
  );

  const canSubmit = Boolean(activeModel) && validation.ok && !controlsDisabled;

  return (
    <div
      className="wf-imgtool-special-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('imgTool.cutout.title')}
      data-image-cutout-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-imgtool-special-panel__head">
        <div className="wf-imgtool-upscale-title-row">
          <Scissors size={14} aria-hidden="true" />
          <span className="wf-imgtool-special-panel__title">{t('imgTool.cutout.title')}</span>
        </div>
        <span className="wf-imgtool-cutout-badge" data-image-cutout-badge="true">
          <span className="wf-imgtool-cutout-badge__swatch" aria-hidden="true" />
          <span>{t('imgTool.cutout.transparentBadge')}</span>
        </span>
      </div>

      {models.length === 0 ? (
        <div className="wf-imgtool-upscale-banner" role="alert" data-image-cutout-unavailable="true">
          {t('imgTool.cutout.unavailable')}
        </div>
      ) : (
        <div className="wf-imgtool-special-panel__body">
          <div className="wf-imgtool-upscale-section">
            <label htmlFor={modelSelectId} className="wf-imgtool-upscale-label">
              {t('imgTool.cutout.modelLabel')}
            </label>
            {models.length === 1 && activeModel ? (
              <div className="wf-imgtool-upscale-model-pill" data-image-cutout-model={activeModel.modelId}>
                {activeModel.label}
              </div>
            ) : (
              <select
                id={modelSelectId}
                className="wf-imgtool-special-select"
                data-image-cutout-model-select="true"
                value={activeModel?.modelId ?? ''}
                disabled={controlsDisabled}
                onChange={(e) => handleSelectModel(e.target.value)}
              >
                {!activeModel && (
                  <option value="" disabled>
                    {t('imgTool.common.selectModel')}
                  </option>
                )}
                {models.map((m) => (
                  <option key={m.modelId} value={m.modelId}>{m.label}</option>
                ))}
              </select>
            )}
          </div>

          {isStaleModel && (
            <div className="wf-imgtool-upscale-banner" role="alert" data-image-cutout-stale-model="true">
              {t('imgTool.common.staleModel')}
            </div>
          )}

          <div className="wf-imgtool-upscale-section">
            <label className="wf-imgtool-upscale-label" htmlFor={subjectInputId}>
              {t('imgTool.cutout.subjectLabel')}
            </label>
            <input
              id={subjectInputId}
              type="text"
              disabled={controlsDisabled}
              className="wf-imgtool-cutout-input"
              data-image-cutout-subject="true"
              value={subjectHint}
              maxLength={120}
              placeholder={t('imgTool.cutout.subjectPlaceholder')}
              onChange={(e) => {
                const nextHint = e.target.value;
                onUpdateNodeData({
                  cutoutSubjectHint: nextHint,
                  prompt: buildImageCutoutPrompt(nextHint),
                } as Partial<typeof nodeData>);
              }}
            />
          </div>

          {activeModel && activeModel.resolutionOptions.length > 0 && (
            <div className="wf-imgtool-upscale-section">
              <span className="wf-imgtool-upscale-label">{t('imgTool.cutout.resolutionLabel')}</span>
              <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('imgTool.cutout.resolutionLabel')}>
                {!activeModel.defaultResolution && (
                  <button
                    type="button"
                    disabled={controlsDisabled}
                    aria-pressed={!draft.resolution}
                    className={`wf-imgtool-upscale-chip${!draft.resolution ? ' wf-imgtool-upscale-chip--active' : ''}`}
                    onClick={() => patchDraft({ resolution: undefined })}
                  >
                    {t('imgTool.cutout.defaultOption')}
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
                      data-image-cutout-res={opt.value}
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
              <span className="wf-imgtool-upscale-label">{t('imgTool.cutout.formatLabel')}</span>
              <div className="wf-imgtool-upscale-chips" role="group" aria-label={t('imgTool.cutout.formatLabel')}>
                {!activeModel.defaultOutputFormat && (
                  <button
                    type="button"
                    disabled={controlsDisabled}
                    aria-pressed={!draft.outputFormat}
                    className={`wf-imgtool-upscale-chip${!draft.outputFormat ? ' wf-imgtool-upscale-chip--active' : ''}`}
                    onClick={() => patchDraft({ outputFormat: undefined })}
                  >
                    {t('imgTool.cutout.defaultOption')}
                  </button>
                )}
                {activeModel.outputFormatOptions.map((opt) => {
                  const active = draft.outputFormat === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={controlsDisabled}
                      aria-pressed={active}
                      data-image-cutout-fmt={opt.value}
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
            <div className="wf-imgtool-upscale-banner" role="alert" data-image-cutout-error="true">
              {t('imgTool.cutout.invalidParams')}
            </div>
          )}
        </div>
      )}

      <div className="wf-imgtool-special-panel__foot">
        <span className="wf-imgtool-upscale-note">{t('imgTool.cutout.subtitle')}</span>
        <button
          type="button"
          className="wf-imgtool-upscale-btn wf-imgtool-upscale-btn--primary"
          data-image-cutout-submit="true"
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

export default ImageCutoutConfigPanel;
