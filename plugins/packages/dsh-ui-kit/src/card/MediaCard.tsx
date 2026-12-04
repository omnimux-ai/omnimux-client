import { forwardRef } from "react";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";

import { cssClass } from "../internal/cssClass.ts";
import { cx } from "../internal/cx.ts";
import css from "./MediaCard.module.css";

export type MediaAspectRatio = "16:9" | "4:3" | "1:1" | "9:16" | "16:10";
export type MediaCardVariant = "boxed" | "tray";

export interface MediaCardProps {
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

const ASPECT_CLASS: Record<MediaAspectRatio, string> = {
  "16:9": cssClass(css.aspect16x9, "aspect16x9"),
  "4:3": cssClass(css.aspect4x3, "aspect4x3"),
  "1:1": cssClass(css.aspect1x1, "aspect1x1"),
  "9:16": cssClass(css.aspect9x16, "aspect9x16"),
  "16:10": cssClass(css.aspect16x10, "aspect16x10"),
};

/**
 * Media display card with aspect ratio constraints, top-right badge,
 * hover actions overlay, optional tray presentation, and footer metadata slot.
 */
export const MediaCard = forwardRef<HTMLDivElement, MediaCardProps>(
  function MediaCard(
    {
      title,
      coverUrl,
      coverNode,
      aspectRatio = "16:9",
      variant = "boxed",
      subtitle,
      badge,
      cornerActions,
      titleActions,
      footer,
      actions,
      selected = false,
      disabled = false,
      loading = false,
      onClick,
      className,
      ...rest
    },
    ref,
  ) {
    const isInteractive = !disabled && !loading && Boolean(onClick);

    const isNestedAction = (target: HTMLElement | null) =>
      Boolean(
        target?.closest?.(`.${cssClass(css.actionsOverlay, "actionsOverlay")}`) ||
        target?.closest?.(`.${cssClass(css.titleActions, "titleActions")}`) ||
        target?.closest?.(`.${cssClass(css.cornerActions, "cornerActions")}`),
      );

    const handleClick = (e: MouseEvent<HTMLDivElement>) => {
      // Don't trigger card onClick if clicking inside overlay, corner, or title actions
      if (isNestedAction(e.target as HTMLElement | null)) {
        return;
      }
      if (!disabled && !loading) {
        onClick?.();
      }
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
      if (isNestedAction(e.target as HTMLElement | null)) {
        return;
      }
      if (isInteractive && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        onClick?.();
      }
    };

    return (
      <div
        {...rest}
        ref={ref}
        role={isInteractive ? "button" : undefined}
        tabIndex={isInteractive ? 0 : undefined}
        aria-disabled={disabled || loading || undefined}
        aria-selected={selected || undefined}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        className={cx(
          cssClass(css.card, "card"),
          variant === "tray" && cssClass(css.tray, "tray"),
          selected && cssClass(css.selected, "selected"),
          disabled && cssClass(css.disabled, "disabled"),
          loading && cssClass(css.loading, "loading"),
          className,
        )}
      >
        <div
          className={cx(
            cssClass(css.coverWrapper, "coverWrapper"),
            ASPECT_CLASS[aspectRatio],
          )}
        >
          {coverNode != null ? (
            coverNode
          ) : coverUrl ? (
            <img
              src={coverUrl}
              alt=""
              className={cssClass(css.coverImage, "coverImage")}
              loading="lazy"
            />
          ) : (
            <div className={cssClass(css.coverPlaceholder, "coverPlaceholder")}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="M21 15l-5-5L5 21" />
              </svg>
            </div>
          )}

          {badge != null || cornerActions != null ? (
            <div className={cssClass(css.badgeSlot, "badgeSlot")}>
              {cornerActions != null ? (
                <div
                  className={cssClass(css.cornerActions, "cornerActions")}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.stopPropagation();
                    }
                  }}
                >
                  {cornerActions}
                </div>
              ) : null}
              {badge}
            </div>
          ) : null}

          {actions != null ? (
            <div
              className={cssClass(css.actionsOverlay, "actionsOverlay")}
              onClick={(e) => e.stopPropagation()}
            >
              {actions}
            </div>
          ) : null}
        </div>

        <div className={cssClass(css.body, "body")}>
          {titleActions != null ? (
            <div className={cssClass(css.titleRow, "titleRow")}>
              <div className={cssClass(css.title, "title")}>{title}</div>
              <div
                className={cssClass(css.titleActions, "titleActions")}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.stopPropagation();
                  }
                }}
              >
                {titleActions}
              </div>
            </div>
          ) : (
            <div className={cssClass(css.title, "title")}>{title}</div>
          )}
          {subtitle != null && subtitle !== "" ? (
            <div className={cssClass(css.subtitle, "subtitle")}>{subtitle}</div>
          ) : null}
          {footer != null ? (
            <div className={cssClass(css.footer, "footer")}>{footer}</div>
          ) : null}
        </div>
      </div>
    );
  },
);
