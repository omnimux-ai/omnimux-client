import { ButtonHTMLAttributes, CSSProperties, ComponentType, KeyboardEventHandler, MouseEvent, MouseEventHandler, ReactNode } from "react";
declare const PICKER_DIALOG_CLASS = 'omx-pick-dialog';
declare const PICKER_MEDIA_VARIANT_CLASS = 'omx-pick-dialog--media';
declare const PICKER_MEDIA_ROOT_CLASS = '.omx-media-pick';
declare const PICKER_CARD_WIDTH = 264;
declare const PICKER_GRID_GAP = 16;
declare const PICKER_DEFAULT_LAYOUT: {
  readonly columns: number;
  readonly cardWidth: number;
  readonly gap: number;
  readonly leading: number;
};
interface PickerLayoutGeometry {
  columns: number;
  cardWidth?: number;
  gap?: number;
  leading?: number;
}
declare function pickerDialogWidth(options: PickerLayoutGeometry): string;
declare function pickerExpectedWidthFromLayout(options: PickerLayoutGeometry): number;
declare function buildPickerDialogShellCss(options?: {
  rootClasses?: readonly string[];
  tabHeaderClasses?: readonly string[];
}): string;
declare function injectStyleOnce(id: string, css: string, doc?: Document | null): void;
declare const MODAL_CLOSE_BUTTON_STYLE_ID = 'omx-modal-close-button-styles';
declare const MODAL_CLOSE_BUTTON_CSS: string;
declare function ensureModalCloseButtonStyles(doc?: Document | null): void;
declare const MEDIA_PICKER_CONTRACT_STYLE_ID = 'omx-media-picker-dialog-contract';
declare const MEDIA_PICKER_STYLE_ID = 'omx-media-picker-dialog-styles';
declare const MEDIA_PICKER_CSS: string;
declare function ensureMediaPickerStyles(doc?: Document | null): void;
type ModalCloseButtonPlacement = 'external' | 'top-right' | 'inline';
interface ModalCloseButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'title' | 'style'> {
  onClose?: (event: MouseEvent<HTMLButtonElement>) => void;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  onCancel?: (event: MouseEvent<HTMLButtonElement>) => void;
  placement?: ModalCloseButtonPlacement;
  ariaLabel?: string;
  label?: string;
  title?: string;
  className?: string;
  style?: CSSProperties;
  icon?: ReactNode;
}
/**
 * 全局统一模态框关闭按钮 (ModalCloseButton)
 * 具备 36px 正圆形、半透明浮雕背景、细腻微边框、细线几何 X 图标、柔和投影与 hover 微放大动画。
 */
declare function ModalCloseButton({ onClose, onClick, onCancel, placement, ariaLabel, label, title, className, style, icon, ...rest }: ModalCloseButtonProps): import("react").JSX.Element;
interface PickerHeaderTabItem {
  id: string;
  label: string;
}
interface PickerHeaderTabsProps {
  tabs: readonly PickerHeaderTabItem[];
  activeTab: string;
  onTabChange: (id: string) => void;
  ariaLabel?: string;
  className?: string;
  tabClassName?: string;
  headerClassName?: string;
  leading?: ReactNode;
  extra?: ReactNode;
}
/**
 * 单层顶栏 Tab 组件（Tab-as-Header 架构）
 */
declare function PickerHeaderTabs({ tabs, activeTab, onTabChange, ariaLabel, className, tabClassName, headerClassName, leading, extra }: PickerHeaderTabsProps): import("react").JSX.Element;
interface PickerToolbarProps {
  children?: ReactNode;
  className?: string;
}
/**
 * 次级工具栏（左侧胶囊筛选或契约说明，右侧紧凑搜索框）
 */
declare function PickerToolbar({ children, className }: PickerToolbarProps): import("react").JSX.Element;
interface PickerFilterPillItem {
  id: string;
  label: string;
}
interface PickerFilterPillsProps {
  pills: readonly PickerFilterPillItem[];
  activePill: string;
  onPillChange: (id: string) => void;
  ariaLabel?: string;
  className?: string;
  pillClassName?: string;
}
/**
 * 筛选胶囊标签组（仅 1 项或为空时不展示伪筛选栏）
 */
declare function PickerFilterPills({ pills, activePill, onPillChange, ariaLabel, className, pillClassName }: PickerFilterPillsProps): import("react").JSX.Element | null;
interface PickerSearchInputProps {
  value: string;
  onChange: (val: string) => void;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  placeholder?: string;
  ariaLabel?: string;
  clearAriaLabel?: string;
  className?: string;
  inputClassName?: string;
  iconClassName?: string;
  clearClassName?: string;
}
/**
 * 紧凑搜索框（带图标与一键清空）
 */
declare function PickerSearchInput({ value, onChange, onKeyDown, placeholder, ariaLabel, clearAriaLabel, className, inputClassName, iconClassName, clearClassName }: PickerSearchInputProps): import("react").JSX.Element;
type PickerHostButtonVariant = 'primary' | 'secondary' | 'ghost' | 'outline' | 'danger';
type PickerHostButtonSize = 'default' | 'sm' | 'xs';
interface PickerHostButtonProps {
  variant?: PickerHostButtonVariant;
  size?: PickerHostButtonSize;
  disabled?: boolean | undefined;
  onClick?: MouseEventHandler<HTMLButtonElement> | undefined;
  children?: ReactNode | undefined;
}
type PickerHostButtonComponent = ComponentType<PickerHostButtonProps>;
type PickerFooterButtonProps = PickerHostButtonProps;
interface PickerFooterBaseProps {
  meta?: ReactNode;
  cancelLabel?: string;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
  confirmDisabled?: boolean;
  busy?: boolean;
  className?: string;
  metaClassName?: string;
  actionsClassName?: string;
  ButtonComponent?: PickerHostButtonComponent;
}
type PickerFooterProps = Omit<PickerFooterBaseProps, 'ButtonComponent'>;
/**
 * 统一选择器弹窗页脚（支持注入宿主 ButtonComponent，保持零 primitives 依赖）
 */
declare function PickerFooterBase({ meta, cancelLabel, confirmLabel, onCancel, onConfirm, confirmDisabled, busy, className, metaClassName, actionsClassName, ButtonComponent }: PickerFooterBaseProps): import("react").JSX.Element;
/**
 * 带 dsh-ui-kit Button 的默认导出封装
 */
declare function PickerFooter(props: PickerFooterProps): import("react").JSX.Element;
type PickerEmptyButtonProps = PickerHostButtonProps;
interface PickerEmptyBaseProps {
  loading?: boolean;
  loadingText?: string;
  emptyText?: string;
  action?: {
    label: string;
    onClick: () => void;
  };
  className?: string;
  ButtonComponent?: PickerHostButtonComponent;
}
type PickerEmptyProps = Omit<PickerEmptyBaseProps, 'ButtonComponent'>;
/**
 * 选择器内容空态与加载态容器（支持注入宿主 ButtonComponent，保持零 primitives 依赖）
 */
declare function PickerEmptyBase({ loading, loadingText, emptyText, action, className, ButtonComponent }: PickerEmptyBaseProps): import("react").JSX.Element;
/**
 * 带 dsh-ui-kit Button 的默认导出封装
 */
declare function PickerEmpty(props: PickerEmptyProps): import("react").JSX.Element;
interface PickerAddCardProps {
  label?: string;
  desc?: string;
  ariaLabel?: string;
  disabled?: boolean;
  onClick?: () => void;
  onDropFiles?: (files: File[]) => void;
  className?: string;
}
/**
 * 网格首位虚线上传卡（1:1 方形虚线缩略图 + 居中加号 + 标题/副标题，支持点击与拖拽文件）
 */
declare function PickerAddCard({ label, desc, ariaLabel, disabled, onClick, onDropFiles, className }: PickerAddCardProps): import("react").JSX.Element;
interface PickerMediaCardItem {
  id: string;
  title: string;
  subtitle?: string;
  badgeLabel?: string;
  url: string;
  thumbUrl?: string;
  mediaKind?: 'image' | 'video';
  missing?: boolean;
  alreadyAdded?: boolean;
  disabled?: boolean;
  mime?: string;
  sizeBytes?: number;
  raw?: unknown;
}
interface PickerCardProps {
  item: PickerMediaCardItem;
  selected?: boolean;
  alreadyAdded?: boolean;
  disabled?: boolean;
  alreadyLabel?: string;
  missingLabel?: string;
  onToggle: (item: PickerMediaCardItem) => void;
  onDoubleClick?: (item: PickerMediaCardItem) => void;
}
/**
 * 标准 1:1 媒体微卡（支持图像与视频缩略图、勾选态、来源角标、已添加/缺失徽章、键盘可达与双击快选）
 */
declare function PickerCard({ item, selected, alreadyAdded, disabled, alreadyLabel, missingLabel, onToggle, onDoubleClick }: PickerCardProps): import("react").JSX.Element;
interface PickerHostDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  closeLabel?: string;
  footer?: ReactNode;
  children?: ReactNode;
}
type PickerHostDialogComponent = ComponentType<PickerHostDialogProps>;
interface MediaPickerDialogItem extends PickerMediaCardItem {
  source?: string;
  searchText?: string;
  dedupeKey?: string;
}
interface MediaPickerDialogBaseProps {
  open: boolean;
  onClose: () => void;
  title: string;
  tabs: readonly PickerHeaderTabItem[];
  defaultTab?: string;
  tabsAriaLabel?: string;
  items: readonly MediaPickerDialogItem[];
  multiple?: boolean;
  maxSelect?: number;
  occupied?: number;
  alreadyIds?: ReadonlySet<string> | readonly string[];
  toolbarHint?: string;
  pills?: readonly PickerFilterPillItem[];
  pillsAriaLabel?: string;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  emptyText?: string;
  emptySearchText?: string;
  loadError?: string;
  loading?: boolean;
  loadingText?: string;
  showUploadCard?: boolean;
  uploadLabel?: string;
  uploadDesc?: string;
  accept?: string;
  alreadyLabel?: string;
  missingLabel?: string;
  closeLabel?: string;
  cancelLabel?: string;
  confirmLabel?: string;
  selectionMetaFormatter?: (info: {
    selectedCount: number;
    remaining: number;
    items: MediaPickerDialogItem[];
  }) => string;
  onConfirm: (selected: MediaPickerDialogItem[]) => void | Promise<void>;
  closeOnConfirm?: boolean;
  quickConfirmOnDoubleClick?: boolean;
  onUploadClick?: (triggerFileInput: () => void) => void;
  onUploadFiles?: (files: File[]) => void;
  headerLeading?: ReactNode;
  headerExtra?: ReactNode;
  activeTab?: string;
  onTabChange?: (id: string) => void;
  activePill?: string;
  onPillChange?: (id: string) => void;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  filterItemsLocally?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  loadMoreLabel?: string;
  loadingMoreLabel?: string;
  onLoadMore?: () => void;
  className?: string;
  DialogComponent?: PickerHostDialogComponent;
  ButtonComponent?: PickerHostButtonComponent;
}
/**
 * OmniMux 统一媒体/参考素材选择弹窗底座（支持注入宿主 DialogComponent 与 ButtonComponent，保持零 primitives 依赖）
 */
declare function MediaPickerDialogBase({ open, onClose, title, tabs, defaultTab, tabsAriaLabel, items, multiple, maxSelect, occupied, alreadyIds, toolbarHint, pills, pillsAriaLabel, searchPlaceholder, searchAriaLabel, emptyText, emptySearchText, loadError, loading, loadingText, showUploadCard, uploadLabel, uploadDesc, accept, alreadyLabel, missingLabel, closeLabel, cancelLabel, confirmLabel, selectionMetaFormatter, onConfirm, closeOnConfirm, quickConfirmOnDoubleClick, onUploadClick, onUploadFiles, headerLeading, headerExtra, activeTab: controlledActiveTab, onTabChange, activePill: controlledActivePill, onPillChange, searchQuery: controlledSearchQuery, onSearchQueryChange, filterItemsLocally, hasMore, loadingMore, loadMoreLabel, loadingMoreLabel, onLoadMore, className, DialogComponent, ButtonComponent }: MediaPickerDialogBaseProps): import("react").JSX.Element;
type MediaPickerDialogProps = Omit<MediaPickerDialogBaseProps, 'DialogComponent' | 'ButtonComponent'>;
/**
 * OmniMux 统一媒体/参考素材选择弹窗（默认绑定 dsh-ui-kit ModalDialog 与 Button）
 */
declare function MediaPickerDialog(props: MediaPickerDialogProps): import("react").JSX.Element;
export { MEDIA_PICKER_CONTRACT_STYLE_ID, MEDIA_PICKER_CSS, MEDIA_PICKER_STYLE_ID, MODAL_CLOSE_BUTTON_CSS, MODAL_CLOSE_BUTTON_STYLE_ID, MediaPickerDialog, MediaPickerDialogBase, type MediaPickerDialogBaseProps, type MediaPickerDialogItem, type MediaPickerDialogProps, ModalCloseButton, type ModalCloseButtonPlacement, type ModalCloseButtonProps, PICKER_CARD_WIDTH, PICKER_DEFAULT_LAYOUT, PICKER_DIALOG_CLASS, PICKER_GRID_GAP, PICKER_MEDIA_ROOT_CLASS, PICKER_MEDIA_VARIANT_CLASS, PickerAddCard, type PickerAddCardProps, PickerCard, type PickerCardProps, PickerEmpty, PickerEmptyBase, type PickerEmptyBaseProps, type PickerEmptyButtonProps, type PickerEmptyProps, type PickerFilterPillItem, PickerFilterPills, type PickerFilterPillsProps, PickerFooter, PickerFooterBase, type PickerFooterBaseProps, type PickerFooterButtonProps, type PickerFooterProps, type PickerHeaderTabItem, PickerHeaderTabs, type PickerHeaderTabsProps, type PickerHostDialogComponent, type PickerHostDialogProps, type PickerLayoutGeometry, type PickerMediaCardItem, PickerSearchInput, type PickerSearchInputProps, PickerToolbar, type PickerToolbarProps, buildPickerDialogShellCss, ensureMediaPickerStyles, ensureModalCloseButtonStyles, injectStyleOnce, pickerDialogWidth, pickerExpectedWidthFromLayout };
//# sourceMappingURL=picker-dialog.d.ts.map