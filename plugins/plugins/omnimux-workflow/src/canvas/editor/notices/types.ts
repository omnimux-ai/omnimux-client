/**
 * Canvas notice contracts — 画板顶部统一浮动胶囊通知（Apple HIG / Material 3 / DESIGN.md v3.0）。
 *
 * 所有画布级瞬态反馈与可交互提示统一由页面顶部居中胶囊栈承载，替代节点小面板内的静态告警横幅。
 */

export type NoticeKind =
  | 'toast'
  | 'structure_reject'
  | 'submit_blocked_click'
  | 'mode_consumption_changed'
  | 'line_recovery'
  | 'compat_action'
  | 'merge_overlap_saved'
  | 'persistence_conflict';

export type NoticeLevel = 'info' | 'success' | 'warning' | 'error';

export interface NoticeAction {
  id: string;
  label: string;
  variant?: 'primary' | 'secondary';
  testId?: string;
  dataAttrs?: Readonly<Record<string, string>>;
  disabled?: boolean;
  onClick: () => void;
}

export interface CanvasNotice {
  id: string;
  kind: NoticeKind;
  level: NoticeLevel;
  message: string;
  createdAt: number;
  /** 自动淡出毫秒数（0 表示持久直到用户关闭或作用域解除）。 */
  ttlMs: number;
  /** 相同 dedupeKey 的通知就地刷新而不堆叠。 */
  dedupeKey: string;
  /** 绑定节点/状态生命周期，便于失选或状态恢复时精准清理。 */
  scopeKey?: string;
  /** 可选操作胶囊按钮。 */
  actions?: ReadonlyArray<NoticeAction>;
  /** 稳定测试定位钩子。 */
  testId?: string;
  /** 是否显示关闭按钮（默认 true）。 */
  dismissible?: boolean;
}

export interface PublishNoticeInput {
  kind: NoticeKind;
  message: string;
  level?: NoticeLevel;
  /** 覆盖默认自动淡出时长（0 表示持久）。 */
  ttlMs?: number;
  /** 缺省为 `${kind}:${message}`。 */
  dedupeKey?: string;
  scopeKey?: string;
  actions?: ReadonlyArray<NoticeAction>;
  testId?: string;
  dismissible?: boolean;
}

/** 同屏最大可见气泡数（持久可交互通知优先保留，瞬态气泡超出时淘汰最早一条）。 */
export const MAX_VISIBLE_NOTICES = 3;

/** 各通知种类的默认自动淡出时长（0 表示持久）。 */
export const NOTICE_DEFAULT_TTL_MS: Readonly<Record<NoticeKind, number>> = Object.freeze({
  toast: 2800,
  structure_reject: 3000,
  submit_blocked_click: 4000,
  mode_consumption_changed: 5000,
  line_recovery: 0,
  compat_action: 0,
  merge_overlap_saved: 12000,
  persistence_conflict: 0,
});

/** 各通知种类的默认级别。 */
export const NOTICE_DEFAULT_LEVEL: Readonly<Record<NoticeKind, NoticeLevel>> = Object.freeze({
  toast: 'info',
  structure_reject: 'warning',
  submit_blocked_click: 'warning',
  mode_consumption_changed: 'info',
  line_recovery: 'warning',
  compat_action: 'warning',
  merge_overlap_saved: 'warning',
  persistence_conflict: 'error',
});
