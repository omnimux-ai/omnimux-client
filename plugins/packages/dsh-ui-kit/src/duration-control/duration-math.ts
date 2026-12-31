/**
 * Pure numeric helpers for DurationControl.
 * Handles decimal step precision, clamping, lattice snapping, and safe percentage projection.
 */

/** Number of fractional decimal places represented by `step` (e.g. `0.5` -> `1`, `1` -> `0`). */
export function getStepPrecision(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const text = String(step).toLowerCase();
  const expIdx = text.indexOf("e-");
  if (expIdx !== -1) {
    const exp = Number(text.slice(expIdx + 2));
    const mantissa = text.slice(0, expIdx);
    const dot = mantissa.indexOf(".");
    const fracLen = dot === -1 ? 0 : mantissa.length - dot - 1;
    return Number.isFinite(exp) ? Math.min(8, fracLen + exp) : 0;
  }
  const dotIdx = text.indexOf(".");
  return dotIdx === -1 ? 0 : Math.min(8, text.length - dotIdx - 1);
}

/** Round `value` to `precision` fractional digits to eliminate floating-point drift. */
export function roundToPrecision(value: number, precision: number): number {
  if (!Number.isFinite(value)) return 0;
  if (precision <= 0) return Math.round(value);
  const factor = Math.pow(10, precision);
  return Math.round(value * factor) / factor;
}

/** Clamp `value` into `[min, max]` and snap onto the `min + k * step` lattice. */
export function clampAndSnapDuration(
  value: number,
  min: number,
  max: number,
  step = 1,
): number {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? Math.max(safeMin, max) : safeMin;
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  if (!Number.isFinite(value)) return safeMin;
  const clamped = Math.min(safeMax, Math.max(safeMin, value));
  if (safeMax <= safeMin) return safeMin;
  const precision = Math.max(getStepPrecision(safeStep), getStepPrecision(safeMin));
  const snapped = safeMin + Math.round((clamped - safeMin) / safeStep) * safeStep;
  return roundToPrecision(Math.min(safeMax, Math.max(safeMin, snapped)), precision);
}

/** Advance `current` by `deltaSteps` steps, clamped and snapped inside `[min, max]`. */
export function stepDurationValue(
  current: number,
  deltaSteps: number,
  min: number,
  max: number,
  step = 1,
): number {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const base = Number.isFinite(current) ? current : min;
  return clampAndSnapDuration(base + deltaSteps * safeStep, min, max, safeStep);
}

/** Project `value` onto `[0, 1]` relative to `[min, max]`. Returns `0` when `min >= max`. */
export function durationPercent(value: number, min: number, max: number): number {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0;
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

/** Format a numeric duration value without trailing floating-point artifacts. */
export function formatDurationNumber(value: number, step = 1, min = 0): string {
  if (!Number.isFinite(value)) return "";
  const safeMin = Number.isFinite(min) ? min : 0;
  const precision = Math.max(getStepPrecision(step), getStepPrecision(safeMin));
  const rounded = roundToPrecision(value, precision);
  return precision > 0 && !Number.isInteger(rounded) ? rounded.toFixed(precision) : String(rounded);
}

/** Parse a raw decimal input string into a finite number, or `null` when empty/invalid. */
export function parseDurationInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}
