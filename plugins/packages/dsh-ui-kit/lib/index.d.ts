import { TooltipSide } from "@deepseek-ai/dsh-client-ui-primitives";
import { ButtonHTMLAttributes, CSSProperties, ComponentType, HTMLAttributes, InputHTMLAttributes, JSX, MouseEvent, ReactNode, ReactPortal, Ref, TableHTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from "react";
interface CompatIconProps {
  size?: number | undefined;
  className?: string | undefined;
}
type IconComponent = ComponentType<CompatIconProps>;
declare const IconCheckOutline16: IconComponent;
declare const IconChevronDownOutline14: IconComponent;
declare const IconChevronUpOutline14: IconComponent;
declare const IconChevronLeftOutline14: IconComponent;
declare const IconCloseFill14: IconComponent;
declare const IconCloseOutline16: IconComponent;
declare const IconCopyOutline16: IconComponent;
declare const IconDownloadOutline16: IconComponent;
declare const IconEditOutline16: IconComponent;
declare const IconEllipsisOutline16: IconComponent;
declare const IconLoadingOutline16: IconComponent;
declare const IconPaperclipOutline16: IconComponent;
declare const IconPlayOutline16: IconComponent;
declare const IconPlusOutline16: IconComponent;
declare const IconRefreshOutline14: IconComponent;
declare const IconRefreshOutline16: IconComponent;
declare const IconRightUpOutline14: IconComponent;
declare const IconSearchOutline16: IconComponent;
declare const IconSendOutline16: IconComponent;
declare const IconStopFill16: IconComponent;
declare const IconTrashOutline16: IconComponent;
/**
 * Unified OmniMux motion language (--omnimux-motion-* CSS custom properties).
 * Intentionally uses `--omnimux-motion-*` instead of `--dsw-*` because upstream runtime
 * `--dsw-*` tokens are strictly allowlist-locked by verify-dsw-tokens.mjs.
 */
declare const MOTION_VARS: {
  readonly easeOut: "cubic-bezier(0.16, 1, 0.3, 1)";
  readonly easeSpatial: "cubic-bezier(0.32, 0.72, 0, 1)";
  readonly easeExit: "cubic-bezier(0.32, 0, 0.67, 0)";
  readonly easeLinear: "linear";
  readonly easeSpring: "linear(0, 0.009, 0.035 2.1%, 0.141 4.4%, 0.723 12.9%, 0.938 16.7%, 1.017 19.3%, 1.044 21.8%, 1.048 24.5%, 1.038 27.9%, 1.011 36.1%, 0.998 44.6%, 1.001 58.6%, 1)";
  readonly durPress: "90ms";
  readonly durFast: "140ms";
  readonly durBase: "200ms";
  readonly durSheet: "260ms";
  readonly durSpring: "320ms";
  readonly durReducedOpacity: "120ms";
  readonly pressScale: "0.96";
  readonly pressScaleSubtle: "0.985";
};
declare const MOTION_TOKENS_CSS: string;
declare function ensureMotionTokens(): void;
type AccentPresetId = "indigo" | "sky" | "mint" | "coral";
interface AccentPalette {
  readonly solid: string;
  readonly hover: string;
  readonly onSolid: string;
  readonly container: string;
  readonly onContainer: string;
  readonly ring: string;
  readonly halo: string;
}
interface AccentPresetSpec {
  readonly id: AccentPresetId;
  readonly label: string;
  readonly labelEn: string;
  readonly light: AccentPalette;
  readonly dark: AccentPalette;
}
declare const DEFAULT_ACCENT_PRESET: AccentPresetId;
declare const ACCENT_PRESET_IDS: readonly AccentPresetId[];
declare const ACCENT_STORAGE_KEY = "omnimux.ui.accent";
declare const ACCENT_DATA_ATTR = "data-omnimux-accent";
declare const ACCENT_CHANGE_EVENT = "omnimux-accent-change";
declare const ACCENT_PRESETS: Readonly<Record<AccentPresetId, AccentPresetSpec>>;
declare const ACCENT_TOKENS_CSS: string;
interface AccentStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
interface AccentTargetLike {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}
interface ApplyAccentOptions {
  root?: AccentTargetLike | null;
  storage?: AccentStorageLike | null;
  persist?: boolean;
}
declare function isAccentPresetId(value: unknown): value is AccentPresetId;
declare function normalizeAccentPreset(value: unknown): AccentPresetId;
declare function readAccentPreset(storage?: AccentStorageLike | null): AccentPresetId;
declare function applyAccentPreset(preset: AccentPresetId | string, options?: ApplyAccentOptions): AccentPresetId;
declare function initAccentPreference(options?: Omit<ApplyAccentOptions, "persist">): AccentPresetId;
declare function subscribeAccentPreset(listener: (preset: AccentPresetId) => void): () => void;
declare function ensureAccentTokens(): void;
type ComposerPrimaryActionMode = "send" | "stop" | "sending";
type ComposerCardSurface = "solid" | "glass";
interface ComposerPrimaryAction {
  mode: ComposerPrimaryActionMode;
  label: string;
  disabled?: boolean | undefined;
  onClick?: (() => void) | undefined;
}
interface ComposerCardProps {
  cardRef?: Ref<HTMLDivElement> | undefined;
  cardClassName?: string | undefined;
  toolbarClassName?: string | undefined;
  surface?: ComposerCardSurface | undefined;
  accessory?: ReactNode | undefined;
  leadingTools?: ReactNode | undefined;
  trailingTools?: ReactNode | undefined;
  primaryAction: ComposerPrimaryAction;
  onFocusRequest?: (() => void) | undefined;
  children: ReactNode;
}
/**
 * Floating elevated composer card aligned with the host conversation InputBar.
 * Uses `data-dsh-ui-kit-composer-card` so host single-session density hooks
 * targeting `[data-composer-card]` do not collide with custom plugin slots.
 */
declare function ComposerCard({ cardRef, cardClassName, toolbarClassName, surface, accessory, leadingTools, trailingTools, primaryAction, onFocusRequest, children }: ComposerCardProps): import("react").JSX.Element;
type ButtonVariant = "primary" | "ink" | "tonal" | "secondary" | "ghost" | "outline" | "danger";
type ButtonSize = "default" | "sm" | "xs";
type ButtonShape = "default" | "pill";
interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  shape?: ButtonShape;
  loading?: boolean;
  /** Disable `:active` tactile press scale on dense toolbar/inline controls. */
  staticScale?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  type?: "button" | "submit" | "reset";
}
/**
 * 32 / 28 / 24 workbench button. Consumes `--dsw-alias-*` tokens so light and
 * dark both follow the host theme (including OmniMux full-shell tint).
 */
declare const Button: import("react").ForwardRefExoticComponent<ButtonProps & import("react").RefAttributes<HTMLButtonElement>>;
interface IconButtonProps extends Omit<ButtonProps, "leadingIcon" | "trailingIcon" | "children"> {
  /** Required accessible name. Also used as tooltip when `title` is omitted. */
  "aria-label": string;
  /** Tooltip copy. Falls back to `aria-label`. */
  title?: string;
  tooltipSide?: TooltipSide;
  children: ReactNode;
}
/** Square icon-only button with an official Tooltip and a required aria-label. */
declare const IconButton: import("react").ForwardRefExoticComponent<IconButtonProps & import("react").RefAttributes<HTMLButtonElement>>;
type CopyState = "idle" | "copied" | "error";
interface CopyButtonProps extends Omit<ButtonProps, "onClick" | "size" | "variant" | "onCopy" | "onError"> {
  /** Text content to copy, or an accessor function returning text / Promise<string>. */
  text: string | (() => string | Promise<string>);
  /** Reset timeout in ms, defaults to 2000. */
  timeout?: number;
  /** Idle button label, defaults to '复制'. Pass empty string or null to hide label. */
  label?: string;
  /** Success label, defaults to '已复制'. */
  copiedLabel?: string;
  /** Error label, defaults to '复制失败'. */
  errorLabel?: string;
  /** Button size tier, defaults to 'sm'. */
  size?: ButtonSize;
  /** Button visual variant, defaults to 'ghost'. */
  variant?: ButtonVariant;
  /** Callback fired after successfully copying to clipboard. */
  onCopy?: (text: string) => void;
  /** Callback fired if copying to clipboard fails. */
  onError?: (err: Error) => void;
  /** Whether to render state icons, defaults to true. */
  showIcon?: boolean;
  /** Optional click handler callback. */
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
}
/**
 * One-click copy button with 2s automatic reset state machine and clipboard fallback.
 */
declare const CopyButton: import("react").ForwardRefExoticComponent<CopyButtonProps & import("react").RefAttributes<HTMLButtonElement>>;
type BadgeVariant = "default" | "neutral" | "brand" | "success" | "warning" | "error" | "info";
type BadgeShape = "capsule" | "dot" | "square";
type BadgeSize = "sm" | "md" | "lg";
interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  /** Visual semantic variant, defaults to 'default'. */
  variant?: BadgeVariant;
  /** Shape style, defaults to 'capsule'. */
  shape?: BadgeShape;
  /** Size tier, defaults to 'md'. */
  size?: BadgeSize;
  /** Whether to render as an isolated status dot without label/count. */
  dot?: boolean;
  /** Optional numerical badge count. Displays `${maxCount}+` if count exceeds maxCount. */
  count?: number;
  /** Maximum display count threshold, defaults to 99. */
  maxCount?: number;
  /** Optional leading icon node. */
  icon?: ReactNode;
  /** Custom class name. */
  className?: string;
  /** Child label content. */
  children?: ReactNode;
}
/**
 * Universal badge / status indicator conforming to official `--dsw-alias-*` tokens.
 */
declare const Badge: import("react").ForwardRefExoticComponent<BadgeProps & import("react").RefAttributes<HTMLSpanElement>>;
type TileSelectionMode = "checkbox" | "radio";
interface SelectableTileProps {
  /** Unique identifier for the tile. */
  id: string;
  /** Whether the tile is currently selected. */
  selected?: boolean;
  /** Main tile title. */
  title: ReactNode;
  /** Subtitle or explanatory text. */
  description?: ReactNode;
  /** Status badge slot. */
  badge?: ReactNode;
  /** Leading icon or avatar slot. */
  icon?: ReactNode;
  /** Extra slot for trailing actions or metadata. */
  extra?: ReactNode;
  /** Whether the tile is disabled. */
  disabled?: boolean;
  /** Whether the tile is in a loading state. */
  loading?: boolean;
  /** Selection mode: 'checkbox' or 'radio', defaults to 'checkbox'. */
  selectionType?: TileSelectionMode;
  /** Callback fired when selection state changes. */
  onChange?: (selected: boolean, id: string) => void;
  /** Custom class name. */
  className?: string;
}
/**
 * Multi-line block-level selectable tile solving the 32px Button constraint.
 * Supports keyboard navigation (Space / Enter) and official `--dsw-alias-*` tokens.
 */
declare const SelectableTile: import("react").ForwardRefExoticComponent<SelectableTileProps & import("react").RefAttributes<HTMLDivElement>>;
type SwitchSize = "default" | "sm";
interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "role" | "onChange"> {
  /** Controlled on/off state. */
  checked: boolean;
  /** Called with the requested next boolean state. */
  onChange?: (checked: boolean) => void;
  /** Visual size preset. */
  size?: SwitchSize;
}
/**
 * macOS-style capsule toggle switch driven strictly by `aria-checked`,
 * `--omnimux-accent-solid`, and `--omnimux-motion-ease-spring`.
 */
declare const Switch: import("react").ForwardRefExoticComponent<SwitchProps & import("react").RefAttributes<HTMLButtonElement>>;
type SortDirection = "asc" | "desc" | null;
interface TableProps extends TableHTMLAttributes<HTMLTableElement> {
  /** Whether the table header sticks to the top of its scroll container. */
  stickyHeader?: boolean;
  /** Whether cell borders are visible around every cell. */
  bordered?: boolean;
  /** Dense mode with reduced cell padding. */
  dense?: boolean;
}
declare const Table: import("react").ForwardRefExoticComponent<TableProps & import("react").RefAttributes<HTMLTableElement>>;
interface TableHeaderProps extends HTMLAttributes<HTMLTableSectionElement> {}
declare const TableHeader: import("react").ForwardRefExoticComponent<TableHeaderProps & import("react").RefAttributes<HTMLTableSectionElement>>;
interface TableBodyProps extends HTMLAttributes<HTMLTableSectionElement> {}
declare const TableBody: import("react").ForwardRefExoticComponent<TableBodyProps & import("react").RefAttributes<HTMLTableSectionElement>>;
interface TableRowProps extends HTMLAttributes<HTMLTableRowElement> {
  /** Whether this row is currently selected/highlighted. */
  selected?: boolean;
}
declare const TableRow: import("react").ForwardRefExoticComponent<TableRowProps & import("react").RefAttributes<HTMLTableRowElement>>;
interface TableCellProps extends TdHTMLAttributes<HTMLTableCellElement> {
  /** Text alignment inside cell. */
  align?: "left" | "center" | "right" | undefined;
}
declare const TableCell: import("react").ForwardRefExoticComponent<TableCellProps & import("react").RefAttributes<HTMLTableCellElement>>;
interface TableHeadProps extends ThHTMLAttributes<HTMLTableCellElement> {
  /** Text alignment inside header cell. */
  align?: "left" | "center" | "right" | undefined;
  /** Whether this column header is clickable for sorting. */
  sortable?: boolean | undefined;
  /** Current sort direction. */
  sortDirection?: SortDirection | undefined;
}
declare const TableHead: import("react").ForwardRefExoticComponent<TableHeadProps & import("react").RefAttributes<HTMLTableCellElement>>;
interface HeaderContext<T> {
  column: ColumnDef<T>;
  sortDirection: SortDirection;
  toggleSort: () => void;
}
interface CellContext<T> {
  row: T;
  rowIndex: number;
  column: ColumnDef<T>;
  value: unknown;
}
interface ColumnDef<T> {
  /** Unique column key. */
  id: string;
  /** Header display node or render function. */
  header: ReactNode | ((ctx: HeaderContext<T>) => ReactNode);
  /** Key on row data object. */
  accessorKey?: keyof T;
  /** Custom data accessor function. */
  accessorFn?: (row: T) => unknown;
  /** Custom cell render function. */
  cell?: (ctx: CellContext<T>) => ReactNode;
  /** Whether the column supports sorting. */
  sortable?: boolean;
  /** Fixed width or percentage. */
  width?: number | string;
  /** Minimum width. */
  minWidth?: number;
  /** Content text alignment. */
  align?: "left" | "center" | "right";
}
interface DataTableProps<T> {
  /** Array of row data records. */
  data: T[];
  /** Column definitions. */
  columns: ColumnDef<T>[];
  /** Accessor or function to extract unique row key. */
  rowKey: keyof T | ((row: T) => string);
  /** Controlled array of selected row keys. */
  selectedRowKeys?: string[];
  /** Selection change callback. */
  onSelectionChange?: (selectedKeys: string[], selectedRows: T[]) => void;
  /** Row selection mode: 'none' | 'single' | 'multiple', defaults to 'none'. */
  selectionMode?: "none" | "single" | "multiple";
  /** Currently active sort key. */
  sortKey?: string | null;
  /** Currently active sort direction. */
  sortDirection?: SortDirection;
  /** Callback fired on sort state change. */
  onSortChange?: (sortKey: string | null, direction: SortDirection) => void;
  /** Whether data is loading. */
  loading?: boolean;
  /** Custom empty state content. Defaults to EmptyState. */
  emptyContent?: ReactNode;
  /** Localized fallback empty state title when emptyContent is omitted. */
  emptyTitle?: string;
  /** Accessible label for select-all checkbox in multiple selection mode. */
  selectAllLabel?: string;
  /** Accessible label builder for row selection checkboxes/radios. */
  selectRowLabel?: (rowIndex: number) => string;
  /** Sticky header styling. */
  stickyHeader?: boolean;
  /** Whether horizontal scroll indicators are enabled, defaults to true. */
  scrollX?: boolean;
  /** Custom root wrapper className. */
  className?: string;
  /** Row className string or generator function. */
  rowClassName?: string | ((row: T, index: number) => string);
  /** Row click callback. */
  onRowClick?: (row: T, index: number) => void;
}
/**
 * Generic declarative high-level data table with sorting, multi-selection,
 * horizontal scroll indicators, and EmptyState integration.
 */
declare function DataTable<T>({ data, columns, rowKey, selectedRowKeys, onSelectionChange, selectionMode, sortKey, sortDirection, onSortChange, loading, emptyContent, emptyTitle, selectAllLabel, selectRowLabel, stickyHeader, scrollX, className, rowClassName, onRowClick }: DataTableProps<T>): JSX.Element;
type MediaAspectRatio = "16:9" | "4:3" | "1:1" | "9:16" | "16:10";
type MediaCardVariant = "boxed" | "tray";
interface MediaCardProps {
  /** Card title text or node. */
  title: ReactNode;
  /** Image URL for media cover. */
  coverUrl?: string;
  /** Custom node for media cover (e.g. video player or SVG). */
  coverNode?: ReactNode;
  /** Display aspect ratio, defaults to '16:9'. */
  aspectRatio?: MediaAspectRatio;
  /** Visual card presentation: boxed (default) or frameless tray. */
  variant?: MediaCardVariant;
  /** Secondary subtitle or description. */
  subtitle?: ReactNode;
  /** Top-right badge slot (typically a Badge component). */
  badge?: ReactNode;
  /** Top-right interactive actions rendered beside the badge slot. */
  cornerActions?: ReactNode;
  /** Right-aligned action control in the title row (e.g. ellipsis menu trigger). */
  titleActions?: ReactNode;
  /** Bottom footer metadata node. */
  footer?: ReactNode;
  /** Quick action buttons revealed on hover. */
  actions?: ReactNode;
  /** Whether the card is selected. */
  selected?: boolean;
  /** Whether the card is disabled. */
  disabled?: boolean;
  /** Whether the card is in a loading state. */
  loading?: boolean;
  /** Click handler for the card. */
  onClick?: () => void;
  /** Custom class name. */
  className?: string;
}
/**
 * Media display card with aspect ratio constraints, top-right badge,
 * hover actions overlay, optional tray presentation, and footer metadata slot.
 */
declare const MediaCard: import("react").ForwardRefExoticComponent<MediaCardProps & import("react").RefAttributes<HTMLDivElement>>;
interface CardGridProps extends HTMLAttributes<HTMLDivElement> {
  /** Grid items. */
  children: ReactNode;
  /** Minimum width for each column item, defaults to '220px'. */
  minItemWidth?: number | string;
  /** Grid gap between cards, defaults to '16px'. */
  gap?: number | string;
  /** Maximum number of columns, optional. */
  maxColumns?: number;
  /** Custom class name. */
  className?: string;
}
/**
 * Responsive fluid card grid container for MediaCard and other card items.
 */
declare const CardGrid: import("react").ForwardRefExoticComponent<CardGridProps & import("react").RefAttributes<HTMLDivElement>>;
type PortalContainer = HTMLElement | (() => HTMLElement | null) | null | undefined;
/**
 * Resolves a portal container element safely, defaulting to `document.body` if available.
 */
declare function resolvePortalContainer(container?: PortalContainer): HTMLElement | null;
/**
 * Safely renders React children into a DOM portal with SSR protection.
 */
declare function createPortalSafe(children: ReactNode, container?: PortalContainer, key?: string | null): ReactPortal | null;
type DrawerPlacement = "right" | "left" | "top" | "bottom";
interface DrawerProps {
  /** Whether the drawer is visible. */
  open: boolean;
  /** Close event callback. */
  onClose: () => void;
  /** Drawer header title. */
  title?: ReactNode;
  /** Subtitle or secondary description under title. */
  description?: ReactNode;
  /** Main drawer body content. */
  children: ReactNode;
  /** Bottom action footer slot. */
  footer?: ReactNode;
  /** Drawer slide-in placement, defaults to 'right'. */
  placement?: DrawerPlacement;
  /** Drawer width for 'left' | 'right' placements, defaults to 400. */
  width?: number | string;
  /** Drawer height for 'top' | 'bottom' placements, defaults to 320. */
  height?: number | string;
  /** Whether to show top-right close icon button, defaults to true. */
  closable?: boolean;
  /** Whether clicking the backdrop overlay triggers onClose, defaults to true. */
  closeOnOverlayClick?: boolean;
  /** Whether pressing the Escape key triggers onClose, defaults to true. */
  closeOnEsc?: boolean;
  /** Target portal mount container, defaults to document.body. */
  container?: PortalContainer;
  /** Accessible label for the close button. */
  closeLabel?: string;
  /** Custom class name for the drawer panel. */
  className?: string;
}
/**
 * Accessible slide-in drawer panel with multi-directional animation,
 * FocusTrap, Escape key handling, and scroll lock prevention.
 */
declare function Drawer({ open, onClose, title, description, children, footer, placement, width, height, closable, closeOnOverlayClick, closeOnEsc, container, closeLabel, className }: DrawerProps): JSX.Element | null;
interface DrawerPortalProps {
  children: ReactNode;
  container?: PortalContainer;
}
/**
 * Portal wrapper for Drawer with SSR safety and container resolution.
 */
declare function DrawerPortal({ children, container }: DrawerPortalProps): ReactPortal | null;
interface SearchFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "type" | "value" | "defaultValue" | "onChange"> {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  onClear?: () => void;
  debounceMs?: number;
  shortcut?: string;
  stretch?: boolean;
  clearLabel?: string;
}
interface SearchFieldHandle {
  focus: () => void;
  clear: () => void;
}
/**
 * Search field: leading search icon, optional shortcut kbd, and a clear control.
 * Uncontrolled `debounceMs` (default 200) batches `onValueChange`. Pass `0`
 * (or a controlled `value`) to emit immediately.
 */
declare const SearchField: import("react").ForwardRefExoticComponent<SearchFieldProps & import("react").RefAttributes<SearchFieldHandle>>;
interface InputFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "prefix"> {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  prefix?: ReactNode;
  suffix?: ReactNode;
}
/**
 * Labeled single-line field with prefix / suffix slots, hint, and error text.
 * Height stays 32px to line up with Button and SearchField.
 */
declare const InputField: import("react").ForwardRefExoticComponent<InputFieldProps & import("react").RefAttributes<HTMLInputElement>>;
interface DropdownOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  icon?: ReactNode;
  danger?: boolean;
  group?: string;
  meta?: ReactNode;
  searchText?: string;
}
interface DropdownSelectProps {
  value?: string;
  options: readonly DropdownOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  id?: string;
  align?: "start" | "end";
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  maxVisibleRows?: number;
  prefix?: ReactNode;
}
/**
 * 32px select built on the official Menu. Never renders a native `<select>`.
 */
declare function DropdownSelect({ value, options, onChange, placeholder, disabled, className, "aria-label": ariaLabel, id, align, searchable, searchPlaceholder, emptyText, maxVisibleRows, prefix }: DropdownSelectProps): import("react").JSX.Element;
interface ToolbarProps extends HTMLAttributes<HTMLDivElement> {
  left?: ReactNode;
  right?: ReactNode;
  compact?: boolean;
}
/**
 * Single-row 44–48px toolbar. Left holds search + filters, right holds actions.
 * Children never wrap.
 */
declare function Toolbar({ left, right, compact, className, children, ...rest }: ToolbarProps): import("react").JSX.Element;
interface FilterBarProps extends ToolbarProps {
  search?: ReactNode;
  filters?: ReactNode;
  actions?: ReactNode;
  tools?: ReactNode;
}
/**
 * FilterBar supporting two layout modes:
 * 1. Standard 4-layer layout (New Spec): `filters` on the left, `search` + `tools` (sort/viewMode) on the right.
 * 2. Classic layout (Legacy): `search` + `filters` on the left, `actions` on the right.
 */
declare function FilterBar({ left, search, filters, actions, right, tools, className, compact, ...rest }: FilterBarProps): import("react").JSX.Element;
interface DividerProps extends HTMLAttributes<HTMLDivElement> {
  orientation?: 'horizontal' | 'vertical';
}
/**
 * Standard 1px divider consuming var(--dsw-alias-border-l2).
 */
declare const Divider: import("react").ForwardRefExoticComponent<DividerProps & import("react").RefAttributes<HTMLDivElement>>;
type DialogSize = "sm" | "md" | "lg";
interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Optional decorative icon beside the visible heading. */
  titleIcon?: ReactNode;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  size?: DialogSize;
  closeLabel?: string;
  className?: string;
  contentClassName?: string;
}
/**
 * Official Modal with kit geometry: 16px radius, scrollable body, right-aligned
 * action footer. Icon headings use the primitive's headless surface.
 */
declare function ModalDialog({ open, onClose, title, titleIcon, description, children, footer, size, closeLabel, className, contentClassName }: ModalDialogProps): import("react").JSX.Element;
interface ConfirmModalProps extends Omit<ModalDialogProps, "footer" | "children"> {
  message?: ReactNode;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmVariant?: ButtonVariant;
  confirmLoading?: boolean;
  onConfirm: () => void;
}
/** Two-button confirm dialog. Destructive flows should pass `confirmVariant="danger"`. */
declare function ConfirmModal({ message, children, confirmLabel, cancelLabel, confirmVariant, confirmLoading, onConfirm, onClose, size, ...rest }: ConfirmModalProps): import("react").JSX.Element;
interface EmptyStateProps extends HTMLAttributes<HTMLDivElement> {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  secondaryAction?: ReactNode;
  compact?: boolean;
}
declare const EmptyState: import("react").ForwardRefExoticComponent<EmptyStateProps & import("react").RefAttributes<HTMLDivElement>>;
interface StageBox {
  top: number;
  left: number;
  width: number;
  height: number;
}
interface StageHostSingleton {
  claim?: (id: string) => void;
  release?: (id: string) => void;
  readBox?: () => StageBox;
}
interface StageStore {
  getSnapshot: () => boolean;
  subscribe: (listener: () => void) => () => void;
  open: () => void;
  close: () => void;
  set: (next: boolean) => void;
  readBox: () => StageBox;
}
/**
 * Creates an idempotent StageStore for a first-level product page.
 * Manages mutual exclusion with other product stages via `dsh-product-stage` event.
 * @param stageId Unique product stage identifier (e.g. 'omnimux-assets')
 * @param getStage Function resolving the host singleton (defaults to window.__omnimuxStage)
 */
declare function createStageStore(stageId: string, getStage?: () => StageHostSingleton | undefined): StageStore;
interface StageContainerProps extends HTMLAttributes<HTMLDivElement> {
  stageStore: StageStore;
  title?: string;
  children: ReactNode;
}
/**
 * Standard Stage Container for first-level product pages.
 * Handles --stage-* CSS variable synchronization, keepalive lazy-mounting,
 * and ResizeObserver layout tracking.
 */
declare const StageContainer: import("react").ForwardRefExoticComponent<StageContainerProps & import("react").RefAttributes<HTMLDivElement>>;
interface PageHeaderTabItem {
  id: string;
  label: ReactNode;
  badge?: ReactNode | number;
  disabled?: boolean;
}
type TabsVariant = 'underline' | 'pill';
interface TabsProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  items: PageHeaderTabItem[];
  activeId: string;
  onChange: (id: string) => void;
  size?: 'default' | 'sm';
  variant?: TabsVariant;
  className?: string;
  reorderable?: boolean;
  orderStorageKey?: string;
  order?: readonly string[];
  onReorder?: (orderedIds: string[]) => void;
  dragHoldMs?: number;
}
declare const Tabs: import("react").ForwardRefExoticComponent<TabsProps & import("react").RefAttributes<HTMLDivElement>>;
type PageHeaderSurface = 'transparent' | 'glass';
interface PageHeaderProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title: ReactNode;
  subtitle?: ReactNode;
  badge?: ReactNode;
  tabs?: {
    items: PageHeaderTabItem[];
    activeId: string;
    onChange: (id: string) => void;
  };
  actions?: ReactNode;
  onRefresh?: () => void | Promise<void>;
  refreshing?: boolean;
  refreshTitle?: string;
  onClose?: () => void;
  closeTitle?: string;
  breadcrumb?: ReactNode;
  surface?: PageHeaderSurface;
}
/**
 * Standard Layer 1 Page Header for OmniMux first-level product stages.
 * Typography single source of truth: 20px / 600 / 28px.
 * Layout: heading (breadcrumb + title + subtitle) | tabs | controls (actions + refresh + close).
 */
declare const PageHeader: import("react").ForwardRefExoticComponent<PageHeaderProps & import("react").RefAttributes<HTMLElement>>;
interface TabRectSnapshot {
  left: number;
  width: number;
}
interface DragReorderLayout {
  order: number[];
  slots: number[];
  shifts: number[];
  targetLeft: number;
}
declare const TAB_ORDER_CHANGE_EVENT: 'omnimux:tab-order-change';
declare function normalizeTabOrder(savedIds: readonly string[] | null | undefined, itemIds: readonly string[]): string[];
declare function applyTabOrder<T extends {
  id: string;
}>(items: readonly T[], orderIds: readonly string[] | null | undefined): T[];
declare function reorderTabIds(ids: readonly string[], fromIndex: number, toIndex: number): string[];
declare function readTabOrder(storageKey: string | undefined, storage?: Pick<Storage, 'getItem'> | null): string[] | null;
declare function writeTabOrder(storageKey: string | undefined, orderIds: readonly string[], storage?: Pick<Storage, 'setItem'> | null): boolean;
declare function resolveInitialTabId(storageKey: string | undefined, defaultIds: readonly string[], fallbackId?: string, storage?: Pick<Storage, 'getItem'> | null): string;
declare function computeDragReorderLayout(rects: readonly TabRectSnapshot[], fromIndex: number, overIndex: number, gap?: number): DragReorderLayout;
declare function resolveDragTargetIndex(rects: readonly TabRectSnapshot[], fromIndex: number, currentOverIndex: number, dragDx: number, gap?: number): number;
interface StatItem {
  key: string;
  label: ReactNode;
  value: ReactNode;
  trend?: {
    direction: 'up' | 'down' | 'neutral';
    value: string;
  };
  extra?: ReactNode;
}
interface StatBarProps extends HTMLAttributes<HTMLDivElement> {
  items: StatItem[];
  className?: string;
}
/**
 * Metric indicator bar for accounts, analytics, and overview panels.
 * Trends strictly consume official IconChevron* SVG icons and DSW semantic status tokens.
 */
declare const StatBar: import("react").ForwardRefExoticComponent<StatBarProps & import("react").RefAttributes<HTMLDivElement>>;
interface GenWaveCardProps extends HTMLAttributes<HTMLDivElement> {
  /** 顶部任务文案，外部供给；缺省时不渲染头行，点阵画布铺满整卡。 */
  statusText?: string;
  /** 0–100；传入后由外部接管进度显示并停用内置演示缓动。 */
  progress?: number;
  /** 是否启用内置 0→96% 演示缓动；默认 false，仅在明确传入 true 或提供真实 progress 时显示百分比胶囊。 */
  autoProgress?: boolean;
  /** Custom class name. */
  className?: string;
}
/**
 * 点阵 Loading 卡片（1:1 移植自 chatgpt-gen-loading-card.html）。
 *
 * canvas 绘 28×29 点阵：尺寸场 |cos|^0.5 周期波（s = col + 0.8·row）
 * 叠加亮度场 sigmoid 单向锋面（s = col − 0.35·row，T 在 [-10,31] 往返），
 * 左上 r0c0 / 右上 r0c27 / 左下 r28c0 三角位缺位；右下角 58×35 椭圆
 * 进度胶囊与点阵同层绘制（DOM badge 保留为 ARIA/状态载体）。
 * 自适应容器尺寸：画布撑满卡片剩余高度（.card 为 flex 列，.field flex:1），
 * 点距取水平/垂直两个方向可容点距的较小值，点阵在画布内双向居中；
 * prefers-reduced-motion 定格参考帧。
 */
declare const GenWaveCard: import("react").ForwardRefExoticComponent<GenWaveCardProps & import("react").RefAttributes<HTMLDivElement>>;
interface WorkbenchStageStoreOptions {
  tabId: string;
  title: string | (() => string);
  path?: string;
}
declare function createWorkbenchStageStore(options: WorkbenchStageStoreOptions): StageStore;
interface SidebarCoordinatorApi {
  register: (row: {
    id: string;
    rank: number;
    styles?: string;
    styleId?: string;
    kind?: 'inline';
    create: () => HTMLElement;
  }) => () => void;
}
type PluginAccess = 'offline' | 'cloud' | 'local';
interface SidebarEntryOptions {
  id: string;
  rank: number;
  label: string | (() => string);
  iconSvg: string;
  stageStore: StageStore;
  locale?: {
    subscribe?: (fn: () => void) => () => void;
  };
  customClassName?: string;
  datasetKey?: string;
  /** Optional extra marker attributes (e.g. `data-omnimux-esc-entry`) set with empty value. */
  extraDatasetKeys?: string[];
  /** When true, mirrors the resolved label onto `button.title` for native tooltip parity. */
  titleAttr?: boolean;
  /**
   * Access classification (default 'offline'):
   * - 'offline' / 'local': always visible, clicks open stage directly without auth gating
   * - 'cloud': cloud-dependent; always visible in sidebar, clicks trigger explicit auth gating
   */
  access?: PluginAccess;
  /** @deprecated use access instead */
  requireAuth?: boolean;
  authReason?: string | (() => string);
}
interface WorkbenchSidebarEntryOptions extends Omit<SidebarEntryOptions, 'stageStore'> {
  tabId: string;
  /** Optional workbench tab title resolver; defaults to `label`. */
  title?: string | (() => string);
  /** Optional workbench sentinel path forwarded to `createSidebarStore`. */
  path?: string;
}
/**
 * Creates and mounts a standardized sidebar entry under the 新会话 button.
 * Uses idempotent activation (stageStore.open()) to guarantee persistent selection.
 */
declare function createSidebarEntry(options: SidebarEntryOptions): () => void;
/**
 * Convenience helper for Workbench Tab sidebar entries.
 * Wires `createWorkbenchStageStore` directly into `createSidebarEntry` so plugins
 * do not copy-paste `window.__omnimuxWorkbench` polling boilerplate.
 */
declare function createWorkbenchSidebarEntry(options: WorkbenchSidebarEntryOptions): () => void;
/**
 * Robust asynchronous clipboard write with legacy document.execCommand fallback.
 */
declare function copyToClipboard(text: string): Promise<boolean>;
/**
 * Traps Tab and Shift+Tab key navigation within the given container element.
 */
declare function trapFocus(container: HTMLElement, event: KeyboardEvent): void;
/**
 * Attempts to focus the first focusable descendant in a container.
 */
declare function focusFirstDescendant(container: HTMLElement): boolean;
interface AnimatedNumberProps {
  value: number;
  /** Explicit opt-in flag. Default `false` renders immediately with `tabular-nums`. */
  animate?: boolean;
  /** Interpolation duration in ms when `animate` is true. Defaults to 180. */
  durationMs?: number;
  /** Optional value formatter. Defaults to integer locale formatting. */
  format?: (value: number) => string;
  className?: string;
}
/**
 * Tabular numeric readout with explicit opt-in live-delta interpolation.
 * Skips initial-mount animation, throttles rapid streams, and honors reduced-motion.
 */
declare function AnimatedNumber({ value, animate, durationMs, format, className }: AnimatedNumberProps): import("react").JSX.Element;
interface IconSwapProps {
  /** Whether to show the `secondary` icon (`true`) or `primary` icon (`false`). */
  active: boolean;
  /** Default resting icon (`active === false`). */
  primary: ReactNode;
  /** Alternate active/confirmation icon (`active === true`). */
  secondary: ReactNode;
  className?: string;
}
/**
 * Pure-compositor dual-layer icon swap (`scale(0.65 -> 1) + opacity`, zero blur).
 * Both icons remain stacked in a single grid cell so the swap never shifts layout.
 */
declare function IconSwap({ active, primary, secondary, className }: IconSwapProps): import("react").JSX.Element;
declare function getPrefersReducedMotion(): boolean;
/**
 * Subscribe to the OS/browser `(prefers-reduced-motion: reduce)` media query.
 * Safe in SSR and JSDOM environments lacking `matchMedia`.
 */
declare function usePrefersReducedMotion(): boolean;
type PresencePhase = "unmounted" | "entering" | "entered" | "exiting";
interface PresenceState {
  mounted: boolean;
  phase: PresencePhase;
}
/**
 * Interruptible enter/exit lifecycle hook for drawers and overlaid sheets.
 * Callers MUST bind modal side effects (focus trap, scroll lock, Escape) to `open`,
 * keeping `mounted` solely for preserving DOM nodes during exit animation.
 */
declare function usePresence(open: boolean, exitMs?: number): PresenceState;
declare const L1_SURFACE_ATTR = "data-omnimux-surface";
declare const L1_SURFACE_VALUE = "l1-glass";
/**
 * Shared L1 optical frosted glass surface variables (--omnimux-surface-l1-*).
 * Raw rgba() values live here rather than in .module.css so dsh-ui-kit CSS
 * modules stay strictly token-only. Reduced transparency collapses cleanly to
 * the opaque host base canvas without blur.
 */
declare const MATERIAL_VARS: {
  readonly l1LightBg: "rgba(255, 255, 255, 0.78)";
  readonly l1DarkBg: "rgba(27, 27, 29, 0.76)";
  readonly l1LightBorder: "rgba(0, 0, 0, 0.06)";
  readonly l1DarkBorder: "rgba(255, 255, 255, 0.08)";
  readonly l1Backdrop: "blur(20px) saturate(180%)";
  readonly l1Shadow: "var(--dsw-elevation-soft, 0 1px 2px rgba(0, 0, 0, 0.04))";
};
declare const MATERIAL_TOKENS_CSS: string;
declare function ensureMaterialTokens(): void;
type ChecklistActionCardStatusTone = "neutral" | "success" | "warning" | "danger";
interface ChecklistActionCardItem {
  readonly id: string;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly badge?: ReactNode;
  readonly detail?: ReactNode;
  readonly extra?: ReactNode;
  readonly error?: ReactNode;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly locked?: boolean;
}
interface ChecklistActionCardSecondaryAction {
  readonly label: ReactNode;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly loading?: boolean;
}
interface ChecklistActionCardBodyProps {
  /** Summary slot from the host ActionCard frame (title + folded brief). */
  readonly summary: ReactNode;
  /** Optional metadata chips rendered under summary. */
  readonly headerMeta?: ReactNode;
  /** Optional control block (e.g. prefix input) rendered above the checklist. */
  readonly toolbarExtra?: ReactNode;
  /** Selection counter label displayed alongside the select-all button. */
  readonly selectionCountLabel?: ReactNode;
  /** Whether to show the select-all / clear-all toggle when >= 2 selectable items exist. */
  readonly showSelectAll?: boolean;
  readonly selectAllLabel?: ReactNode;
  readonly clearAllLabel?: ReactNode;
  readonly items: readonly ChecklistActionCardItem[];
  readonly onToggle?: (id: string, nextChecked: boolean) => void;
  readonly onToggleAll?: (nextAllChecked: boolean) => void;
  /** Optional receipt content rendered after completion or partial execution. */
  readonly receiptContent?: ReactNode;
  readonly statusMessage?: ReactNode;
  readonly statusTone?: ChecklistActionCardStatusTone;
  readonly errorMessage?: ReactNode;
  readonly settled?: boolean;
  readonly busy?: boolean;
  readonly dismissLabel?: ReactNode;
  readonly onDismiss?: () => void;
  readonly secondaryAction?: ChecklistActionCardSecondaryAction;
  readonly primaryLabel?: ReactNode;
  readonly primaryDisabled?: boolean;
  readonly primaryLoading?: boolean;
  readonly onPrimary?: () => void;
  readonly className?: string;
}
/**
 * Shared checklist body for DSH `action-card` proposals.
 * Conforms to official `--dsw-alias-*` tokens and avoids native `<button>` elements.
 */
declare function ChecklistActionCardBody({ summary, headerMeta, toolbarExtra, selectionCountLabel, showSelectAll, selectAllLabel, clearAllLabel, items, onToggle, onToggleAll, receiptContent, statusMessage, statusTone, errorMessage, settled, busy, dismissLabel, onDismiss, secondaryAction, primaryLabel, primaryDisabled, primaryLoading, onPrimary, className }: ChecklistActionCardBodyProps): import("react").JSX.Element;
type DurationControlLayout = "stacked" | "inline";
interface DurationControlProps {
  /** Current controlled duration value. */
  value: number;
  /** Minimum selectable duration. */
  min: number;
  /** Maximum selectable duration. */
  max: number;
  /** Step increment for slider dragging and stepper buttons. */
  step?: number;
  /** Called whenever a valid duration value is selected via drag, click, step, or edit. */
  onChange: (value: number) => void;
  /** Optional header label (used in `stacked` layout). */
  label?: ReactNode;
  /** Optional extra control placed beside the label in the header row. */
  headerExtra?: ReactNode;
  /** Optional node rendered between the header row and slider (e.g. mode segment). */
  subHeader?: ReactNode;
  /** Layout mode: `stacked` places stepper in the header; `inline` places it beside the track. */
  layout?: DurationControlLayout;
  /** Suffix unit displayed next to the value and limit ticks (defaults to `"s"`). */
  unit?: string;
  /** Render min/max limit ticks beneath the slider track. */
  showLimits?: boolean;
  /** Accessible label forwarded to both the range input and numeric input. */
  ariaLabel?: string;
  /** Optional `id` forwarded to the editable numeric input for `<label htmlFor>`. */
  inputId?: string;
  /** Optional `data-testid` forwarded to the editable numeric input. */
  inputTestId?: string;
  /** Optional className added directly to the underlying `<input type="range">`. */
  sliderClassName?: string;
  /** Mute visual fill/thumb (e.g. while a separate native model `自动` mode is active). */
  muted?: boolean;
  /** Label shown inside the numeric field while `muted` is true and unfocused. */
  mutedDisplayText?: string;
  /** Highlight the numeric stepper with error styling. */
  invalid?: boolean;
  /** Disable both slider dragging and stepper interaction. */
  disabled?: boolean;
  /** Optional wrapper class name. */
  className?: string;
  /** Optional wrapper inline style. */
  style?: CSSProperties;
}
/**
 * Shared duration scrubber + numeric stepper control.
 * Zero dependency on `@deepseek-ai/dsh-client-ui-primitives` so it bundles
 * cleanly into standalone islands (e.g. canvas IIFE) and lightweight chunks.
 */
declare function DurationControl({ value, min, max, step, onChange, label, headerExtra, subHeader, layout, unit, showLimits, ariaLabel, inputId, inputTestId, sliderClassName, muted, mutedDisplayText, invalid, disabled, className, style }: DurationControlProps): import("react").JSX.Element;
/**
 * Pure numeric helpers for DurationControl.
 * Handles decimal step precision, clamping, lattice snapping, and safe percentage projection.
 */
/** Number of fractional decimal places represented by `step` (e.g. `0.5` -> `1`, `1` -> `0`). */
declare function getStepPrecision(step: number): number;
/** Round `value` to `precision` fractional digits to eliminate floating-point drift. */
declare function roundToPrecision(value: number, precision: number): number;
/** Clamp `value` into `[min, max]` and snap onto the `min + k * step` lattice. */
declare function clampAndSnapDuration(value: number, min: number, max: number, step?: number): number;
/** Advance `current` by `deltaSteps` steps, clamped and snapped inside `[min, max]`. */
declare function stepDurationValue(current: number, deltaSteps: number, min: number, max: number, step?: number): number;
/** Project `value` onto `[0, 1]` relative to `[min, max]`. Returns `0` when `min >= max`. */
declare function durationPercent(value: number, min: number, max: number): number;
/** Format a numeric duration value without trailing floating-point artifacts. */
declare function formatDurationNumber(value: number, step?: number, min?: number): string;
/** Parse a raw decimal input string into a finite number, or `null` when empty/invalid. */
declare function parseDurationInput(raw: string): number | null;
export { ACCENT_CHANGE_EVENT, ACCENT_DATA_ATTR, ACCENT_PRESETS, ACCENT_PRESET_IDS, ACCENT_STORAGE_KEY, ACCENT_TOKENS_CSS, type AccentPalette, type AccentPresetId, type AccentPresetSpec, type AccentStorageLike, type AccentTargetLike, AnimatedNumber, type AnimatedNumberProps, type ApplyAccentOptions, Badge, type BadgeProps, type BadgeShape, type BadgeSize, type BadgeVariant, Button, type ButtonProps, type ButtonShape, type ButtonSize, type ButtonVariant, CardGrid, type CardGridProps, type CellContext, ChecklistActionCardBody, type ChecklistActionCardBodyProps, type ChecklistActionCardItem, type ChecklistActionCardSecondaryAction, type ChecklistActionCardStatusTone, type ColumnDef, type CompatIconProps, ComposerCard, type ComposerCardProps, type ComposerCardSurface, type ComposerPrimaryAction, type ComposerPrimaryActionMode, ConfirmModal, type ConfirmModalProps, CopyButton, type CopyButtonProps, type CopyState, DEFAULT_ACCENT_PRESET, DataTable, type DataTableProps, type DialogSize, Divider, type DividerProps, type DragReorderLayout, Drawer, type DrawerPlacement, DrawerPortal, type DrawerPortalProps, type DrawerProps, type DropdownOption, DropdownSelect, type DropdownSelectProps, DurationControl, type DurationControlLayout, type DurationControlProps, EmptyState, type EmptyStateProps, FilterBar, type FilterBarProps, GenWaveCard, type GenWaveCardProps, type HeaderContext, IconButton, type IconButtonProps, IconCheckOutline16, IconChevronDownOutline14, IconChevronLeftOutline14, IconChevronUpOutline14, IconCloseFill14, IconCloseOutline16, IconCopyOutline16, IconDownloadOutline16, IconEditOutline16, IconEllipsisOutline16, IconLoadingOutline16, IconPaperclipOutline16, IconPlayOutline16, IconPlusOutline16, IconRefreshOutline14, IconRefreshOutline16, IconRightUpOutline14, IconSearchOutline16, IconSendOutline16, IconStopFill16, IconSwap, type IconSwapProps, IconTrashOutline16, InputField, type InputFieldProps, L1_SURFACE_ATTR, L1_SURFACE_VALUE, MATERIAL_TOKENS_CSS, MATERIAL_VARS, MOTION_TOKENS_CSS, MOTION_VARS, type MediaAspectRatio, MediaCard, type MediaCardProps, type MediaCardVariant, ModalDialog, type ModalDialogProps, PageHeader, type PageHeaderProps, type PageHeaderSurface, type PageHeaderTabItem, type PluginAccess, type PortalContainer, type PresencePhase, type PresenceState, SearchField, type SearchFieldHandle, type SearchFieldProps, SelectableTile, type SelectableTileProps, type SidebarCoordinatorApi, type SidebarEntryOptions, type SortDirection, type StageBox, StageContainer, type StageContainerProps, type StageHostSingleton, type StageStore, StatBar, type StatBarProps, type StatItem, Switch, type SwitchProps, type SwitchSize, TAB_ORDER_CHANGE_EVENT, type TabRectSnapshot, Table, TableBody, type TableBodyProps, TableCell, type TableCellProps, TableHead, type TableHeadProps, TableHeader, type TableHeaderProps, type TableProps, TableRow, type TableRowProps, Tabs, type TabsProps, type TabsVariant, type TileSelectionMode, Toolbar, type ToolbarProps, type WorkbenchSidebarEntryOptions, type WorkbenchStageStoreOptions, applyAccentPreset, applyTabOrder, clampAndSnapDuration, computeDragReorderLayout, copyToClipboard, createPortalSafe, createSidebarEntry, createStageStore, createWorkbenchSidebarEntry, createWorkbenchStageStore, durationPercent, ensureAccentTokens, ensureMaterialTokens, ensureMotionTokens, focusFirstDescendant, formatDurationNumber, getPrefersReducedMotion, getStepPrecision, initAccentPreference, isAccentPresetId, normalizeAccentPreset, normalizeTabOrder, parseDurationInput, readAccentPreset, readTabOrder, reorderTabIds, resolveDragTargetIndex, resolveInitialTabId, resolvePortalContainer, roundToPrecision, stepDurationValue, subscribeAccentPreset, trapFocus, usePrefersReducedMotion, usePresence, writeTabOrder };
//# sourceMappingURL=index.d.ts.map