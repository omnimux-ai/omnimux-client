import { ReactNode } from "react";
type ChecklistActionCardStatusTone = "neutral" | "success" | "warning" | "danger";
type ChecklistActionCardThumbnailShape = "square" | "circle";
interface ChecklistActionCardItem {
  readonly id: string;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly badge?: ReactNode;
  readonly thumbnail?: ReactNode;
  readonly thumbnailShape?: ChecklistActionCardThumbnailShape;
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
export { ChecklistActionCardBody, type ChecklistActionCardBodyProps, type ChecklistActionCardItem, type ChecklistActionCardSecondaryAction, type ChecklistActionCardStatusTone };
//# sourceMappingURL=action-card.d.ts.map