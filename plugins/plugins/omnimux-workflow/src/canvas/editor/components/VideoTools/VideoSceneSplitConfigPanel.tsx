/**
 * VideoSceneSplitConfigPanel — bottom ConfigPanelShell editor for downstream
 * `video_scene_split_draft` nodes, replacing `VideoSceneSplitModal`.
 *
 * Automatically detects scene cuts via `detectVideoScenes` with AbortController
 * cleanup and workspace guards, lets the user merge/toggle shots, persists the
 * selection onto `nodeData`, and triggers atomic draft-to-clips fan-out via
 * `onRun()`.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowUp, Loader2, RefreshCw, Scissors } from 'lucide-react';
import { detectVideoScenes } from '../../../bridge/apiClient.ts';
import {
  DEFAULT_SCENE_SPLIT_DETECT_DRAFT,
  VIDEO_SCENE_SPLIT_MIN_SHOT_PRESETS,
  mergeShotWithPrevious,
  normalizeSceneSplitDetectDraft,
  pickLocalVideoPath,
  resolveSceneSplitErrorKey,
  validateSceneSplitSelection,
  type VideoSceneSplitSegment,
  type VideoSceneSplitSensitivity,
} from '../../../../shared/videoTools/videoSceneSplitContract.ts';
import type { MaterialNodeData } from '../../../types/materialNode';
import { useT } from '../../../i18n';
import { useCanvasRuntime } from '../../CanvasRuntimeContext';
import { useCanvasStore } from '../../../store/canvasStore';
import {
  DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  registerOriginConfigPanel,
  type OriginConfigPanelProps,
} from '../MaterialNode/ConfigPanel/originPanelRegistry';
import { VIDEO_SCENE_SPLIT_DRAFT_ORIGIN } from '../../utils/planVideoSceneSplitDownstream.ts';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoSceneSplitConfigPanelProps {
  nodeId: string;
  workspaceId: string | null;
  nodeData: MaterialNodeData;
  busy: boolean;
  onUpdateNodeData: (updates: Partial<MaterialNodeData>) => void;
  onRun: () => void;
}

const SENSITIVITY_OPTIONS: readonly VideoSceneSplitSensitivity[] = ['high', 'medium', 'low'];

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export const VideoSceneSplitConfigPanel: React.FC<VideoSceneSplitConfigPanelProps> = ({
  nodeId,
  workspaceId,
  nodeData,
  busy,
  onUpdateNodeData,
  onRun,
}) => {
  const t = useT();
  const dataRecord = nodeData as Record<string, unknown>;
  const initialDetect = normalizeSceneSplitDetectDraft({
    sensitivity: dataRecord.sceneSplitSensitivity as VideoSceneSplitSensitivity | undefined,
    minShotSeconds: dataRecord.sceneSplitMinShotSeconds as number | undefined,
  });
  const sourceVideoNodeId = typeof dataRecord.sourceVideoNodeId === 'string' ? dataRecord.sourceVideoNodeId : nodeId;
  const rawVideoPath = typeof dataRecord.sourceVideoPath === 'string' ? dataRecord.sourceVideoPath : '';
  const sourceDuration = readPositiveNumber(dataRecord.sourceVideoDuration);
  const dimsObj = (dataRecord.sourceVideoDimensions && typeof dataRecord.sourceVideoDimensions === 'object')
    ? (dataRecord.sourceVideoDimensions as { width?: unknown; height?: unknown })
    : undefined;
  const sourceWidth = readPositiveNumber(dimsObj?.width);
  const sourceHeight = readPositiveNumber(dimsObj?.height);

  const [sensitivity, setSensitivity] = useState<VideoSceneSplitSensitivity>(initialDetect.sensitivity);
  const [minShotSeconds, setMinShotSeconds] = useState<number>(initialDetect.minShotSeconds);
  const [keepAudio, setKeepAudio] = useState<boolean>(dataRecord.sceneSplitKeepAudio !== false);
  const [shotState, setShotState] = useState<{ shots: VideoSceneSplitSegment[]; selected: Set<number> }>(() => ({
    shots: [],
    selected: new Set(),
  }));
  const [detectedDuration, setDetectedDuration] = useState<number | undefined>(sourceDuration);
  const [detectedDims, setDetectedDims] = useState<{ width?: number; height?: number }>({
    width: sourceWidth,
    height: sourceHeight,
  });
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const mountedWsRef = useRef<string | null>(workspaceId);
  const didInitialDetectRef = useRef(false);
  const [wsMismatch, setWsMismatch] = useState(false);

  const effectiveVideoPath = useMemo(
    () => pickLocalVideoPath({ realPath: rawVideoPath }),
    [rawVideoPath],
  );

  const runDetect = useCallback(async (nextSensitivity: VideoSceneSplitSensitivity, nextMinShot: number) => {
    abortRef.current?.abort();
    if (mountedWsRef.current && workspaceId !== mountedWsRef.current) {
      setDetectError(t('videoSceneSplit.errCode.workspaceNotFound'));
      setShotState({ shots: [], selected: new Set() });
      setDetecting(false);
      return;
    }
    if (!workspaceId || !effectiveVideoPath) {
      setDetectError(t(!workspaceId ? 'videoSceneSplit.noWorkspace' : 'videoSceneSplit.noVideo'));
      setShotState({ shots: [], selected: new Set() });
      setDetecting(false);
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setDetecting(true);
    setDetectError(null);
    try {
      const res = await detectVideoScenes(
        workspaceId,
        { nodeId: sourceVideoNodeId, videoPath: effectiveVideoPath, sensitivity: nextSensitivity, minShotSeconds: nextMinShot },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!res.ok || !res.body?.data?.shots) {
        const errKey = resolveSceneSplitErrorKey(res.body?.error);
        setDetectError(errKey ? t(errKey) : t('videoSceneSplit.detectFailed'));
        setShotState({ shots: [], selected: new Set() });
        return;
      }
      const nextShots = res.body.data.shots;
      const nextDur = readPositiveNumber(res.body.data.durationSeconds) ?? sourceDuration;
      const nextW = readPositiveNumber(res.body.data.width) ?? sourceWidth;
      const nextH = readPositiveNumber(res.body.data.height) ?? sourceHeight;
      setShotState({ shots: nextShots, selected: new Set(nextShots.map((s) => s.index)) });
      setDetectedDuration(nextDur);
      setDetectedDims({ width: nextW, height: nextH });
      const metaPatch: Partial<MaterialNodeData> = {
        ...(nextDur ? { sourceVideoDuration: nextDur } : {}),
        ...(nextW && nextH ? { sourceVideoDimensions: { width: nextW, height: nextH } } : {}),
      };
      if (Object.keys(metaPatch).length > 0) {
        onUpdateNodeData(metaPatch);
      }
    } catch {
      if (controller.signal.aborted) return;
      setDetectError(t('videoSceneSplit.detectFailed'));
      setShotState({ shots: [], selected: new Set() });
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setDetecting(false);
      }
    }
  }, [effectiveVideoPath, onUpdateNodeData, sourceDuration, sourceHeight, sourceVideoNodeId, sourceWidth, t, workspaceId]);

  useEffect(() => {
    if (!didInitialDetectRef.current) {
      didInitialDetectRef.current = true;
      mountedWsRef.current = workspaceId;
      void runDetect(sensitivity, minShotSeconds);
      return;
    }
    if (!mountedWsRef.current && workspaceId) {
      mountedWsRef.current = workspaceId;
      void runDetect(sensitivity, minShotSeconds);
      return;
    }
    if (mountedWsRef.current && workspaceId !== mountedWsRef.current) {
      abortRef.current?.abort();
      abortRef.current = null;
      setWsMismatch(true);
      setShotState({ shots: [], selected: new Set() });
      setDetectError(t('videoSceneSplit.errCode.workspaceNotFound'));
      setDetecting(false);
    }
  }, [minShotSeconds, runDetect, sensitivity, t, workspaceId]);

  useEffect(() => () => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const shots = shotState.shots;
  const selectedSet = shotState.selected;
  const selectedSegments = useMemo(
    () => shots.filter((s) => selectedSet.has(s.index)),
    [selectedSet, shots],
  );
  const validation = useMemo(
    () => validateSceneSplitSelection(selectedSegments, detectedDuration),
    [detectedDuration, selectedSegments],
  );

  const toggleShot = useCallback((index: number) => {
    setShotState((prev) => {
      const next = new Set(prev.selected);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return { ...prev, selected: next };
    });
  }, []);

  const toggleAll = useCallback(() => {
    setShotState((prev) => ({
      ...prev,
      selected: prev.selected.size === prev.shots.length ? new Set() : new Set(prev.shots.map((s) => s.index)),
    }));
  }, []);

  const handleMergePrev = useCallback((arrayIdx: number) => {
    setShotState((prev) => {
      if (arrayIdx <= 0 || arrayIdx >= prev.shots.length) return prev;
      const merged = mergeShotWithPrevious(prev.shots, arrayIdx);
      const nextSelected = new Set<number>();
      for (let i = 0; i < merged.length; i += 1) {
        if (i < arrayIdx - 1) {
          if (prev.selected.has(prev.shots[i]!.index)) nextSelected.add(merged[i]!.index);
        } else if (i === arrayIdx - 1) {
          if (prev.selected.has(prev.shots[i]!.index) || prev.selected.has(prev.shots[i + 1]!.index)) {
            nextSelected.add(merged[i]!.index);
          }
        } else if (prev.selected.has(prev.shots[i + 1]!.index)) {
          nextSelected.add(merged[i]!.index);
        }
      }
      return { shots: merged, selected: nextSelected };
    });
  }, []);

  const handleSensitivityChange = useCallback((nextSens: VideoSceneSplitSensitivity) => {
    setSensitivity(nextSens);
    onUpdateNodeData({ sceneSplitSensitivity: nextSens });
    void runDetect(nextSens, minShotSeconds);
  }, [minShotSeconds, onUpdateNodeData, runDetect]);

  const handleMinShotChange = useCallback((nextMin: number) => {
    setMinShotSeconds(nextMin);
    onUpdateNodeData({ sceneSplitMinShotSeconds: nextMin });
    void runDetect(sensitivity, nextMin);
  }, [onUpdateNodeData, runDetect, sensitivity]);

  const handleKeepAudioToggle = useCallback(() => {
    const next = !keepAudio;
    setKeepAudio(next);
    onUpdateNodeData({ sceneSplitKeepAudio: next });
  }, [keepAudio, onUpdateNodeData]);

  const handleConfirm = useCallback(() => {
    if (busy || detecting || wsMismatch || Boolean(detectError)) return;
    if (mountedWsRef.current && mountedWsRef.current !== workspaceId) return;
    const check = validateSceneSplitSelection(selectedSegments, detectedDuration);
    if (!check.ok) return;
    const patch: Partial<MaterialNodeData> = {
      sceneSplitSelectedSegments: selectedSegments,
      sceneSplitKeepAudio: keepAudio,
      sceneSplitSensitivity: sensitivity,
      sceneSplitMinShotSeconds: minShotSeconds,
      ...(detectedDuration ? { sourceVideoDuration: detectedDuration } : {}),
      ...(detectedDims.width && detectedDims.height
        ? { sourceVideoDimensions: { width: detectedDims.width, height: detectedDims.height } }
        : {}),
    };
    const store = useCanvasStore.getState();
    if (store.nodes.some((n) => n.id === nodeId)) {
      const applied = store.applyCanvasInputMutation({
        nodePatches: [{ nodeId, data: patch as Record<string, unknown> }],
      });
      if (applied && applied.status !== 'allowed') return;
    } else {
      onUpdateNodeData(patch);
    }
    onRun();
  }, [
    busy,
    detectError,
    detectedDims.height,
    detectedDims.width,
    detectedDuration,
    detecting,
    wsMismatch,
    keepAudio,
    minShotSeconds,
    nodeId,
    onRun,
    onUpdateNodeData,
    selectedSegments,
    sensitivity,
    workspaceId,
  ]);

  const dimsText = detectedDims.width && detectedDims.height ? `${detectedDims.width}×${detectedDims.height}` : '';
  const durText = typeof detectedDuration === 'number' && detectedDuration > 0 ? `${detectedDuration.toFixed(1)}s` : '';
  const metaText = [dimsText, durText].filter(Boolean).join('  ');

  const errorMessage = !validation.ok && !detecting && shots.length > 0
    ? t(
        validation.reason === 'too_many_clips'
          ? 'videoSceneSplit.err.tooManyClips'
          : validation.reason === 'source_too_long'
            ? 'videoSceneSplit.err.sourceTooLong'
            : validation.reason === 'invalid_segment'
              ? 'videoSceneSplit.err.invalidSegment'
              : 'videoSceneSplit.err.emptySelection',
      )
    : null;

  return (
    <div
      className="wf-vsplit-panel nodrag nowheel nopan"
      role="region"
      aria-label={t('videoSceneSplit.title')}
      data-video-scene-split-panel="true"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wf-vsplit-panel__head">
        <div className="wf-vsplit-panel__title-group">
          <Scissors size={14} aria-hidden="true" />
          <span className="wf-vsplit-panel__title">{t('videoSceneSplit.title')}</span>
          {metaText && <span className="wf-vsplit-panel__meta">{metaText}</span>}
        </div>
        <button
          type="button"
          className="wf-vsplit-panel__ghost-btn"
          disabled={busy || detecting || wsMismatch}
          onClick={() => void runDetect(sensitivity, minShotSeconds)}
        >
          <RefreshCw size={12} aria-hidden="true" />
          <span>{t('videoSceneSplit.redetect')}</span>
        </button>
      </div>

      <div className="wf-vsplit-panel__controls">
        <div className="wf-vsplit-panel__field">
          <span className="wf-vsplit-panel__label">{t('videoSceneSplit.sensitivityLabel')}</span>
          <div className="wf-vsplit-panel__segmented" role="group" aria-label={t('videoSceneSplit.sensitivityLabel')}>
            {SENSITIVITY_OPTIONS.map((opt) => (
              <button
                key={opt}
                type="button"
                disabled={busy}
                aria-pressed={sensitivity === opt}
                className={`wf-vsplit-panel__seg-btn${sensitivity === opt ? ' wf-vsplit-panel__seg-btn--active' : ''}`}
                onClick={() => handleSensitivityChange(opt)}
              >
                {t(`videoSceneSplit.sensitivity.${opt}`)}
              </button>
            ))}
          </div>
        </div>
        <div className="wf-vsplit-panel__field">
          <span className="wf-vsplit-panel__label">{t('videoSceneSplit.minShotLabel')}</span>
          <div className="wf-vsplit-panel__chips">
            {VIDEO_SCENE_SPLIT_MIN_SHOT_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={busy}
                aria-pressed={minShotSeconds === preset}
                className={`wf-vsplit-panel__chip${minShotSeconds === preset ? ' wf-vsplit-panel__chip--active' : ''}`}
                onClick={() => handleMinShotChange(preset)}
              >
                {preset}s
              </button>
            ))}
          </div>
        </div>
      </div>

      {detecting ? (
        <div className="wf-vsplit-panel__status" data-testid="wf-vsplit-loading">
          <Loader2 size={15} className="wf-vsplit-panel__spin" aria-hidden="true" />
          <span>{t('videoSceneSplit.detecting')}</span>
        </div>
      ) : detectError ? (
        <div className="wf-vsplit-panel__alert" role="alert" data-testid="wf-vsplit-error">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{detectError}</span>
        </div>
      ) : (
        <div className="wf-vsplit-panel__field">
          <div className="wf-vsplit-panel__summary-row">
            <span data-testid="wf-vsplit-count">
              {t('videoSceneSplit.selectedSummary')
                .replace('{selected}', String(selectedSegments.length))
                .replace('{total}', String(shots.length))}
            </span>
            {shots.length > 0 && (
              <button type="button" className="wf-vsplit-panel__link-btn" disabled={busy} onClick={toggleAll}>
                {selectedSet.size === shots.length ? t('videoSceneSplit.unselectAll') : t('videoSceneSplit.selectAll')}
              </button>
            )}
          </div>

          <ul className="wf-vsplit-panel__list" role="list">
            {shots.map((shot, idx) => {
              const checked = selectedSet.has(shot.index);
              return (
                <li key={shot.index} className="wf-vsplit-panel__item" data-testid="wf-vsplit-item">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={checked}
                    aria-label={t('videoSceneSplit.selectShot').replace('{index}', String(shot.index))}
                    onChange={() => toggleShot(shot.index)}
                  />
                  <span className="wf-vsplit-panel__index">{shot.index}</span>
                  <div className="wf-vsplit-panel__shot-meta">
                    <div className="wf-vsplit-panel__range">
                      {`${shot.startSeconds.toFixed(1)}s - ${shot.endSeconds.toFixed(1)}s`}
                    </div>
                    <div className="wf-vsplit-panel__dur">
                      {t('videoSceneSplit.shotDuration').replace('{sec}', shot.durationSeconds.toFixed(1))}
                    </div>
                  </div>
                  {idx > 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      className="wf-vsplit-panel__ghost-btn"
                      onClick={() => handleMergePrev(idx)}
                    >
                      {t('videoSceneSplit.mergePrev')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>

          {shots.length === 1 && sensitivity !== 'high' && (
            <div className="wf-vsplit-panel__hint-box" data-testid="wf-vsplit-single-hint">
              {t('videoSceneSplit.singleShotHint')}
            </div>
          )}
        </div>
      )}

      {errorMessage && (
        <div className="wf-vsplit-panel__alert" role="alert" data-testid="wf-vsplit-alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}

      <div className="wf-video-anchor-switch-row">
        <span className="wf-video-anchor-switch-title">{t('videoSceneSplit.keepAudioLabel')}</span>
        <button
          type="button"
          role="switch"
          disabled={busy}
          aria-checked={keepAudio}
          aria-label={t('videoSceneSplit.keepAudioLabel')}
          className={`wf-video-intro-switch${keepAudio ? ' wf-video-intro-switch--on' : ''}`}
          data-testid="wf-vsplit-keep-audio"
          onClick={handleKeepAudioToggle}
        >
          <span className="wf-video-intro-switch__thumb" aria-hidden="true" />
        </button>
      </div>

      <div className="wf-vsplit-panel__foot">
        <span className="wf-vsplit-panel__foot-readout">
          {t('videoSceneSplit.confirm').replace('{count}', String(selectedSegments.length))}
        </span>
        <button
          type="button"
          data-testid="wf-vsplit-confirm-btn"
          className="wf-video-tools-btn wf-video-tools-btn--primary wf-vsplit-panel__submit"
          aria-label={t('videoSceneSplit.confirm').replace('{count}', String(selectedSegments.length))}
          title={t('videoSceneSplit.confirm').replace('{count}', String(selectedSegments.length))}
          disabled={busy || detecting || wsMismatch || Boolean(detectError) || !validation.ok}
          onClick={handleConfirm}
        >
          <ArrowUp size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default VideoSceneSplitConfigPanel;

const VideoSceneSplitOriginPanel: React.FC<OriginConfigPanelProps> = ({
  nodeId,
  nodeData,
  execBusy,
  onUpdateNodeData,
  onTriggerDerivedAction,
}) => {
  const { workspaceId } = useCanvasRuntime();
  const resolvedWs = workspaceId ?? (typeof (nodeData as Record<string, unknown>).__workspaceId === 'string'
    ? ((nodeData as Record<string, unknown>).__workspaceId as string)
    : null);
  return (
    <VideoSceneSplitConfigPanel
      nodeId={nodeId}
      workspaceId={resolvedWs}
      nodeData={nodeData}
      busy={execBusy}
      onUpdateNodeData={onUpdateNodeData}
      onRun={() => { onTriggerDerivedAction?.(); }}
    />
  );
};

registerOriginConfigPanel({
  origin: VIDEO_SCENE_SPLIT_DRAFT_ORIGIN,
  panelWidth: DEFAULT_ORIGIN_PANEL_SHELL_WIDTH,
  component: VideoSceneSplitOriginPanel,
});

export { DEFAULT_SCENE_SPLIT_DETECT_DRAFT };
