/**
 * VideoRetimeConfigPanel — bottom ConfigPanelShell editor for downstream
 * `video_retime` nodes, replacing the legacy `VideoRetimeModal`.
 *
 * Reads and persists `retimeDraft` and `retimeManualMode` directly on
 * `nodeData`, validates bounds live against source duration/fps, and submits
 * through `onRun()`.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, Gauge } from 'lucide-react';
import {
  DEFAULT_VIDEO_RETIME_DRAFT,
  VIDEO_RETIME_MAX_SPEED,
  VIDEO_RETIME_MIN_SPEED,
  VIDEO_RETIME_SPEED_PRESETS,
  formatRetimeSpeedLabel,
  normalizeVideoRetimeDraft,
  recommendVideoRetimeMode,
  validateVideoRetimeDraft,
  type VideoRetimeDraft,
  type VideoRetimeMode,
} from '../../../../shared/videoTools/videoRetimeContract.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { useT } from '../../../i18n';
import {
  DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  registerOriginConfigPanel,
  type OriginConfigPanelProps,
} from '../MaterialNode/ConfigPanel/originPanelRegistry';
import { isDerivedTaskActive } from '../../utils/derivedTaskActivity.ts';
import { VIDEO_RETIME_ORIGIN } from '../../utils/planVideoRetimeDownstream.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoRetimeConfigPanelProps {
  nodeData: MaterialNodeData;
  busy: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onRun: () => void;
}

function readPersistedDraft(dataRecord: Record<string, unknown>): VideoRetimeDraft {
  const raw = dataRecord.retimeDraft;
  if (raw && typeof raw === 'object') {
    const obj = raw as Partial<VideoRetimeDraft>;
    const speed = typeof obj.speed === 'number' && Number.isFinite(obj.speed)
      ? obj.speed
      : DEFAULT_VIDEO_RETIME_DRAFT.speed;
    const mode: VideoRetimeMode = obj.mode === 'even' || obj.mode === 'smooth'
      ? obj.mode
      : recommendVideoRetimeMode(speed);
    const keepAudio = typeof obj.keepAudio === 'boolean'
      ? obj.keepAudio
      : DEFAULT_VIDEO_RETIME_DRAFT.keepAudio;
    return { speed, mode, keepAudio };
  }
  return normalizeVideoRetimeDraft(undefined);
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export const VideoRetimeConfigPanel: React.FC<VideoRetimeConfigPanelProps> = ({
  nodeData,
  busy,
  onUpdateNodeData,
  onRun,
}) => {
  const t = useT();
  const dataRecord = nodeData as Record<string, unknown>;
  const persistedDraft = readPersistedDraft(dataRecord);
  const manualMode = dataRecord.retimeManualMode === true;
  const sourceDuration = readPositiveNumber(dataRecord.sourceVideoDuration);
  const sourceFps = readPositiveNumber(dataRecord.sourceVideoFps);
  const dimsObj = (dataRecord.sourceVideoDimensions && typeof dataRecord.sourceVideoDimensions === 'object')
    ? (dataRecord.sourceVideoDimensions as { width?: unknown; height?: unknown })
    : undefined;
  const sourceWidth = readPositiveNumber(dimsObj?.width);
  const sourceHeight = readPositiveNumber(dimsObj?.height);

  const [speedInput, setSpeedInput] = useState<string>(() => String(persistedDraft.speed));
  const [rawSpeedValid, setRawSpeedValid] = useState<boolean>(true);
  const lastPersistedSpeedRef = useRef<number>(persistedDraft.speed);

  useEffect(() => {
    if (Math.abs(lastPersistedSpeedRef.current - persistedDraft.speed) > 0.001) {
      lastPersistedSpeedRef.current = persistedDraft.speed;
      setSpeedInput(String(persistedDraft.speed));
      setRawSpeedValid(true);
    }
  }, [persistedDraft.speed]);

  const parsedInput = speedInput.trim() === '' ? Number.NaN : Number(speedInput);
  const activeSpeed = rawSpeedValid && Number.isFinite(parsedInput) ? persistedDraft.speed : Number.NaN;

  const commitDraft = useCallback(
    (nextDraft: VideoRetimeDraft, nextManualMode = manualMode) => {
      onUpdateNodeData({
        retimeDraft: nextDraft,
        retimeManualMode: nextManualMode,
      });
    },
    [manualMode, onUpdateNodeData],
  );

  const applySpeed = useCallback(
    (nextSpeed: number) => {
      if (!Number.isFinite(nextSpeed)) return;
      const rounded = Number(nextSpeed.toFixed(2));
      lastPersistedSpeedRef.current = rounded;
      setRawSpeedValid(true);
      setSpeedInput(String(rounded));
      const nextMode = manualMode
        ? persistedDraft.mode
        : recommendVideoRetimeMode(nextSpeed);
      commitDraft({
        speed: rounded,
        mode: nextMode,
        keepAudio: persistedDraft.keepAudio,
      });
    },
    [commitDraft, manualMode, persistedDraft.keepAudio, persistedDraft.mode],
  );

  const handleModeSelect = useCallback(
    (nextMode: VideoRetimeMode) => {
      commitDraft(
        {
          speed: persistedDraft.speed,
          mode: nextMode,
          keepAudio: persistedDraft.keepAudio,
        },
        true,
      );
    },
    [commitDraft, persistedDraft.keepAudio, persistedDraft.speed],
  );

  const handleKeepAudioToggle = useCallback(() => {
    commitDraft({
      speed: persistedDraft.speed,
      mode: persistedDraft.mode,
      keepAudio: !persistedDraft.keepAudio,
    });
  }, [commitDraft, persistedDraft.keepAudio, persistedDraft.mode, persistedDraft.speed]);

  const validation = validateVideoRetimeDraft(
    { speed: activeSpeed, mode: persistedDraft.mode, keepAudio: persistedDraft.keepAudio },
    sourceDuration,
    sourceFps,
  );
  const validationErrorKey = !validation.ok
    ? ({
        invalid_speed: 'videoRetime.err.invalidSpeed',
        noop: 'videoRetime.err.noop',
        too_short: 'videoRetime.err.tooShort',
        too_long: 'videoRetime.err.tooLong',
        too_many_frames: 'videoRetime.err.tooManyFrames',
      } as Record<string, string>)[validation.reason]
    : undefined;

  const outDurationText = sourceDuration && Number.isFinite(activeSpeed) && activeSpeed > 0
    ? `${sourceDuration.toFixed(1)}s → ${(sourceDuration / activeSpeed).toFixed(1)}s`
    : '';
  const dimsText = sourceWidth && sourceHeight ? `${sourceWidth}×${sourceHeight}` : '';
  const metaText = [dimsText, outDurationText].filter(Boolean).join('  ');

  const modeHint = manualMode
    ? t('videoRetime.modeHint.manual')
    : (Number.isFinite(activeSpeed) ? activeSpeed : persistedDraft.speed) < 1
      ? t('videoRetime.modeHint.slow')
      : t('videoRetime.modeHint.fast');

  return (
    <div
      className="wf-video-retime-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('videoRetime.title')}
      data-video-retime-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-video-retime-panel__head">
        <div className="wf-video-retime-panel__title-group">
          <Gauge size={14} aria-hidden="true" />
          <span className="wf-video-retime-panel__title">{t('videoRetime.title')}</span>
        </div>
        {metaText && (
          <span className="wf-video-retime-panel__meta" data-testid="wf-video-retime-duration">
            {metaText}
          </span>
        )}
      </div>

      <div className="wf-video-retime-panel__field">
        <div className="wf-video-retime-panel__label">
          <span>{t('videoRetime.speedLabel')}</span>
          <span className="wf-video-retime-panel__readout" data-testid="wf-video-retime-speed-readout">
            {Number.isFinite(activeSpeed) ? formatRetimeSpeedLabel(activeSpeed) : '--'}
          </span>
        </div>
        <div className="wf-video-retime-panel__presets">
          {VIDEO_RETIME_SPEED_PRESETS.map((preset) => {
            const active = Number.isFinite(activeSpeed) && Math.abs(preset - activeSpeed) < 0.001;
            return (
              <button
                key={preset}
                type="button"
                disabled={busy}
                aria-pressed={active}
                className={`wf-video-retime-panel__preset${active ? ' wf-video-retime-panel__preset--active' : ''}`}
                onClick={() => applySpeed(preset)}
              >
                {formatRetimeSpeedLabel(preset)}
              </button>
            );
          })}
        </div>
      </div>

      <div className="wf-video-retime-panel__slider-row">
        <input
          type="range"
          className="wf-video-retime-panel__range"
          aria-label={t('videoRetime.speedLabel')}
          disabled={busy}
          min={VIDEO_RETIME_MIN_SPEED}
          max={VIDEO_RETIME_MAX_SPEED}
          step={0.05}
          value={Math.min(
            VIDEO_RETIME_MAX_SPEED,
            Math.max(VIDEO_RETIME_MIN_SPEED, Number.isFinite(activeSpeed) ? activeSpeed : DEFAULT_VIDEO_RETIME_DRAFT.speed),
          )}
          onChange={(event) => applySpeed(Number(event.target.value))}
        />
        <input
          type="number"
          className="wf-video-retime-panel__num-input"
          aria-label={t('videoRetime.customSpeedLabel')}
          data-testid="wf-video-retime-num-input"
          disabled={busy}
          min={VIDEO_RETIME_MIN_SPEED}
          max={VIDEO_RETIME_MAX_SPEED}
          step={0.05}
          value={speedInput}
          onChange={(event) => {
            const raw = event.target.value;
            setSpeedInput(raw);
            const parsed = Number(raw);
            if (raw.trim() !== '' && Number.isFinite(parsed)) {
              lastPersistedSpeedRef.current = parsed;
              setRawSpeedValid(true);
              const nextMode = !manualMode && parsed >= VIDEO_RETIME_MIN_SPEED && parsed <= VIDEO_RETIME_MAX_SPEED
                ? recommendVideoRetimeMode(parsed)
                : persistedDraft.mode;
              commitDraft({
                speed: parsed,
                mode: nextMode,
                keepAudio: persistedDraft.keepAudio,
              });
            } else {
              setRawSpeedValid(false);
            }
          }}
        />
      </div>

      <div className="wf-video-retime-panel__field">
        <div className="wf-video-retime-panel__label">
          <span>{t('videoRetime.modeLabel')}</span>
          <span className="wf-video-retime-panel__hint">{modeHint}</span>
        </div>
        <div className="wf-video-retime-panel__segmented" role="tablist" aria-label={t('videoRetime.modeLabel')}>
          <button
            type="button"
            role="tab"
            disabled={busy}
            aria-selected={persistedDraft.mode === 'smooth'}
            className={`wf-video-retime-panel__seg-btn${persistedDraft.mode === 'smooth' ? ' wf-video-retime-panel__seg-btn--active' : ''}`}
            onClick={() => handleModeSelect('smooth')}
          >
            {t('videoRetime.mode.smooth')}
          </button>
          <button
            type="button"
            role="tab"
            disabled={busy}
            aria-selected={persistedDraft.mode === 'even'}
            className={`wf-video-retime-panel__seg-btn${persistedDraft.mode === 'even' ? ' wf-video-retime-panel__seg-btn--active' : ''}`}
            onClick={() => handleModeSelect('even')}
          >
            {t('videoRetime.mode.even')}
          </button>
        </div>
      </div>

      <div className="wf-video-anchor-switch-row">
        <span className="wf-video-anchor-switch-title">{t('videoRetime.keepAudioLabel')}</span>
        <button
          type="button"
          role="switch"
          disabled={busy}
          aria-checked={persistedDraft.keepAudio}
          aria-label={t('videoRetime.keepAudioLabel')}
          className={`wf-video-intro-switch${persistedDraft.keepAudio ? ' wf-video-intro-switch--on' : ''}`}
          data-testid="wf-video-retime-keep-audio"
          onClick={handleKeepAudioToggle}
        >
          <span className="wf-video-intro-switch__thumb" aria-hidden="true" />
        </button>
      </div>

      {!validation.ok && (
        <div className="wf-video-retime-panel__alert" role="alert" data-testid="wf-video-retime-alert">
          {validationErrorKey ? t(validationErrorKey) : validation.message}
        </div>
      )}

      <div className="wf-video-retime-panel__foot">
        <span className="wf-video-retime-panel__foot-readout">
          {Number.isFinite(activeSpeed)
            ? `${formatRetimeSpeedLabel(activeSpeed)} ${t(persistedDraft.mode === 'smooth' ? 'videoRetime.mode.smooth' : 'videoRetime.mode.even')}`
            : t('videoRetime.title')}
        </span>
        <button
          type="button"
          className="wf-video-tools-btn wf-video-tools-btn--primary wf-video-retime-panel__submit"
          data-testid="wf-video-retime-submit"
          aria-label={t('videoRetime.confirm')}
          title={t('videoRetime.confirm')}
          disabled={busy || !validation.ok}
          onClick={() => {
            if (busy || !validation.ok) return;
            onRun();
          }}
        >
          <ArrowUp size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default VideoRetimeConfigPanel;

const VideoRetimeOriginPanel: React.FC<OriginConfigPanelProps> = ({
  nodeId,
  nodeData,
  execBusy,
  onUpdateNodeData,
  onTriggerDerivedAction,
}) => (
  <VideoRetimeConfigPanel
    nodeData={nodeData}
    busy={execBusy || isDerivedTaskActive(VIDEO_RETIME_ORIGIN, nodeId)}
    onUpdateNodeData={onUpdateNodeData}
    onRun={() => { onTriggerDerivedAction?.(); }}
  />
);

registerOriginConfigPanel({
  origin: VIDEO_RETIME_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: VideoRetimeOriginPanel,
});
