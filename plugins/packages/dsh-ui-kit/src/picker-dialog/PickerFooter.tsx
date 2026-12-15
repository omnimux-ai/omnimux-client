import type { ReactNode } from 'react'
import { Button } from '../button/Button.tsx'
import { resolveKitLocale } from '../internal/locale.ts'
import {
  PickerFallbackButton,
  type PickerHostButtonComponent,
  type PickerHostButtonProps,
} from './PickerFallbackButton.tsx'

export type PickerFooterButtonProps = PickerHostButtonProps

export interface PickerFooterBaseProps {
  meta?: ReactNode
  cancelLabel?: string
  confirmLabel?: string
  onCancel: () => void
  onConfirm: () => void
  confirmDisabled?: boolean
  busy?: boolean
  className?: string
  metaClassName?: string
  actionsClassName?: string
  ButtonComponent?: PickerHostButtonComponent
}

export type PickerFooterProps = Omit<PickerFooterBaseProps, 'ButtonComponent'>

/**
 * 统一选择器弹窗页脚（支持注入宿主 ButtonComponent，保持零 primitives 依赖）
 */
export function PickerFooterBase({
  meta,
  cancelLabel,
  confirmLabel,
  onCancel,
  onConfirm,
  confirmDisabled = false,
  busy = false,
  className = 'omx-picker-footer',
  metaClassName = 'omx-picker-meta',
  actionsClassName = 'omx-picker-actions',
  ButtonComponent = PickerFallbackButton,
}: PickerFooterBaseProps) {
  const isEn = resolveKitLocale() === 'en'
  const resolvedCancelLabel = cancelLabel ?? (isEn ? 'Cancel' : '取消')
  const resolvedConfirmLabel = confirmLabel ?? (isEn ? 'Add' : '添加')
  const Btn = ButtonComponent
  return (
    <div className={className}>
      {meta ? <div className={metaClassName}>{meta}</div> : null}
      <div className={actionsClassName}>
        <Btn variant="secondary" onClick={onCancel} disabled={Boolean(busy)}>
          {resolvedCancelLabel}
        </Btn>
        <Btn variant="primary" disabled={Boolean(confirmDisabled || busy)} onClick={onConfirm}>
          {resolvedConfirmLabel}
        </Btn>
      </div>
    </div>
  )
}

/**
 * 带 dsh-ui-kit Button 的默认导出封装
 */
export function PickerFooter(props: PickerFooterProps) {
  return <PickerFooterBase ButtonComponent={Button} {...props} />
}
