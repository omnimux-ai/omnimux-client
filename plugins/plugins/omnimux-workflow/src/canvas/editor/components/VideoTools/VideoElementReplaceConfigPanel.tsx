/**
 * VideoElementReplaceConfigPanel — bottom ConfigPanelShell editor for downstream
 * `video_element_replace` / `video_motion_transfer` nodes, replacing the legacy
 * source-anchored modal.
 *
 * Syncs mode tabs (`origin` + live model params), dynamically reconciles canvas
 * reference-image edges via `onSyncReferenceEdges`, binds quick templates and
 * description to `nodeData.prompt`, and submits through `onGenerate()`.
 */

import React, { useCallback, useMemo } from 'react';
import { ArrowLeftRight, ArrowUp, Check } from 'lucide-react';
import type { ResolvedCloudVideoModel } from '../../../../shared/videoTools/cloudVideoToolCatalog.ts';
import {
  ELEMENT_REPLACE_QUICK_TEMPLATES,
  buildElementReplacePrompt,
  type ElementReplaceMode,
  type ReferenceImageCandidate,
} from '../../../../shared/videoTools/elementReplaceContract.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { useT } from '../../../i18n';
import { getLocale } from '../../../i18n/index.ts';
import { resolveElementReplaceOrigin } from '../../utils/planVideoElementReplaceDownstream.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoElementReplaceConfigPanelProps {
  nodeData: MaterialNodeData;
  candidates: readonly ReferenceImageCandidate[];
  models: Record<ElementReplaceMode, ResolvedCloudVideoModel | null>;
  execBusy: boolean;
  isSubmitting?: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onSyncReferenceEdges: (nextImageIds: string[], extraDataPatch?: Record<string, unknown>) => void;
  onGenerate: () => void;
}

function resolveModeFromOrigin(origin: unknown): ElementReplaceMode {
  return origin === 'video_motion_transfer' ? 'motion_transfer' : 'element_replace';
}

function buildModelParams(
  baseParams: Record<string, unknown>,
  model: ResolvedCloudVideoModel | null,
): Record<string, unknown> {
  if (!model) {
    const next = { ...baseParams };
    delete next.model;
    delete next.operation;
    delete next.routing;
    return next;
  }
  return {
    ...model.defaultParams,
    model: model.modelId,
    operation: model.operationId,
    ...(model.routing ? { routing: model.routing } : {}),
  };
}

export const VideoElementReplaceConfigPanel: React.FC<VideoElementReplaceConfigPanelProps> = ({
  nodeData,
  candidates,
  models,
  execBusy,
  isSubmitting = false,
  onUpdateNodeData,
  onSyncReferenceEdges,
  onGenerate,
}) => {
  const t = useT();
  const locale: 'zh' | 'en' = getLocale() === 'en' ? 'en' : 'zh';
  const controlsDisabled = execBusy || isSubmitting;
  const dataRecord = nodeData as Record<string, unknown>;
  const mode = resolveModeFromOrigin(dataRecord.origin);
  const activeModel = models[mode];
  const maxRefs = activeModel?.maxImageRefs ?? null;
  const candidateIdSet = useMemo(() => new Set(candidates.map((c) => c.id)), [candidates]);
  const storedIds = useMemo(
    () => (Array.isArray(dataRecord.referenceImageNodeIds)
      ? dataRecord.referenceImageNodeIds.filter((item): item is string => typeof item === 'string')
      : []),
    [dataRecord.referenceImageNodeIds],
  );
  const liveSelectedIds = useMemo(() => {
    const kept = storedIds.filter((imgId) => candidateIdSet.has(imgId));
    return maxRefs !== null ? kept.slice(0, maxRefs) : kept;
  }, [candidateIdSet, maxRefs, storedIds]);
  const description = typeof nodeData.prompt === 'string' ? nodeData.prompt : '';
  const baseParams = useMemo(
    () => (nodeData.params && typeof nodeData.params === 'object' ? (nodeData.params as Record<string, unknown>) : {}),
    [nodeData.params],
  );

  const handleSelectMode = useCallback(
    (tab: ElementReplaceMode) => {
      const nextModel = models[tab];
      const nextMax = nextModel?.maxImageRefs ?? null;
      const kept = storedIds.filter((imgId) => candidateIdSet.has(imgId));
      const trimmedIds = nextMax !== null ? kept.slice(0, nextMax) : kept;
      onSyncReferenceEdges(trimmedIds, {
        origin: resolveElementReplaceOrigin(tab),
        params: buildModelParams(baseParams, nextModel),
      });
    },
    [baseParams, candidateIdSet, models, onSyncReferenceEdges, storedIds],
  );

  const toggleImage = useCallback(
    (imgId: string) => {
      let nextIds: string[];
      if (liveSelectedIds.includes(imgId)) {
        nextIds = liveSelectedIds.filter((item) => item !== imgId);
      } else {
        if (maxRefs !== null && liveSelectedIds.length >= maxRefs) return;
        nextIds = [...liveSelectedIds, imgId];
      }
      onSyncReferenceEdges(nextIds);
    },
    [liveSelectedIds, maxRefs, onSyncReferenceEdges],
  );

  const handleSubmit = useCallback(() => {
    if (!activeModel || liveSelectedIds.length === 0 || controlsDisabled) return;
    if (!description.trim()) {
      const labelMap = new Map(candidates.map((c) => [c.id, c.label]));
      const refLabels = liveSelectedIds.map((imgId) => labelMap.get(imgId) ?? '').filter(Boolean);
      const generatedPrompt = buildElementReplacePrompt(mode, '', refLabels, locale);
      onUpdateNodeData({ prompt: generatedPrompt });
    }
    onGenerate();
  }, [activeModel, candidates, controlsDisabled, description, liveSelectedIds, locale, mode, onGenerate, onUpdateNodeData]);

  const templates = ELEMENT_REPLACE_QUICK_TEMPLATES[mode];
  const atCap = maxRefs !== null && liveSelectedIds.length >= maxRefs;
  const canConfirm = Boolean(activeModel) && liveSelectedIds.length > 0 && !controlsDisabled;

  return (
    <div
      className="wf-video-elrep-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('pill.elementReplace')}
      data-video-elrep-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-video-elrep-panel__head">
        <ArrowLeftRight size={14} aria-hidden="true" />
        <span className="wf-video-elrep-panel__title">{t('pill.elementReplace')}</span>
      </div>

      <div className="wf-video-elrep-tabs" role="tablist" aria-label={t('videoElRep.modeLabel')}>
        {(['element_replace', 'motion_transfer'] as const).map((tab) => {
          const selected = mode === tab;
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              disabled={controlsDisabled}
              aria-selected={selected}
              data-elrep-tab={tab}
              className={`wf-video-elrep-tab${selected ? ' wf-video-elrep-tab--active' : ''}`}
              onClick={() => handleSelectMode(tab)}
            >
              {tab === 'element_replace' ? t('videoElRep.tabReplace') : t('videoElRep.tabMotion')}
            </button>
          );
        })}
      </div>

      <div className="wf-video-elrep-section">
        <div className="wf-video-elrep-section__head">
          <span>{t('videoElRep.pickRefs')}</span>
          <span className="wf-video-elrep-count" data-elrep-count="true">
            {maxRefs !== null ? `${liveSelectedIds.length} / ${maxRefs}` : String(liveSelectedIds.length)}
          </span>
        </div>

        {candidates.length === 0 ? (
          <p className="wf-video-elrep-empty" data-elrep-empty="true">
            {t('videoElRep.emptyCanvasImages')}
          </p>
        ) : (
          <div className="wf-video-elrep-grid">
            {candidates.map((cand) => {
              const isSelected = liveSelectedIds.includes(cand.id);
              const disabled = controlsDisabled || (!isSelected && atCap);
              return (
                <button
                  key={cand.id}
                  type="button"
                  aria-pressed={isSelected}
                  disabled={disabled}
                  data-elrep-img={cand.id}
                  className={`wf-video-elrep-card${isSelected ? ' wf-video-elrep-card--selected' : ''}`}
                  onClick={() => toggleImage(cand.id)}
                >
                  <img src={cand.url} alt={cand.label} className="wf-video-elrep-card__img" />
                  <span className="wf-video-elrep-card__label">{cand.label}</span>
                  {isSelected ? (
                    <span className="wf-video-elrep-card__check" aria-hidden="true">
                      <Check size={12} />
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="wf-video-elrep-section">
        <div className="wf-video-elrep-templates">
          {templates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              disabled={controlsDisabled}
              className="wf-video-anchor-chip wf-video-anchor-chip--compact"
              onClick={() => onUpdateNodeData({ prompt: locale === 'en' ? tpl.promptEn : tpl.promptZh })}
            >
              {locale === 'en' ? tpl.labelEn : tpl.labelZh}
            </button>
          ))}
        </div>
        <textarea
          className="wf-video-anchor-textarea"
          rows={2}
          maxLength={2000}
          disabled={controlsDisabled}
          value={description}
          placeholder={t('videoElRep.promptPlaceholder')}
          aria-label={t('videoElRep.promptLabel')}
          onChange={(e) => onUpdateNodeData({ prompt: e.target.value })}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </div>

      {!activeModel ? (
        <p className="wf-video-reshoot-bar__notice" role="status" data-elrep-unavailable="true">
          {mode === 'motion_transfer'
            ? t('videoElRep.unavailableMotionModel')
            : t('videoElRep.unavailableReplaceModel')}
        </p>
      ) : null}

      <div className="wf-video-elrep-panel__foot">
        <span className="wf-video-elrep-panel__meta">
          {activeModel ? activeModel.label : t('videoElRep.noModelShort')}
        </span>
        <button
          type="button"
          className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-elrep-panel__submit"
          data-elrep-confirm="true"
          aria-label={t('videoElRep.runGenerate')}
          title={t('videoElRep.runGenerate')}
          disabled={!canConfirm}
          onClick={handleSubmit}
        >
          <ArrowUp size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default VideoElementReplaceConfigPanel;
