import React from 'react';
import { Crosshair, X } from 'lucide-react';
import { useT } from '../../i18n';
import { useCanvasDismissLayer } from '../utils/canvasDismissLayer.ts';

export interface CanvasRefPickBannerProps {
  targetLabel: string;
  pickedCount: number;
  onReturnToTarget: () => void;
  onCancel: () => void;
}

/**
 * 顶部居中浮动参考拾取提示条（不占文档流，不影响画布视口布局）。
 * 通过 useCanvasDismissLayer 注册 Escape 栈顶关闭（禁用外部点击关闭，保证节点点选可用）。
 */
export const CanvasRefPickBanner: React.FC<CanvasRefPickBannerProps> = ({
  targetLabel,
  pickedCount,
  onReturnToTarget,
  onCancel,
}) => {
  const t = useT();

  useCanvasDismissLayer({
    open: true,
    containsTarget: () => true,
    dismissOnOutsidePointerDown: false,
    dismissOnEscape: true,
    shouldHandleEscape: () =>
      typeof document === 'undefined'
      || !document.querySelector('[role="dialog"][aria-modal="true"], .wf-modal-backdrop, .wf-modal-card'),
    onDismiss: onCancel,
  });

  const stopEvent = (event: React.SyntheticEvent) => {
    event.stopPropagation();
  };

  return (
    <div
      className="wf-ref-pick-banner nodrag nopan"
      data-testid="wf-ref-pick-banner"
      role="status"
      aria-live="polite"
      onPointerDown={stopEvent}
      onMouseDown={stopEvent}
      onClick={stopEvent}
    >
      <Crosshair size={14} className="wf-ref-pick-banner__icon" aria-hidden="true" />
      <span className="wf-ref-pick-banner__text">
        {t('refPick.bannerPrompt').replace('{target}', targetLabel)}
      </span>
      {pickedCount > 0 ? (
        <span className="wf-ref-pick-banner__count" data-testid="wf-ref-pick-count">
          {t('refPick.pickedCount').replace('{count}', String(pickedCount))}
        </span>
      ) : null}
      <button
        type="button"
        className="wf-ref-pick-banner__btn nodrag"
        data-testid="wf-ref-pick-return-btn"
        onClick={onReturnToTarget}
      >
        {t('refPick.returnToNode')}
      </button>
      <button
        type="button"
        className="wf-ref-pick-banner__close nodrag"
        data-testid="wf-ref-pick-cancel-btn"
        title={t('refPick.doneEsc')}
        aria-label={t('refPick.doneEsc')}
        onClick={onCancel}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  );
};

export default CanvasRefPickBanner;
