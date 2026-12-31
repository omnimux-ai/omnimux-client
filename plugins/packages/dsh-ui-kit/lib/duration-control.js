import { useCallback, useEffect, useRef, useState } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
// src/internal/cssClass.ts
/** CSS Modules values are `string | undefined` under `noUncheckedIndexedAccess`. */
function cssClass(value, name) {
	if (!value) throw new Error(`dsh-ui-kit: missing CSS module class "${name}"`);
	return value;
}
// src/internal/cx.ts
/** Tiny className joiner. Avoids a `clsx` dependency in the kit. */
function cx(...parts) {
	const out = [];
	for (const part of parts) {
		if (!part) continue;
		if (typeof part === "string" || typeof part === "number") {
			out.push(String(part));
			continue;
		}
		for (const [key, on] of Object.entries(part)) if (on) out.push(key);
	}
	return out.join(" ");
}
// src/internal/injectCss.ts
/**
* Insert or update a kit stylesheet in place by id. Reuses existing DOM nodes
* across HMR reloads and sibling plugin bundles; a no-op in non-DOM environments.
*/
function injectCss(id, css) {
	if (typeof document === "undefined") return;
	const selector = `style[data-dsh-ui-kit=${JSON.stringify(id)}]`;
	let style = document.querySelector(selector);
	if (!style) {
		style = document.createElement("style");
		style.setAttribute("data-dsh-ui-kit", id);
		document.head.appendChild(style);
	}
	if (style.textContent !== css) style.textContent = css;
}
// \0dsh-ui-kit-css:src/duration-control/DurationControl.module.css.mjs
injectCss("DurationControl.module.css", ".dshUk-DurationControl-root {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  min-width: 0;\n  width: 100%;\n}\n\n.dshUk-DurationControl-root[data-layout=\"stacked\"] {\n  gap: 16px;\n}\n\n.dshUk-DurationControl-header {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  min-width: 0;\n}\n\n.dshUk-DurationControl-headerLeft {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n}\n\n.dshUk-DurationControl-label {\n  font-size: 12px;\n  line-height: 16px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-secondary);\n  white-space: nowrap;\n}\n\n.dshUk-DurationControl-subHeader {\n  min-width: 0;\n}\n\n.dshUk-DurationControl-inlineRow {\n  display: flex;\n  align-items: flex-start;\n  gap: 10px;\n  min-width: 0;\n}\n\n.dshUk-DurationControl-sliderCol {\n  display: flex;\n  flex-direction: column;\n  flex: 1;\n  min-width: 0;\n}\n\n.dshUk-DurationControl-sliderWrap {\n  position: relative;\n  height: 28px;\n  display: flex;\n  align-items: center;\n}\n\n.dshUk-DurationControl-track {\n  position: relative;\n  width: 100%;\n  height: 4px;\n  border-radius: 9999px;\n  corner-shape: round;\n  background: var(--dsw-alias-bg-module-platform);\n  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);\n  pointer-events: none;\n  transition: height var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DurationControl-sliderWrap:hover .dshUk-DurationControl-track,\n.dshUk-DurationControl-root[data-dragging=\"true\"] .dshUk-DurationControl-track {\n  height: 6px;\n}\n\n.dshUk-DurationControl-root[data-disabled=\"true\"] .dshUk-DurationControl-sliderWrap:hover .dshUk-DurationControl-track {\n  height: 4px;\n}\n\n.dshUk-DurationControl-fill {\n  position: absolute;\n  left: 0;\n  top: 0;\n  bottom: 0;\n  border-radius: inherit;\n  corner-shape: round;\n  background: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));\n  width: calc(var(--pct, 0) * (100% - 16px) + 8px);\n  transition:\n    width var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DurationControl-root[data-muted=\"true\"] .dshUk-DurationControl-fill {\n  background: var(--dsw-alias-border-l3);\n}\n\n.dshUk-DurationControl-root[data-dragging=\"true\"] .dshUk-DurationControl-fill {\n  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DurationControl-thumb {\n  position: absolute;\n  top: 50%;\n  left: calc(var(--pct, 0) * (100% - 16px) + 8px);\n  width: 14px;\n  height: 14px;\n  transform: translate(-50%, -50%);\n  border-radius: 50%;\n  corner-shape: round;\n  background: var(--dsw-alias-switch-thumb, var(--dsw-alias-bg-layer-1));\n  border: 2px solid var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));\n  box-shadow: var(--dsw-elevation-soft);\n  pointer-events: none;\n  transition:\n    left var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    width var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    height var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DurationControl-root[data-muted=\"true\"] .dshUk-DurationControl-thumb {\n  border-color: var(--dsw-alias-border-l3);\n}\n\n.dshUk-DurationControl-root[data-disabled=\"true\"] .dshUk-DurationControl-thumb {\n  opacity: 0.45;\n}\n\n.dshUk-DurationControl-sliderWrap:hover .dshUk-DurationControl-thumb {\n  width: 16px;\n  height: 16px;\n}\n\n.dshUk-DurationControl-root[data-disabled=\"true\"] .dshUk-DurationControl-sliderWrap:hover .dshUk-DurationControl-thumb {\n  width: 14px;\n  height: 14px;\n}\n\n.dshUk-DurationControl-root[data-dragging=\"true\"] .dshUk-DurationControl-thumb {\n  width: 18px;\n  height: 18px;\n  box-shadow:\n    0 0 0 4px var(--omnimux-accent-halo, var(--dsw-alias-state-business-tertiary)),\n    var(--dsw-elevation-soft);\n  transition:\n    width var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    height var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DurationControl-root[data-focus-visible=\"true\"] .dshUk-DurationControl-thumb {\n  box-shadow:\n    0 0 0 3px var(--omnimux-accent-ring, var(--dsw-alias-brand-primary)),\n    var(--dsw-elevation-soft);\n}\n\n.dshUk-DurationControl-bubble {\n  position: absolute;\n  bottom: calc(100% + 2px);\n  left: calc(var(--pct, 0) * 100%);\n  transform: translateX(calc(-100% * var(--pct, 0))) translateY(4px) scale(0.94);\n  opacity: 0;\n  pointer-events: none;\n  padding: 0 6px;\n  border-radius: 6px;\n  background: var(--dsw-alias-bg-layer-2);\n  border: 1px solid var(--dsw-alias-border-l2);\n  color: var(--dsw-alias-label-primary);\n  box-shadow: var(--dsw-elevation-soft);\n  font-size: 12px;\n  line-height: 16px;\n  font-weight: 600;\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n  z-index: 4;\n  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DurationControl-root[data-layout=\"stacked\"] .dshUk-DurationControl-bubble {\n  bottom: calc(100% - 6px);\n}\n\n.dshUk-DurationControl-root[data-dragging=\"true\"] .dshUk-DurationControl-bubble,\n.dshUk-DurationControl-root[data-focus-visible=\"true\"] .dshUk-DurationControl-bubble {\n  opacity: 1;\n  transform: translateX(calc(-100% * var(--pct, 0))) translateY(0) scale(1);\n}\n\n.dshUk-DurationControl-rangeInput {\n  position: absolute;\n  inset: 0;\n  width: 100%;\n  height: 100%;\n  margin: 0;\n  opacity: 0;\n  cursor: pointer;\n}\n\n.dshUk-DurationControl-root[data-dragging=\"true\"] .dshUk-DurationControl-rangeInput {\n  cursor: grabbing;\n}\n\n.dshUk-DurationControl-root[data-disabled=\"true\"] .dshUk-DurationControl-rangeInput {\n  cursor: not-allowed;\n}\n\n.dshUk-DurationControl-limits {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-tertiary);\n  font-variant-numeric: tabular-nums;\n  margin-top: -2px;\n}\n\n.dshUk-DurationControl-stepper {\n  display: inline-flex;\n  align-items: center;\n  box-sizing: border-box;\n  height: 28px;\n  border-radius: 8px;\n  border: 1px solid var(--dsw-alias-border-l2);\n  background: var(--dsw-alias-bg-layer-1);\n  overflow: hidden;\n  flex: 0 0 auto;\n  transition:\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DurationControl-stepper:hover:not(.dshUk-DurationControl-stepperDisabled) {\n  border-color: var(--dsw-alias-border-l3);\n}\n\n.dshUk-DurationControl-stepper:focus-within:not(.dshUk-DurationControl-stepperDisabled) {\n  border-color: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));\n  box-shadow: 0 0 0 2px var(--omnimux-accent-halo, var(--dsw-alias-state-business-tertiary));\n}\n\n.dshUk-DurationControl-stepperInvalid {\n  border-color: var(--dsw-alias-state-error-primary);\n}\n\n.dshUk-DurationControl-stepperInvalid:focus-within:not(.dshUk-DurationControl-stepperDisabled) {\n  border-color: var(--dsw-alias-state-error-primary);\n  box-shadow: 0 0 0 2px var(--dsw-alias-interactive-bg-hover-danger);\n}\n\n.dshUk-DurationControl-stepperDisabled {\n  opacity: 0.45;\n  cursor: not-allowed;\n}\n\n.dshUk-DurationControl-stepBtn {\n  width: 26px;\n  height: 26px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  border: none;\n  background: transparent;\n  color: var(--dsw-alias-label-secondary);\n  cursor: pointer;\n  padding: 0;\n  flex: 0 0 auto;\n  user-select: none;\n  transition:\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DurationControl-stepBtn:hover:not(:disabled) {\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-DurationControl-stepBtn:active:not(:disabled) {\n  transform: scale(var(--omnimux-motion-press-scale, 0.96));\n}\n\n.dshUk-DurationControl-stepBtn:focus-visible {\n  outline: none;\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-DurationControl-stepBtn:disabled {\n  opacity: 0.35;\n  cursor: not-allowed;\n}\n\n.dshUk-DurationControl-inputWrap {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 1px;\n  padding: 0 6px;\n  min-width: 48px;\n  height: 100%;\n  border-left: 1px solid var(--dsw-alias-border-l1);\n  border-right: 1px solid var(--dsw-alias-border-l1);\n}\n\n.dshUk-DurationControl-numberInput {\n  min-width: 1ch;\n  max-width: 6ch;\n  border: none;\n  outline: none;\n  background: transparent;\n  text-align: center;\n  font: inherit;\n  font-size: 12px;\n  line-height: 16px;\n  font-weight: 600;\n  font-variant-numeric: tabular-nums;\n  color: var(--dsw-alias-label-primary);\n  padding: 0;\n}\n\n.dshUk-DurationControl-numberInputMuted {\n  max-width: none;\n  font-weight: 500;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dshUk-DurationControl-numberInput:disabled {\n  cursor: not-allowed;\n}\n\n.dshUk-DurationControl-unit {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-tertiary);\n  user-select: none;\n  pointer-events: none;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-DurationControl-track,\n  .dshUk-DurationControl-fill,\n  .dshUk-DurationControl-thumb,\n  .dshUk-DurationControl-bubble,\n  .dshUk-DurationControl-stepper,\n  .dshUk-DurationControl-stepBtn {\n    transition: none;\n  }\n\n  .dshUk-DurationControl-stepBtn:active:not(:disabled) {\n    transform: none;\n  }\n\n  .dshUk-DurationControl-sliderWrap:hover .dshUk-DurationControl-thumb,\n  .dshUk-DurationControl-root[data-dragging=\"true\"] .dshUk-DurationControl-thumb {\n    width: 14px;\n    height: 14px;\n  }\n\n  .dshUk-DurationControl-sliderWrap:hover .dshUk-DurationControl-track,\n  .dshUk-DurationControl-root[data-dragging=\"true\"] .dshUk-DurationControl-track {\n    height: 4px;\n  }\n}\n");
var DurationControl_module_css_default = {
	"root": "dshUk-DurationControl-root",
	"header": "dshUk-DurationControl-header",
	"headerLeft": "dshUk-DurationControl-headerLeft",
	"label": "dshUk-DurationControl-label",
	"subHeader": "dshUk-DurationControl-subHeader",
	"inlineRow": "dshUk-DurationControl-inlineRow",
	"sliderCol": "dshUk-DurationControl-sliderCol",
	"sliderWrap": "dshUk-DurationControl-sliderWrap",
	"track": "dshUk-DurationControl-track",
	"fill": "dshUk-DurationControl-fill",
	"thumb": "dshUk-DurationControl-thumb",
	"bubble": "dshUk-DurationControl-bubble",
	"rangeInput": "dshUk-DurationControl-rangeInput",
	"limits": "dshUk-DurationControl-limits",
	"stepper": "dshUk-DurationControl-stepper",
	"stepperDisabled": "dshUk-DurationControl-stepperDisabled",
	"stepperInvalid": "dshUk-DurationControl-stepperInvalid",
	"stepBtn": "dshUk-DurationControl-stepBtn",
	"inputWrap": "dshUk-DurationControl-inputWrap",
	"numberInput": "dshUk-DurationControl-numberInput",
	"numberInputMuted": "dshUk-DurationControl-numberInputMuted",
	"unit": "dshUk-DurationControl-unit"
};
// src/duration-control/duration-math.ts
/**
* Pure numeric helpers for DurationControl.
* Handles decimal step precision, clamping, lattice snapping, and safe percentage projection.
*/
/** Number of fractional decimal places represented by `step` (e.g. `0.5` -> `1`, `1` -> `0`). */
function getStepPrecision(step) {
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
function roundToPrecision(value, precision) {
	if (!Number.isFinite(value)) return 0;
	if (precision <= 0) return Math.round(value);
	const factor = Math.pow(10, precision);
	return Math.round(value * factor) / factor;
}
/** Clamp `value` into `[min, max]` and snap onto the `min + k * step` lattice. */
function clampAndSnapDuration(value, min, max, step = 1) {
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
function stepDurationValue(current, deltaSteps, min, max, step = 1) {
	const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
	return clampAndSnapDuration((Number.isFinite(current) ? current : min) + deltaSteps * safeStep, min, max, safeStep);
}
/** Project `value` onto `[0, 1]` relative to `[min, max]`. Returns `0` when `min >= max`. */
function durationPercent(value, min, max) {
	if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0;
	if (!Number.isFinite(value)) return 0;
	return Math.min(1, Math.max(0, (value - min) / (max - min)));
}
/** Format a numeric duration value without trailing floating-point artifacts. */
function formatDurationNumber(value, step = 1, min = 0) {
	if (!Number.isFinite(value)) return "";
	const safeMin = Number.isFinite(min) ? min : 0;
	const precision = Math.max(getStepPrecision(step), getStepPrecision(safeMin));
	const rounded = roundToPrecision(value, precision);
	return precision > 0 && !Number.isInteger(rounded) ? rounded.toFixed(precision) : String(rounded);
}
/** Parse a raw decimal input string into a finite number, or `null` when empty/invalid. */
function parseDurationInput(raw) {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
	const parsed = Number(trimmed);
	return Number.isFinite(parsed) ? parsed : null;
}
// src/duration-control/DurationControl.tsx
const HOLD_DELAY_MS = 360;
const HOLD_REPEAT_MS = 80;
/**
* Shared duration scrubber + numeric stepper control.
* Zero dependency on `@deepseek-ai/dsh-client-ui-primitives` so it bundles
* cleanly into standalone islands (e.g. canvas IIFE) and lightweight chunks.
*/
function DurationControl({ value, min, max, step = 1, onChange, label, headerExtra, subHeader, layout = "stacked", unit = "s", showLimits = false, ariaLabel, inputId, inputTestId, sliderClassName, muted = false, mutedDisplayText, invalid = false, disabled = false, className, style }) {
	const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
	const safeMin = Number.isFinite(min) ? min : 0;
	const safeMax = Number.isFinite(max) ? Math.max(safeMin, max) : safeMin;
	const clampedValue = clampAndSnapDuration(Number.isFinite(value) ? value : safeMin, safeMin, safeMax, safeStep);
	const pct = durationPercent(clampedValue, safeMin, safeMax);
	const formattedValue = formatDurationNumber(clampedValue, safeStep, safeMin);
	const effectiveAriaLabel = ariaLabel ?? (typeof label === "string" ? label : "时长");
	const [dragging, setDragging] = useState(false);
	const [focusVisible, setFocusVisible] = useState(false);
	const [inputFocused, setInputFocused] = useState(false);
	const [draft, setDraft] = useState(formattedValue);
	const latestValueRef = useRef(clampedValue);
	latestValueRef.current = clampedValue;
	const draftRef = useRef(formattedValue);
	const draftDirtyRef = useRef(false);
	const cancelCommitRef = useRef(false);
	const holdDelayTimerRef = useRef(null);
	const holdIntervalTimerRef = useRef(null);
	const holdDirRef = useRef(null);
	const holdWindowCleanupRef = useRef(null);
	const clearPointerStepTimerRef = useRef(null);
	const focusRafRef = useRef(null);
	const pointerSteppedRef = useRef(false);
	const clearHoldTimers = useCallback(() => {
		if (holdDelayTimerRef.current !== null) {
			clearTimeout(holdDelayTimerRef.current);
			holdDelayTimerRef.current = null;
		}
		if (holdIntervalTimerRef.current !== null) {
			clearInterval(holdIntervalTimerRef.current);
			holdIntervalTimerRef.current = null;
		}
	}, []);
	const stopHold = useCallback(() => {
		clearHoldTimers();
		if (holdWindowCleanupRef.current !== null) {
			holdWindowCleanupRef.current();
			holdWindowCleanupRef.current = null;
		}
		holdDirRef.current = null;
	}, [clearHoldTimers]);
	const cancelFocusRaf = useCallback(() => {
		if (focusRafRef.current !== null) {
			if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(focusRafRef.current);
			focusRafRef.current = null;
		}
	}, []);
	useEffect(() => {
		return () => {
			stopHold();
			cancelFocusRaf();
			if (clearPointerStepTimerRef.current !== null) {
				clearTimeout(clearPointerStepTimerRef.current);
				clearPointerStepTimerRef.current = null;
			}
		};
	}, [cancelFocusRaf, stopHold]);
	useEffect(() => {
		if (!inputFocused) {
			draftRef.current = formattedValue;
			draftDirtyRef.current = false;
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
	const emitStep = useCallback((deltaSteps) => {
		if (disabled) return;
		const next = stepDurationValue(latestValueRef.current, deltaSteps, safeMin, safeMax, safeStep);
		latestValueRef.current = next;
		onChange(next);
	}, [
		disabled,
		onChange,
		safeMax,
		safeMin,
		safeStep
	]);
	const minusDisabled = disabled || !muted && clampedValue <= safeMin;
	const plusDisabled = disabled || !muted && clampedValue >= safeMax;
	useEffect(() => {
		if (disabled || holdDirRef.current === -1 && minusDisabled || holdDirRef.current === 1 && plusDisabled) {
			stopHold();
			pointerSteppedRef.current = false;
		}
	}, [
		disabled,
		minusDisabled,
		plusDisabled,
		stopHold
	]);
	const startHold = useCallback((dir) => (event) => {
		event.stopPropagation();
		if (disabled || event.button !== 0) return;
		if (clearPointerStepTimerRef.current !== null) {
			clearTimeout(clearPointerStepTimerRef.current);
			clearPointerStepTimerRef.current = null;
		}
		pointerSteppedRef.current = true;
		emitStep(dir);
		stopHold();
		holdDirRef.current = dir;
		const handleWindowEnd = () => {
			stopHold();
			if (clearPointerStepTimerRef.current !== null) clearTimeout(clearPointerStepTimerRef.current);
			clearPointerStepTimerRef.current = setTimeout(() => {
				pointerSteppedRef.current = false;
				clearPointerStepTimerRef.current = null;
			}, 0);
		};
		window.addEventListener("pointerup", handleWindowEnd);
		window.addEventListener("pointercancel", handleWindowEnd);
		holdWindowCleanupRef.current = () => {
			window.removeEventListener("pointerup", handleWindowEnd);
			window.removeEventListener("pointercancel", handleWindowEnd);
		};
		holdDelayTimerRef.current = setTimeout(() => {
			holdIntervalTimerRef.current = setInterval(() => {
				emitStep(dir);
			}, HOLD_REPEAT_MS);
		}, HOLD_DELAY_MS);
	}, [
		disabled,
		emitStep,
		stopHold
	]);
	const handleStepClick = useCallback((dir) => () => {
		if (pointerSteppedRef.current) {
			pointerSteppedRef.current = false;
			if (clearPointerStepTimerRef.current !== null) {
				clearTimeout(clearPointerStepTimerRef.current);
				clearPointerStepTimerRef.current = null;
			}
			return;
		}
		emitStep(dir);
	}, [emitStep]);
	const handleRangePointerDown = useCallback((event) => {
		event.stopPropagation();
		if (disabled || event.button !== 0) return;
		setDragging(true);
	}, [disabled]);
	const handleRangeChange = useCallback((event) => {
		if (disabled) return;
		const next = clampAndSnapDuration(Number(event.target.value), safeMin, safeMax, safeStep);
		latestValueRef.current = next;
		onChange(next);
	}, [
		disabled,
		onChange,
		safeMax,
		safeMin,
		safeStep
	]);
	const handleRangeKeyDown = useCallback((event) => {
		if (disabled) return;
		if (event.shiftKey && (event.key === "ArrowRight" || event.key === "ArrowUp")) {
			event.preventDefault();
			emitStep(5);
		} else if (event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowDown")) {
			event.preventDefault();
			emitStep(-5);
		}
	}, [disabled, emitStep]);
	const handleRangeFocus = useCallback((event) => {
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
	const handleInputFocus = useCallback((event) => {
		if (disabled) return;
		cancelCommitRef.current = false;
		draftDirtyRef.current = false;
		setInputFocused(true);
		draftRef.current = formattedValue;
		setDraft(formattedValue);
		const target = event.currentTarget;
		cancelFocusRaf();
		focusRafRef.current = requestAnimationFrame(() => {
			focusRafRef.current = null;
			target.select();
		});
	}, [
		cancelFocusRaf,
		disabled,
		formattedValue
	]);
	const handleInputChange = useCallback((event) => {
		cancelCommitRef.current = false;
		draftDirtyRef.current = true;
		const nextRaw = event.target.value;
		draftRef.current = nextRaw;
		setDraft(nextRaw);
		const parsed = parseDurationInput(nextRaw);
		if (parsed !== null && parsed >= safeMin && parsed <= safeMax) {
			const snapped = clampAndSnapDuration(parsed, safeMin, safeMax, safeStep);
			latestValueRef.current = snapped;
			onChange(snapped);
		}
	}, [
		onChange,
		safeMax,
		safeMin,
		safeStep
	]);
	const commitDraft = useCallback(() => {
		cancelFocusRaf();
		if (cancelCommitRef.current || !draftDirtyRef.current) {
			cancelCommitRef.current = false;
			draftDirtyRef.current = false;
			setInputFocused(false);
			return;
		}
		draftDirtyRef.current = false;
		const parsed = parseDurationInput(draftRef.current);
		if (parsed !== null) {
			const snapped = clampAndSnapDuration(parsed, safeMin, safeMax, safeStep);
			const nextStr = formatDurationNumber(snapped, safeStep, safeMin);
			latestValueRef.current = snapped;
			draftRef.current = nextStr;
			setDraft(nextStr);
			onChange(snapped);
		} else {
			draftRef.current = formattedValue;
			setDraft(formattedValue);
		}
		setInputFocused(false);
	}, [
		cancelFocusRaf,
		formattedValue,
		onChange,
		safeMax,
		safeMin,
		safeStep
	]);
	const handleInputKeyDown = useCallback((event) => {
		event.stopPropagation();
		if (event.key === "Enter") {
			event.preventDefault();
			commitDraft();
			cancelCommitRef.current = true;
			event.currentTarget.blur();
		} else if (event.key === "Escape") {
			event.preventDefault();
			cancelFocusRaf();
			cancelCommitRef.current = true;
			draftDirtyRef.current = false;
			draftRef.current = formattedValue;
			setDraft(formattedValue);
			setInputFocused(false);
			event.currentTarget.blur();
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			emitStep(event.shiftKey ? 5 : 1);
			const nextStr = formatDurationNumber(latestValueRef.current, safeStep, safeMin);
			draftRef.current = nextStr;
			setDraft(nextStr);
		} else if (event.key === "ArrowDown") {
			event.preventDefault();
			emitStep(event.shiftKey ? -5 : -1);
			const nextStr = formatDurationNumber(latestValueRef.current, safeStep, safeMin);
			draftRef.current = nextStr;
			setDraft(nextStr);
		}
	}, [
		cancelFocusRaf,
		commitDraft,
		emitStep,
		formattedValue,
		safeMin,
		safeStep
	]);
	const showMutedPlaceholder = muted && !inputFocused && Boolean(mutedDisplayText);
	const displayedText = showMutedPlaceholder ? mutedDisplayText : inputFocused ? draft : formattedValue;
	const inputWidthCh = showMutedPlaceholder ? Math.max(3, displayedText.length * 1.9) : Math.max(1.2, displayedText.length * 1.05);
	const rootStyle = {
		...style,
		["--pct"]: String(pct)
	};
	const stepperNode = /* @__PURE__ */ jsxs("div", {
		className: cx(cssClass(DurationControl_module_css_default.stepper, "stepper"), invalid && cssClass(DurationControl_module_css_default.stepperInvalid, "stepperInvalid"), disabled && cssClass(DurationControl_module_css_default.stepperDisabled, "stepperDisabled")),
		children: [
			/* @__PURE__ */ jsx("button", {
				type: "button",
				className: cssClass(DurationControl_module_css_default.stepBtn, "stepBtn"),
				"aria-label": `减少${effectiveAriaLabel}`,
				disabled: minusDisabled,
				onPointerDown: startHold(-1),
				onPointerUp: clearHoldTimers,
				onPointerLeave: clearHoldTimers,
				onPointerCancel: clearHoldTimers,
				onBlur: stopHold,
				onClick: handleStepClick(-1),
				children: /* @__PURE__ */ jsx("svg", {
					width: "12",
					height: "12",
					viewBox: "0 0 12 12",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: "1.75",
					strokeLinecap: "round",
					"aria-hidden": "true",
					children: /* @__PURE__ */ jsx("path", { d: "M2.5 6h7" })
				})
			}),
			/* @__PURE__ */ jsxs("span", {
				className: cssClass(DurationControl_module_css_default.inputWrap, "inputWrap"),
				children: [/* @__PURE__ */ jsx("input", {
					id: inputId,
					type: "text",
					inputMode: "decimal",
					"data-testid": inputTestId,
					"aria-label": effectiveAriaLabel,
					"aria-invalid": invalid ? "true" : void 0,
					disabled,
					value: displayedText,
					style: { width: `${inputWidthCh}ch` },
					className: cx(cssClass(DurationControl_module_css_default.numberInput, "numberInput"), showMutedPlaceholder && cssClass(DurationControl_module_css_default.numberInputMuted, "numberInputMuted")),
					onFocus: handleInputFocus,
					onChange: handleInputChange,
					onBlur: commitDraft,
					onKeyDown: handleInputKeyDown,
					onPointerDown: (event) => event.stopPropagation()
				}), !showMutedPlaceholder && unit ? /* @__PURE__ */ jsx("span", {
					className: cssClass(DurationControl_module_css_default.unit, "unit"),
					"aria-hidden": "true",
					children: unit
				}) : null]
			}),
			/* @__PURE__ */ jsx("button", {
				type: "button",
				className: cssClass(DurationControl_module_css_default.stepBtn, "stepBtn"),
				"aria-label": `增加${effectiveAriaLabel}`,
				disabled: plusDisabled,
				onPointerDown: startHold(1),
				onPointerUp: clearHoldTimers,
				onPointerLeave: clearHoldTimers,
				onPointerCancel: clearHoldTimers,
				onBlur: stopHold,
				onClick: handleStepClick(1),
				children: /* @__PURE__ */ jsx("svg", {
					width: "12",
					height: "12",
					viewBox: "0 0 12 12",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: "1.75",
					strokeLinecap: "round",
					"aria-hidden": "true",
					children: /* @__PURE__ */ jsx("path", { d: "M2.5 6h7M6 2.5v7" })
				})
			})
		]
	});
	const sliderBlock = /* @__PURE__ */ jsxs("div", {
		className: cssClass(DurationControl_module_css_default.sliderCol, "sliderCol"),
		children: [/* @__PURE__ */ jsxs("div", {
			className: cssClass(DurationControl_module_css_default.sliderWrap, "sliderWrap"),
			children: [
				/* @__PURE__ */ jsxs("div", {
					className: cssClass(DurationControl_module_css_default.bubble, "bubble"),
					"aria-hidden": "true",
					children: [formattedValue, unit]
				}),
				/* @__PURE__ */ jsx("div", {
					className: cssClass(DurationControl_module_css_default.track, "track"),
					"aria-hidden": "true",
					children: /* @__PURE__ */ jsx("div", { className: cssClass(DurationControl_module_css_default.fill, "fill") })
				}),
				/* @__PURE__ */ jsx("div", {
					className: cssClass(DurationControl_module_css_default.thumb, "thumb"),
					"aria-hidden": "true"
				}),
				/* @__PURE__ */ jsx("input", {
					type: "range",
					min: safeMin,
					max: safeMax,
					step: safeStep,
					value: clampedValue,
					disabled,
					"aria-label": effectiveAriaLabel,
					className: cx(cssClass(DurationControl_module_css_default.rangeInput, "rangeInput"), sliderClassName),
					onPointerDown: handleRangePointerDown,
					onChange: handleRangeChange,
					onKeyDown: handleRangeKeyDown,
					onFocus: handleRangeFocus,
					onBlur: handleRangeBlur
				})
			]
		}), showLimits ? /* @__PURE__ */ jsxs("div", {
			className: cssClass(DurationControl_module_css_default.limits, "limits"),
			"aria-hidden": "true",
			children: [/* @__PURE__ */ jsxs("span", { children: [formatDurationNumber(safeMin, safeStep, safeMin), unit] }), /* @__PURE__ */ jsxs("span", { children: [formatDurationNumber(safeMax, safeStep, safeMin), unit] })]
		}) : null]
	});
	const hasHeader = layout === "stacked" && (label !== void 0 || headerExtra !== void 0);
	return /* @__PURE__ */ jsxs("div", {
		"data-dsh-duration-control": "true",
		"data-layout": layout,
		"data-dragging": dragging ? "true" : "false",
		"data-focus-visible": focusVisible ? "true" : "false",
		"data-muted": muted ? "true" : "false",
		"data-disabled": disabled ? "true" : "false",
		className: cx(cssClass(DurationControl_module_css_default.root, "root"), "nodrag", "nowheel", className),
		style: rootStyle,
		children: [
			hasHeader ? /* @__PURE__ */ jsxs("div", {
				className: cssClass(DurationControl_module_css_default.header, "header"),
				children: [/* @__PURE__ */ jsxs("div", {
					className: cssClass(DurationControl_module_css_default.headerLeft, "headerLeft"),
					children: [label !== void 0 ? /* @__PURE__ */ jsx("span", {
						className: cssClass(DurationControl_module_css_default.label, "label"),
						children: label
					}) : null, headerExtra]
				}), stepperNode]
			}) : null,
			subHeader ? /* @__PURE__ */ jsx("div", {
				className: cssClass(DurationControl_module_css_default.subHeader, "subHeader"),
				children: subHeader
			}) : null,
			layout === "inline" ? /* @__PURE__ */ jsxs("div", {
				className: cssClass(DurationControl_module_css_default.inlineRow, "inlineRow"),
				children: [sliderBlock, stepperNode]
			}) : /* @__PURE__ */ jsxs(Fragment, { children: [!hasHeader ? /* @__PURE__ */ jsx("div", {
				className: cssClass(DurationControl_module_css_default.header, "header"),
				children: stepperNode
			}) : null, sliderBlock] })
		]
	});
}
export { DurationControl, clampAndSnapDuration, durationPercent, formatDurationNumber, getStepPrecision, parseDurationInput, roundToPrecision, stepDurationValue };

//# sourceMappingURL=duration-control.js.map