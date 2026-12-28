/**
 * VideoSceneSplitModal — opaque L2 modal for automatic scene detection,
 * shot merging/selection, and batch splitting into independent video nodes.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Loader2, RefreshCw, X } from 'lucide-react';
import { detectVideoScenes } from '../../../bridge/apiClient.ts';
import {
  DEFAULT_SCENE_SPLIT_DETECT_DRAFT,
  VIDEO_SCENE_SPLIT_MIN_SHOT_PRESETS,
  mergeShotWithPrevious,
  resolveSceneSplitErrorKey,
  validateSceneSplitSelection,
  type VideoSceneSplitSegment,
  type VideoSceneSplitSensitivity,
} from '../../../../shared/videoTools/videoSceneSplitContract.ts';
import { useT } from '../../../i18n';
import { useCanvasDismissLayer } from '../../utils/canvasDismissLayer';
import { stopToolbarNativeEvent } from '../toolbarPointerGuard';

export interface VideoSceneSplitModalProps {
  open: boolean;
  workspaceId: string | null;
  nodeId: string;
  videoPath: string;
  label?: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  onConfirm: (segments: VideoSceneSplitSegment[], keepAudio: boolean) => void;
  onClose: () => void;
}

const SENSITIVITY_OPTIONS: readonly VideoSceneSplitSensitivity[] = ['high', 'medium', 'low'];

export const VideoSceneSplitModal: React.FC<VideoSceneSplitModalProps> = ({
  open,
  workspaceId,
  nodeId,
  videoPath,
  label,
  durationSeconds,
  width,
  height,
  onConfirm,
  onClose,
}) => {
  const t = useT();
  const [sensitivity, setSensitivity] = useState<VideoSceneSplitSensitivity>(DEFAULT_SCENE_SPLIT_DETECT_DRAFT.sensitivity);
  const [minShotSeconds, setMinShotSeconds] = useState<number>(DEFAULT_SCENE_SPLIT_DETECT_DRAFT.minShotSeconds);
  const [keepAudio, setKeepAudio] = useState(true);
  const [shotState, setShotState] = useState<{ shots: VideoSceneSplitSegment[]; selected: Set<number> }>(() => ({
    shots: [],
    selected: new Set(),
  }));
  const shots = shotState.shots;
  const selectedSet = shotState.selected;
  const [detectedDuration, setDetectedDuration] = useState<number | undefined>(durationSeconds);
  const [detectedDims, setDetectedDims] = useState<{ width?: number; height?: number }>({ width, height });
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const backdropDownRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const openedWsRef = useRef<string | null>(null);

  const runDetect = useCallback(async (nextSensitivity: VideoSceneSplitSensitivity, nextMinShot: number) => {
    abortRef.current?.abort();
    const trimmed = videoPath.trim();
    if (!workspaceId || !trimmed || /^(?:[a-zA-Z][a-zA-Z0-9+.-]+:|\/\/)/.test(trimmed)) {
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
        { nodeId, videoPath: trimmed, sensitivity: nextSensitivity, minShotSeconds: nextMinShot },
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
      setShotState({ shots: nextShots, selected: new Set(nextShots.map((s) => s.index)) });
      setDetectedDuration(res.body.data.durationSeconds);
      setDetectedDims({
        width: res.body.data.width ?? width,
        height: res.body.data.height ?? height,
      });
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
  }, [height, nodeId, t, videoPath, width, workspaceId]);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openedWsRef.current = workspaceId;
      setSensitivity(DEFAULT_SCENE_SPLIT_DETECT_DRAFT.sensitivity);
      setMinShotSeconds(DEFAULT_SCENE_SPLIT_DETECT_DRAFT.minShotSeconds);
      setKeepAudio(true);
      setShotState({ shots: [], selected: new Set() });
      setDetectedDuration(durationSeconds);
      setDetectedDims({ width, height });
      const frame = requestAnimationFrame(() => closeBtnRef.current?.focus());
      void runDetect(DEFAULT_SCENE_SPLIT_DETECT_DRAFT.sensitivity, DEFAULT_SCENE_SPLIT_DETECT_DRAFT.minShotSeconds);
      return () => { cancelAnimationFrame(frame); };
    }
    if (!open && wasOpen) {
      abortRef.current?.abort();
      abortRef.current = null;
      openedWsRef.current = null;
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [durationSeconds, height, open, runDetect, width, workspaceId]);

  useEffect(() => {
    if (!open) return;
    if (!openedWsRef.current && workspaceId) {
      openedWsRef.current = workspaceId;
      void runDetect(sensitivity, minShotSeconds);
      return;
    }
    if (openedWsRef.current && workspaceId !== openedWsRef.current) {
      abortRef.current?.abort();
      abortRef.current = null;
      onClose();
    }
  }, [minShotSeconds, onClose, open, runDetect, sensitivity, workspaceId]);

  useEffect(() => () => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      if (prevFocusRef.current?.isConnected) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, []);

  useCanvasDismissLayer({
    open,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    onDismiss: onClose,
  });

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
    void runDetect(nextSens, minShotSeconds);
  }, [minShotSeconds, runDetect]);

  const handleMinShotChange = useCallback((nextMin: number) => {
    setMinShotSeconds(nextMin);
    void runDetect(sensitivity, nextMin);
  }, [runDetect, sensitivity]);

  const handleConfirm = useCallback(() => {
    if (openedWsRef.current && openedWsRef.current !== workspaceId) return;
    const check = validateSceneSplitSelection(selectedSegments, detectedDuration);
    if (!check.ok) return;
    onConfirm(selectedSegments, keepAudio);
  }, [detectedDuration, keepAudio, onConfirm, selectedSegments, workspaceId]);

  if (!open || typeof document === 'undefined') return null;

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

  return createPortal(
    <div
      className="wf-video-tools-backdrop"
      role="presentation"
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={(event) => {
        stopToolbarNativeEvent(event);
        backdropDownRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        stopToolbarNativeEvent(event);
        const shouldClose = backdropDownRef.current && event.target === event.currentTarget;
        backdropDownRef.current = false;
        if (shouldClose) onClose();
      }}
    >
      <section
        className="wf-video-tools-dialog wf-vsplit-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-video-scene-split-title"
        onClick={stopToolbarNativeEvent}
      >
        <div className="wf-video-tools-dialog__header">
          <div>
            <h2 className="wf-video-tools-dialog__title" id="wf-video-scene-split-title">
              {t('videoSceneSplit.title')}
            </h2>
            <p className="wf-video-tools-dialog__desc">{t('videoSceneSplit.desc')}</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="wf-video-tools-icon-btn"
            aria-label={t('videoSceneSplit.cancel')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="wf-vsplit-body">
          <div className="wf-vsplit-source">
            <span className="wf-vsplit-badge">{t('videoSceneSplit.sourceBadge')}</span>
            <div className="wf-vsplit-source-meta">
              <div className="wf-vsplit-source-name">{label || t('videoSceneSplit.sourceFallback')}</div>
              {metaText && <div className="wf-vsplit-source-sub">{metaText}</div>}
            </div>
            <button
              type="button"
              className="wf-vsplit-ghost-btn"
              disabled={detecting}
              onClick={() => void runDetect(sensitivity, minShotSeconds)}
            >
              <RefreshCw size={12} aria-hidden="true" />
              <span>{t('videoSceneSplit.redetect')}</span>
            </button>
          </div>

          <div className="wf-vsplit-controls">
            <div className="wf-vsplit-field">
              <span className="wf-vsplit-label">{t('videoSceneSplit.sensitivityLabel')}</span>
              <div className="wf-vsplit-segmented" role="group" aria-label={t('videoSceneSplit.sensitivityLabel')}>
                {SENSITIVITY_OPTIONS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    aria-pressed={sensitivity === opt}
                    className={`wf-vsplit-seg-btn${sensitivity === opt ? ' wf-vsplit-seg-btn--active' : ''}`}
                    onClick={() => handleSensitivityChange(opt)}
                  >
                    {t(`videoSceneSplit.sensitivity.${opt}`)}
                  </button>
                ))}
              </div>
            </div>
            <div className="wf-vsplit-field">
              <span className="wf-vsplit-label">{t('videoSceneSplit.minShotLabel')}</span>
              <div className="wf-vsplit-chips">
                {VIDEO_SCENE_SPLIT_MIN_SHOT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={minShotSeconds === preset}
                    className={`wf-vsplit-chip${minShotSeconds === preset ? ' wf-vsplit-chip--active' : ''}`}
                    onClick={() => handleMinShotChange(preset)}
                  >
                    {preset}s
                  </button>
                ))}
              </div>
            </div>
          </div>

          {detecting ? (
            <div className="wf-vsplit-status" data-testid="wf-vsplit-loading">
              <Loader2 size={16} className="wf-vsplit-spin" aria-hidden="true" />
              <span>{t('videoSceneSplit.detecting')}</span>
            </div>
          ) : detectError ? (
            <div className="wf-vsplit-alert" role="alert" data-testid="wf-vsplit-error">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{detectError}</span>
            </div>
          ) : (
            <div className="wf-vsplit-field">
              <div className="wf-vsplit-summary-row">
                <span data-testid="wf-vsplit-count">
                  {t('videoSceneSplit.selectedSummary')
                    .replace('{selected}', String(selectedSegments.length))
                    .replace('{total}', String(shots.length))}
                </span>
                {shots.length > 0 && (
                  <button type="button" className="wf-vsplit-link-btn" onClick={toggleAll}>
                    {selectedSet.size === shots.length ? t('videoSceneSplit.unselectAll') : t('videoSceneSplit.selectAll')}
                  </button>
                )}
              </div>

              <ul className="wf-vsplit-list" role="list">
                {shots.map((shot, idx) => {
                  const checked = selectedSet.has(shot.index);
                  return (
                    <li key={shot.index} className="wf-vsplit-item" data-testid="wf-vsplit-item">
                      <input
                        type="checkbox"
                        checked={checked}
                        aria-label={t('videoSceneSplit.selectShot').replace('{index}', String(shot.index))}
                        onChange={() => toggleShot(shot.index)}
                      />
                      <span className="wf-vsplit-index">{shot.index}</span>
                      <div className="wf-vsplit-meta">
                        <div className="wf-vsplit-range">
                          {`${shot.startSeconds.toFixed(1)}s - ${shot.endSeconds.toFixed(1)}s`}
                        </div>
                        <div className="wf-vsplit-dur">
                          {t('videoSceneSplit.shotDuration').replace('{sec}', shot.durationSeconds.toFixed(1))}
                        </div>
                      </div>
                      {idx > 0 && (
                        <button
                          type="button"
                          className="wf-vsplit-ghost-btn"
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
                <div className="wf-vsplit-hint-box" data-testid="wf-vsplit-single-hint">
                  {t('videoSceneSplit.singleShotHint')}
                </div>
              )}
            </div>
          )}

          {errorMessage && (
            <div className="wf-vsplit-alert" role="alert" data-testid="wf-vsplit-alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          <label className="wf-vsplit-switch-row">
            <span>{t('videoSceneSplit.keepAudioLabel')}</span>
            <input
              type="checkbox"
              checked={keepAudio}
              onChange={(event) => setKeepAudio(event.target.checked)}
            />
          </label>
        </div>

        <div className="wf-vsplit-footer">
          <button type="button" className="wf-vsplit-btn" onClick={onClose}>
            {t('videoSceneSplit.cancel')}
          </button>
          <button
            type="button"
            data-testid="wf-vsplit-confirm-btn"
            className="wf-vsplit-btn wf-vsplit-btn--primary"
            disabled={detecting || Boolean(detectError) || !validation.ok}
            onClick={handleConfirm}
          >
            {t('videoSceneSplit.confirm').replace('{count}', String(selectedSegments.length))}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
};
