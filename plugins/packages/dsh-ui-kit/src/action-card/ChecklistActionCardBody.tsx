import type { KeyboardEvent, MouseEvent, ReactNode } from "react";

import { Button } from "../button/Button.tsx";
import { cx } from "../internal/cx.ts";
import "../motion/tokens.ts";
import css from "./ChecklistActionCardBody.module.css";

export type ChecklistActionCardStatusTone = "neutral" | "success" | "warning" | "danger";
export type ChecklistActionCardThumbnailShape = "square" | "circle";

export interface ChecklistActionCardItem {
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

export interface ChecklistActionCardSecondaryAction {
  readonly label: ReactNode;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly loading?: boolean;
}

export interface ChecklistActionCardBodyProps {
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

const CHECKMARK_PATH = "M2 5.5 L4.5 8 L8.5 2.5";

function isInteractiveNestedTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { closest?: (selector: string) => unknown };
  if (typeof el.closest !== "function") return false;
  return Boolean(el.closest("input, textarea, select, button, a, [data-checklist-stop-toggle]"));
}

/**
 * Shared checklist body for DSH `action-card` proposals.
 * Conforms to official `--dsw-alias-*` tokens and avoids native `<button>` elements.
 */
export function ChecklistActionCardBody({
  summary,
  headerMeta,
  toolbarExtra,
  selectionCountLabel,
  showSelectAll = true,
  selectAllLabel = "Select all",
  clearAllLabel = "Clear all",
  items,
  onToggle,
  onToggleAll,
  receiptContent,
  statusMessage,
  statusTone = "neutral",
  errorMessage,
  settled = false,
  busy = false,
  dismissLabel,
  onDismiss,
  secondaryAction,
  primaryLabel,
  primaryDisabled = false,
  primaryLoading = false,
  onPrimary,
  className,
}: ChecklistActionCardBodyProps) {
  const selectableItems = items.filter((item) => !item.locked && !item.disabled);
  const allSelected = selectableItems.length > 0 && selectableItems.every((item) => Boolean(item.checked));
  const showToolbar = !settled && (selectionCountLabel != null || (showSelectAll && selectableItems.length >= 2 && Boolean(onToggleAll)));

  const statusClass = statusTone === "success"
    ? css.statusSuccess
    : statusTone === "warning"
      ? css.statusWarning
      : statusTone === "danger"
        ? css.statusDanger
        : undefined;

  return (
    <div className={cx(css.body, className)}>
      <div>{summary}</div>

      {headerMeta != null ? <div className={css.headerMeta}>{headerMeta}</div> : null}

      {statusMessage != null && statusMessage !== "" ? (
        <div role="status" className={cx(css.statusBanner, statusClass)}>
          {statusMessage}
        </div>
      ) : null}

      {errorMessage != null && errorMessage !== "" ? (
        <div role="alert" className={cx(css.statusBanner, css.statusDanger)}>
          {errorMessage}
        </div>
      ) : null}

      {receiptContent != null ? <div className={css.receipt}>{receiptContent}</div> : null}

      {!settled ? (
        <>
          {toolbarExtra != null ? <div className={css.toolbarExtra}>{toolbarExtra}</div> : null}

          {showToolbar ? (
            <div className={css.toolbar}>
              <span className={css.toolbarCount}>{selectionCountLabel}</span>
              {showSelectAll && selectableItems.length >= 2 && onToggleAll ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => onToggleAll(!allSelected)}
                >
                  {allSelected ? clearAllLabel : selectAllLabel}
                </Button>
              ) : null}
            </div>
          ) : null}

          {items.length > 0 ? (
            <div className={css.list}>
              {items.map((item) => {
                const locked = Boolean(item.locked);
                const disabled = Boolean(item.disabled) || busy;
                const interactive = !locked && !disabled && Boolean(onToggle);
                const checked = !locked && Boolean(item.checked);

                const handleClick = (event: MouseEvent<HTMLDivElement>) => {
                  if (!interactive) return;
                  if (isInteractiveNestedTarget(event.target)) return;
                  onToggle?.(item.id, !checked);
                };

                const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
                  if (!interactive) return;
                  if (isInteractiveNestedTarget(event.target)) return;
                  if (event.key === " " || event.key === "Enter") {
                    event.preventDefault();
                    onToggle?.(item.id, !checked);
                  }
                };

                return (
                  <div
                    key={item.id}
                    role="checkbox"
                    aria-checked={checked}
                    aria-disabled={!interactive || undefined}
                    tabIndex={interactive ? 0 : -1}
                    data-checklist-item={item.id}
                    onClick={handleClick}
                    onKeyDown={handleKeyDown}
                    className={cx(
                      css.item,
                      item.thumbnail != null && css.itemHasThumb,
                      item.thumbnail != null && item.thumbnailShape === "circle" && css.itemHasCircleThumb,
                      checked && css.itemSelected,
                      locked && css.itemLocked,
                      disabled && css.itemDisabled,
                    )}
                  >
                    <span className={css.checkbox} aria-hidden="true">
                      <svg viewBox="0 0 11 11" className={css.checkmark}>
                        <path d={CHECKMARK_PATH} />
                      </svg>
                    </span>

                    {item.thumbnail != null ? (
                      <span
                        className={cx(
                          css.thumbSlot,
                          item.thumbnailShape === "circle" ? css.thumbCircle : css.thumbSquare,
                        )}
                        data-checklist-thumb={item.thumbnailShape === "circle" ? "circle" : "square"}
                        aria-hidden="true"
                      >
                        {item.thumbnail}
                      </span>
                    ) : null}

                    <div className={css.content}>
                      <div className={css.itemHead}>
                        <span className={css.itemTitle}>{item.title}</span>
                        {item.badge}
                      </div>
                      {item.subtitle != null && item.subtitle !== "" ? (
                        <span className={css.itemSubtitle}>{item.subtitle}</span>
                      ) : null}
                      {item.detail != null ? (
                        <div className={css.itemDetail} data-checklist-stop-toggle="true">
                          {item.detail}
                        </div>
                      ) : null}
                      {item.error != null && item.error !== "" ? (
                        <span className={css.itemError}>{item.error}</span>
                      ) : null}
                    </div>

                    {item.extra != null ? (
                      <div className={css.itemExtra} data-checklist-stop-toggle="true">
                        {item.extra}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {onDismiss || secondaryAction || onPrimary ? (
            <footer className={css.footer}>
              {onDismiss && dismissLabel != null ? (
                <Button variant="ghost" size="sm" disabled={busy} onClick={onDismiss}>
                  {dismissLabel}
                </Button>
              ) : null}
              {secondaryAction ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || Boolean(secondaryAction.disabled)}
                  loading={Boolean(secondaryAction.loading)}
                  onClick={secondaryAction.onClick}
                >
                  {secondaryAction.label}
                </Button>
              ) : null}
              {onPrimary && primaryLabel != null ? (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy || primaryDisabled}
                  loading={primaryLoading}
                  onClick={onPrimary}
                >
                  {primaryLabel}
                </Button>
              ) : null}
            </footer>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
