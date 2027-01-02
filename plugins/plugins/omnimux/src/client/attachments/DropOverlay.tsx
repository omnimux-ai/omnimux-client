import React from 'react';
import { createPortal } from 'react-dom';

export interface DropOverlayProps {
  active: boolean;
  title: string;
  description?: string;
  /** 宿主报告 canAcceptDrop:false 时进入禁用态：不描述投放，只提示不可添加。 */
  disabled?: boolean;
  /** 所属对话列根容器；传入时局部覆盖该列，缺省时回退到 document.body。 */
  container?: HTMLElement | null;
}

const UploadArrowIcon: React.FC = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 16V4" />
    <path d="M7 9l5-5 5 5" />
    <path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
  </svg>
);

export const DropOverlay: React.FC<DropOverlayProps> = (props) => {
  const { active, title, description, disabled, container } = props;

  if (!active || typeof document === 'undefined' || !document.body) {
    return null;
  }

  const scoped = Boolean(container && container.isConnected);
  const portalTarget = scoped && container ? container : document.body;
  const className = [
    'omx-att-drop-mask',
    scoped ? 'omx-att-drop-mask--scoped' : '',
    disabled ? 'omx-att-drop-mask--blocked' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return createPortal(
    <div
      className={className}
      role="status"
      data-omnimux-drop-overlay="true"
      data-omnimux-drop-scoped={scoped ? 'true' : 'false'}
      data-omnimux-drop-disabled={disabled ? 'true' : 'false'}
    >
      <div className="omx-att-drop-wrap">
        <div className="omx-att-drop-icon" aria-hidden="true">
          <UploadArrowIcon />
        </div>
        <div className="omx-att-drop-title">{title}</div>
        {!disabled && description ? <div className="omx-att-drop-desc">{description}</div> : null}
      </div>
    </div>,
    portalTarget,
  );
};
