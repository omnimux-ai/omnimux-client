import type { ComponentType, MouseEventHandler, ReactNode } from 'react'

export type PickerHostButtonVariant = 'primary' | 'secondary' | 'ghost' | 'outline' | 'danger'
export type PickerHostButtonSize = 'default' | 'sm' | 'xs'

export interface PickerHostButtonProps {
  variant?: PickerHostButtonVariant
  size?: PickerHostButtonSize
  disabled?: boolean | undefined
  onClick?: MouseEventHandler<HTMLButtonElement> | undefined
  children?: ReactNode | undefined
}

export type PickerHostButtonComponent = ComponentType<PickerHostButtonProps>

/**
 * 未注入宿主 ButtonComponent 时的纯语义兜底按钮（零 primitives 依赖）
 */
export function PickerFallbackButton({ onClick, disabled, children }: PickerHostButtonProps) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}> {/* // exempt-ui01: fallback button when ButtonComponent omitted */}
      {children}
    </button>
  )
}
