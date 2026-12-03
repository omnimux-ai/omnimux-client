import { Button } from '../button/Button.tsx'
import { ModalDialog } from '../dialog/Dialog.tsx'
import {
  MediaPickerDialogBase,
  type MediaPickerDialogBaseProps,
  type MediaPickerDialogItem,
  type PickerHostDialogComponent,
  type PickerHostDialogProps,
} from './MediaPickerDialogBase.tsx'

export { MediaPickerDialogBase }
export type {
  MediaPickerDialogBaseProps,
  MediaPickerDialogItem,
  PickerHostDialogComponent,
  PickerHostDialogProps,
}

export type MediaPickerDialogProps = Omit<MediaPickerDialogBaseProps, 'DialogComponent' | 'ButtonComponent'>

/**
 * OmniMux 统一媒体/参考素材选择弹窗（默认绑定 dsh-ui-kit ModalDialog 与 Button）
 */
export function MediaPickerDialog(props: MediaPickerDialogProps) {
  return <MediaPickerDialogBase DialogComponent={ModalDialog} ButtonComponent={Button} {...props} />
}
