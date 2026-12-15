import { useEffect } from 'react'
import type { ButtonHTMLAttributes, CSSProperties, MouseEvent, ReactNode } from 'react'

import { resolveKitLocale } from '../internal/locale.ts'
import { ensureModalCloseButtonStyles } from './contract.js'

export type ModalCloseButtonPlacement = 'external' | 'top-right' | 'inline'

export interface ModalCloseButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'title' | 'style'> {
  onClose?: (event: MouseEvent<HTMLButtonElement>) => void
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void
  onCancel?: (event: MouseEvent<HTMLButtonElement>) => void
  placement?: ModalCloseButtonPlacement
  ariaLabel?: string
  label?: string
  title?: string
  className?: string
  style?: CSSProperties
  icon?: ReactNode
}

/**
 * 全局统一模态框关闭按钮 (ModalCloseButton)
 * 具备 36px 正圆形、半透明浮雕背景、细腻微边框、细线几何 X 图标、柔和投影与 hover 微放大动画。
 */
export function ModalCloseButton({
  onClose,
  onClick,
  onCancel,
  placement = 'external',
  ariaLabel,
  label,
  title,
  className = '',
  style,
  icon,
  ...rest
}: ModalCloseButtonProps) {
  useEffect(() => {
    ensureModalCloseButtonStyles()
  }, [])

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    onClose?.(e)
    onClick?.(e)
    onCancel?.(e)
  }

  const accessibleName = ariaLabel || label || title || (resolveKitLocale() === 'en' ? 'Close' : '关闭')

  return (
    <button type="button" className={`omnimux-modal-close-btn is-${placement} omnimux-split-modal-close omnimux-insight-close ${className}`} onClick={handleClick} aria-label={accessibleName} title={title || label} style={style} {...rest}> {/* // exempt-ui01: modal close icon button */}
      {icon || (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      )}
    </button>
  )
}
