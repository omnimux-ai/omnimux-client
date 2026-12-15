import { Button } from '../button/Button.tsx'
import { resolveKitLocale } from '../internal/locale.ts'
import {
  PickerFallbackButton,
  type PickerHostButtonComponent,
  type PickerHostButtonProps,
} from './PickerFallbackButton.tsx'

export type PickerEmptyButtonProps = PickerHostButtonProps

export interface PickerEmptyBaseProps {
  loading?: boolean
  loadingText?: string
  emptyText?: string
  action?: { label: string; onClick: () => void }
  className?: string
  ButtonComponent?: PickerHostButtonComponent
}

export type PickerEmptyProps = Omit<PickerEmptyBaseProps, 'ButtonComponent'>

/**
 * 选择器内容空态与加载态容器（支持注入宿主 ButtonComponent，保持零 primitives 依赖）
 */
export function PickerEmptyBase({
  loading = false,
  loadingText,
  emptyText,
  action,
  className = 'omx-picker-empty',
  ButtonComponent = PickerFallbackButton,
}: PickerEmptyBaseProps) {
  const isEn = resolveKitLocale() === 'en'
  const resolvedLoadingText = loadingText ?? (isEn ? 'Loading…' : '正在加载…')
  const resolvedEmptyText = emptyText ?? (isEn ? 'No items' : '暂无内容')
  const Btn = ButtonComponent
  return (
    <div className={className}>
      <p>{loading ? resolvedLoadingText : resolvedEmptyText}</p>
      {!loading && action ? (
        <Btn variant="secondary" size="sm" onClick={action.onClick}>
          {action.label}
        </Btn>
      ) : null}
    </div>
  )
}

/**
 * 带 dsh-ui-kit Button 的默认导出封装
 */
export function PickerEmpty(props: PickerEmptyProps) {
  return <PickerEmptyBase ButtonComponent={Button} {...props} />
}
