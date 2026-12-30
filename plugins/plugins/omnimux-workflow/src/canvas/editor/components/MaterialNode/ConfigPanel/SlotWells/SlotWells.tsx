/**
 * SlotWells — 模式驱动的媒体卡槽区（Feed-Slot 阶段二 / T03 / Issue #737 还原视觉）.
 *
 * 按 deriveSlotLayout 的 preset 渲染：
 *   - none  → 不渲染（文生视频等纯文本输入不占高度）；
 *   - pair  → [首帧] ⇆ [尾帧]，ArrowLeftRight 对调（swapNamedSlots，保持边不变）；
 *   - strip → 已填缩略图顺序排列，未满足的必填参考槽保留独立空槽，其余多格式参考共用一个通用添加入口；
 *   - named → 各具名卡槽并列（角色图 / 音频驱动等）。
 *
 * 视觉规格（对齐图 2）：
 *   - 空态与添加卡槽为 47px × 47px 大方圆角虚线加号框，圆角 10px，居中清爽 Plus(size=20) 图标；
 *   - 有独立用途的卡槽显示角色；已填且有效媒体左上角显示圆形从左往右序号角标，支持悬浮操作与退格删。
 */

import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import SlotHoverPreview from './SlotHoverPreview.tsx';
import { ArrowLeftRight, FileJson, FileText, Image as ImageIcon, Loader2, Music, Play, Plus, X } from 'lucide-react';
import type { MaterialType } from '../../../../../../shared/canvasTypes.ts';
import { isNumberedMediaType } from '../../../../../../shared/graph/promptRefFormat.ts';
import { isStripReorderableSlot, mediaSlotKey, resolveVisibleMediaSlotOrdinals } from '../../../../../../shared/graph/slotDisplayOrder.ts';
import { remainingSlotCapacity, remainingTypeCapacity, totalSlotGroupCapacity } from '../../../../../../shared/graph/feedSlot/autoFillSlots.ts';
import type { SlotOccupant, SlotSpec } from '../../../../../../shared/graph/feedSlot/index.ts';
import { isOrderedImageReferenceSlot, isPromptInput, isVisualGeneration } from '../../../../../../shared/validation/compatKernel.ts';
import { useT } from '../../../../../i18n';
import type { UpstreamMediaItem } from '../../../../hooks/useUpstreamMedia.ts';
import {
  canSwapWells,
  DRAG_THRESHOLD_PX,
  findDropTargetAtPoint,
  type SlotDropDescriptor,
} from './slotDragPolicy.ts';
import type { SlotPickRequest, SlotWellsProps } from './types.ts';

const isPromptReferenceSlot = (spec: SlotSpec): boolean => isPromptInput(spec) || Boolean(spec.composition);

const isTextLikeMaterial = (materialType: string): boolean => materialType === 'text' || materialType === 'table';

function isNamedAssetTile(model: WellModel): boolean {
  const { occupant, upstream } = model;
  if (!occupant || !upstream || upstream.availability !== 'ready' || !upstream.hasMedia) return false;
  return isTextLikeMaterial(upstream.materialType) || upstream.materialType === 'audio';
}

function formatSlotVideoDuration(durationSec: number | undefined): string | null {
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) return null;
  if (durationSec < 60) return `${Number(durationSec.toFixed(1))}s`;
  const rounded = Math.round(durationSec);
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** labelKey 未入典时回退到 slot 原名，绝不渲染裸 key。 */
function useSlotLabel() {
  const t = useT();
  return (spec: SlotSpec): string => {
    if (spec.role === 'first_frame') return t('panel.slot.first_frame');
    if (spec.role === 'last_frame') return t('panel.slot.last_frame');
    const label = t(spec.labelKey);
    return label === spec.labelKey ? spec.slot : label;
  };
}

interface WellModel {
  spec: SlotSpec;
  positionLabel?: string;
  occupant?: SlotOccupant;
  upstream?: UpstreamMediaItem;
  /** 必需槽位空着 → 强调空态（自解释缺素材）。 */
  requiredEmpty: boolean;
  state?: 'ready' | 'inactive' | 'pending' | 'invalid';
  reasonCode?: string;
  onUseAsStart?: () => void;
}

function WellThumb({
  model,
  onVideoDurationMeasured,
}: {
  model: WellModel;
  onVideoDurationMeasured?: (nodeId: string, url: string, durationSec: number) => void;
}) {
  const { upstream } = model;
  const [measuredDuration, setMeasuredDuration] = useState<{ url: string; duration: number } | null>(null);

  if (!model.occupant) {
    return (
      <span className="wf-slot-well__placeholder">
        <Plus size={20} aria-hidden="true" />
      </span>
    );
  }
  if (!upstream || upstream.availability === 'unavailable') {
    return (
      <span className="wf-slot-well__placeholder wf-slot-well__placeholder--broken">
        <ImageIcon size={18} aria-hidden="true" />
      </span>
    );
  }
  if (upstream.availability === 'waiting' || !upstream.hasMedia) {
    return (
      <span className="wf-slot-well__placeholder wf-slot-well__placeholder--loading">
        <Loader2 size={18} className="wf-slot-well__spin" aria-hidden="true" />
      </span>
    );
  }
  if (upstream.url && upstream.materialType === 'image') {
    return (
      <img
        className="wf-slot-well__media"
        src={upstream.url}
        alt=""
        draggable={false}
      />
    );
  }
  if (upstream.url && upstream.materialType === 'video') {
    const videoUrl = upstream.url;
    const effectiveDuration = upstream.durationSec ?? (measuredDuration?.url === videoUrl ? measuredDuration.duration : undefined);
    const durationText = formatSlotVideoDuration(effectiveDuration);
    return (
      <span className="wf-slot-well__video-box">
        <video
          className="wf-slot-well__media"
          src={videoUrl}
          muted
          playsInline
          preload="metadata"
          draggable={false}
          onLoadedMetadata={(event) => {
            const rawDuration = event.currentTarget?.duration;
            if (!Number.isFinite(rawDuration) || rawDuration <= 0) return;
            if (upstream.durationSec === undefined || upstream.durationSec === null) {
              setMeasuredDuration({ url: videoUrl, duration: rawDuration });
              onVideoDurationMeasured?.(upstream.nodeId, videoUrl, rawDuration);
            }
          }}
        />
        <span className="wf-slot-well__play-badge" aria-hidden="true">
          <Play size={10} fill="currentColor" className="wf-slot-well__overlay-icon" aria-hidden="true" />
        </span>
        {durationText ? <span className="wf-slot-well__duration">{durationText}</span> : null}
      </span>
    );
  }
  if (isTextLikeMaterial(upstream.materialType)) {
    const displayName = upstream.label || upstream.nodeId;
    return (
      <span className="wf-slot-well__tile wf-slot-well__tile--text">
        <FileText size={16} strokeWidth={1.85} aria-hidden="true" />
        <span className="wf-slot-well__tile-name">{displayName}</span>
      </span>
    );
  }
  if (upstream.materialType === 'audio') {
    const displayName = upstream.label || upstream.nodeId;
    return (
      <span className="wf-slot-well__tile wf-slot-well__tile--audio">
        <Music size={16} strokeWidth={1.85} aria-hidden="true" />
        <span className="wf-slot-well__tile-name">{displayName}</span>
      </span>
    );
  }
  if (upstream.materialType === 'document') {
    return (
      <span className="wf-slot-well__placeholder wf-slot-well__placeholder--document" title={upstream.label}>
        <FileJson size={18} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="wf-slot-well__placeholder">
      <ImageIcon size={18} aria-hidden="true" />
    </span>
  );
}

interface DragState {
  source: SlotDropDescriptor;
  model: WellModel;
  ordinalNumber?: number;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  targetDropId: string | null;
}

interface PendingDrag {
  source: SlotDropDescriptor;
  model: WellModel;
  ordinalNumber?: number;
  pointerId: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  activated: boolean;
  cancelledByEscape: boolean;
  targetDropId: string | null;
}

const SlotWells: React.FC<SlotWellsProps> = (props) => {
  const { layout, onPickSlot, onSwapSlots, onSwapWell, onClearOccupant, onInsertToken } = props;
  const t = useT();
  const [hover, setHover] = useState<{ anchor: HTMLElement; model: WellModel } | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const wellsRef = useRef<HTMLDivElement | null>(null);
  const dropDescriptorsRef = useRef<Map<string, SlotDropDescriptor>>(new Map());
  const visualOrderRef = useRef<SlotDropDescriptor[]>([]);
  const pendingDragRef = useRef<PendingDrag | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  dragStateRef.current = dragState;
  const suppressClickRef = useRef(false);
  const suppressHoverUntilRef = useRef(0);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const onSwapWellRef = useRef(onSwapWell);
  onSwapWellRef.current = onSwapWell;
  const presetRef = useRef(layout.preset);
  presetRef.current = layout.preset;
  const suppressFocus = useRef<HTMLElement | null>(null);
  const closeHover = useCallback(() => setHover(null), []);
  const returnPreviewFocus = useCallback((anchor: HTMLElement) => {
    suppressFocus.current = anchor;
    anchor.focus();
    setTimeout(() => {
      if (suppressFocus.current === anchor) suppressFocus.current = null;
    }, 300);
  }, []);

  const clearPendingListeners = useCallback(() => {
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
  }, []);

  useEffect(() => () => {
    clearPendingListeners();
    if (suppressClickTimerRef.current) {
      clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
  }, [clearPendingListeners]);

  const startWellDrag = useCallback((
    event: React.PointerEvent<HTMLElement>,
    descriptor: SlotDropDescriptor,
    model: WellModel,
    ordinalNumber: number | undefined,
  ) => {
    if (!onSwapWellRef.current || !descriptor.edgeId) return;
    if (event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest('button')) return;
    event.stopPropagation();

    clearPendingListeners();
    const rect = event.currentTarget.getBoundingClientRect();
    const pending: PendingDrag = {
      source: descriptor,
      model,
      ordinalNumber,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      activated: false,
      cancelledByEscape: false,
      targetDropId: null,
    };
    pendingDragRef.current = pending;

    const hitTest = (clientX: number, clientY: number): SlotDropDescriptor | null => {
      const container = wellsRef.current;
      if (!container) return null;
      const candidates: { descriptor: SlotDropDescriptor; rect: DOMRect }[] = [];
      for (const el of container.querySelectorAll<HTMLElement>('[data-slot-drop-id]')) {
        const id = el.dataset.slotDropId;
        const desc = id ? dropDescriptorsRef.current.get(id) : undefined;
        if (!desc) continue;
        candidates.push({ descriptor: desc, rect: el.getBoundingClientRect() });
      }
      return findDropTargetAtPoint(clientX, clientY, candidates, pending.source, presetRef.current);
    };

    const armClickSuppression = () => {
      suppressClickRef.current = true;
      suppressHoverUntilRef.current = Date.now() + 350;
      if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = setTimeout(() => {
        suppressClickRef.current = false;
        suppressClickTimerRef.current = null;
      }, 250);
    };

    const finishDrag = (commit: boolean) => {
      clearPendingListeners();
      const active = pendingDragRef.current;
      pendingDragRef.current = null;
      dragStateRef.current = null;
      setDragState(null);
      if (!active?.activated) return;

      armClickSuppression();
      if (!commit || active.cancelledByEscape || !active.targetDropId || !active.source.edgeId) return;
      const target = dropDescriptorsRef.current.get(active.targetDropId);
      if (!target || !canSwapWells(active.source, target, presetRef.current)) return;
      onSwapWellRef.current?.({
        sourceSlot: active.source.slot,
        sourceEdgeId: active.source.edgeId,
        targetSlot: target.slot,
        ...(target.edgeId ? { targetEdgeId: target.edgeId } : {}),
      });
    };

    const handleMove = (moveEvent: PointerEvent) => {
      const active = pendingDragRef.current;
      if (!active || moveEvent.pointerId !== active.pointerId || active.cancelledByEscape) return;
      if (!active.activated) {
        if (Math.hypot(moveEvent.clientX - active.startX, moveEvent.clientY - active.startY) < DRAG_THRESHOLD_PX) {
          return;
        }
        active.activated = true;
        setHover(null);
      }
      const hit = hitTest(moveEvent.clientX, moveEvent.clientY);
      active.targetDropId = hit?.dropId ?? null;
      const nextState: DragState = {
        source: active.source,
        model: active.model,
        ordinalNumber: active.ordinalNumber,
        x: moveEvent.clientX,
        y: moveEvent.clientY,
        offsetX: active.offsetX,
        offsetY: active.offsetY,
        targetDropId: active.targetDropId,
      };
      dragStateRef.current = nextState;
      setDragState(nextState);
    };

    const handleUp = (upEvent: PointerEvent) => {
      if (pendingDragRef.current && upEvent.pointerId !== pendingDragRef.current.pointerId) return;
      finishDrag(true);
    };
    const handleCancel = (cancelEvent: PointerEvent) => {
      if (pendingDragRef.current && cancelEvent.pointerId !== pendingDragRef.current.pointerId) return;
      finishDrag(false);
    };
    const handleKey = (keyEvent: KeyboardEvent) => {
      const active = pendingDragRef.current;
      if (keyEvent.key === 'Escape' && active?.activated && !active.cancelledByEscape) {
        keyEvent.preventDefault();
        keyEvent.stopImmediatePropagation();
        // Hide drag visuals immediately, keep pointerup/pointercancel attached so trailing click stays suppressed regardless of hold duration.
        active.cancelledByEscape = true;
        active.targetDropId = null;
        dragStateRef.current = null;
        setDragState(null);
        suppressClickRef.current = true;
        suppressHoverUntilRef.current = Date.now() + 350;
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
    window.addEventListener('keydown', handleKey, true);
    cleanupListenersRef.current = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      window.removeEventListener('keydown', handleKey, true);
    };
  }, [clearPendingListeners]);

  const slotLabel = useSlotLabel();
  const upstreamByEdge = new Map(
    props.upstreams.filter((item) => item.edgeId).map((item) => [item.edgeId as string, item]),
  );
  const conflictedEdges = new Set((props.conflicts ?? []).map((conflict) => conflict.occupant.edgeId));
  const resolvedOrdinals = props.mediaSlotOrdinals ?? resolveVisibleMediaSlotOrdinals({
    layout,
    records: props.records,
    bindings: props.bindings,
    upstreams: props.upstreams,
  }).ordinals;

  if (layout.slots.length === 0 && !props.records?.length) return null;

  const pickerEnabled = !layout.displayOnlyFromOperation || layout.outputType === 'image';
  const pickRequest = (spec: SlotSpec, anchor?: HTMLElement): SlotPickRequest => ({
    targetSlot: spec.slot,
    operationId: layout.operationId,
    slotRole: spec.role,
    acceptedTypes: [spec.type],
    max: spec.composition ? null : spec.max,
    openerAnchor: anchor,
  });

  const hideInactive = isVisualGeneration(layout.outputType);
  const occupiedByType = new Map<string, number>();
  const slots = layout.slots.map(spec => {
    const records = props.records?.filter(record => record.slot.slot === spec.slot
      && (record.state !== 'inactive' || !hideInactive));
    const models: WellModel[] = records ? records.map(record => ({
      spec, occupant: record.occupant, upstream: upstreamByEdge.get(record.occupant.edgeId),
      requiredEmpty: false, state: record.state, reasonCode: record.reasonCode,
    })) : (props.bindings[spec.slot] ?? []).filter(occupant => occupant.use !== 'inactive').map(occupant => ({
      spec, occupant, upstream: upstreamByEdge.get(occupant.edgeId), requiredEmpty: false,
    }));
    const occupied = models.filter(model => model.state !== 'inactive').length;
    occupiedByType.set(spec.type, (occupiedByType.get(spec.type) ?? 0) + occupied);
    return { spec, models, occupied };
  });
  const slotModels = slots.map(slot => ({ ...slot, remaining: remainingSlotCapacity(
    layout, slot.spec, slot.occupied, occupiedByType.get(slot.spec.type) ?? 0,
  ) }));
  const remainingBySlot = new Map(slotModels.map(({ spec, remaining }) => [spec.slot, remaining]));
  const descriptorMap = new Map<string, SlotDropDescriptor>();
  const visualDescriptors: SlotDropDescriptor[] = [];

  const registerDescriptor = (model: WellModel, index: number): SlotDropDescriptor => {
    const { spec, occupant, upstream } = model;
    const dropId = `${spec.slot}:${occupant?.edgeId ?? `empty-${index}`}`;
    const descriptor: SlotDropDescriptor = {
      dropId,
      slot: spec.slot,
      edgeId: occupant?.edgeId,
      spec,
      materialType: (upstream?.materialType ?? spec.type) as MaterialType,
      state: model.state,
      isStripReference: layout.preset === 'strip' && isStripReorderableSlot(spec),
      remainingCapacity: remainingBySlot.get(spec.slot) ?? 0,
      assetMeta: upstream ? {
        mimeType: upstream.mimeType ?? undefined,
        sizeBytes: upstream.sizeBytes ?? undefined,
        durationSec: upstream.durationSec ?? undefined,
      } : undefined,
    };
    descriptorMap.set(dropId, descriptor);
    return descriptor;
  };

  const mediaSlotModels = slotModels.filter(({ spec }) => !isPromptReferenceSlot(spec));
  const promptWellModels = slotModels
    .filter(({ spec }) => isPromptReferenceSlot(spec))
    .flatMap(({ models }) => models);

  if (mediaSlotModels.length === 0 && promptWellModels.length === 0) return null;

  const isPairLayout = layout.preset === 'pair' && mediaSlotModels.length === 2;
  const allRenderedModels: { model: WellModel; index: number }[] = [];
  if (isPairLayout) {
    const [firstSlot, lastSlot] = mediaSlotModels;
    const pushNamed = (s: typeof slotModels[number]) => {
      s.models.forEach((m, i) => allRenderedModels.push({ model: m, index: i }));
      if (pickerEnabled && s.remaining > 0) allRenderedModels.push({ model: { spec: s.spec, requiredEmpty: s.occupied < s.spec.min }, index: s.models.length });
    };
    if (firstSlot) pushNamed(firstSlot);
    if (lastSlot) pushNamed(lastSlot);
    promptWellModels.forEach((m, i) => allRenderedModels.push({ model: m, index: i }));
  } else if ((layout.preset === 'named' || layout.preset === 'pair') && mediaSlotModels.length > 0) {
    for (const s of mediaSlotModels) {
      s.models.forEach((m, i) => allRenderedModels.push({ model: m, index: i }));
      if (pickerEnabled && s.remaining > 0) allRenderedModels.push({ model: { spec: s.spec, requiredEmpty: s.occupied < s.spec.min }, index: s.models.length });
    }
    promptWellModels.forEach((m, i) => allRenderedModels.push({ model: m, index: i }));
  } else {
    const referencesTmp = mediaSlotModels.filter(({ spec }) => spec.role === 'reference' && spec.type !== 'text');
    const namedTmp = mediaSlotModels.filter(slot => !referencesTmp.includes(slot));
    const displayOrderTmp = new Map(props.records?.map(({ slot, occupant }, index) => [slot.slot + ':' + occupant.edgeId, index]));
    const upstreamOrderTmp = new Map(props.upstreams.map(({ edgeId }, index) => [edgeId, index]));
    const slotRankTmp = new Map(layout.slots.map((spec, index) => [spec.slot, index]));
    const orderTmp = ({ spec, occupant }: WellModel): readonly [number, number] => {
      const explicit = displayOrderTmp.get(spec.slot + ':' + occupant?.edgeId);
      if (explicit !== undefined) return [0, explicit];
      const rank = slotRankTmp.get(spec.slot) ?? Number.MAX_SAFE_INTEGER;
      const ord = occupant?.ordinal ?? upstreamOrderTmp.get(occupant?.edgeId) ?? 0;
      return [rank + 1, ord];
    };
    const sortedRefs = [...referencesTmp.flatMap(({ models }) => models), ...promptWellModels]
      .sort((a, b) => {
        const [r1, o1] = orderTmp(a);
        const [r2, o2] = orderTmp(b);
        return r1 !== r2 ? r1 - r2 : o1 - o2;
      });
    sortedRefs.forEach((m, i) => allRenderedModels.push({ model: m, index: i }));
    for (const s of namedTmp) {
      s.models.forEach((m, i) => allRenderedModels.push({ model: m, index: i }));
      if (pickerEnabled && s.remaining > 0) allRenderedModels.push({ model: { spec: s.spec, requiredEmpty: s.occupied < s.spec.min }, index: s.models.length });
    }
  }
  for (const { model, index } of allRenderedModels) {
    visualDescriptors.push(registerDescriptor(model, index));
  }
  dropDescriptorsRef.current = descriptorMap;
  visualOrderRef.current = visualDescriptors;

  const renderGhost = () => {
    if (!dragState || typeof document === 'undefined') return null;
    return createPortal(
      <div
        className={`wf-slot-well wf-slot-well--filled wf-slot-well-ghost${dragState.ordinalNumber !== undefined ? ' wf-slot-well--has-ordinal' : ''}`}
        aria-hidden="true"
        style={{ left: dragState.x - dragState.offsetX, top: dragState.y - dragState.offsetY }}
      >
        <WellThumb model={dragState.model} />
        {dragState.ordinalNumber !== undefined
          ? <span className="wf-slot-well__ordinal">{dragState.ordinalNumber}</span>
          : null}
      </div>,
      document.body,
    );
  };

  const renderWell = (model: WellModel, index: number) => {
    const { spec, occupant } = model;
    const isPromptSlot = isPromptReferenceSlot(spec);
    const label = model.positionLabel ?? slotLabel(spec);
    const conflicted = occupant ? conflictedEdges.has(occupant.edgeId) : false;
    const effectiveType = model.upstream?.materialType ?? (spec.type as MaterialType);
    const isEligibleMedia = Boolean(
      occupant
      && model.state !== 'inactive'
      && model.state !== 'invalid'
      && !isPromptSlot
      && isNumberedMediaType(effectiveType),
    );
    const rawSlotKey = mediaSlotKey(spec.slot, occupant?.edgeId);
    const zeroBasedOrdinal = isEligibleMedia
      ? ((rawSlotKey ? resolvedOrdinals.get(rawSlotKey) : undefined)
        ?? (occupant?.edgeId ? resolvedOrdinals.get(occupant.edgeId) : undefined)
        ?? (model.upstream?.nodeId ? resolvedOrdinals.get(model.upstream.nodeId) : undefined)
        ?? (occupant?.sourceNodeId ? resolvedOrdinals.get(occupant.sourceNodeId) : undefined))
      : undefined;
    const ordinalNumber = typeof zeroBasedOrdinal === 'number' && zeroBasedOrdinal >= 0
      ? zeroBasedOrdinal + 1
      : undefined;
    const dropId = `${spec.slot}:${occupant?.edgeId ?? `empty-${index}`}`;
    const descriptor = descriptorMap.get(dropId) ?? registerDescriptor(model, index);
    const isDraggable = Boolean(
      onSwapWell
      && occupant
      && model.state !== 'inactive'
      && model.state !== 'invalid'
      && visualDescriptors.some((candidate) => canSwapWells(descriptor, candidate, layout.preset)),
    );
    const isDragging = dragState?.source.dropId === dropId;
    const isDropTarget = dragState?.targetDropId === dropId;
    const className = [
      'wf-slot-well',
      occupant ? 'wf-slot-well--filled' : 'wf-slot-well--empty',
      ordinalNumber !== undefined ? 'wf-slot-well--has-ordinal' : '',
      model.requiredEmpty ? 'wf-slot-well--required' : '',
      conflicted ? 'wf-slot-well--conflict' : '',
    ].filter(Boolean).join(' ');

    const handleWellClick = (anchor?: HTMLElement) => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      if (props.records && occupant) {
        if (anchor) setHover({ anchor, model });
        return;
      }
      if (occupant) {
        if (onInsertToken && model.upstream) {
          const clickedType = (model.upstream?.materialType ?? (spec.type as MaterialType) ?? 'image') as MaterialType;
          let modalitySlotIndex = -1;
          if (clickedType === 'text') {
            modalitySlotIndex = -1;
          } else if (ordinalNumber !== undefined) {
            modalitySlotIndex = ordinalNumber - 1;
          } else if (isNumberedMediaType(clickedType)) {
            const activeMedia = Object.values(props.bindings).flat().filter((item) => {
              if (item.use === 'inactive') return false;
              const matchedType = upstreamByEdge.get(item.edgeId)?.materialType;
              return matchedType ? isNumberedMediaType(matchedType) : true;
            });
            modalitySlotIndex = activeMedia.findIndex((item) => item === occupant);
          } else {
            modalitySlotIndex = Object.values(props.bindings).flat().findIndex((item) => item === occupant);
          }
          onInsertToken({
            sourceNodeId: model.upstream.nodeId,
            slotIndex: modalitySlotIndex,
            label: model.upstream?.label ?? label,
            materialType: clickedType,
            mediaUrl: model.upstream?.url,
          });
        } else if (anchor) {
          setHover({ anchor, model });
        }
      } else if (pickerEnabled) {
        onPickSlot(pickRequest(spec, anchor));
      }
    };

    return (
      <div
        key={dropId}
        className={className}
        role="button"
        tabIndex={0}
        data-slot={spec.slot}
        data-slot-role={spec.role}
        data-slot-edge={occupant?.edgeId}
        data-slot-state={model.state ?? (occupant ? (conflicted ? 'conflict' : 'filled') : 'empty')}
        data-slot-drop-id={onSwapWell ? dropId : undefined}
        data-slot-draggable={isDraggable ? 'true' : undefined}
        data-slot-dragging={isDragging ? 'true' : undefined}
        data-slot-drop-target={isDropTarget ? 'true' : undefined}
        aria-label={occupant && model.upstream?.label && model.positionLabel
          ? `${label} / ${model.upstream.label}`
          : occupant ? (model.upstream?.label ?? label)
            : spec.role === 'first_frame' || spec.role === 'last_frame'
              ? t(spec.role === 'first_frame' ? 'input.first' : 'input.last')
              : t('panel.slotPick').replace('{slot}', label)}
        onPointerDown={isDraggable ? (event) => startWellDrag(event, descriptor, model, ordinalNumber) : undefined}
        onMouseEnter={(event) => {
          if (dragStateRef.current || Date.now() < suppressHoverUntilRef.current) return;
          if (occupant) setHover({ anchor: event.currentTarget, model });
        }}
        onFocus={(event) => {
          if (dragStateRef.current || Date.now() < suppressHoverUntilRef.current || suppressFocus.current === event.currentTarget) return;
          if (occupant && event.target === event.currentTarget) setHover({ anchor: event.currentTarget, model });
        }}
        onClick={event => handleWellClick(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && isDraggable && event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
            event.preventDefault();
            event.stopPropagation();
            const direction = event.key === 'ArrowLeft' ? -1 : 1;
            const list = visualOrderRef.current;
            const currentIndex = list.findIndex((item) => item.dropId === dropId);
            if (currentIndex >= 0) {
              for (let nextIdx = currentIndex + direction; nextIdx >= 0 && nextIdx < list.length; nextIdx += direction) {
                const candidate = list[nextIdx]!;
                if (canSwapWells(descriptor, candidate, layout.preset) && descriptor.edgeId) {
                  onSwapWell?.({
                    sourceSlot: descriptor.slot,
                    sourceEdgeId: descriptor.edgeId,
                    targetSlot: candidate.slot,
                    ...(candidate.edgeId ? { targetEdgeId: candidate.edgeId } : {}),
                  });
                  break;
                }
              }
            }
            return;
          }
          if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            handleWellClick(event.currentTarget);
          }
        }}
      >
        <WellThumb model={model} onVideoDurationMeasured={props.onVideoDurationMeasured} />
        {ordinalNumber !== undefined
          ? <span className="wf-slot-well__ordinal" data-slot-ordinal={ordinalNumber} aria-hidden="true">{ordinalNumber}</span>
          : null}
        {model.positionLabel && !isNamedAssetTile(model)
          ? <span className="wf-slot-well__position">{model.positionLabel}</span>
          : null}
        {!dragState && hover?.anchor.dataset.slot === spec.slot && hover.model.occupant?.edgeId === occupant?.edgeId && occupant ? (
          <SlotHoverPreview anchor={hover.anchor} upstream={model.upstream} state={model.state} reasonCode={model.reasonCode}
            onReturnFocus={returnPreviewFocus} onReplace={pickerEnabled ? () => onPickSlot({
              ...pickRequest(spec, hover.anchor), replaceEdgeId: occupant.edgeId, onReturnFocus: returnPreviewFocus,
            }) : undefined}
            onUseAsStart={model.onUseAsStart}
            onRemove={props.onRemoveOccupant ? () => props.onRemoveOccupant!(spec.slot, occupant.edgeId) : undefined}
            onClear={(model.positionLabel || isPromptSlot) && !props.onSetUse && !props.onRemoveOccupant ? () => onClearOccupant(spec.slot, occupant.edgeId) : undefined}
            use={model.state === 'inactive' ? 'inactive' : 'active'} onSetUse={props.onSetUse ? use => props.onSetUse!(spec.slot, occupant.edgeId, use) : undefined} onClose={closeHover} />
        ) : null}
        {occupant && !props.records ? (
          <button
            type="button"
            className="wf-slot-well__clear nodrag"
            aria-label={t('panel.slotClear')}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onClearOccupant(spec.slot, occupant.edgeId);
            }}
          >
            <X size={10} />
          </button>
        ) : null}
      </div>
    );
  };

  const renderNamedSlot = ({ spec, models, occupied, remaining }: typeof slotModels[number]) => {
    const positionLabel = slotLabel(spec);
    return [
      ...models.map((model, index) => renderWell({ ...model, positionLabel }, index)),
      ...(pickerEnabled && remaining > 0
        ? [renderWell({ spec, positionLabel, requiredEmpty: occupied < spec.min }, models.length)]
        : []),
    ];
  };

  const [firstSlot, lastSlot] = mediaSlotModels;
  if (layout.preset === 'pair' && mediaSlotModels.length === 2 && firstSlot && lastSlot) {
    return (
      <>
        <div ref={wellsRef} className="wf-slot-wells wf-slot-wells--pair" data-testid="wf-slot-wells" data-preset="pair">
          {renderNamedSlot(firstSlot)}
          <button
            type="button"
            className="wf-slot-wells__swap nodrag"
            title={t('panel.slotSwap')}
            aria-label={t('panel.slotSwap')}
            disabled={!layout.swap || !firstSlot.models.some(model => !model.state || model.state === 'ready')
              || !lastSlot.models.some(model => !model.state || model.state === 'ready')}
            onClick={event => {
              event.stopPropagation();
              onSwapSlots?.(firstSlot.spec, lastSlot.spec);
            }}
          >
            <ArrowLeftRight size={14} aria-hidden="true" />
          </button>
          {renderNamedSlot(lastSlot)}
          {promptWellModels.map(renderWell)}
        </div>
        {renderGhost()}
      </>
    );
  }

  if ((layout.preset === 'named' || layout.preset === 'pair') && mediaSlotModels.length > 0) {
    return (
      <>
        <div ref={wellsRef} className="wf-slot-wells wf-slot-wells--named" data-testid="wf-slot-wells" data-preset="named">
          {mediaSlotModels.flatMap(renderNamedSlot)}
          {promptWellModels.map(renderWell)}
        </div>
        {renderGhost()}
      </>
    );
  }

  const references = mediaSlotModels.filter(({ spec }) => spec.role === 'reference' && spec.type !== 'text');
  const named = mediaSlotModels.filter(slot => !references.includes(slot));
  const available = layout.addButton && pickerEnabled ? references.filter(({ remaining }) => remaining > 0) : [];
  const requiredAvailable = available.filter(({ spec, occupied }) => spec.min > 0 && occupied < spec.min);
  const optionalAvailable = available.filter(({ spec, occupied }) => !(spec.min > 0 && occupied < spec.min));
  const displayOrder = new Map(props.records?.map(({ slot, occupant }, index) => [slot.slot + ':' + occupant.edgeId, index]));
  const upstreamOrder = new Map(props.upstreams.map(({ edgeId }, index) => [edgeId, index]));
  const slotRank = new Map(layout.slots.map((spec, index) => [spec.slot, index]));
  const orderOf = ({ spec, occupant }: WellModel): readonly [number, number] => {
    const explicit = displayOrder.get(spec.slot + ':' + occupant?.edgeId);
    if (explicit !== undefined) return [0, explicit];
    const rank = slotRank.get(spec.slot) ?? Number.MAX_SAFE_INTEGER;
    const ord = occupant?.ordinal ?? upstreamOrder.get(occupant?.edgeId) ?? 0;
    return [rank + 1, ord];
  };
  const compareReferenceCards = (first: WellModel, second: WellModel): number => {
    const [r1, o1] = orderOf(first);
    const [r2, o2] = orderOf(second);
    return r1 !== r2 ? r1 - r2 : o1 - o2;
  };
  const mediaReferenceCards = references.flatMap(({ spec, models }) => {
    if (!isOrderedImageReferenceSlot(spec)) return models;
    const first = models[0];
    return models.map((model, index) => ({
      ...model,
      onUseAsStart: index > 0 && spec.max !== 2 && first?.state === 'ready' && model.state === 'ready'
        ? () => props.onSwapOrderedSlot?.(spec.slot, first.occupant!.edgeId, model.occupant!.edgeId)
        : undefined,
    }));
  });
  const referenceCards = [...mediaReferenceCards, ...promptWellModels]
    .sort(compareReferenceCards);
  return (
    <>
      <div ref={wellsRef} className="wf-slot-wells wf-slot-wells--strip" data-testid="wf-slot-wells" data-preset="strip">
        {referenceCards.map(renderWell)}
        {references.map(({ spec, models }) => {
          const [first, second] = models;
          if (!isOrderedImageReferenceSlot(spec) || models.length !== 2 || first?.state !== 'ready' || second?.state !== 'ready') return null;
          return <button key={spec.slot + ':swap'} type="button" className="wf-slot-wells__swap nodrag"
            aria-label={t('panel.slotSwapImages')} title={t('panel.slotSwapImages')}
            onClick={event => {
              event.stopPropagation();
              props.onSwapOrderedSlot?.(spec.slot, first.occupant!.edgeId, second.occupant!.edgeId);
            }}>
            <ArrowLeftRight size={14} aria-hidden="true" />
          </button>;
        })}
        {named.flatMap(renderNamedSlot)}
        {available.length === 1 ? (() => {
          const { spec, occupied } = available[0]!;
          const isRequiredEmpty = spec.min > 0 && occupied < spec.min;
          const showLabel = references.length > 1 && isRequiredEmpty;
          const label = slotLabel(spec);
          const addLabel = showLabel ? t('panel.slotPick').replace('{slot}', label) : t('panel.slotAddAsset');
          return <button key={spec.slot} type="button"
            className={`wf-slot-well wf-slot-well--append nodrag${showLabel ? ' wf-slot-well--empty' : ''}${isRequiredEmpty ? ' wf-slot-well--required' : ''}`}
            data-testid="wf-add-reference" data-slot={spec.slot} data-slot-role={spec.role}
            aria-label={addLabel} title={addLabel}
            onClick={event => onPickSlot(pickRequest(spec, event.currentTarget))}>
            <Plus size={20} aria-hidden="true" />
            {showLabel ? <span className="wf-slot-well__position">{label}</span> : null}
          </button>;
        })() : (
          <>
            {requiredAvailable.map(({ spec }) => {
              const label = slotLabel(spec);
              const addLabel = t('panel.slotPick').replace('{slot}', label);
              return <button key={spec.slot} type="button"
                className="wf-slot-well wf-slot-well--append wf-slot-well--empty wf-slot-well--required nodrag"
                data-testid="wf-add-reference" data-slot={spec.slot} data-slot-role={spec.role}
                aria-label={addLabel} title={addLabel}
                onClick={event => onPickSlot(pickRequest(spec, event.currentTarget))}>
                <Plus size={20} aria-hidden="true" />
                <span className="wf-slot-well__position">{label}</span>
              </button>;
            })}
            {optionalAvailable.length > 0 ? (() => {
              const typeRemaining = new Map<string, number>();
              for (const { spec } of available) {
                if (!typeRemaining.has(spec.type)) {
                  typeRemaining.set(spec.type, remainingTypeCapacity(layout, spec.type, occupiedByType.get(spec.type) ?? 0));
                }
              }
              const maximum = totalSlotGroupCapacity(available, typeRemaining);
              const addLabel = t('panel.slotAddAsset');
              return <button key="wf-add-reference:unified" type="button"
                className="wf-slot-well wf-slot-well--append nodrag"
                data-testid="wf-add-reference" data-slot-role="reference"
                aria-label={addLabel} title={addLabel}
                onClick={event => onPickSlot({
                  operationId: layout.operationId,
                  referenceSlots: available.map(({ spec }) => spec.slot),
                  acceptedTypes: [...new Set(available.map(({ spec }) => spec.type))],
                  max: Number.isFinite(maximum) ? maximum : null,
                  openerAnchor: event.currentTarget,
                })}>
                <Plus size={20} aria-hidden="true" />
              </button>;
            })() : null}
          </>
        )}
      </div>
      {renderGhost()}
    </>
  );
};

export default memo(SlotWells);
