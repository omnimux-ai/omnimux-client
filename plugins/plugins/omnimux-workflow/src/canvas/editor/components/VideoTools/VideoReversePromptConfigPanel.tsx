/**
 * VideoReversePromptConfigPanel — bottom ConfigPanelShell editor for downstream
 * `video_reverse_prompt` text nodes, replacing the legacy source-anchored modal.
 *
 * Reads and persists `reversePromptIdentityMode` and `reversePromptProductSwap`
 * directly on `nodeData`, and launches reverse-prompt analysis through `onRun()`.
 */

import React, { useId } from 'react';
import { ArrowUp, Check, Sparkles } from 'lucide-react';
import {
  MAX_REVERSE_PROMPT_PRODUCT_SWAP_LEN,
  VIDEO_REVERSE_PROMPT_IDENTITY_MODES,
  normalizeVideoReversePromptIdentityMode,
  type VideoReversePromptIdentityMode,
} from '../../../../shared/videoTools/reversePromptContract.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { useT } from '../../../i18n';
import {
  DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  registerOriginConfigPanel,
  type OriginConfigPanelProps,
} from '../MaterialNode/ConfigPanel/originPanelRegistry';
import { isDerivedTaskActive } from '../../utils/derivedTaskActivity.ts';
import { VIDEO_REVERSE_PROMPT_ORIGIN } from '../../utils/planVideoReversePromptDownstream.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoReversePromptOptions {
  identityMode: VideoReversePromptIdentityMode;
  productOrPropSwap?: string;
}

export interface VideoReversePromptConfigPanelProps {
  nodeData: MaterialNodeData;
  busy: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onRun: () => void;
}

const IDENTITY_LABEL_KEYS: Record<VideoReversePromptIdentityMode, string> = {
  character_lock: 'reversePromptVideo.modal.modeLock',
  describe_anonymous: 'reversePromptVideo.modal.modeAnonymous',
  structure_only: 'reversePromptVideo.modal.modeStructure',
};

const IDENTITY_HINT_KEYS: Record<VideoReversePromptIdentityMode, string> = {
  character_lock: 'reversePromptVideo.modal.hintLock',
  describe_anonymous: 'reversePromptVideo.modal.hintAnonymous',
  structure_only: 'reversePromptVideo.modal.hintStructure',
};

export const VideoReversePromptConfigPanel: React.FC<VideoReversePromptConfigPanelProps> = ({
  nodeData,
  busy,
  onUpdateNodeData,
  onRun,
}) => {
  const t = useT();
  const swapInputId = useId();
  const dataRecord = nodeData as Record<string, unknown>;
  const identityMode =
    normalizeVideoReversePromptIdentityMode(dataRecord.reversePromptIdentityMode) ?? 'character_lock';
  const productOrPropSwap =
    typeof dataRecord.reversePromptProductSwap === 'string' ? dataRecord.reversePromptProductSwap : '';

  const readoutParts = [t(IDENTITY_LABEL_KEYS[identityMode])];
  if (productOrPropSwap.trim()) readoutParts.push(t('reversePromptVideo.modal.productSwapLabel'));

  return (
    <div
      className="wf-video-reverse-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('reversePromptVideo.modal.title')}
      data-video-reverse-prompt-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-video-reverse-panel__head">
        <Sparkles size={14} aria-hidden="true" />
        <span className="wf-video-reverse-panel__title">{t('reversePromptVideo.modal.title')}</span>
      </div>

      <div className="wf-video-reverse-panel__section">
        <span className="wf-video-reverse-panel__label">{t('reversePromptVideo.modal.identityLabel')}</span>
        <div className="wf-video-anchor-card__chips" role="group" aria-label={t('reversePromptVideo.modal.identityLabel')}>
          {VIDEO_REVERSE_PROMPT_IDENTITY_MODES.map((item) => {
            const active = identityMode === item;
            return (
              <button
                key={item}
                type="button"
                disabled={busy}
                className={`wf-video-anchor-chip${active ? ' wf-video-anchor-chip--selected' : ''}`}
                aria-pressed={active}
                data-reverse-identity-mode={item}
                onClick={() => onUpdateNodeData({ reversePromptIdentityMode: item })}
              >
                {active ? <Check size={13} aria-hidden="true" /> : null}
                <span>{t(IDENTITY_LABEL_KEYS[item])}</span>
              </button>
            );
          })}
        </div>
        <p className="wf-video-anchor-hint" data-reverse-identity-hint="true">
          {t(IDENTITY_HINT_KEYS[identityMode])}
        </p>
      </div>

      <div className="wf-video-reverse-panel__section">
        <label className="wf-video-reverse-panel__label" htmlFor={swapInputId}>
          {t('reversePromptVideo.modal.productSwapLabel')}
        </label>
        <input
          id={swapInputId}
          type="text"
          disabled={busy}
          className="wf-video-intro-input"
          maxLength={MAX_REVERSE_PROMPT_PRODUCT_SWAP_LEN}
          value={productOrPropSwap}
          placeholder={t('reversePromptVideo.modal.productSwapPlaceholder')}
          data-reverse-product-swap="true"
          onChange={(event) => onUpdateNodeData({ reversePromptProductSwap: event.target.value })}
        />
      </div>

      <div className="wf-video-reverse-panel__foot">
        <span className="wf-video-reverse-panel__readout">{readoutParts.join(' ')}</span>
        <button
          type="button"
          className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-reverse-panel__submit"
          data-reverse-confirm="true"
          aria-label={t('reversePromptVideo.modal.confirm')}
          title={t('reversePromptVideo.modal.confirm')}
          disabled={busy}
          onClick={() => {
            if (busy) return;
            onRun();
          }}
        >
          <ArrowUp size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default VideoReversePromptConfigPanel;

const VideoReversePromptOriginPanel: React.FC<OriginConfigPanelProps> = ({
  nodeId,
  nodeData,
  execBusy,
  onUpdateNodeData,
  onTriggerDerivedAction,
}) => (
  <VideoReversePromptConfigPanel
    nodeData={nodeData}
    busy={execBusy || isDerivedTaskActive(VIDEO_REVERSE_PROMPT_ORIGIN, nodeId)}
    onUpdateNodeData={onUpdateNodeData}
    onRun={() => { onTriggerDerivedAction?.(); }}
  />
);

registerOriginConfigPanel({
  origin: VIDEO_REVERSE_PROMPT_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: VideoReversePromptOriginPanel,
});
