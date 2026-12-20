import { forwardRef } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Tooltip } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TooltipSide } from "@deepseek-ai/dsh-client-ui-primitives";

import { IconLoadingOutline16 } from "../icons/compat-icons.tsx";

import { cssClass } from "../internal/cssClass.ts";
import { cx } from "../internal/cx.ts";
import "../motion/tokens.ts";
import "../theme/accent.ts";
import css from "./Button.module.css";

export type ButtonVariant = "primary" | "ink" | "tonal" | "secondary" | "ghost" | "outline" | "danger";
export type ButtonSize = "default" | "sm" | "xs";
export type ButtonShape = "default" | "pill";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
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

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: cssClass(css.primary, "primary"),
  ink: cssClass(css.ink, "ink"),
  tonal: cssClass(css.tonal, "tonal"),
  secondary: cssClass(css.secondary, "secondary"),
  ghost: cssClass(css.ghost, "ghost"),
  outline: cssClass(css.outline, "outline"),
  danger: cssClass(css.danger, "danger"),
};

const SIZE_CLASS: Record<ButtonSize, string | undefined> = {
  default: undefined,
  sm: cssClass(css.sm, "sm"),
  xs: cssClass(css.xs, "xs"),
};

const REACT_ELEMENT_TYPE = Symbol.for("react.element");
const REACT_TRANSITIONAL_ELEMENT_TYPE = Symbol.for("react.transitional.element");
const REACT_FRAGMENT_TYPE = Symbol.for("react.fragment");

interface ElementLike {
  $$typeof?: symbol;
  type?: unknown;
  props?: { children?: ReactNode };
}

function isReactElementNode(node: unknown): node is ElementLike {
  if (typeof node !== "object" || node === null) return false;
  const tag = (node as ElementLike).$$typeof;
  return tag === REACT_ELEMENT_TYPE || tag === REACT_TRANSITIONAL_ELEMENT_TYPE;
}

function countElementChildren(children: ReactNode): number {
  if (children == null || typeof children !== "object") return 0;
  if (isReactElementNode(children)) {
    return children.type === REACT_FRAGMENT_TYPE
      ? countElementChildren(children.props?.children)
      : 1;
  }
  if (Symbol.iterator in children) {
    let count = 0;
    for (const item of children as Iterable<ReactNode>) {
      count += countElementChildren(item);
      if (count >= 2) return count;
    }
    return count;
  }
  return 0;
}

/**
 * Detect composite buttons passing 2+ React element children so `.labelContents`
 * unwraps the label span for outer flex/grid layout.
 */
export function hasMultipleElementChildren(children: ReactNode): boolean {
  return countElementChildren(children) >= 2;
}

/**
 * 32 / 28 / 24 workbench button. Consumes `--dsw-alias-*` tokens so light and
 * dark both follow the host theme (including OmniMux full-shell tint).
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "default",
    shape,
    loading = false,
    staticScale = false,
    leadingIcon,
    trailingIcon,
    type = "button",
    className,
    disabled,
    children,
    ...rest
  },
  ref,
) {
  const isDisabled = Boolean(disabled) || loading;
  const multiElementChildren = hasMultipleElementChildren(children);
  const hasText = children != null && children !== "";
  const hasLeading = (loading || leadingIcon != null) && hasText;
  const hasTrailing = !loading && trailingIcon != null && hasText;
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      className={cx(
        css.button,
        VARIANT_CLASS[variant],
        SIZE_CLASS[size],
        shape === "pill" && css.pill,
        shape === "default" && css.squircle,
        multiElementChildren && css.composite,
        hasLeading && css.hasLeading,
        hasTrailing && css.hasTrailing,
        staticScale && css.staticScale,
        className,
      )}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      aria-disabled={isDisabled || undefined}
    >
      {loading
        ? (
          <span className={cx(css.slot, css.spinner)} aria-hidden="true">
            <IconLoadingOutline16 size={size === "xs" ? 14 : 16} />
          </span>
        )
        : leadingIcon != null
          ? <span className={css.slot} aria-hidden="true">{leadingIcon}</span>
          : null}
      {children != null && children !== ""
        ? (
          <span
            className={cx(
              css.label,
              multiElementChildren && css.labelContents,
              loading && css.loadingLabel,
            )}
          >
            {children}
          </span>
        )
        : null}
      {!loading && trailingIcon != null
        ? <span className={css.slot} aria-hidden="true">{trailingIcon}</span>
        : null}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonProps, "leadingIcon" | "trailingIcon" | "children"> {
  /** Required accessible name. Also used as tooltip when `title` is omitted. */
  "aria-label": string;
  /** Tooltip copy. Falls back to `aria-label`. */
  title?: string;
  tooltipSide?: TooltipSide;
  children: ReactNode;
}

/** Square icon-only button with an official Tooltip and a required aria-label. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    variant = "ghost",
    size = "default",
    shape,
    loading = false,
    staticScale = false,
    type = "button",
    className,
    disabled,
    children,
    title,
    tooltipSide = "bottom",
    "aria-label": ariaLabel,
    ...rest
  },
  ref,
) {
  const isDisabled = Boolean(disabled) || loading;
  const tooltip = title ?? ariaLabel;
  const button = (
    <button
      {...rest}
      ref={ref}
      type={type}
      className={cx(
        css.button,
        VARIANT_CLASS[variant],
        SIZE_CLASS[size],
        shape === "pill" && css.pill,
        shape === "default" && css.squircle,
        css.iconOnly,
        staticScale && css.staticScale,
        className,
      )}
      disabled={isDisabled}
      aria-label={ariaLabel}
      aria-busy={loading || undefined}
      aria-disabled={isDisabled || undefined}
    >
      <span className={cx(css.slot, loading && css.spinner)} aria-hidden="true">
        {loading ? <IconLoadingOutline16 size={size === "xs" ? 14 : 16} /> : children}
      </span>
    </button>
  );

  if (!tooltip) return button;
  return (
    <Tooltip label={tooltip} side={tooltipSide} delayMs={280}>
      <span style={{ display: "inline-flex", cursor: isDisabled ? "not-allowed" : undefined }}>{button}</span>
    </Tooltip>
  );
});
