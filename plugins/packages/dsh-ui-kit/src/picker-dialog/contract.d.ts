export const PICKER_DIALOG_CLASS = 'omx-pick-dialog'
export const PICKER_MEDIA_VARIANT_CLASS = 'omx-pick-dialog--media'
export const PICKER_MEDIA_ROOT_CLASS = '.omx-media-pick'
export const PICKER_CARD_WIDTH = 264
export const PICKER_GRID_GAP = 16

export const PICKER_DEFAULT_LAYOUT: {
  readonly columns: number
  readonly cardWidth: number
  readonly gap: number
  readonly leading: number
}

export interface PickerLayoutGeometry {
  columns: number
  cardWidth?: number
  gap?: number
  leading?: number
}

export function pickerDialogWidth(options: PickerLayoutGeometry): string
export function pickerExpectedWidthFromLayout(options: PickerLayoutGeometry): number
export function buildPickerDialogShellCss(options?: {
  rootClasses?: readonly string[]
  tabHeaderClasses?: readonly string[]
}): string
export function injectStyleOnce(id: string, css: string, doc?: Document | null): void

export const MODAL_CLOSE_BUTTON_STYLE_ID = 'omx-modal-close-button-styles'
export const MODAL_CLOSE_BUTTON_CSS: string
export function ensureModalCloseButtonStyles(doc?: Document | null): void

export const MEDIA_PICKER_CONTRACT_STYLE_ID = 'omx-media-picker-dialog-contract'
export const MEDIA_PICKER_STYLE_ID = 'omx-media-picker-dialog-styles'
export const MEDIA_PICKER_CSS: string
export function ensureMediaPickerStyles(doc?: Document | null): void
