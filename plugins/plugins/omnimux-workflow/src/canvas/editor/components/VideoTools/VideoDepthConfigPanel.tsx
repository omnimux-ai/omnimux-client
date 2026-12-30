/**
 * VideoDepthConfigPanel — bottom ConfigPanelShell editor for downstream
 * `video_depth` nodes, replacing the legacy source-anchored modal.
 *
 * Reads and persists `depthMode`, `depthInvert`, and `depthSideBySide` directly
 * on `nodeData`, and launches depth conversion through `onRun()`.
 */

import React from 'react';
import { ArrowUp, Check, Scan } from 'lucide-react';
import { VIDEO_DEPTH_MODES, type VideoDepthMode } from '../../../../workflow/videoDepth/schema.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { useT } from '../../../i18n';
import {
  DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  registerOriginConfigPanel,
  type OriginConfigPanelProps,
} from '../MaterialNode/ConfigPanel/originPanelRegistry';
import { isDerivedTaskActive } from '../../utils/derivedTaskActivity.ts';
import { VIDEO_DEPTH_ORIGIN } from '../../utils/planVideoDepthDownstream.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoDepthOptions {
  mode: VideoDepthMode;
  invert: boolean;
  sideBySide: boolean;
}

export interface VideoDepthConfigPanelProps {
  nodeData: MaterialNodeData;
  busy: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onRun: () => void;
}

const MODE_LABEL_KEYS: Record<VideoDepthMode, string> = {
  fast: 'depthVideo.modal.modeFast',
  quality: 'depthVideo.modal.modeQuality',
};

function readDepthMode(raw: unknown): VideoDepthMode {
  return raw === 'quality' ? 'quality' : 'fast';
}

export const VideoDepthConfigPanel: React.FC<VideoDepthConfigPanelProps> = ({
  nodeData,
  busy,
  onUpdateNodeData,
  onRun,
}) => {
  const t = useT();
  const dataRecord = nodeData as Record<string, unknown>;
  const mode = readDepthMode(dataRecord.depthMode);
  const invert = dataRecord.depthInvert === true;
  const sideBySide = dataRecord.depthSideBySide === true;

  const readoutParts = [t(MODE_LABEL_KEYS[mode])];
  if (invert) readoutParts.push(t('depthVideo.modal.invertTitle'));
  if (sideBySide) readoutParts.push(t('depthVideo.modal.sideBySideTitle'));

  return (
    <div
      className="wf-video-depth-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('depthVideo.modal.title')}
      data-video-depth-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-video-depth-panel__head">
        <Scan size={14} aria-hidden="true" />
        <span className="wf-video-depth-panel__title">{t('depthVideo.modal.title')}</span>
      </div>

      <div className="wf-video-depth-panel__row">
        <span className="wf-video-depth-panel__label">{t('depthVideo.modal.qualityLabel')}</span>
        <div className="wf-video-anchor-card__chips" role="group" aria-label={t('depthVideo.modal.qualityLabel')}>
          {VIDEO_DEPTH_MODES.map((item) => {
            const active = mode === item;
            return (
              <button
                key={item}
                type="button"
                disabled={busy}
                className={`wf-video-anchor-chip${active ? ' wf-video-anchor-chip--selected' : ''}`}
                aria-pressed={active}
                data-depth-mode={item}
                onClick={() => onUpdateNodeData({ depthMode: item })}
              >
                {active ? <Check size={13} aria-hidden="true" /> : null}
                <span>{t(MODE_LABEL_KEYS[item])}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="wf-video-depth-panel__switches">
        <div className="wf-video-anchor-switch-row">
          <div className="wf-video-anchor-switch-text">
            <span className="wf-video-anchor-switch-title">{t('depthVideo.modal.invertTitle')}</span>
            <span className="wf-video-anchor-switch-sub">{t('depthVideo.modal.invertSub')}</span>
          </div>
          <button
            type="button"
            role="switch"
            disabled={busy}
            aria-checked={invert}
            aria-label={t('depthVideo.modal.invertTitle')}
            className={`wf-video-intro-switch${invert ? ' wf-video-intro-switch--on' : ''}`}
            data-depth-invert="true"
            onClick={() => onUpdateNodeData({ depthInvert: !invert })}
          >
            <span className="wf-video-intro-switch__thumb" aria-hidden="true" />
          </button>
        </div>

        <div className="wf-video-anchor-switch-row">
          <div className="wf-video-anchor-switch-text">
            <span className="wf-video-anchor-switch-title">{t('depthVideo.modal.sideBySideTitle')}</span>
            <span className="wf-video-anchor-switch-sub">{t('depthVideo.modal.sideBySideSub')}</span>
          </div>
          <button
            type="button"
            role="switch"
            disabled={busy}
            aria-checked={sideBySide}
            aria-label={t('depthVideo.modal.sideBySideTitle')}
            className={`wf-video-intro-switch${sideBySide ? ' wf-video-intro-switch--on' : ''}`}
            data-depth-side-by-side="true"
            onClick={() => onUpdateNodeData({ depthSideBySide: !sideBySide })}
          >
            <span className="wf-video-intro-switch__thumb" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="wf-video-depth-panel__foot">
        <span className="wf-video-depth-panel__readout">{readoutParts.join(' ')}</span>
        <button
          type="button"
          className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-depth-panel__submit"
          data-depth-confirm="true"
          aria-label={t('depthVideo.modal.confirm')}
          title={t('depthVideo.modal.confirm')}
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

export default VideoDepthConfigPanel;

const VideoDepthOriginPanel: React.FC<OriginConfigPanelProps> = ({
  nodeId,
  nodeData,
  execBusy,
  onUpdateNodeData,
  onTriggerDerivedAction,
}) => (
  <VideoDepthConfigPanel
    nodeData={nodeData}
    busy={execBusy || isDerivedTaskActive(VIDEO_DEPTH_ORIGIN, nodeId)}
    onUpdateNodeData={onUpdateNodeData}
    onRun={() => { onTriggerDerivedAction?.(); }}
  />
);

registerOriginConfigPanel({
  origin: VIDEO_DEPTH_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: VideoDepthOriginPanel,
});
