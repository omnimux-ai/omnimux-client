import { a as ButtonVariant, i as ButtonSize, n as ButtonProps, o as IconButton, r as ButtonShape, s as IconButtonProps, t as Button } from "./Button-DfdEs4ex.js";
import { CSSProperties, ComponentType, HTMLAttributes, InputHTMLAttributes, MouseEvent, ReactNode, ReactPortal } from "react";
interface CompatIconProps {
  size?: number | undefined;
  className?: string | undefined;
}
type IconComponent = ComponentType<CompatIconProps>;
declare const IconCheckOutline16: IconComponent;
declare const IconCloseOutline16: IconComponent;
declare const IconEditOutline16: IconComponent;
declare const IconLoadingOutline16: IconComponent;
declare const IconPlusOutline16: IconComponent;
declare const IconRefreshOutline14: IconComponent;
declare const IconRightUpOutline14: IconComponent;
declare const IconTrashOutline16: IconComponent;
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
interface DividerProps extends HTMLAttributes<HTMLDivElement> {
  orientation?: 'horizontal' | 'vertical';
}
/**
 * Standard 1px divider consuming var(--dsw-alias-border-l2).
 */
declare const Divider: import("react").ForwardRefExoticComponent<DividerProps & import("react").RefAttributes<HTMLDivElement>>;
interface EmptyStateProps extends HTMLAttributes<HTMLDivElement> {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  secondaryAction?: ReactNode;
  compact?: boolean;
}
declare const EmptyState: import("react").ForwardRefExoticComponent<EmptyStateProps & import("react").RefAttributes<HTMLDivElement>>;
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
type PortalContainer = HTMLElement | (() => HTMLElement | null) | null | undefined;
/**
 * Resolves a portal container element safely, defaulting to `document.body` if available.
 */
declare function resolvePortalContainer(container?: PortalContainer): HTMLElement | null;
/**
 * Safely renders React children into a DOM portal with SSR protection.
 */
declare function createPortalSafe(children: ReactNode, container?: PortalContainer, key?: string | null): ReactPortal | null;
export { Badge, type BadgeProps, type BadgeShape, type BadgeSize, type BadgeVariant, Button, type ButtonProps, type ButtonShape, type ButtonSize, type ButtonVariant, type CompatIconProps, ConfirmModal, type ConfirmModalProps, CopyButton, type CopyButtonProps, type CopyState, type DialogSize, Divider, type DividerProps, type DragReorderLayout, type DropdownOption, DropdownSelect, type DropdownSelectProps, DurationControl, type DurationControlLayout, type DurationControlProps, EmptyState, type EmptyStateProps, IconButton, type IconButtonProps, IconCheckOutline16, IconCloseOutline16, IconEditOutline16, IconLoadingOutline16, IconPlusOutline16, IconRefreshOutline14, IconRightUpOutline14, IconTrashOutline16, InputField, type InputFieldProps, ModalDialog, type ModalDialogProps, type PortalContainer, SearchField, type SearchFieldHandle, type SearchFieldProps, TAB_ORDER_CHANGE_EVENT, type TabRectSnapshot, Tabs, type TabsProps, type TabsVariant, applyTabOrder, computeDragReorderLayout, createPortalSafe, normalizeTabOrder, readTabOrder, reorderTabIds, resolveDragTargetIndex, resolveInitialTabId, resolvePortalContainer, writeTabOrder };
//# sourceMappingURL=controls.d.ts.map