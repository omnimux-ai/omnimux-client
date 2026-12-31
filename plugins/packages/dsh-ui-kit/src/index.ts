export {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconChevronUpOutline14,
  IconChevronLeftOutline14,
  IconCloseFill14,
  IconCloseOutline16,
  IconCopyOutline16,
  IconDownloadOutline16,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconLoadingOutline16,
  IconPaperclipOutline16,
  IconPlayOutline16,
  IconPlusOutline16,
  IconRefreshOutline14,
  IconRefreshOutline16,
  IconRightUpOutline14,
  IconSearchOutline16,
  IconSendOutline16,
  IconStopFill16,
  IconTrashOutline16,
} from "./icons/compat-icons.tsx";
export type { CompatIconProps } from "./icons/compat-icons.tsx";

export { ComposerCard } from "./composer/ComposerCard.tsx";
export type {
  ComposerCardProps,
  ComposerCardSurface,
  ComposerPrimaryAction,
  ComposerPrimaryActionMode,
} from "./composer/ComposerCard.tsx";

export { Button, IconButton } from "./button/Button.tsx";
export type { ButtonProps, ButtonShape, ButtonSize, ButtonVariant, IconButtonProps } from "./button/Button.tsx";

export { CopyButton } from "./button/CopyButton.tsx";
export type { CopyButtonProps, CopyState } from "./button/CopyButton.tsx";

export { Badge } from "./badge/Badge.tsx";
export type { BadgeProps, BadgeShape, BadgeSize, BadgeVariant } from "./badge/Badge.tsx";

export { SelectableTile } from "./tile/SelectableTile.tsx";
export type { SelectableTileProps, TileSelectionMode } from "./tile/SelectableTile.tsx";

export { Switch } from "./switch/Switch.tsx";
export type { SwitchProps, SwitchSize } from "./switch/Switch.tsx";

export {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./table/Table.tsx";
export type {
  SortDirection,
  TableBodyProps,
  TableCellProps,
  TableHeadProps,
  TableHeaderProps,
  TableProps,
  TableRowProps,
} from "./table/Table.tsx";

export { DataTable } from "./table/DataTable.tsx";
export type {
  CellContext,
  ColumnDef,
  DataTableProps,
  HeaderContext,
} from "./table/DataTable.tsx";

export { MediaCard } from "./card/MediaCard.tsx";
export type { MediaAspectRatio, MediaCardProps, MediaCardVariant } from "./card/MediaCard.tsx";

export { CardGrid } from "./card/CardGrid.tsx";
export type { CardGridProps } from "./card/CardGrid.tsx";

export { Drawer } from "./drawer/Drawer.tsx";
export type { DrawerPlacement, DrawerProps } from "./drawer/Drawer.tsx";

export { DrawerPortal } from "./drawer/DrawerPortal.tsx";
export type { DrawerPortalProps } from "./drawer/DrawerPortal.tsx";

export { SearchField } from "./search/SearchField.tsx";
export type { SearchFieldHandle, SearchFieldProps } from "./search/SearchField.tsx";

export { InputField } from "./field/InputField.tsx";
export type { InputFieldProps } from "./field/InputField.tsx";

export { DropdownSelect } from "./field/DropdownSelect.tsx";
export type { DropdownOption, DropdownSelectProps } from "./field/DropdownSelect.tsx";

export { FilterBar, Toolbar } from "./toolbar/Toolbar.tsx";
export type { FilterBarProps, ToolbarProps } from "./toolbar/Toolbar.tsx";

export { Divider } from "./divider/Divider.tsx";
export type { DividerProps } from "./divider/Divider.tsx";

export { ConfirmModal, ModalDialog } from "./dialog/Dialog.tsx";
export type {
  ConfirmModalProps,
  DialogSize,
  ModalDialogProps,
} from "./dialog/Dialog.tsx";

export { EmptyState } from "./empty/EmptyState.tsx";
export type { EmptyStateProps } from "./empty/EmptyState.tsx";

export { StageContainer } from "./stage/StageContainer.tsx";
export type { StageContainerProps } from "./stage/StageContainer.tsx";

export { PageHeader } from "./stage/PageHeader.tsx";
export type { PageHeaderProps, PageHeaderSurface, PageHeaderTabItem } from "./stage/PageHeader.tsx";

export { Tabs } from "./tabs/Tabs.tsx";
export type { TabsProps, TabsVariant } from "./tabs/Tabs.tsx";
export {
  TAB_ORDER_CHANGE_EVENT,
  applyTabOrder,
  computeDragReorderLayout,
  normalizeTabOrder,
  readTabOrder,
  reorderTabIds,
  resolveDragTargetIndex,
  resolveInitialTabId,
  writeTabOrder,
} from "./tabs/tab-order.js";
export type { DragReorderLayout, TabRectSnapshot } from "./tabs/tab-order.js";

export { StatBar } from "./stat/StatBar.tsx";
export type { StatBarProps, StatItem } from "./stat/StatBar.tsx";

export { GenWaveCard } from "./gen-wave-card/GenWaveCard.tsx";
export type { GenWaveCardProps } from "./gen-wave-card/GenWaveCard.tsx";

export { createStageStore } from "./stage/createStageStore.ts";
export type {
  StageBox,
  StageHostSingleton,
  StageStore,
} from "./stage/createStageStore.ts";

export {
  createSidebarEntry,
  createWorkbenchSidebarEntry,
  createWorkbenchStageStore,
} from "./stage/createSidebarEntry.ts";
export type {
  PluginAccess,
  SidebarCoordinatorApi,
  SidebarEntryOptions,
  WorkbenchSidebarEntryOptions,
  WorkbenchStageStoreOptions,
} from "./stage/createSidebarEntry.ts";

export { copyToClipboard } from "./internal/clipboard.ts";
export { focusFirstDescendant, trapFocus } from "./internal/a11y.ts";
export { createPortalSafe, resolvePortalContainer } from "./internal/portal.ts";
export type { PortalContainer } from "./internal/portal.ts";

export { AnimatedNumber } from "./motion/AnimatedNumber.tsx";
export type { AnimatedNumberProps } from "./motion/AnimatedNumber.tsx";
export { IconSwap } from "./motion/IconSwap.tsx";
export type { IconSwapProps } from "./motion/IconSwap.tsx";
export { ensureMotionTokens, MOTION_TOKENS_CSS, MOTION_VARS } from "./motion/tokens.ts";
export { getPrefersReducedMotion, usePrefersReducedMotion } from "./motion/usePrefersReducedMotion.ts";
export { usePresence } from "./motion/usePresence.ts";
export type { PresencePhase, PresenceState } from "./motion/usePresence.ts";

export {
  ACCENT_CHANGE_EVENT,
  ACCENT_DATA_ATTR,
  ACCENT_PRESET_IDS,
  ACCENT_PRESETS,
  ACCENT_STORAGE_KEY,
  ACCENT_TOKENS_CSS,
  applyAccentPreset,
  DEFAULT_ACCENT_PRESET,
  ensureAccentTokens,
  initAccentPreference,
  isAccentPresetId,
  normalizeAccentPreset,
  readAccentPreset,
  subscribeAccentPreset,
} from "./theme/accent.ts";
export type {
  AccentPalette,
  AccentPresetId,
  AccentPresetSpec,
  AccentStorageLike,
  AccentTargetLike,
  ApplyAccentOptions,
} from "./theme/accent.ts";

export {
  ensureMaterialTokens,
  L1_SURFACE_ATTR,
  L1_SURFACE_VALUE,
  MATERIAL_TOKENS_CSS,
  MATERIAL_VARS,
} from "./theme/materials.ts";

export { ChecklistActionCardBody } from "./action-card/ChecklistActionCardBody.tsx";
export type {
  ChecklistActionCardBodyProps,
  ChecklistActionCardItem,
  ChecklistActionCardSecondaryAction,
  ChecklistActionCardStatusTone,
} from "./action-card/ChecklistActionCardBody.tsx";

export { DurationControl } from "./duration-control/DurationControl.tsx";
export type { DurationControlLayout, DurationControlProps } from "./duration-control/DurationControl.tsx";
export {
  clampAndSnapDuration,
  durationPercent,
  formatDurationNumber,
  getStepPrecision,
  parseDurationInput,
  roundToPrecision,
  stepDurationValue,
} from "./duration-control/duration-math.ts";
