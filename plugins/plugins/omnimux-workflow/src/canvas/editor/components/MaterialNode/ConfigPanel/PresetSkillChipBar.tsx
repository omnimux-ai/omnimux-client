/**
 * PresetSkillChipBar — displays the active preset workflow chip, optional
 * portrait intensity toggle, reset-prompt action, and non-blocking aspect
 * ratio fallback note above the prompt editor inside GenerationConfigPanel.
 */

import React from 'react';
import { RotateCcw, Sparkles, X } from 'lucide-react';
import {
  PORTRAIT_INTENSITY_LEVELS,
  buildPortraitPresetPrompt,
  type PortraitIntensity,
  type PresetNodeMeta,
} from '../../../../../shared/imageTools/presetWorkflows.ts';
import type { MaterialNodeData } from '../../../../types/materialNode';
import { useT } from '../../../../i18n';

export interface PresetSkillChipBarProps {
  presetMeta: PresetNodeMeta;
  actualAspectRatio?: string;
  execBusy?: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
}

const INTENSITY_LABEL_KEYS: Readonly<Record<PortraitIntensity, string>> = {
  light: 'imgTool.preset.intensityLight',
  natural: 'imgTool.preset.intensityNatural',
  hd: 'imgTool.preset.intensityHd',
};

export function readPresetNodeMeta(nodeData: unknown): PresetNodeMeta | null {
  if (!nodeData || typeof nodeData !== 'object') return null;
  const raw = (nodeData as { presetMeta?: unknown }).presetMeta;
  if (!raw || typeof raw !== 'object') return null;
  const meta = raw as Partial<PresetNodeMeta>;
  if (typeof meta.presetId !== 'string' || !meta.presetId.trim()) return null;
  if (typeof meta.defaultPrompt !== 'string') return null;
  if (
    meta.presetGroup !== 'nine_grid'
    && meta.presetGroup !== 'portrait'
    && meta.presetGroup !== 'panorama'
  ) {
    return null;
  }
  return {
    presetId: meta.presetId,
    presetGroup: meta.presetGroup,
    presetLabelKey: typeof meta.presetLabelKey === 'string' && meta.presetLabelKey
      ? meta.presetLabelKey
      : meta.presetId,
    defaultPrompt: meta.defaultPrompt,
    ...(meta.portraitIntensity === 'light' || meta.portraitIntensity === 'natural' || meta.portraitIntensity === 'hd'
      ? { portraitIntensity: meta.portraitIntensity }
      : {}),
    ...(typeof meta.preferredAspectRatio === 'string' && meta.preferredAspectRatio
      ? { preferredAspectRatio: meta.preferredAspectRatio }
      : {}),
    ...(typeof meta.aspectRatioSnappedFrom === 'string' && meta.aspectRatioSnappedFrom
      ? { aspectRatioSnappedFrom: meta.aspectRatioSnappedFrom }
      : {}),
  };
}

export const PresetSkillChipBar: React.FC<PresetSkillChipBarProps> = ({
  presetMeta,
  actualAspectRatio,
  execBusy = false,
  onUpdateNodeData,
}) => {
  const t = useT();
  const isPortrait = presetMeta.presetGroup === 'portrait';
  const activeIntensity: PortraitIntensity = presetMeta.portraitIntensity ?? 'natural';
  const chipLabel = t(presetMeta.presetLabelKey);
  const showFallback = Boolean(
    presetMeta.aspectRatioSnappedFrom
    && actualAspectRatio
    && actualAspectRatio !== presetMeta.aspectRatioSnappedFrom,
  );

  const handleDismiss = () => {
    onUpdateNodeData({
      presetMeta: undefined,
      preferredAspectRatio: undefined,
    } as Partial<MaterialNodeData>);
  };

  const handleSelectIntensity = (level: PortraitIntensity) => {
    onUpdateNodeData({
      presetMeta: {
        ...presetMeta,
        portraitIntensity: level,
      },
      prompt: buildPortraitPresetPrompt(presetMeta.defaultPrompt, level),
    } as Partial<MaterialNodeData>);
  };

  const handleResetPrompt = () => {
    const nextPrompt = isPortrait
      ? buildPortraitPresetPrompt(presetMeta.defaultPrompt, activeIntensity)
      : presetMeta.defaultPrompt;
    onUpdateNodeData({ prompt: nextPrompt });
  };

  return (
    <div
      className="wf-preset-chip-bar nodrag"
      data-preset-chip-bar={presetMeta.presetId}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wf-preset-chip-bar__row">
        <span className="wf-preset-skill-chip" data-preset-skill-chip={presetMeta.presetId}>
          <Sparkles size={12} aria-hidden="true" />
          <span className="wf-preset-skill-chip__label">{chipLabel}</span>
          <button
            type="button"
            className="wf-preset-skill-chip__dismiss"
            data-preset-chip-dismiss="true"
            disabled={execBusy}
            aria-label={t('imgTool.preset.dismissChip')}
            title={t('imgTool.preset.dismissChip')}
            onClick={handleDismiss}
          >
            <X size={11} aria-hidden="true" />
          </button>
        </span>

        {isPortrait && (
          <div
            className="wf-preset-intensity"
            role="group"
            aria-label={t('imgTool.preset.intensityLabel')}
            data-preset-intensity-group="true"
          >
            {PORTRAIT_INTENSITY_LEVELS.map((level) => {
              const active = activeIntensity === level;
              return (
                <button
                  key={level}
                  type="button"
                  disabled={execBusy}
                  aria-pressed={active}
                  data-preset-intensity={level}
                  className={`wf-preset-intensity__btn${active ? ' wf-preset-intensity__btn--active' : ''}`}
                  onClick={() => handleSelectIntensity(level)}
                >
                  {t(INTENSITY_LABEL_KEYS[level])}
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className="wf-preset-chip-bar__reset"
          data-preset-reset-prompt="true"
          disabled={execBusy}
          title={t('imgTool.preset.resetPrompt')}
          onClick={handleResetPrompt}
        >
          <RotateCcw size={11} aria-hidden="true" />
          <span>{t('imgTool.preset.resetPrompt')}</span>
        </button>
      </div>

      {showFallback && (
        <div className="wf-preset-chip-bar__note" data-preset-aspect-fallback="true">
          {t('imgTool.preset.aspectFallback')
            .replace('{requested}', presetMeta.aspectRatioSnappedFrom ?? '')
            .replace('{actual}', actualAspectRatio ?? '')}
        </div>
      )}
    </div>
  );
};

export default PresetSkillChipBar;
