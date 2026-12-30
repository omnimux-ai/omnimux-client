/**
 * SlotWells 类型契约（Feed-Slot 阶段二 / T03）。
 *
 * 视图层只消费内核派生的 SlotLayout + slotBindings，
 * 装填/卸装填/对调全部通过 canvas mutation gateway 落回 node.data.slotBindings。
 */

import type { MaterialType } from '../../../../../../shared/canvasTypes.ts';
import type {
  SlotBindings,
  SlotConflict,
  SlotLayout,
  SlotSpec,
} from '../../../../../../shared/graph/feedSlot/index.ts';
import type { UpstreamMediaItem } from '../../../../hooks/useUpstreamMedia.ts';

export type { SlotBindings, SlotConflict, SlotLayout };

/** 唤起 ResourcePicker 的目标卡槽请求。 */
export interface SlotPickRequest {
  /** 目标 slot 名（单槽具名入口必填，多格式通用添加入口留空并传 referenceSlots）。 */
  targetSlot?: string;
  /** 画布提交前用最新契约核对这个入口。 */
  operationId: string;
  slotRole?: string;
  /** 多格式参考槽共用通用添加入口时列出所有有余量的参考槽位名。 */
  referenceSlots?: string[];
  /** 该 slot 接受的素材类型（SlotSpec.type 展开）。 */
  acceptedTypes: string[];
  /** 槽位上限；null 表示官方未公布上限。 */
  max: number | null;
  /** Stable occupant identity for replacement; absent for an empty well. */
  replaceEdgeId?: string;
  /** Original well owns focus even when its preview action lives in a portal. */
  openerAnchor?: HTMLElement;
  /** Session-only focus return owned by the original well. */
  onReturnFocus?: (anchor: HTMLElement) => void;
}

/** 拖放交换或移入空卡槽请求。 */
export interface SlotSwapRequest {
  sourceSlot: string;
  sourceEdgeId: string;
  targetSlot: string;
  /** 目标槽位已有占位者时传入；拖入兼容空槽时留空。 */
  targetEdgeId?: string;
}

export interface SlotWellsProps {
  /** deriveSlotLayout 派生的布局预设与槽位定义。 */
  layout: SlotLayout;
  records?: import('../../../../../../shared/graph/feedSlot/assembleEffectiveInputs.ts').SlotSelection[];
  onSetUse?: (slot: string, edgeId: string, use: 'active' | 'inactive') => void;
  /** 节点当前 slotBindings（媒体消费真源）。 */
  bindings: SlotBindings;
  /** 冲突列表（类型错误 / 角色非法 / 槽位移除），用于卡片警示态。 */
  conflicts?: SlotConflict[];
  /** 当前入边供给快照（缩略图 / 可用性解析）。 */
  upstreams: UpstreamMediaItem[];
  /** 打开 ResourcePicker 装填指定 slot。 */
  onPickSlot: (request: SlotPickRequest) => void;
  /** pair 预设的首尾帧对调（保持边不变，仅交换槽位占用）。 */
  onSwapSlots?: (firstSlot: SlotSpec, lastSlot: SlotSpec) => void;
  onSwapOrderedSlot?: (slot: string, firstEdgeId: string, secondEdgeId: string) => void;
  /** 全部卡槽通用拖拽/键盘交换顺序与兼容移槽入口。 */
  onSwapWell?: (request: SlotSwapRequest) => void;
  /** 移除槽位素材并取消对应上游连线（边已不存在时仅清理残留绑定）。 */
  onRemoveOccupant?: (slot: string, edgeId: string) => void;
  /** 卸装填：仅摘除槽位占用，不断开供给边。 */
  onClearOccupant: (slot: string, edgeId: string) => void;
  /** 点击已装填卡槽本体插入 Token 到提示词输入框。 */
  onInsertToken?: (item: {
    sourceNodeId: string;
    slotIndex: number;
    label: string;
    materialType: MaterialType;
    mediaUrl?: string;
  }) => void;
  /** 从左往右统一的活跃媒体 0-based 序号映射（key 为 slot:edgeId / edgeId / sourceNodeId）。 */
  mediaSlotOrdinals?: ReadonlyMap<string, number>;
  /** 当上游视频缺乏元数据时长时，缩略图 loadedmetadata 解析完成后的只读回调。 */
  onVideoDurationMeasured?: (nodeId: string, url: string, durationSec: number) => void;
}
