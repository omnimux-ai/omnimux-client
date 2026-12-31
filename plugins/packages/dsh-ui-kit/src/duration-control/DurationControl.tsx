import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { cssClass } from "../internal/cssClass.ts";
import { cx } from "../internal/cx.ts";
import "../motion/tokens.ts";
import "../theme/accent.ts";
import css from "./DurationControl.module.css";
import {
  clampAndSnapDuration,
  durationPercent,
  formatDurationNumber,
  parseDurationInput,
  stepDurationValue,
} from "./duration-math.ts";

export type DurationControlLayout = "stacked" | "inline";

export interface DurationControlProps {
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

const HOLD_DELAY_MS = 360;
const HOLD_REPEAT_MS = 80;

/**
 * Shared duration scrubber + numeric stepper control.
 * Zero dependency on `@deepseek-ai/dsh-client-ui-primitives` so it bundles
 * cleanly into standalone islands (e.g. canvas IIFE) and lightweight chunks.
 */
export function DurationControl({
  value,
  min,
  max,
  step = 1,
  onChange,
  label,
  headerExtra,
  subHeader,
  layout = "stacked",
  unit = "s",
  showLimits = false,
  ariaLabel,
  inputId,
  inputTestId,
  sliderClassName,
  muted = false,
  mutedDisplayText,
  invalid = false,
  disabled = false,
  className,
  style,
}: DurationControlProps) {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const safeValue = Number.isFinite(value) ? value : min;
  const clampedValue = clampAndSnapDuration(safeValue, min, max, safeStep);
  const pct = durationPercent(clampedValue, min, max);
  const formattedValue = formatDurationNumber(clampedValue, safeStep);
  const effectiveAriaLabel = ariaLabel ?? (typeof label === "string" ? label : "时长");

  const [dragging, setDragging] = useState(false);
  const [focusVisible, setFocusVisible] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);
  const [draft, setDraft] = useState(formattedValue);

  const latestValueRef = useRef(clampedValue);
  latestValueRef.current = clampedValue;

  const draftRef = useRef(formattedValue);
  const cancelCommitRef = useRef(false);

  const holdDelayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdIntervalTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pointerSteppedRef = useRef(false);

  const stopHold = useCallback(() => {
    if (holdDelayTimerRef.current !== null) {
      clearTimeout(holdDelayTimerRef.current);
      holdDelayTimerRef.current = null;
    }
    if (holdIntervalTimerRef.current !== null) {
      clearInterval(holdIntervalTimerRef.current);
      holdIntervalTimerRef.current = null;
    }
  }, []);

  useEffect(() => stopHold, [stopHold]);

  useEffect(() => {
    if (!inputFocused) {
      draftRef.current = formattedValue;
      setDraft(formattedValue);
    }
  }, [formattedValue, inputFocused]);

  useEffect(() => {
    if (!dragging) return;
    const handleEnd = () => setDragging(false);
    window.addEventListener("pointerup", handleEnd);
    window.addEventListener("pointercancel", handleEnd);
    return () => {
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
    };
  }, [dragging]);

  const emitStep = useCallback(
    (deltaSteps: number) => {
      if (disabled) return;
      const next = stepDurationValue(latestValueRef.current, deltaSteps, min, max, safeStep);
      latestValueRef.current = next;
      onChange(next);
    },
    [disabled, max, min, onChange, safeStep],
  );

  const startHold = useCallback(
    (dir: -1 | 1) => (event: ReactPointerEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      if (disabled || event.button !== 0) return;
      pointerSteppedRef.current = true;
      emitStep(dir);
      stopHold();
      holdDelayTimerRef.current = setTimeout(() => {
        holdIntervalTimerRef.current = setInterval(() => {
          emitStep(dir);
        }, HOLD_REPEAT_MS);
      }, HOLD_DELAY_MS);
    },
    [disabled, emitStep, stopHold],
  );

  const handleStepClick = useCallback(
    (dir: -1 | 1) => () => {
      if (pointerSteppedRef.current) {
        pointerSteppedRef.current = false;
        return;
      }
      emitStep(dir);
    },
    [emitStep],
  );

  const handleRangePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLInputElement>) => {
      event.stopPropagation();
      if (disabled) return;
      setDragging(true);
    },
    [disabled],
  );

  const handleRangeChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      if (disabled) return;
      const next = clampAndSnapDuration(Number(event.target.value), min, max, safeStep);
      latestValueRef.current = next;
      onChange(next);
    },
    [disabled, max, min, onChange, safeStep],
  );

  const handleRangeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (disabled) return;
      if (event.shiftKey && (event.key === "ArrowRight" || event.key === "ArrowUp")) {
        event.preventDefault();
        emitStep(5);
      } else if (event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowDown")) {
        event.preventDefault();
        emitStep(-5);
      }
    },
    [disabled, emitStep],
  );

  const handleRangeFocus = useCallback((event: FocusEvent<HTMLInputElement>) => {
    try {
      setFocusVisible(event.currentTarget.matches(":focus-visible"));
    } catch {
      setFocusVisible(true);
    }
  }, []);

  const handleRangeBlur = useCallback(() => {
    setFocusVisible(false);
    setDragging(false);
  }, []);

  const handleInputFocus = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      if (disabled) return;
      cancelCommitRef.current = false;
      setInputFocused(true);
      draftRef.current = formattedValue;
      setDraft(formattedValue);
      const target = event.currentTarget;
      requestAnimationFrame(() => {
        target.select();
      });
    },
    [disabled, formattedValue],
  );

  const handleInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      cancelCommitRef.current = false;
      const nextRaw = event.target.value;
      draftRef.current = nextRaw;
      setDraft(nextRaw);
      const parsed = parseDurationInput(nextRaw);
      if (parsed !== null && parsed >= min && parsed <= max) {
        const snapped = clampAndSnapDuration(parsed, min, max, safeStep);
        latestValueRef.current = snapped;
        onChange(snapped);
      }
    },
    [max, min, onChange, safeStep],
  );

  const commitDraft = useCallback(() => {
    if (cancelCommitRef.current) {
      cancelCommitRef.current = false;
      setInputFocused(false);
      return;
    }
    const parsed = parseDurationInput(draftRef.current);
    if (parsed !== null) {
      const snapped = clampAndSnapDuration(parsed, min, max, safeStep);
      const nextStr = formatDurationNumber(snapped, safeStep);
      latestValueRef.current = snapped;
      draftRef.current = nextStr;
      setDraft(nextStr);
      onChange(snapped);
    } else {
      draftRef.current = formattedValue;
      setDraft(formattedValue);
    }
    setInputFocused(false);
  }, [formattedValue, max, min, onChange, safeStep]);

  const handleInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        commitDraft();
        cancelCommitRef.current = true;
        event.currentTarget.blur();
      } else if (event.key === "Escape") {
        event.preventDefault();
        cancelCommitRef.current = true;
        draftRef.current = formattedValue;
        setDraft(formattedValue);
        setInputFocused(false);
        event.currentTarget.blur();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        emitStep(event.shiftKey ? 5 : 1);
        const nextStr = formatDurationNumber(latestValueRef.current, safeStep);
        draftRef.current = nextStr;
        setDraft(nextStr);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        emitStep(event.shiftKey ? -5 : -1);
        const nextStr = formatDurationNumber(latestValueRef.current, safeStep);
        draftRef.current = nextStr;
        setDraft(nextStr);
      }
    },
    [commitDraft, emitStep, formattedValue, safeStep],
  );

  const showMutedPlaceholder = muted && !inputFocused && Boolean(mutedDisplayText);
  const displayedText = showMutedPlaceholder ? mutedDisplayText! : inputFocused ? draft : formattedValue;
  const inputWidthCh = showMutedPlaceholder
    ? Math.max(3, displayedText.length * 1.9)
    : Math.max(1.2, displayedText.length * 1.05);

  const minusDisabled = disabled || (!muted && clampedValue <= min);
  const plusDisabled = disabled || (!muted && clampedValue >= max);

  const rootStyle: CSSProperties = {
    ...style,
    ["--pct" as string]: String(pct),
  };

  const stepperNode = (
    <div
      className={cx(
        cssClass(css.stepper, "stepper"),
        invalid && cssClass(css.stepperInvalid, "stepperInvalid"),
        disabled && cssClass(css.stepperDisabled, "stepperDisabled"),
      )}
    >
      <button // exempt-ui01: shared DurationControl stepper minus button
        type="button"
        className={cssClass(css.stepBtn, "stepBtn")}
        aria-label={`减少${effectiveAriaLabel}`}
        disabled={minusDisabled}
        onPointerDown={startHold(-1)}
        onPointerUp={stopHold}
        onPointerLeave={stopHold}
        onPointerCancel={stopHold}
        onBlur={stopHold}
        onClick={handleStepClick(-1)}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
          <path d="M2.5 6h7" />
        </svg>
      </button>
      <span className={cssClass(css.inputWrap, "inputWrap")}>
        <input
          id={inputId}
          type="text"
          inputMode="decimal"
          data-testid={inputTestId}
          aria-label={effectiveAriaLabel}
          aria-invalid={invalid ? "true" : undefined}
          disabled={disabled}
          value={displayedText}
          style={{ width: `${inputWidthCh}ch` }}
          className={cx(
            cssClass(css.numberInput, "numberInput"),
            showMutedPlaceholder && cssClass(css.numberInputMuted, "numberInputMuted"),
          )}
          onFocus={handleInputFocus}
          onChange={handleInputChange}
          onBlur={commitDraft}
          onKeyDown={handleInputKeyDown}
          onPointerDown={(event) => event.stopPropagation()}
        />
        {!showMutedPlaceholder && unit ? (
          <span className={cssClass(css.unit, "unit")} aria-hidden="true">
            {unit}
          </span>
        ) : null}
      </span>
      <button // exempt-ui01: shared DurationControl stepper plus button
        type="button"
        className={cssClass(css.stepBtn, "stepBtn")}
        aria-label={`增加${effectiveAriaLabel}`}
        disabled={plusDisabled}
        onPointerDown={startHold(1)}
        onPointerUp={stopHold}
        onPointerLeave={stopHold}
        onPointerCancel={stopHold}
        onBlur={stopHold}
        onClick={handleStepClick(1)}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
          <path d="M2.5 6h7M6 2.5v7" />
        </svg>
      </button>
    </div>
  );

  const sliderBlock = (
    <div className={cssClass(css.sliderCol, "sliderCol")}>
      <div className={cssClass(css.sliderWrap, "sliderWrap")}>
        <div className={cssClass(css.bubble, "bubble")} aria-hidden="true">
          {formattedValue}
          {unit}
        </div>
        <div className={cssClass(css.track, "track")} aria-hidden="true">
          <div className={cssClass(css.fill, "fill")} />
        </div>
        <div className={cssClass(css.thumb, "thumb")} aria-hidden="true" />
        <input
          type="range"
          min={min}
          max={max}
          step={safeStep}
          value={clampedValue}
          disabled={disabled}
          aria-label={effectiveAriaLabel}
          className={cx(cssClass(css.rangeInput, "rangeInput"), sliderClassName)}
          onPointerDown={handleRangePointerDown}
          onChange={handleRangeChange}
          onKeyDown={handleRangeKeyDown}
          onFocus={handleRangeFocus}
          onBlur={handleRangeBlur}
        />
      </div>
      {showLimits ? (
        <div className={cssClass(css.limits, "limits")} aria-hidden="true">
          <span>
            {formatDurationNumber(min, safeStep)}
            {unit}
          </span>
          <span>
            {formatDurationNumber(max, safeStep)}
            {unit}
          </span>
        </div>
      ) : null}
    </div>
  );

  const hasHeader = layout === "stacked" && (label !== undefined || headerExtra !== undefined);

  return (
    <div
      data-dsh-duration-control="true"
      data-layout={layout}
      data-dragging={dragging ? "true" : "false"}
      data-focus-visible={focusVisible ? "true" : "false"}
      data-muted={muted ? "true" : "false"}
      data-disabled={disabled ? "true" : "false"}
      className={cx(cssClass(css.root, "root"), "nodrag", "nowheel", className)}
      style={rootStyle}
    >
      {hasHeader ? (
        <div className={cssClass(css.header, "header")}>
          <div className={cssClass(css.headerLeft, "headerLeft")}>
            {label !== undefined ? <span className={cssClass(css.label, "label")}>{label}</span> : null}
            {headerExtra}
          </div>
          {stepperNode}
        </div>
      ) : null}
      {subHeader ? <div className={cssClass(css.subHeader, "subHeader")}>{subHeader}</div> : null}
      {layout === "inline" ? (
        <div className={cssClass(css.inlineRow, "inlineRow")}>
          {sliderBlock}
          {stepperNode}
        </div>
      ) : (
        <>
          {!hasHeader ? <div className={cssClass(css.header, "header")}>{stepperNode}</div> : null}
          {sliderBlock}
        </>
      )}
    </div>
  );
}
