import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  MAX_VIDEO_FRAME_NOTES,
  getGlobalMediaViewerStore,
  MEDIA_VIEWER_TAB_ID,
} from '@omnimux/client-shared/media-viewer-store';
import { GeneratingStateCard } from './GeneratingStateCard.jsx';
import { MediaViewerComposer } from './MediaViewerComposer.jsx';
import { VideoFrameTimelineBar } from './VideoFrameTimelineBar.jsx';
import { injectMediaViewerStyles } from './styles.js';
import { injectFullscreenPreviewStyles } from './fullscreen-preview-styles.js';
import {
  ANNOTATION_COLORS,
  compositeAnnotatedImage,
  compositeAnnotatedVideoFrame,
  formatVideoTimecode,
  renderStrokesToContext,
} from './annotation-canvas.js';
import { sendNotesToChat } from './send-notes-to-chat.js';
import { submitDirectMediaGeneration } from './direct-submit.js';
import { formatDisplayTitle, formatMediaDuration, getSafeDownloadUrl, getSafeExternalUrl } from './fullscreen-utils.js';
import { canRetryGeneration, resumePendingGenerations, runGenerationTask } from './generation-runner.js';

const ZOOM_PRESETS = Object.freeze([
  { id: 'fit', label: '适应窗口', scale: 1 },
  { id: '50', label: '50%', scale: 0.5 },
  { id: '100', label: '100%', scale: 1 },
  { id: '150', label: '150%', scale: 1.5 },
  { id: '200', label: '200%', scale: 2 },
]);

function isEditableElement(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT'
    || tag === 'TEXTAREA'
    || tag === 'SELECT'
    || Boolean(target.isContentEditable)
    || target.getAttribute?.('contenteditable') === 'true'
    || Boolean(target.closest?.('[contenteditable="true"]'));
}

const MEDIA_KIND_ICONS = {
  image: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  ),
  video: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="6" width="13" height="12" rx="2.5" />
      <polygon points="15.5 10 21.5 7 21.5 17 15.5 14" />
    </svg>
  ),
  audio: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
    </svg>
  ),
};

const AUDIO_HERO_ICON = (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
  </svg>
);

function FullscreenImagePreviewDialog({ t, controlledPreview = null, onClose = null }) {
  const store = getGlobalMediaViewerStore();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const isControlled = Boolean(controlledPreview);
  const [controlledActiveId, setControlledActiveId] = useState(controlledPreview?.activeId || null);
  const [nestedSlotPreview, setNestedSlotPreview] = useState(null);

  const fp = isControlled
    ? {
        open: Boolean(controlledPreview?.items?.length),
        items: Array.isArray(controlledPreview?.items) ? controlledPreview.items : [],
        activeId: controlledActiveId || controlledPreview?.activeId || null,
        source: controlledPreview?.source || 'composer-slot',
        sessionId: controlledPreview?.sessionId || null,
      }
    : (state.fullscreenPreview || { open: false, items: [], activeId: null, source: '', sessionId: null });
  const items = Array.isArray(fp.items) ? fp.items : [];
  const activeItem = items.find((item) => item.id === fp.activeId) || items[0] || null;
  const activeItemId = activeItem?.id || null;
  const isSlotPreview = fp.source === 'composer-slot';

  const restoreFocusRef = useRef(null);
  const closeBtnRef = useRef(null);
  const stageRef = useRef(null);
  const imageRef = useRef(null);
  const videoRef = useRef(null);
  const audioRef = useRef(null);
  const canvasRef = useRef(null);
  const overlayRef = useRef(null);
  const isVideo = activeItem?.type === 'video';
  const isAudio = activeItem?.type === 'audio';
  const isImage = !isVideo && !isAudio;
  const allowZoom = isImage || (!isSlotPreview && isVideo);
  const showBottomEditing = !isSlotPreview && !isAudio;
  const activeMediaRef = isVideo ? videoRef : imageRef;
  const zoomWrapRef = useRef(null);
  const pointerDraggedRef = useRef(false);
  const mountedRef = useRef(true);
  const openEpochRef = useRef(0);
  const strokesByIdRef = useRef({});
  const toolModeRef = useRef('view');
  const strokeItemIdRef = useRef(null);

  const [toolMode, setToolMode] = useState('view'); // view | annotate | comment
  const [drawKind, setDrawKind] = useState('freehand'); // freehand | rect
  const [brushColor, setBrushColor] = useState(ANNOTATION_COLORS[0].value);
  const [strokesById, setStrokesById] = useState({});
  const [activeStroke, setActiveStroke] = useState(null);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [zoomScale, setZoomScale] = useState(1);
  const [zoomMode, setZoomMode] = useState('fit');
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const [draftText, setDraftText] = useState('');
  const [openPinId, setOpenPinId] = useState(null);
  const [stageMediaError, setStageMediaError] = useState(false);
  const [stageRetryTick, setStageRetryTick] = useState(0);
  const [retryingIds, setRetryingIds] = useState(() => new Set());
  const [canvasRevision, setCanvasRevision] = useState(0);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoCurrentTime, setVideoCurrentTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [videoNoteDraft, setVideoNoteDraft] = useState('');
  const [freezeError, setFreezeError] = useState('');
  const [sendFeedback, setSendFeedback] = useState(null); // { kind: 'ok' | 'warn' | 'error', text: string }
  const [sendingToChat, setSendingToChat] = useState(false);
  strokesByIdRef.current = strokesById;
  toolModeRef.current = toolMode;

  useEffect(() => {
    if (!isControlled) return;
    const nextList = Array.isArray(controlledPreview?.items) ? controlledPreview.items : [];
    const requested = controlledPreview?.activeId || null;
    if (requested && nextList.some((item) => item.id === requested)) {
      setControlledActiveId(requested);
    } else {
      setControlledActiveId(nextList[0]?.id || null);
    }
  }, [isControlled, controlledPreview?.activeId, controlledPreview?.items]);

  useEffect(() => {
    if (isControlled) return;
    if (!fp.open) setNestedSlotPreview(null);
  }, [isControlled, fp.open]);

  useEffect(() => {
    if (isControlled) return;
    setNestedSlotPreview(null);
  }, [isControlled, activeItemId]);

  const selectActiveId = useCallback((id) => {
    if (!id) return;
    if (isControlled) {
      setControlledActiveId(id);
    } else {
      store.setFullscreenActiveId(id);
    }
  }, [isControlled, store]);

  useEffect(() => {
    mountedRef.current = true;
    if (!isControlled) resumePendingGenerations({ store });
    return () => {
      mountedRef.current = false;
    };
  }, [isControlled, store]);

  const tr = useCallback((key, fallback) => {
    const val = typeof t === 'function' ? t(key) : '';
    return val && val !== key ? val : fallback;
  }, [t]);

  const currentStrokes = useMemo(
    () => (activeItemId && Array.isArray(strokesById[activeItemId]) ? strokesById[activeItemId] : []),
    [strokesById, activeItemId],
  );

  const annotations = !isSlotPreview && !isAudio && activeItemId ? store.getAnnotations(activeItemId) : [];
  const savedAnnotations = useMemo(
    () => annotations.filter((a) => a.status === 'saved'),
    [annotations],
  );
  const videoFrameNotes = useMemo(
    () => (activeItemId && isVideo && !isSlotPreview && typeof store.getVideoFrameNotes === 'function'
      ? store.getVideoFrameNotes(activeItemId)
      : []),
    [activeItemId, isVideo, isSlotPreview, store, state.videoFrameNotesById],
  );

  useEffect(() => {
    if (!fp.open) return;
    if (!isControlled) resumePendingGenerations({ store });
    injectMediaViewerStyles();
    injectFullscreenPreviewStyles();
  }, [fp.open, isControlled, store]);

  // 打开时记录当前焦点并聚焦关闭按钮，关闭时恢复原焦点
  useEffect(() => {
    if (!fp.open) return undefined;
    openEpochRef.current += 1;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();
    setToolMode('view');
    setZoomMenuOpen(false);
    setZoomScale(1);
    setZoomMode('fit');
    setPanOffset({ x: 0, y: 0 });
    setOpenPinId(null);
    setDraftText('');
    setStrokesById({});
    setActiveStroke(null);
    setStageMediaError(false);
    return () => {
      openEpochRef.current += 1;
      const target = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (target && typeof target.focus === 'function' && target.isConnected) {
        target.focus();
      }
    };
  }, [fp.open]);

  useEffect(() => {
    setStageMediaError(false);
    setOpenPinId(null);
    setDraftText('');
    setToolMode('view');
    setZoomMenuOpen(false);
    setZoomScale(1);
    setZoomMode('fit');
    setPanOffset({ x: 0, y: 0 });
    setVideoPlaying(false);
    setVideoCurrentTime(0);
    setVideoDuration(Number(activeItem?.durationSec) || 0);
    setAudioDuration(Number(activeItem?.durationSec) || 0);
    setVideoNoteDraft('');
    setFreezeError('');
    setSendFeedback(null);
  }, [activeItemId, activeItem?.url, activeItem?.durationSec]);

  useEffect(() => {
    if (!allowZoom) {
      setZoomMenuOpen(false);
      setZoomScale(1);
      setZoomMode('fit');
      setPanOffset({ x: 0, y: 0 });
    }
  }, [allowZoom]);

  const pauseVideoIfPlaying = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    try {
      if (!vid.paused) vid.pause();
    } catch (err) {
      console.debug('[FullscreenPreview] video pause skipped:', err);
    }
    setVideoPlaying(false);
  }, []);

  const pauseAudioIfPlaying = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    try {
      if (!audio.paused) audio.pause();
    } catch (err) {
      console.debug('[FullscreenPreview] audio pause skipped:', err);
    }
  }, []);

  useEffect(() => {
    const vid = videoRef.current;
    const audio = audioRef.current;
    return () => {
      try {
        if (vid && !vid.paused) vid.pause();
      } catch (err) {
        console.debug('[FullscreenPreview] video pause skipped:', err);
      }
      try {
        if (audio && !audio.paused) audio.pause();
      } catch (err) {
        console.debug('[FullscreenPreview] audio pause skipped:', err);
      }
      setVideoPlaying(false);
    };
  }, [activeItemId, activeItem?.url, stageRetryTick]);

  const handleClose = useCallback(() => {
    pauseVideoIfPlaying();
    pauseAudioIfPlaying();
    if (isControlled) {
      onClose?.();
      return;
    }
    store.setAnnotating(false);
    store.closeFullscreenPreview();
  }, [pauseVideoIfPlaying, pauseAudioIfPlaying, isControlled, onClose, store]);

  const setModeExclusive = useCallback((nextMode) => {
    const resolved = toolMode === nextMode ? 'view' : nextMode;
    if (isVideo && (resolved === 'annotate' || resolved === 'comment')) {
      pauseVideoIfPlaying();
    }
    setToolMode(resolved);
    store.setAnnotating(resolved === 'comment');
    if (resolved !== 'comment' && activeItemId) {
      store.cancelDraftAnnotation(activeItemId);
      setDraftText('');
    }
  }, [toolMode, isVideo, pauseVideoIfPlaying, store, activeItemId]);

  const handleUndoStroke = useCallback(() => {
    if (!activeItemId) return;
    setStrokesById((prev) => {
      const list = prev[activeItemId] || [];
      if (list.length === 0) return prev;
      return { ...prev, [activeItemId]: list.slice(0, -1) };
    });
    setCanvasRevision((v) => v + 1);
  }, [activeItemId]);

  const handleClearStrokes = useCallback(() => {
    if (!activeItemId) return;
    setStrokesById((prev) => ({ ...prev, [activeItemId]: [] }));
    setCanvasRevision((v) => v + 1);
  }, [activeItemId]);

  const handleResetZoom = useCallback(() => {
    setZoomMode('fit');
    setZoomScale(1);
    setPanOffset({ x: 0, y: 0 });
    if (!isControlled) store.setZoom(100);
  }, [isControlled, store]);

  const handleSelectZoom = useCallback((preset) => {
    setZoomMode(preset.id);
    setZoomScale(preset.scale);
    if (preset.id === 'fit') setPanOffset({ x: 0, y: 0 });
    if (!isControlled) store.setZoom(Math.round(preset.scale * 100));
    setZoomMenuOpen(false);
  }, [isControlled, store]);

  // 缩放菜单点击外部关闭
  useEffect(() => {
    if (!zoomMenuOpen) return undefined;
    const onPointerDown = (event) => {
      if (zoomWrapRef.current && !zoomWrapRef.current.contains(event.target)) {
        setZoomMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [zoomMenuOpen]);

  // Escape 逐级退出、Cmd/Ctrl+Z 撤销笔画、方向键切换版本
  useEffect(() => {
    if (!fp.open) return undefined;
    const onKeyDown = (event) => {
      if (nestedSlotPreview) return;
      if (event.defaultPrevented) return;
      if (!isSlotPreview && !isAudio && (event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && toolMode === 'annotate') {
        if (!isEditableElement(event.target)) {
          event.preventDefault();
          handleUndoStroke();
        }
        return;
      }
      if (event.key === 'Escape') {
        if (!isSlotPreview && overlayRef.current?.querySelector('.omx-fp-composer-dock [role="dialog"], .omx-fp-composer-dock [role="menu"]')) {
          return;
        }
        const hasDraft = !isSlotPreview && !isAudio && annotations.some((a) => a.status === 'draft');
        event.preventDefault();
        event.stopPropagation();
        if (hasDraft && activeItemId) {
          store.cancelDraftAnnotation(activeItemId);
          setDraftText('');
          return;
        }
        if (!isSlotPreview && openPinId) {
          setOpenPinId(null);
          return;
        }
        if (!isSlotPreview && toolMode !== 'view') {
          setToolMode('view');
          store.setAnnotating(false);
          return;
        }
        if (zoomMenuOpen) {
          setZoomMenuOpen(false);
          return;
        }
        handleClose();
        return;
      }
      if (
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown')
        && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
        && !isEditableElement(event.target)
        && items.length > 1
      ) {
        const idx = items.findIndex((item) => item.id === activeItemId);
        const delta = (event.key === 'ArrowRight' || event.key === 'ArrowDown') ? 1 : -1;
        const nextIdx = idx < 0 ? 0 : (idx + delta + items.length) % items.length;
        if (nextIdx !== idx) {
          event.preventDefault();
          selectActiveId(items[nextIdx].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fp.open, nestedSlotPreview, isSlotPreview, isAudio, toolMode, zoomMenuOpen, openPinId, annotations, activeItemId, items, store, selectActiveId, handleClose, handleUndoStroke]);

  // 同步重绘 Canvas 标注层
  const redrawCanvas = useCallback(() => {
    if (isSlotPreview || isAudio) return;
    const canvas = canvasRef.current;
    const mediaEl = activeMediaRef.current;
    if (!canvas || !mediaEl) return;
    const rect = mediaEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1;
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    const all = activeStroke ? [...currentStrokes, activeStroke] : currentStrokes;
    renderStrokesToContext(ctx, rect.width, rect.height, all);
  }, [isSlotPreview, isAudio, activeMediaRef, currentStrokes, activeStroke]);

  useLayoutEffect(() => {
    redrawCanvas();
  }, [redrawCanvas, canvasRevision, zoomScale, activeItemId, activeItem?.url, isVideo]);

  useEffect(() => {
    const mediaEl = activeMediaRef.current;
    if (!fp.open || isSlotPreview || isAudio || typeof ResizeObserver === 'undefined' || !mediaEl) return undefined;
    const observer = new ResizeObserver(() => redrawCanvas());
    observer.observe(mediaEl);
    return () => observer.disconnect();
  }, [fp.open, isSlotPreview, isAudio, activeMediaRef, activeItemId, activeItem?.status, activeItem?.url, isVideo, redrawCanvas]);

  useEffect(() => {
    const onMouseUp = () => setIsDragging(false);
    window.addEventListener('mouseup', onMouseUp);
    return () => window.removeEventListener('mouseup', onMouseUp);
  }, []);

  // 计算当前绑定到输入框 Slot 1 的参考图（有画笔标注时实时尝试合成；跨域降级为原图 + 归一化坐标提示）
  const compositeResult = useMemo(() => {
    if (isSlotPreview || isAudio || isVideo || !fp.open || !activeItem?.url || activeItem.status !== 'completed' || currentStrokes.length === 0) {
      return { dataUrl: null, mime: null, fallbackHint: '', tainted: false };
    }
    return compositeAnnotatedImage(imageRef.current, currentStrokes);
  }, [isSlotPreview, isAudio, isVideo, fp.open, activeItem?.url, activeItem?.status, currentStrokes, canvasRevision]);

  const pinnedPreviewAsset = useMemo(() => {
    if (isSlotPreview || isAudio || !activeItem?.url || activeItem.status === 'generating' || activeItem.status === 'failed') {
      return null;
    }
    if (compositeResult.dataUrl) {
      return {
        id: `${activeItem.id}-annotated-${canvasRevision}`,
        name: formatDisplayTitle(activeItem.title, '已标注图片'),
        url: compositeResult.dataUrl,
        mime: compositeResult.mime || 'image/png',
        markBadge: undefined,
      };
    }
    return {
      id: activeItem.id,
      name: formatDisplayTitle(activeItem.title, '当前原图'),
      url: activeItem.url,
      ...(activeItem.mime ? { mime: activeItem.mime } : {}),
      ...(activeItem.localPath ? { localPath: activeItem.localPath } : {}),
      markBadge: undefined,
    };
  }, [isSlotPreview, isAudio, activeItem, compositeResult, canvasRevision, currentStrokes.length]);

  const handleStageWheel = useCallback((event) => {
    if (!allowZoom) return;
    if (event.target.closest?.('.omx-fp-rail')) return;
    event.preventDefault();
    const factor = event.ctrlKey ? 0.04 : 0.0015;
    const delta = -event.deltaY * factor;
    setZoomScale((prev) => {
      const next = Math.min(Math.max(prev * (1 + delta), 0.25), 5);
      setZoomMode('custom');
      if (!isControlled) store.setZoom(Math.round(next * 100));
      return next;
    });
  }, [allowZoom, isControlled, store]);

  useEffect(() => {
    if (!fp.open) return undefined;
    const stage = stageRef.current;
    if (!stage) return undefined;
    stage.addEventListener('wheel', handleStageWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleStageWheel);
  }, [fp.open, handleStageWheel]);

  const handleStageMouseDown = useCallback((event) => {
    pointerDraggedRef.current = false;
    if (!allowZoom || event.button !== 0 || toolMode !== 'view') return;
    if (event.target.closest?.('.omx-fp-rail, .omx-fp-pin, .omx-fp-comment-popover, button')) return;
    if (zoomScale <= 1.02) return;
    setIsDragging(true);
    dragStartRef.current = { x: event.clientX - panOffset.x, y: event.clientY - panOffset.y };
  }, [allowZoom, toolMode, zoomScale, panOffset]);

  const handleStageMouseMove = useCallback((event) => {
    if (!isDragging) return;
    pointerDraggedRef.current = true;
    setPanOffset({
      x: event.clientX - dragStartRef.current.x,
      y: event.clientY - dragStartRef.current.y,
    });
  }, [isDragging]);

  const handleStageBackdropClick = useCallback((event) => {
    if (pointerDraggedRef.current) {
      pointerDraggedRef.current = false;
      return;
    }
    if (toolMode !== 'view') return;
    if (event.target === event.currentTarget) {
      handleClose();
    }
  }, [toolMode, handleClose]);

  const handleImageDoubleClick = useCallback(() => {
    if (!allowZoom || toolMode !== 'view') return;
    if (Math.abs(zoomScale - 1) < 0.08) {
      setZoomScale(1.5);
      setZoomMode('150');
      if (!isControlled) store.setZoom(150);
    } else {
      handleResetZoom();
    }
  }, [allowZoom, toolMode, zoomScale, isControlled, store, handleResetZoom]);

  const handleImageClick = useCallback((event) => {
    if (toolMode !== 'comment' || !activeItemId) return;
    event.stopPropagation();
    if (isVideo) pauseVideoIfPlaying();
    const mediaEl = activeMediaRef.current;
    if (!mediaEl) return;
    const rect = mediaEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const xPercent = ((event.clientX - rect.left) / rect.width) * 100;
    const yPercent = ((event.clientY - rect.top) / rect.height) * 100;
    if (xPercent < 0 || xPercent > 100 || yPercent < 0 || yPercent > 100) return;
    store.addDraftAnnotation(activeItemId, { xPercent, yPercent });
    setDraftText('');
    setOpenPinId(null);
  }, [toolMode, activeItemId, isVideo, pauseVideoIfPlaying, activeMediaRef, store]);

  const handleCanvasPointerDown = useCallback((event) => {
    if (toolMode !== 'annotate' || !activeItemId) return;
    event.preventDefault();
    event.stopPropagation();
    if (isVideo) pauseVideoIfPlaying();
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return;
    const pt = {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
    strokeItemIdRef.current = activeItemId;
    setActiveStroke({
      kind: drawKind,
      color: brushColor,
      strokeWidth: 3,
      points: drawKind === 'rect' ? [pt, pt] : [pt],
    });
    canvasRef.current?.setPointerCapture?.(event.pointerId);
  }, [toolMode, activeItemId, drawKind, brushColor]);

  const handleCanvasPointerMove = useCallback((event) => {
    if (!activeStroke) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return;
    const pt = {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
    setActiveStroke((prev) => {
      if (!prev) return null;
      return prev.kind === 'rect'
        ? { ...prev, points: [prev.points[0], pt] }
        : { ...prev, points: [...prev.points, pt] };
    });
  }, [activeStroke]);

  const handleCanvasPointerUp = useCallback(() => {
    const targetItemId = strokeItemIdRef.current || activeItemId;
    strokeItemIdRef.current = null;
    if (!activeStroke || !targetItemId) return;
    const finished = activeStroke;
    setActiveStroke(null);
    setStrokesById((prev) => ({
      ...prev,
      [targetItemId]: [...(prev[targetItemId] || []), finished],
    }));
    setCanvasRevision((v) => v + 1);
  }, [activeStroke, activeItemId]);

  const handleOpenExternal = useCallback(() => {
    const safeUrl = getSafeExternalUrl(activeItem?.url);
    if (safeUrl) window.open(safeUrl, '_blank', 'noopener,noreferrer');
  }, [activeItem?.url]);

  const handleDownload = useCallback(() => {
    const safeUrl = getSafeDownloadUrl(activeItem?.url);
    if (!safeUrl) return;
    const fallbackName = isAudio ? 'audio-export.mp3' : (isVideo ? 'video-export.mp4' : 'image-export.png');
    const anchor = document.createElement('a');
    anchor.href = safeUrl;
    anchor.download = formatDisplayTitle(activeItem?.title, fallbackName);
    anchor.click();
  }, [activeItem, isAudio, isVideo]);

  const handleOpenInMediaTab = useCallback(() => {
    if (activeItem?.url && activeItem.status !== 'generating' && activeItem.status !== 'failed') {
      const saved = store.addMedia({
        id: activeItem.id,
        url: activeItem.url,
        type: isVideo ? 'video' : 'image',
        title: activeItem.title || '',
        sessionId: fp.sessionId || activeItem.sessionId || undefined,
      });
      store.setActiveId(saved.id);
    }
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined;
    const openFn = wb?.openWorkbench || wb?.open;
    if (typeof openFn === 'function') {
      void openFn.call(wb, { tabId: MEDIA_VIEWER_TAB_ID, focus: 'split' });
    }
    handleClose();
  }, [activeItem, isVideo, fp.sessionId, store, handleClose]);

  const handleTogglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      Promise.resolve(vid.play()).then(() => setVideoPlaying(true)).catch((err) => {
        console.warn('[FullscreenPreview] video play failed:', err);
        setFreezeError('无法播放当前视频，请检查视频地址或格式');
      });
    } else {
      pauseVideoIfPlaying();
    }
  }, [pauseVideoIfPlaying]);

  const handleSeekVideo = useCallback((targetSec) => {
    const vid = videoRef.current;
    if (!vid) return;
    const safe = Number.isFinite(Number(targetSec)) && Number(targetSec) >= 0 ? Number(targetSec) : 0;
    try {
      vid.currentTime = safe;
      setVideoCurrentTime(safe);
    } catch (err) {
      console.warn('[FullscreenPreview] video seek failed:', err);
    }
  }, []);

  const handleFreezeCurrentFrame = useCallback(() => {
    if (!isVideo || !activeItemId) return;
    pauseVideoIfPlaying();
    setFreezeError('');
    setSendFeedback(null);
    const vid = videoRef.current;
    const ts = Number.isFinite(vid?.currentTime) ? vid.currentTime : videoCurrentTime;
    const comp = compositeAnnotatedVideoFrame(vid, currentStrokes, savedAnnotations, { timestampSec: ts });
    const added = store.addVideoFrameNote(activeItemId, {
      timestampSec: ts,
      timecode: formatVideoTimecode(ts),
      strokes: currentStrokes.map((s) => ({ ...s, points: [...(s.points || [])] })),
      pins: savedAnnotations.map((a) => ({
        index: a.index,
        xPercent: a.xPercent,
        yPercent: a.yPercent,
        text: a.text,
      })),
      comment: videoNoteDraft.trim() || savedAnnotations.map((a) => a.text).filter(Boolean).join('；'),
      snapshotDataUrl: comp.dataUrl,
      snapshotMime: comp.mime,
      tainted: comp.tainted,
      fallbackHint: comp.fallbackHint,
    });
    if (!added?.ok) {
      setFreezeError(added?.error || '定格当前帧失败');
      return;
    }
    setVideoNoteDraft('');
    setStrokesById((prev) => ({ ...prev, [activeItemId]: [] }));
    store.clearAnnotations(activeItemId);
    setCanvasRevision((v) => v + 1);
    if (comp.tainted) {
      setSendFeedback({ kind: 'warn', text: '外链视频无法导出像素，已保存时间码与相对坐标' });
    }
  }, [isVideo, activeItemId, pauseVideoIfPlaying, videoCurrentTime, currentStrokes, savedAnnotations, store, videoNoteDraft]);

  const handleSendToChat = useCallback(async () => {
    if (sendingToChat || !activeItemId) return;
    setSendingToChat(true);
    setSendFeedback(null);
    try {
      const targetSessionId = fp.sessionId || activeItem?.sessionId || null;
      let notesToSend = videoFrameNotes;
      if (isVideo && notesToSend.length === 0 && (currentStrokes.length > 0 || savedAnnotations.length > 0 || videoNoteDraft.trim())) {
        pauseVideoIfPlaying();
        const ts = Number.isFinite(videoRef.current?.currentTime) ? videoRef.current.currentTime : videoCurrentTime;
        const comp = compositeAnnotatedVideoFrame(videoRef.current, currentStrokes, savedAnnotations, { timestampSec: ts });
        const draftNote = {
          id: `vf_inline_${Date.now()}`,
          mediaId: activeItemId,
          timestampSec: ts,
          timecode: formatVideoTimecode(ts),
          strokes: currentStrokes,
          pins: savedAnnotations,
          comment: videoNoteDraft.trim() || savedAnnotations.map((a) => a.text).filter(Boolean).join('；'),
          snapshotDataUrl: comp.dataUrl,
          snapshotMime: comp.mime,
          tainted: comp.tainted,
          fallbackHint: comp.fallbackHint,
        };
        notesToSend = [draftNote];
      }
      const res = await sendNotesToChat({
        windowObj: typeof window !== 'undefined' ? window : null,
        sessionId: targetSessionId,
        mediaType: isVideo ? 'video' : 'image',
        title: displayTitle,
        frameNotes: notesToSend,
        imageComposite: isVideo ? null : compositeResult,
        imageStrokes: isVideo ? [] : currentStrokes,
        imagePins: isVideo ? [] : savedAnnotations,
      });
      if (!res?.ok) {
        setSendFeedback({ kind: 'error', text: res?.error || '回传到对话失败' });
        return;
      }
      if (isVideo && typeof store.clearVideoFrameNotes === 'function') {
        store.clearVideoFrameNotes(activeItemId);
      }
      handleClose();
    } finally {
      setSendingToChat(false);
    }
  }, [sendingToChat, activeItemId, fp.sessionId, activeItem?.sessionId, videoFrameNotes, isVideo, currentStrokes, savedAnnotations, videoNoteDraft, pauseVideoIfPlaying, videoCurrentTime, compositeResult, store, handleClose]);

  const handleRetryFailure = useCallback((item) => {
    if (!item?.id || !canRetryGeneration(item) || retryingIds.has(item.id)) return;
    setRetryingIds((prev) => new Set(prev).add(item.id));
    Promise.resolve(runGenerationTask(item.id, { store })).finally(() => {
      setRetryingIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    });
  }, [retryingIds, store]);

  const handleDirectSubmit = useCallback(async (payload) => {
    const sessionId = fp.sessionId || activeItem?.sessionId || undefined;
    const submittedItemId = activeItemId;
    const submittedSet = new Set(submittedItemId ? (strokesByIdRef.current[submittedItemId] || []) : []);
    const epoch = openEpochRef.current;
    const result = await submitDirectMediaGeneration({
      store,
      sessionId,
      payload,
      appendToFullscreen: true,
    });
    if (!mountedRef.current || openEpochRef.current !== epoch) {
      return result;
    }
    if (result?.ok && !result.allFailed && submittedItemId && submittedSet.size > 0) {
      const currentList = strokesByIdRef.current[submittedItemId] || [];
      const remaining = currentList.filter((stroke) => !submittedSet.has(stroke));
      setStrokesById((prev) => {
        const prevList = prev[submittedItemId] || [];
        const nextList = prevList.filter((stroke) => !submittedSet.has(stroke));
        if (nextList.length === prevList.length) return prev;
        return { ...prev, [submittedItemId]: nextList };
      });
      setCanvasRevision((v) => v + 1);
      if (remaining.length === 0 && toolModeRef.current === 'annotate') {
        setToolMode('view');
        store.setAnnotating(false);
      }
    }
    return result;
  }, [store, fp.sessionId, activeItem?.sessionId, activeItemId]);

  if (!fp.open || typeof document === 'undefined' || !document.body) {
    return null;
  }

  const isCompletedImage = Boolean(activeItem?.url) && activeItem?.status !== 'generating' && activeItem?.status !== 'failed' && !stageMediaError;
  const zoomLabel = zoomMode === 'fit'
    ? tr('mediaViewer.fullscreen.fitWindow', '适应窗口')
    : `${Math.round(zoomScale * 100)}%`;
  const viewModified = zoomMode !== 'fit' || Math.abs(zoomScale - 1) >= 0.04 || Math.abs(panOffset.x) >= 2 || Math.abs(panOffset.y) >= 2;
  const hasRail = items.length > 1;
  const activeSafeUrl = getSafeExternalUrl(activeItem?.url);
  const activeDownloadUrl = getSafeDownloadUrl(activeItem?.url);
  const displayTitle = formatDisplayTitle(
    activeItem?.title,
    isAudio ? tr('title.audio', '音频') : (isVideo ? tr('title.video', '视频') : tr('title.image', '图片')),
  );
  const dialogAriaLabel = isAudio
    ? tr('mediaViewer.fullscreen.audioDialog', '全屏音频预览')
    : (isVideo
      ? (isSlotPreview ? tr('mediaViewer.fullscreen.videoPreviewDialog', '全屏视频预览') : tr('mediaViewer.fullscreen.videoDialog', '全屏视频批注预览'))
      : tr('mediaViewer.fullscreen.dialog', '全屏图片预览'));
  const downloadLabel = isAudio
    ? tr('mediaViewer.fullscreen.downloadAudio', '下载音频')
    : (isVideo
      ? tr('mediaViewer.fullscreen.downloadVideo', '下载视频')
      : tr('mediaViewer.fullscreen.download', '下载原图'));
  const effectiveAudioDuration = formatMediaDuration(audioDuration || activeItem?.durationSec);
  const effectiveSrc = stageRetryTick > 0 && activeItem?.url && !activeItem.url.startsWith('blob:') && !activeItem.url.startsWith('data:')
    ? `${activeItem.url}${activeItem.url.includes('?') ? '&' : '?'}r=${stageRetryTick}`
    : activeItem?.url;
  const isExternalHttpUrl = Boolean(
    effectiveSrc
    && /^https?:\/\//i.test(effectiveSrc)
    && (typeof window === 'undefined' || !effectiveSrc.startsWith(window.location.origin)),
  );
  const hasSendablePayload = isVideo
    ? (videoFrameNotes.length > 0 || currentStrokes.length > 0 || savedAnnotations.length > 0 || Boolean(videoNoteDraft.trim()))
    : (currentStrokes.length > 0 || savedAnnotations.length > 0);
  const sendBtnLabel = isVideo && videoFrameNotes.length > 0
    ? `${tr('mediaViewer.fullscreen.sendToChat', '回传到对话')} (${videoFrameNotes.length} 帧)`
    : tr('mediaViewer.fullscreen.sendToChat', '回传到对话');

  const overlayNode = (
    <div
      ref={overlayRef}
      className={`omx-fp-overlay${isControlled ? ' omx-fp-overlay--nested' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={dialogAriaLabel}
      data-tool-mode={toolMode}
      data-source={fp.source || 'viewer'}
      data-preview-only={isSlotPreview ? 'true' : 'false'}
      data-media-type={isAudio ? 'audio' : (isVideo ? 'video' : 'image')}
    >
      <header className="omx-fp-topbar">
        <div className="omx-fp-title-group">
          <div className="omx-fp-doc-pill" title={displayTitle}>
            {isAudio ? MEDIA_KIND_ICONS.audio : (isVideo ? MEDIA_KIND_ICONS.video : MEDIA_KIND_ICONS.image)}
            <span className="omx-fp-doc-name">{displayTitle}</span>
          </div>
        </div>

        <div className="omx-fp-top-actions">
          {allowZoom ? (
            <div className="omx-fp-zoom-wrap" ref={zoomWrapRef}>
              <button // exempt-ui01: 全屏预览顶部胶囊缩放下拉触发器
                type="button"
                className="omx-fp-pill-btn"
                aria-haspopup="menu"
                aria-expanded={zoomMenuOpen}
                aria-label={tr('mediaViewer.fullscreen.zoom', '缩放比例')}
                onClick={() => setZoomMenuOpen((prev) => !prev)}
              >
                <span>{zoomLabel}</span>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
              {zoomMenuOpen ? (
                <div className="omx-fp-zoom-menu" role="menu">
                  {ZOOM_PRESETS.map((preset) => (
                    <button // exempt-ui01: 缩放菜单选项
                      key={preset.id}
                      type="button"
                      role="menuitem"
                      className={`omx-fp-zoom-item${zoomMode === preset.id ? ' is-active' : ''}`}
                      onClick={() => handleSelectZoom(preset)}
                    >
                      {preset.id === 'fit' ? tr('mediaViewer.fullscreen.fitWindow', '适应窗口') : preset.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <button // exempt-ui01: 全屏预览打开原图胶囊按钮
            type="button"
            className="omx-fp-pill-btn"
            disabled={!activeSafeUrl}
            aria-label={tr('mediaViewer.fullscreen.openOriginal', '打开')}
            onClick={handleOpenExternal}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
              <path d="M15 3h6v6" />
              <path d="M10 14 21 3" />
            </svg>
            <span className="omx-fp-pill-label">{tr('mediaViewer.fullscreen.openOriginal', '打开')}</span>
          </button>

          <button // exempt-ui01: 全屏预览下载图标按钮
            type="button"
            className="omx-fp-icon-btn"
            disabled={!activeDownloadUrl}
            title={downloadLabel}
            aria-label={downloadLabel}
            onClick={handleDownload}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <path d="m7 10 5 5 5-5" />
              <path d="M12 15V3" />
            </svg>
          </button>

          {!isSlotPreview && !isAudio ? (
            <button // exempt-ui01: 在图像生成面板打开图标按钮
              type="button"
              className="omx-fp-icon-btn"
              title={tr('mediaViewer.fullscreen.openInTab', '在图像生成面板打开')}
              aria-label={tr('mediaViewer.fullscreen.openInTab', '在图像生成面板打开')}
              onClick={handleOpenInMediaTab}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <path d="M15 3v18" />
              </svg>
            </button>
          ) : null}

          <button // exempt-ui01: 全屏预览关闭按钮
            ref={closeBtnRef}
            type="button"
            className="omx-fp-icon-btn"
            title={tr('action.close', '关闭')}
            aria-label={tr('action.close', '关闭')}
            onClick={handleClose}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      </header>

      <div
        ref={stageRef}
        className="omx-fp-stage"
        data-has-rail={hasRail ? 'true' : 'false'}
        onMouseDown={handleStageMouseDown}
        onMouseMove={handleStageMouseMove}
        onMouseUp={() => setIsDragging(false)}
        onClick={handleStageBackdropClick}
      >
        {hasRail ? (
          <div className="omx-fp-rail" role="tablist" aria-label={tr('mediaViewer.fullscreen.versions', '版本与图集')}>
            {items.map((item) => {
              const selected = item.id === activeItemId;
              if (item.status === 'generating') {
                return (
                  <button // exempt-ui01: 缩略图条生成中项
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-label={item.title || '生成中'}
                    className={`omx-fp-thumb${selected ? ' is-active' : ''}`}
                    onClick={(e) => { e.stopPropagation(); selectActiveId(item.id); }}
                  >
                    <GeneratingStateCard />
                  </button>
                );
              }
              if (item.status === 'failed') {
                return (
                  <button // exempt-ui01: 缩略图条失败项
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-label={item.failure?.reason || '生成失败'}
                    className={`omx-fp-thumb omx-fp-thumb--failed${selected ? ' is-active' : ''}`}
                    onClick={(e) => { e.stopPropagation(); selectActiveId(item.id); }}
                  >
                    失败
                  </button>
                );
              }
              const thumbIsAudio = item.type === 'audio';
              const thumbIsVideo = item.type === 'video';
              const thumbAriaLabel = item.title || (thumbIsAudio ? '切换音频' : (thumbIsVideo ? '切换视频' : '切换图片'));
              return (
                <button // exempt-ui01: 缩略图条媒体切换按钮
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-label={thumbAriaLabel}
                  className={`omx-fp-thumb${selected ? ' is-active' : ''}`}
                  onClick={(e) => { e.stopPropagation(); selectActiveId(item.id); }}
                >
                  {thumbIsAudio ? (
                    <span className="omx-fp-thumb-audio" aria-hidden="true">
                      {MEDIA_KIND_ICONS.audio}
                    </span>
                  ) : thumbIsVideo ? (
                    <>
                      {item.posterUrl ? (
                        <img src={item.posterUrl} alt={item.title || '视频缩略图'} />
                      ) : (
                        <video className="omx-fp-thumb-video" src={item.url} muted playsInline preload="metadata" />
                      )}
                      <span className="omx-fp-thumb-kind" aria-hidden="true">
                        <svg width="8" height="8" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                          <polygon points="3,1.5 10.5,6 3,10.5" />
                        </svg>
                      </span>
                    </>
                  ) : (
                    <img src={item.url} alt={item.title || '缩略图'} />
                  )}
                </button>
              );
            })}
          </div>
        ) : null}

        <div
          className="omx-fp-media-shell"
          style={allowZoom ? {
            transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoomScale})`,
            cursor: isDragging ? 'grabbing' : (toolMode === 'view' && zoomScale > 1.02 ? 'grab' : 'default'),
          } : undefined}
        >
          {activeItem?.status === 'generating' ? (
            <div className="omx-fp-generating-card">
              <GeneratingStateCard />
            </div>
          ) : activeItem?.status === 'failed' ? (
            <div className="omx-fp-failure-card">
              <p className="omx-fp-failure-reason">{activeItem.failure?.reason || '生成失败，请稍后重试'}</p>
              {canRetryGeneration(activeItem) ? (
                <button // exempt-ui01: 失败任务重试按钮
                  type="button"
                  className="omx-fp-pill-btn"
                  disabled={retryingIds.has(activeItem.id)}
                  onClick={() => handleRetryFailure(activeItem)}
                >
                  {tr('state.retry', '重试')}
                </button>
              ) : null}
            </div>
          ) : stageMediaError || !activeItem?.url ? (
            <div className="omx-fp-failure-card">
              <p className="omx-fp-failure-reason">{tr('state.loadFailed', '加载失败，点击重试')}</p>
              <button // exempt-ui01: 预览加载失败重试按钮
                type="button"
                className="omx-fp-pill-btn"
                onClick={() => {
                  setStageMediaError(false);
                  setStageRetryTick((v) => v + 1);
                }}
              >
                {tr('mediaViewer.fullscreen.reload', '重新加载')}
              </button>
            </div>
          ) : isAudio ? (
            <div className="omx-fp-audio-card" onClick={(e) => e.stopPropagation()}>
              <span className="omx-fp-audio-icon" aria-hidden="true">
                {AUDIO_HERO_ICON}
              </span>
              <p className="omx-fp-audio-title" title={displayTitle}>{displayTitle}</p>
              {effectiveAudioDuration ? (
                <p className="omx-fp-audio-meta">{effectiveAudioDuration}</p>
              ) : null}
              <audio
                key={`${activeItemId}-${stageRetryTick}`}
                ref={audioRef}
                className="omx-fp-audio"
                src={effectiveSrc}
                controls
                preload="metadata"
                aria-label={displayTitle}
                onLoadedMetadata={(e) => {
                  const dur = e.currentTarget.duration;
                  if (Number.isFinite(dur) && dur > 0) setAudioDuration(dur);
                }}
                onError={() => setStageMediaError(true)}
              />
            </div>
          ) : (
            <div className="omx-fp-image-frame">
              {isVideo ? (
                <video
                  key={`${activeItemId}-${stageRetryTick}`}
                  ref={videoRef}
                  className={`omx-fp-video${!isSlotPreview && toolMode === 'comment' ? ' is-commenting' : ''}`}
                  src={effectiveSrc}
                  poster={activeItem.posterUrl || undefined}
                  crossOrigin={!isSlotPreview && isExternalHttpUrl ? 'anonymous' : undefined}
                  controls={isSlotPreview}
                  preload="metadata"
                  playsInline
                  onLoadedMetadata={(e) => {
                    const dur = e.currentTarget.duration;
                    if (Number.isFinite(dur) && dur > 0) setVideoDuration(dur);
                    if (!isSlotPreview) redrawCanvas();
                  }}
                  onTimeUpdate={(e) => setVideoCurrentTime(e.currentTarget.currentTime)}
                  onPlay={() => setVideoPlaying(true)}
                  onPause={() => setVideoPlaying(false)}
                  onEnded={() => setVideoPlaying(false)}
                  onError={() => setStageMediaError(true)}
                  onClick={isSlotPreview ? undefined : handleImageClick}
                />
              ) : (
                <img
                  key={`${activeItemId}-${stageRetryTick}`}
                  ref={imageRef}
                  className={`omx-fp-image${!isSlotPreview && toolMode === 'comment' ? ' is-commenting' : ''}`}
                  src={effectiveSrc}
                  alt={activeItem.title || tr('title.image', '图片')}
                  onLoad={isSlotPreview ? undefined : redrawCanvas}
                  onError={() => setStageMediaError(true)}
                  onDoubleClick={handleImageDoubleClick}
                  onClick={isSlotPreview ? undefined : handleImageClick}
                />
              )}
              {!isSlotPreview ? (
                <>
                  <canvas
                    ref={canvasRef}
                    className={`omx-fp-canvas${toolMode === 'annotate' ? ' is-drawing' : ''}`}
                    onPointerDown={handleCanvasPointerDown}
                    onPointerMove={handleCanvasPointerMove}
                    onPointerUp={handleCanvasPointerUp}
                    onPointerCancel={handleCanvasPointerUp}
                  />

                  {annotations.map((ann) => {
                    if (ann.status === 'draft') {
                      const nearRight = ann.xPercent > 65;
                      return (
                        <div
                          key={ann.id}
                          className="omx-fp-comment-popover"
                          style={{
                            left: `${ann.xPercent}%`,
                            top: `${ann.yPercent}%`,
                            transform: nearRight ? 'translate(-85%, -115%)' : 'translate(-15%, -115%)',
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="omx-fp-comment-badge">{ann.index}</span>
                          <input
                            className="omx-fp-comment-input"
                            autoFocus
                            placeholder={tr('mediaViewer.fullscreen.commentPlaceholder', '添加评论')}
                            value={draftText}
                            onChange={(e) => setDraftText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                store.commitAnnotation(activeItemId, ann.id, draftText);
                                setDraftText('');
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                e.stopPropagation();
                                store.cancelDraftAnnotation(activeItemId, ann.id);
                                setDraftText('');
                              }
                            }}
                          />
                          {draftText.trim() ? (
                            <button // exempt-ui01: 提交评论图标按钮
                              type="button"
                              className="omx-fp-comment-submit"
                              aria-label={tr('mediaViewer.fullscreen.commitComment', '保存评论')}
                              onClick={() => {
                                store.commitAnnotation(activeItemId, ann.id, draftText);
                                setDraftText('');
                              }}
                            >
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M12 19V5" />
                                <path d="m5 12 7-7 7 7" />
                              </svg>
                            </button>
                          ) : null}
                        </div>
                      );
                    }

                    const isOpen = openPinId === ann.id;
                    return (
                      <div
                        key={ann.id}
                        style={{ position: 'absolute', left: `${ann.xPercent}%`, top: `${ann.yPercent}%` }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button // exempt-ui01: 已保存评论标点按钮
                          type="button"
                          className="omx-fp-pin"
                          aria-label={`标记 ${ann.index}: ${ann.text}`}
                          title={`标记 ${ann.index}: ${ann.text}`}
                          onClick={() => setOpenPinId((prev) => (prev === ann.id ? null : ann.id))}
                        >
                          {ann.index}
                        </button>
                        {isOpen ? (
                          <div className="omx-fp-pin-menu" role="tooltip">
                            <span className="omx-fp-pin-text">{ann.text}</span>
                            <button // exempt-ui01: 删除单条评论按钮
                              type="button"
                              className="omx-fp-pin-delete"
                              onClick={() => {
                                store.removeAnnotation(activeItemId, ann.id);
                                setOpenPinId(null);
                              }}
                            >
                              删除
                            </button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {showBottomEditing ? (
        <div className="omx-fp-bottom">
          <div className="omx-fp-tool-pill" role="toolbar" aria-label={tr('mediaViewer.fullscreen.toolbar', '图片编辑工具')}>
            <button // exempt-ui01: 图下标注模式切换按钮
              type="button"
              className={`omx-fp-tool-btn${toolMode === 'annotate' ? ' is-active' : ''}`}
              aria-pressed={toolMode === 'annotate'}
              disabled={!isCompletedImage}
              onClick={() => setModeExclusive('annotate')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
              <span>{tr('mediaViewer.fullscreen.annotate', '标注')}</span>
            </button>

            {savedAnnotations.length > 0 ? (
              <>
                <button // exempt-ui01: 继续添加评论按钮
                  type="button"
                  className={`omx-fp-tool-btn${toolMode === 'comment' ? ' is-active' : ''}`}
                  aria-pressed={toolMode === 'comment'}
                  disabled={!isCompletedImage}
                  onClick={() => setModeExclusive('comment')}
                >
                  <span>{`已标记 ${savedAnnotations.length} 处`}</span>
                </button>
                <button // exempt-ui01: 清空全部评论按钮
                  type="button"
                  className="omx-fp-tool-btn"
                  aria-label={tr('mediaViewer.fullscreen.clearComments', '清空评论')}
                  title={tr('mediaViewer.fullscreen.clearComments', '清空评论')}
                  onClick={() => {
                    if (activeItemId) store.clearAnnotations(activeItemId);
                    setOpenPinId(null);
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                </button>
              </>
            ) : (
              <button // exempt-ui01: 图下添加评论切换按钮
                type="button"
                className={`omx-fp-tool-btn${toolMode === 'comment' ? ' is-active' : ''}`}
                aria-pressed={toolMode === 'comment'}
                disabled={!isCompletedImage}
                onClick={() => setModeExclusive('comment')}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                <span>{tr('mediaViewer.fullscreen.addComment', '添加评论')}</span>
              </button>
            )}

            {toolMode === 'annotate' ? (
              <>
                <span className="omx-fp-tool-divider" aria-hidden="true" />
                <button // exempt-ui01: 自由画笔工具按钮
                  type="button"
                  className={`omx-fp-tool-btn${drawKind === 'freehand' ? ' is-active' : ''}`}
                  aria-pressed={drawKind === 'freehand'}
                  onClick={() => setDrawKind('freehand')}
                >
                  {tr('mediaViewer.fullscreen.brush', '画笔')}
                </button>
                <button // exempt-ui01: 框选矩形工具按钮
                  type="button"
                  className={`omx-fp-tool-btn${drawKind === 'rect' ? ' is-active' : ''}`}
                  aria-pressed={drawKind === 'rect'}
                  onClick={() => setDrawKind('rect')}
                >
                  {tr('mediaViewer.fullscreen.rect', '框选')}
                </button>
                {ANNOTATION_COLORS.map((swatch) => (
                  <button // exempt-ui01: 画笔颜色选择圆点
                    key={swatch.id}
                    type="button"
                    className={`omx-fp-swatch${brushColor === swatch.value ? ' is-active' : ''}`}
                    style={{ '--fp-swatch-color': `var(${swatch.cssVar})` }}
                    aria-label={`${swatch.label}色画笔`}
                    aria-pressed={brushColor === swatch.value}
                    onClick={() => setBrushColor(swatch.value)}
                  />
                ))}
                <button // exempt-ui01: 撤销上一笔按钮
                  type="button"
                  className="omx-fp-tool-btn"
                  disabled={currentStrokes.length === 0}
                  onClick={handleUndoStroke}
                >
                  {tr('mediaViewer.fullscreen.undo', '撤销')}
                </button>
                <button // exempt-ui01: 清空全部涂鸦按钮
                  type="button"
                  className="omx-fp-tool-btn"
                  disabled={currentStrokes.length === 0}
                  onClick={handleClearStrokes}
                >
                  {tr('mediaViewer.fullscreen.clear', '清空')}
                </button>
              </>
            ) : null}

            {viewModified ? (
              <>
                <span className="omx-fp-tool-divider" aria-hidden="true" />
                <button // exempt-ui01: 还原视角按钮
                  type="button"
                  className="omx-fp-tool-btn"
                  onClick={handleResetZoom}
                >
                  {tr('mediaViewer.fullscreen.resetView', '还原视角')}
                </button>
              </>
            ) : null}

            {hasSendablePayload ? (
              <>
                <span className="omx-fp-tool-divider" aria-hidden="true" />
                <button // exempt-ui01: 批注回传主对话按钮
                  type="button"
                  className="omx-fp-pill-btn"
                  disabled={sendingToChat}
                  onClick={() => { void handleSendToChat(); }}
                >
                  {sendBtnLabel}
                </button>
              </>
            ) : null}
          </div>

          {sendFeedback ? (
            <div
              role={sendFeedback.kind === 'error' ? 'alert' : 'status'}
              className={`omx-fp-send-status--${sendFeedback.kind}`}
            >
              {sendFeedback.text}
            </div>
          ) : null}

          {isVideo && isCompletedImage ? (
            <VideoFrameTimelineBar
              playing={videoPlaying}
              currentTime={videoCurrentTime}
              duration={videoDuration}
              frameNotes={videoFrameNotes}
              noteDraft={videoNoteDraft}
              onNoteDraftChange={setVideoNoteDraft}
              onTogglePlay={handleTogglePlay}
              onSeek={handleSeekVideo}
              onFreezeFrame={handleFreezeCurrentFrame}
              onJumpToNote={(note) => {
                pauseVideoIfPlaying();
                handleSeekVideo(note.timestampSec);
              }}
              onRemoveNote={(noteId) => {
                if (activeItemId && typeof store.removeVideoFrameNote === 'function') {
                  store.removeVideoFrameNote(activeItemId, noteId);
                }
              }}
              disabled={!isCompletedImage}
              maxFrames={MAX_VIDEO_FRAME_NOTES}
              freezeError={freezeError}
            />
          ) : (
            <div className="omx-fp-composer-dock">
              <MediaViewerComposer
                variant="fullscreen-preview"
                pinnedPreviewAsset={pinnedPreviewAsset}
                activeMediaIdOverride={activeItemId}
                extraPromptHint={compositeResult.dataUrl ? '' : compositeResult.fallbackHint}
                onDirectSubmit={handleDirectSubmit}
                onPreviewSlotItems={!isControlled ? setNestedSlotPreview : undefined}
                disabled={false}
                t={t}
              />
            </div>
          )}
        </div>
      ) : null}
    </div>
  );

  return (
    <>
      {createPortal(overlayNode, document.body)}
      {!isControlled && nestedSlotPreview ? (
        <FullscreenImagePreviewDialog
          t={t}
          controlledPreview={nestedSlotPreview}
          onClose={() => setNestedSlotPreview(null)}
        />
      ) : null}
    </>
  );
}

/**
 * 订阅全屏预览状态，仅在 open === true 时挂载对话与 MediaViewerComposer，
 * 确保未打开期间零多余网络请求与零冷启动开销。
 */
export function FullscreenImagePreview({ t }) {
  const store = getGlobalMediaViewerStore();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  if (!state.fullscreenPreview?.open) return null;
  return <FullscreenImagePreviewDialog t={t} />;
}

export default FullscreenImagePreview;
