import { ButtonHTMLAttributes, ReactNode } from "react";
import { TooltipSide } from "@deepseek-ai/dsh-client-ui-primitives";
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
export { ButtonVariant as a, ButtonSize as i, ButtonProps as n, IconButton as o, ButtonShape as r, IconButtonProps as s, Button as t };
//# sourceMappingURL=Button-DfdEs4ex.d.ts.map