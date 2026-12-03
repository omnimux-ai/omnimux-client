import type { ReactNode } from 'react'

export interface PickerToolbarProps {
  children?: ReactNode
  className?: string
}

/**
 * 次级工具栏（左侧胶囊筛选或契约说明，右侧紧凑搜索框）
 */
export function PickerToolbar({ children, className = 'omx-picker-toolbar' }: PickerToolbarProps) {
  return <div className={className}>{children}</div>
}
