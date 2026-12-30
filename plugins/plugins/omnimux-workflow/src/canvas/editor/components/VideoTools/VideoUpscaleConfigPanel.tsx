/**
 * VideoUpscaleConfigPanel — bottom ConfigPanelShell editor for downstream
 * `video_upscale` nodes, replacing the legacy centered modal.
 *
 * Reads live catalog models and declared operation parameters directly,
 * syncs edits into `nodeData.params`, and submits through `onGenerate()`.
 */

import React, { useCallback, useId, useMemo } from 'react';
import { ArrowUp, Maximize2 } from 'lucide-react';
import type { CapabilityCatalog } from '../../../../shared/api';
import type { MaterialNodeData } from '../../../types/materialNode';
import {
  extractVideoUpscaleSchema,
  listVideoUpscaleModels,
  pruneVideoUpscaleDraftForModel,
  validateVideoUpscaleSelection,
  VIDEO_UPSCALE_PARAM_KEYS,
  type VideoUpscaleDraft,
  type VideoUpscaleNumericField,
  type VideoUpscaleOption,
  type VideoUpscaleValidationResult,
} from '../../../../shared/videoTools/videoUpscaleContract.ts';
import { useT } from '../../../i18n';
import {
  DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  registerOriginConfigPanel,
} from '../MaterialNode/ConfigPanel/originPanelRegistry';
import {
  VIDEO_HD_UPSCALE_ORIGIN,
  buildCanonicalUpscaleRouting,
} from '../../utils/planVideoUpscaleDownstream.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoUpscaleConfigPanelProps {
  nodeData: MaterialNodeData;
  catalog: CapabilityCatalog | null;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onGenerate: () => void;
  execBusy: boolean;
  isSubmitting?: boolean;
}

function readDraftFromParams(params: Record<string, unknown>): VideoUpscaleDraft {
  const draft: VideoUpscaleDraft = {};
  for (const key of VIDEO_UPSCALE_PARAM_KEYS) {
    const raw = params[key];
    if (typeof raw === 'string' && raw.trim()) draft[key] = raw.trim();
    else if (typeof raw === 'number' && Number.isFinite(raw)) draft[key] = String(raw);
  }
  return draft;
}

function buildParamsFromDraft(
  baseParams: Record<string, unknown>,
  modelId: string,
  draft: VideoUpscaleDraft,
  routing: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...baseParams };
  for (const key of VIDEO_UPSCALE_PARAM_KEYS) {
    delete next[key];
  }
  next.model = modelId;
  next.operation = 'video_upscale';
  if (routing) next.routing = routing;
  else delete next.routing;

  for (const key of VIDEO_UPSCALE_PARAM_KEYS) {
    const val = draft[key];
    if (val === undefined || val === '') continue;
    if (key === 'resolutionLimit' || key === 'fps' || key === 'bitrate') {
      const parsed = Number(val);
      next[key] = Number.isFinite(parsed) && val.trim() !== '' ? parsed : val;
    } else {
      next[key] = val;
    }
  }
  return next;
}

function formatValidationError(
  result: Exclude<VideoUpscaleValidationResult, { ok: true }>,
  t: (key: string) => string,
): string {
  switch (result.reason) {
    case 'resolution_conflict':
      return t('videoUpscale.errConflict');
    case 'not_integer':
      return t('videoUpscale.errInteger');
    case 'out_of_range':
      return `${t('videoUpscale.errRange')} (${result.min ?? '-'} - ${result.max ?? '-'})`;
    case 'invalid_number':
      return t('videoUpscale.errNumber');
    case 'no_model':
      return t('videoUpscale.unavailable');
    default:
      return t('videoUpscale.invalidParams');
  }
}

function formatNumericHint(spec: VideoUpscaleNumericField): string {
  if (spec.min !== undefined && spec.max !== undefined) return `${spec.min}-${spec.max}`;
  if (spec.min !== undefined) return `>= ${spec.min}`;
  if (spec.max !== undefined) return `<= ${spec.max}`;
  return '';
}

function formatUpscaleChipLabel(
  key: 'enhanceStyle' | 'scene' | 'bitrateLevel',
  opt: VideoUpscaleOption,
  t: (k: string) => string,
): string {
  const dictKey = `videoUpscale.${key}.${opt.value}`;
  const translated = t(dictKey);
  return translated === dictKey ? opt.label : translated;
}

export const VideoUpscaleConfigPanel: React.FC<VideoUpscaleConfigPanelProps> = ({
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
  const limitInputId = `${idPrefix}-limit`;
  const fpsInputId = `${idPrefix}-fps`;
  const bitrateInputId = `${idPrefix}-bitrate`;
  const controlsDisabled = execBusy || isSubmitting;
  const params = useMemo(
    () => (nodeData.params && typeof nodeData.params === 'object' ? (nodeData.params as Record<string, unknown>) : {}),
    [nodeData.params],
  );
  const models = useMemo(() => listVideoUpscaleModels(catalog), [catalog]);
  const storedModelId = typeof params.model === 'string' ? params.model.trim() : '';
  const exactModel = useMemo(
    () => (storedModelId ? models.find((m) => m.modelId === storedModelId) ?? null : null),
    [models, storedModelId],
  );
  const isStaleModel = Boolean(storedModelId && !exactModel && models.length > 0);
  const activeModel = exactModel;
  const schema = useMemo(() => extractVideoUpscaleSchema(activeModel), [activeModel]);
  const draft = useMemo(() => readDraftFromParams(params), [params]);
  const validation = useMemo(
    () => validateVideoUpscaleSelection(activeModel, draft),
    [activeModel, draft],
  );

  const commitDraft = useCallback(
    (nextModelId: string, nextDraft: VideoUpscaleDraft) => {
      const targetModel = models.find((m) => m.modelId === nextModelId) ?? null;
      const routing = targetModel ? buildCanonicalUpscaleRouting(targetModel, catalog) : undefined;
      onUpdateNodeData({
        params: buildParamsFromDraft(params, nextModelId, nextDraft, routing),
      });
    },
    [catalog, models, onUpdateNodeData, params],
  );

  const handleSelectModel = useCallback(
    (modelId: string) => {
      const nextModel = models.find((m) => m.modelId === modelId) ?? null;
      if (!nextModel) return;
      const pruned = pruneVideoUpscaleDraftForModel(draft, nextModel);
      commitDraft(nextModel.modelId, pruned);
    },
    [commitDraft, draft, models],
  );

  const patchDraft = useCallback(
    (partial: Partial<VideoUpscaleDraft>) => {
      if (!activeModel) return;
      commitDraft(activeModel.modelId, { ...draft, ...partial });
    },
    [activeModel, commitDraft, draft],
  );

  const fpsPresets = schema.fps
    ? [30, 60].filter(
      (val) => (schema.fps!.min === undefined || val >= schema.fps!.min)
        && (schema.fps!.max === undefined || val <= schema.fps!.max),
    )
    : [];

  const canSubmit = Boolean(activeModel) && validation.ok && !execBusy && !isSubmitting;
  const readoutParts: string[] = [];
  if (draft.resolution) readoutParts.push(draft.resolution);
  else if (draft.resolutionLimit) readoutParts.push(`${draft.resolutionLimit}px`);
  if (draft.fps) readoutParts.push(`${draft.fps} fps`);

  return (
    <div
      className="wf-video-upscale-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('videoUpscale.title')}
      data-video-upscale-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-video-upscale-panel__head">
        <Maximize2 size={14} aria-hidden="true" />
        <span className="wf-video-upscale-panel__title">{t('videoUpscale.title')}</span>
      </div>

      {models.length === 0 ? (
        <div className="wf-video-upscale-banner" role="alert" data-video-upscale-unavailable="true">
          {t('videoUpscale.unavailable')}
        </div>
      ) : (
        <div className="wf-video-upscale-panel__rows">
          <div className="wf-video-upscale-panel__row">
            <label htmlFor={modelSelectId} className="wf-video-upscale-panel__label">
              {t('videoUpscale.modelLabel')}
            </label>
            <select
              id={modelSelectId}
              className="wf-video-upscale-panel__select"
              data-video-upscale-model-select="true"
              value={activeModel?.modelId ?? ''}
              disabled={controlsDisabled}
              onChange={(e) => handleSelectModel(e.target.value)}
            >
              {!activeModel && (
                <option value="" disabled>
                  {t('videoUpscale.selectModelPlaceholder')}
                </option>
              )}
              {models.map((m) => (
                <option key={m.modelId} value={m.modelId}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          {isStaleModel && (
            <div className="wf-video-upscale-banner" role="alert" data-video-upscale-stale-model="true">
              {t('videoUpscale.staleModel')}
            </div>
          )}

          {activeModel && schema.resolution.length > 0 && (
            <div className="wf-video-upscale-panel__row">
              <span className="wf-video-upscale-panel__label">{t('videoUpscale.resolutionLabel')}</span>
              <div className="wf-video-tools-chip-grid" role="group" aria-label={t('videoUpscale.resolutionLabel')}>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  aria-pressed={!draft.resolution && !draft.resolutionLimit}
                  className={`wf-video-tools-chip${!draft.resolution && !draft.resolutionLimit ? ' wf-video-tools-chip--selected' : ''}`}
                  onClick={() => patchDraft({ resolution: undefined, resolutionLimit: undefined })}
                >
                  {t('videoUpscale.defaultOption')}
                </button>
                {schema.resolution.map((opt) => {
                  const active = draft.resolution === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={controlsDisabled}
                      aria-pressed={active}
                      data-video-upscale-res={opt.value}
                      className={`wf-video-tools-chip${active ? ' wf-video-tools-chip--selected' : ''}`}
                      onClick={() => patchDraft({ resolution: opt.value, resolutionLimit: undefined })}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activeModel && schema.resolutionLimit && (
            <div className="wf-video-upscale-panel__row">
              <label htmlFor={limitInputId} className="wf-video-upscale-panel__label">
                {t('videoUpscale.resolutionLimitLabel')}
              </label>
              <input
                id={limitInputId}
                type="number"
                disabled={controlsDisabled}
                className="wf-video-upscale-input"
                min={schema.resolutionLimit.min}
                max={schema.resolutionLimit.max}
                step={schema.resolutionLimit.integer ? 1 : 'any'}
                placeholder={formatNumericHint(schema.resolutionLimit)}
                value={draft.resolutionLimit ?? ''}
                data-video-upscale-limit="true"
                onChange={(e) => {
                  const val = e.target.value;
                  patchDraft({
                    resolutionLimit: val || undefined,
                    ...(val ? { resolution: undefined } : {}),
                  });
                }}
              />
            </div>
          )}

          {activeModel && schema.enhanceStyle.length > 0 && (
            <div className="wf-video-upscale-panel__row">
              <span className="wf-video-upscale-panel__label">{t('videoUpscale.enhanceStyleLabel')}</span>
              <div className="wf-video-tools-chip-grid" role="group" aria-label={t('videoUpscale.enhanceStyleLabel')}>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  aria-pressed={!draft.enhanceStyle}
                  className={`wf-video-tools-chip${!draft.enhanceStyle ? ' wf-video-tools-chip--selected' : ''}`}
                  onClick={() => patchDraft({ enhanceStyle: undefined })}
                >
                  {t('videoUpscale.defaultOption')}
                </button>
                {schema.enhanceStyle.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={controlsDisabled}
                    aria-pressed={draft.enhanceStyle === opt.value}
                    data-video-upscale-style={opt.value}
                    className={`wf-video-tools-chip${draft.enhanceStyle === opt.value ? ' wf-video-tools-chip--selected' : ''}`}
                    onClick={() => patchDraft({ enhanceStyle: opt.value })}
                  >
                    {formatUpscaleChipLabel('enhanceStyle', opt, t)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeModel && schema.scene.length > 0 && (
            <div className="wf-video-upscale-panel__row">
              <span className="wf-video-upscale-panel__label">{t('videoUpscale.sceneLabel')}</span>
              <div className="wf-video-tools-chip-grid" role="group" aria-label={t('videoUpscale.sceneLabel')}>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  aria-pressed={!draft.scene}
                  className={`wf-video-tools-chip${!draft.scene ? ' wf-video-tools-chip--selected' : ''}`}
                  onClick={() => patchDraft({ scene: undefined })}
                >
                  {t('videoUpscale.defaultOption')}
                </button>
                {schema.scene.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={controlsDisabled}
                    aria-pressed={draft.scene === opt.value}
                    className={`wf-video-tools-chip${draft.scene === opt.value ? ' wf-video-tools-chip--selected' : ''}`}
                    onClick={() => patchDraft({ scene: opt.value })}
                  >
                    {formatUpscaleChipLabel('scene', opt, t)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeModel && schema.bitrateLevel.length > 0 && (
            <div className="wf-video-upscale-panel__row">
              <span className="wf-video-upscale-panel__label">{t('videoUpscale.bitrateLevelLabel')}</span>
              <div className="wf-video-tools-chip-grid" role="group" aria-label={t('videoUpscale.bitrateLevelLabel')}>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  aria-pressed={!draft.bitrateLevel}
                  className={`wf-video-tools-chip${!draft.bitrateLevel ? ' wf-video-tools-chip--selected' : ''}`}
                  onClick={() => patchDraft({ bitrateLevel: undefined })}
                >
                  {t('videoUpscale.defaultOption')}
                </button>
                {schema.bitrateLevel.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={controlsDisabled}
                    aria-pressed={draft.bitrateLevel === opt.value}
                    className={`wf-video-tools-chip${draft.bitrateLevel === opt.value ? ' wf-video-tools-chip--selected' : ''}`}
                    onClick={() => patchDraft({ bitrateLevel: opt.value })}
                  >
                    {formatUpscaleChipLabel('bitrateLevel', opt, t)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeModel && schema.fps && (
            <div className="wf-video-upscale-panel__row">
              <label htmlFor={fpsInputId} className="wf-video-upscale-panel__label">
                {t('videoUpscale.fpsLabel')}
              </label>
              <div className="wf-video-tools-chip-grid" role="group" aria-label={t('videoUpscale.fpsLabel')}>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  aria-pressed={!draft.fps}
                  className={`wf-video-tools-chip${!draft.fps ? ' wf-video-tools-chip--selected' : ''}`}
                  onClick={() => patchDraft({ fps: undefined })}
                >
                  {t('videoUpscale.sourceFpsOption')}
                </button>
                {fpsPresets.map((preset) => {
                  const presetStr = String(preset);
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={controlsDisabled}
                      aria-pressed={draft.fps === presetStr}
                      className={`wf-video-tools-chip${draft.fps === presetStr ? ' wf-video-tools-chip--selected' : ''}`}
                      onClick={() => patchDraft({ fps: presetStr })}
                    >
                      {`${preset} fps`}
                    </button>
                  );
                })}
                <input
                  id={fpsInputId}
                  type="number"
                  disabled={controlsDisabled}
                  className="wf-video-upscale-input wf-video-upscale-input--compact"
                  min={schema.fps.min}
                  max={schema.fps.max}
                  step={schema.fps.integer ? 1 : 'any'}
                  placeholder={formatNumericHint(schema.fps)}
                  value={draft.fps ?? ''}
                  data-video-upscale-fps="true"
                  onChange={(e) => patchDraft({ fps: e.target.value || undefined })}
                />
              </div>
            </div>
          )}

          {activeModel && schema.bitrate && (
            <div className="wf-video-upscale-panel__row">
              <label htmlFor={bitrateInputId} className="wf-video-upscale-panel__label">
                {t('videoUpscale.bitrateLabel')}
              </label>
              <input
                id={bitrateInputId}
                type="number"
                disabled={controlsDisabled}
                className="wf-video-upscale-input"
                min={schema.bitrate.min}
                max={schema.bitrate.max}
                step={schema.bitrate.integer ? 1 : 'any'}
                placeholder={formatNumericHint(schema.bitrate)}
                value={draft.bitrate ?? ''}
                data-video-upscale-bitrate="true"
                onChange={(e) => patchDraft({ bitrate: e.target.value || undefined })}
              />
            </div>
          )}

          {activeModel && !validation.ok && (
            <div className="wf-video-upscale-banner" role="alert" data-video-upscale-error="true">
              {formatValidationError(validation, t)}
            </div>
          )}
        </div>
      )}

      <div className="wf-video-upscale-panel__foot">
        <span className="wf-video-upscale-note">{readoutParts.join(' ')}</span>
        <button
          type="button"
          className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-upscale-panel__submit"
          data-video-upscale-submit="true"
          aria-label={t('videoUpscale.runGenerate')}
          title={t('videoUpscale.runGenerate')}
          disabled={!canSubmit}
          onClick={() => {
            if (!canSubmit) return;
            onGenerate();
          }}
        >
          <ArrowUp size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default VideoUpscaleConfigPanel;

registerOriginConfigPanel({
  origin: VIDEO_HD_UPSCALE_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: VideoUpscaleConfigPanel,
});
