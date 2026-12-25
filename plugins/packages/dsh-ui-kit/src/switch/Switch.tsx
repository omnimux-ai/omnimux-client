import { forwardRef } from "react";
import type { ButtonHTMLAttributes, MouseEvent } from "react";

import { cssClass } from "../internal/cssClass.ts";
import { cx } from "../internal/cx.ts";
import "../motion/tokens.ts";
import "../theme/accent.ts";
import css from "./Switch.module.css";

export type SwitchSize = "default" | "sm";

export interface SwitchProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "role" | "onChange"> {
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
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  {
    checked,
    onChange,
    disabled = false,
    size = "default",
    className,
    onClick,
    ...rest
  },
  ref,
) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || disabled) return;
    onChange?.(!checked);
  };

  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={handleClick}
      className={cx(
        cssClass(css.switch, "switch"),
        size === "sm" && cssClass(css.sm, "sm"),
        className,
      )}
    >
      <span className={cssClass(css.thumb, "thumb")} aria-hidden="true" />
    </button>
  );
});
