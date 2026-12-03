import { Button } from '../button/Button.tsx'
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
  loadingText = '正在加载…',
  emptyText = '暂无内容',
  action,
  className = 'omx-picker-empty',
  ButtonComponent = PickerFallbackButton,
}: PickerEmptyBaseProps) {
  const Btn = ButtonComponent
  return (
    <div className={className}>
      <p>{loading ? loadingText : emptyText}</p>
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
