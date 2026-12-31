import { CSSProperties, ReactNode } from "react";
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
export { DurationControl, type DurationControlLayout, type DurationControlProps, clampAndSnapDuration, durationPercent, formatDurationNumber, getStepPrecision, parseDurationInput, roundToPrecision, stepDurationValue };
//# sourceMappingURL=duration-control.d.ts.map