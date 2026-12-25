/**
 * CanvasNoticeHost — 画板顶部居中统一浮动胶囊通知宿主（Apple HIG / Material 3 / DESIGN.md v3.0）。
 *
 * 单一顶部通知栈，兼容瞬态 Toast、带一键恢复按钮的可交互气泡以及与参考拾取胶囊共存。
 * 每条通知同时承载 `wf-canvas-notice` 与 `wf-toast` 语义类，确保全仓 E2E 与视觉真源统一。
 */

import React, { useEffect, useSyncExternalStore } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { canvasNoticeService, type CanvasNoticeService } from './canvasNoticeService.ts';
import type { CanvasNotice } from './types.ts';

export interface CanvasNoticeHostProps {
  /** 可注入隔离实例（测试 / 多画板）；缺省共享画板实例。 */
  service?: CanvasNoticeService;
  /** 标记为懒挂载兜底宿主时，不计入主宿主计数以免屏蔽卸载清理。 */
  isFallbackRoot?: boolean;
}

function NoticeIcon({ notice }: { notice: CanvasNotice }) {
  if (notice.level === 'success') {
    return <CheckCircle2 size={14} strokeWidth={2} aria-hidden="true" />;
  }
  if (notice.level === 'warning') {
    return <AlertTriangle size={14} strokeWidth={2} aria-hidden="true" />;
  }
  if (notice.level === 'error') {
    return <AlertCircle size={14} strokeWidth={2} aria-hidden="true" />;
  }
  return <Info size={14} strokeWidth={2} aria-hidden="true" />;
}

export function CanvasNoticeHost({
  service = canvasNoticeService,
  isFallbackRoot = false,
}: CanvasNoticeHostProps): React.ReactElement | null {
  useEffect(() => {
    if (isFallbackRoot) return undefined;
    return service.registerHost();
  }, [service, isFallbackRoot]);

  const notices = useSyncExternalStore(service.subscribe, service.list);
  const hasMainHost = useSyncExternalStore(service.subscribe, service.hasMountedHost);
  if (isFallbackRoot && hasMainHost) return null;
  if (notices.length === 0) return null;

  return (
    <div className="wf-canvas-notices nodrag nopan">
      {notices.map((notice) => {
        const hasActions = Boolean(notice.actions && notice.actions.length > 0);
        const showDismiss = notice.dismissible !== false;
        return (
          <div
            key={notice.id}
            className={[
              'wf-canvas-notice',
              'wf-toast',
              `wf-canvas-notice--${notice.level}`,
              `wf-toast--${notice.level}`,
              hasActions ? 'wf-canvas-notice--has-actions' : '',
            ].filter(Boolean).join(' ')}
            role={notice.level === 'error' || notice.level === 'warning' ? 'alert' : 'status'}
            aria-live={notice.level === 'error' ? 'assertive' : 'polite'}
            data-notice-kind={notice.kind}
            data-testid={notice.testId}
            onMouseEnter={() => service.pause(notice.id)}
            onMouseLeave={() => service.resume(notice.id)}
            onFocus={() => service.pause(notice.id)}
            onBlur={() => service.resume(notice.id)}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <span className="wf-canvas-notice__main">
              <span className="wf-canvas-notice__icon-badge" aria-hidden="true">
                <NoticeIcon notice={notice} />
              </span>
              <span className="wf-canvas-notice__message wf-toast__text">{notice.message}</span>
            </span>
            {hasActions ? (
              <span className="wf-canvas-notice__actions">
                {notice.actions!.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    disabled={action.disabled}
                    data-testid={action.testId}
                    {...(action.dataAttrs ?? {})}
                    className={`wf-canvas-notice__action wf-canvas-notice__action--${action.variant ?? 'secondary'} nodrag`}
                    onClick={(event) => {
                      event.stopPropagation();
                      action.onClick();
                    }}
                  >
                    {action.label}
                  </button>
                ))}
              </span>
            ) : null}
            {showDismiss ? (
              <button
                type="button"
                className="wf-canvas-notice__dismiss nodrag"
                aria-label="关闭通知"
                onClick={(event) => {
                  event.stopPropagation();
                  service.dismiss(notice.id);
                }}
              >
                <X size={13} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export default CanvasNoticeHost;
