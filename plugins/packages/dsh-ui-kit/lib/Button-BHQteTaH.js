import { t as injectCss } from "./injectCss-B7-qzzJF.js";
import { forwardRef } from "react";
import * as primitives from "@deepseek-ai/dsh-client-ui-primitives";
import { Tooltip } from "@deepseek-ai/dsh-client-ui-primitives";
import { jsx, jsxs } from "react/jsx-runtime";
// src/icons/compat-icons.tsx
/** Renders nothing when neither generation provides the glyph. */
const MissingIcon = () => null;
const registry = primitives;
/** Names already reported, so a missing glyph warns once instead of per render. */
const warned = /* @__PURE__ */ new Set();
function resolve(legacy, modern) {
	const component = registry[legacy] ?? registry[modern];
	if (component) return component;
	if (!warned.has(legacy)) {
		warned.add(legacy);
		console.warn(`[dsh-ui-kit] icon ${legacy}/${modern} is missing from the running Host`);
	}
	return MissingIcon;
}
const IconCheckOutline16 = resolve("IconCheckOutline16", "IconCheckOutlineRegular");
const IconChevronDownOutline14 = resolve("IconChevronDownOutline14", "IconChevronDownOutlineRegular");
resolve("IconChevronUpOutline14", "IconChevronUpOutlineRegular");
resolve("IconChevronLeftOutline14", "IconChevronLeftOutlineRegular");
const IconCloseFill14 = resolve("IconCloseFill14", "IconCloseFillRegular");
const IconCloseOutline16 = resolve("IconCloseOutline16", "IconCloseOutlineRegular");
const IconCopyOutline16 = resolve("IconCopyOutline16", "IconCopyOutlineRegular");
resolve("IconDownloadOutline16", "IconDownloadOutlineRegular");
const IconEditOutline16 = resolve("IconEditOutline16", "IconEditOutlineRegular");
resolve("IconEllipsisOutline16", "IconEllipsisOutlineRegular");
const IconLoadingOutline16 = resolve("IconLoadingOutline16", "IconLoadingOutlineRegular");
resolve("IconPaperclipOutline16", "IconPaperclipOutlineRegular");
resolve("IconPlayOutline16", "IconPlayOutlineRegular");
const IconPlusOutline16 = resolve("IconPlusOutline16", "IconPlusOutlineRegular");
const IconRefreshOutline14 = resolve("IconRefreshOutline14", "IconRefreshOutlineRegular");
resolve("IconRefreshOutline16", "IconRefreshOutlineRegular");
const IconRightUpOutline14 = resolve("IconRightUpOutline14", "IconRightUpOutlineRegular");
const IconSearchOutline16 = resolve("IconSearchOutline16", "IconSearchOutlineRegular");
resolve("IconSendOutline16", "IconSendOutlineRegular");
resolve("IconStopFill16", "IconStopFillRegular");
const IconTrashOutline16 = resolve("IconTrashOutline16", "IconTrashOutlineRegular");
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
// \0dsh-ui-kit-css:src/button/Button.module.css.mjs
injectCss("Button.module.css", ".dshUk-Button-button {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n  gap: 6px;\n  box-sizing: border-box;\n  margin: 0;\n  border: 1px solid transparent;\n  border-radius: 8px;\n  cursor: pointer;\n  font: inherit;\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 18px;\n  letter-spacing: 0;\n  white-space: nowrap;\n  color: var(--dsw-alias-label-primary);\n  background: transparent;\n  padding: 0 12px;\n  height: 32px;\n  vertical-align: middle;\n  user-select: none;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Button-button:focus {\n  outline: none;\n}\n\n.dshUk-Button-button:focus-visible {\n  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));\n  outline-offset: 2px;\n}\n\n.dshUk-Button-button:disabled,\n.dshUk-Button-button[aria-disabled=\"true\"] {\n  cursor: not-allowed;\n  opacity: 0.4;\n}\n\n.dshUk-Button-button[aria-busy=\"true\"] {\n  cursor: wait;\n  opacity: 0.72;\n}\n\n.dshUk-Button-button:active:not(:disabled):not([aria-disabled=\"true\"]) {\n  transform: scale(var(--omnimux-motion-press-scale, 0.96));\n}\n\n.dshUk-Button-staticScale:active:not(:disabled):not([aria-disabled=\"true\"]) {\n  transform: none;\n}\n\n.dshUk-Button-sm {\n  height: 28px;\n  padding: 0 10px;\n  border-radius: 6px;\n  font-size: 12px;\n  line-height: 16px;\n}\n\n.dshUk-Button-xs {\n  height: 24px;\n  padding: 0 8px;\n  border-radius: 6px;\n  font-size: 12px;\n  line-height: 16px;\n  gap: 4px;\n}\n\n.dshUk-Button-iconOnly {\n  padding: 0;\n  width: 32px;\n}\n\n.dshUk-Button-iconOnly.dshUk-Button-sm {\n  width: 28px;\n}\n\n.dshUk-Button-iconOnly.dshUk-Button-xs {\n  width: 24px;\n}\n\n.dshUk-Button-primary {\n  background: var(--omnimux-accent-solid, var(--dsw-alias-button-primary-fill));\n  color: var(--omnimux-accent-on-solid, var(--dsw-alias-label-primary-foreground));\n  border-radius: 9999px;\n  corner-shape: round;\n  padding: 0 14px;\n}\n\n.dshUk-Button-primary:hover:not(:disabled):not([aria-disabled=\"true\"]) {\n  background: var(--omnimux-accent-hover, var(--dsw-alias-button-primary-hover));\n}\n\n.dshUk-Button-ink {\n  background: var(--dsw-alias-button-primary-fill);\n  color: var(--dsw-alias-label-primary-foreground);\n  border-radius: 9999px;\n  corner-shape: round;\n  padding: 0 14px;\n}\n\n.dshUk-Button-ink:hover:not(:disabled):not([aria-disabled=\"true\"]) {\n  background: var(--dsw-alias-button-primary-hover);\n}\n\n.dshUk-Button-tonal {\n  background: var(--dsw-alias-bg-module-platform);\n  border-color: transparent;\n  color: var(--dsw-alias-label-primary);\n  border-radius: 9999px;\n  corner-shape: round;\n  padding: 0 14px;\n}\n\n.dshUk-Button-tonal:hover:not(:disabled):not([aria-disabled=\"true\"]) {\n  background: var(--dsw-alias-interactive-bg-hover);\n}\n\n.dshUk-Button-tonal[aria-pressed=\"true\"] {\n  background: var(--omnimux-accent-container, var(--dsw-alias-button-ghost-active-fill));\n  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));\n}\n\n[data-surface=\"platform\"] .dshUk-Button-tonal:not([aria-pressed=\"true\"]) {\n  background: var(--dsw-alias-bg-base);\n  box-shadow: var(--dsw-elevation-stroke);\n}\n\n.dshUk-Button-primary.dshUk-Button-sm,\n.dshUk-Button-ink.dshUk-Button-sm,\n.dshUk-Button-tonal.dshUk-Button-sm,\n.dshUk-Button-danger.dshUk-Button-sm {\n  padding: 0 12px;\n  border-radius: 9999px;\n}\n\n.dshUk-Button-primary.dshUk-Button-xs,\n.dshUk-Button-ink.dshUk-Button-xs,\n.dshUk-Button-tonal.dshUk-Button-xs,\n.dshUk-Button-danger.dshUk-Button-xs {\n  padding: 0 10px;\n  border-radius: 9999px;\n}\n\n.dshUk-Button-hasLeading:not(.dshUk-Button-iconOnly) {\n  padding-left: 10px;\n}\n\n.dshUk-Button-hasTrailing:not(.dshUk-Button-iconOnly) {\n  padding-right: 10px;\n}\n\n.dshUk-Button-primary.dshUk-Button-hasLeading:not(.dshUk-Button-iconOnly),\n.dshUk-Button-ink.dshUk-Button-hasLeading:not(.dshUk-Button-iconOnly),\n.dshUk-Button-tonal.dshUk-Button-hasLeading:not(.dshUk-Button-iconOnly),\n.dshUk-Button-danger.dshUk-Button-hasLeading:not(.dshUk-Button-iconOnly),\n.dshUk-Button-pill.dshUk-Button-hasLeading:not(.dshUk-Button-iconOnly) {\n  padding-left: 12px;\n}\n\n.dshUk-Button-primary.dshUk-Button-hasTrailing:not(.dshUk-Button-iconOnly),\n.dshUk-Button-ink.dshUk-Button-hasTrailing:not(.dshUk-Button-iconOnly),\n.dshUk-Button-tonal.dshUk-Button-hasTrailing:not(.dshUk-Button-iconOnly),\n.dshUk-Button-danger.dshUk-Button-hasTrailing:not(.dshUk-Button-iconOnly),\n.dshUk-Button-pill.dshUk-Button-hasTrailing:not(.dshUk-Button-iconOnly) {\n  padding-right: 12px;\n}\n\n.dshUk-Button-secondary {\n  background: var(--dsw-alias-bg-layer-1);\n  border-color: var(--dsw-alias-border-l2);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-Button-secondary:hover:not(:disabled):not([aria-disabled=\"true\"]) {\n  background: var(--dsw-alias-interactive-bg-hover);\n  border-color: var(--dsw-alias-border-l3);\n}\n\n.dshUk-Button-ghost {\n  background: transparent;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-Button-ghost:not(.dshUk-Button-composite):not(.dshUk-Button-squircle) {\n  border-radius: 9999px;\n  corner-shape: round;\n}\n\n.dshUk-Button-ghost:hover:not(:disabled):not([aria-disabled=\"true\"]) {\n  background: var(--dsw-alias-interactive-bg-hover);\n}\n\n.dshUk-Button-ghost:active:not(:disabled):not([aria-disabled=\"true\"]) {\n  background: var(--dsw-alias-interactive-bg-active);\n}\n\n.dshUk-Button-outline {\n  background: transparent;\n  border-color: var(--dsw-alias-border-l2);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-Button-outline:hover:not(:disabled):not([aria-disabled=\"true\"]) {\n  background: var(--dsw-alias-interactive-bg-hover);\n  border-color: var(--dsw-alias-border-l3);\n}\n\n.dshUk-Button-danger {\n  background: var(--dsw-alias-state-error-primary);\n  color: var(--dsw-alias-label-on-color);\n  border-radius: 9999px;\n  corner-shape: round;\n  padding: 0 14px;\n}\n\n.dshUk-Button-danger:hover:not(:disabled):not([aria-disabled=\"true\"]) {\n  background: var(--dsw-alias-state-error-secondary);\n}\n\n.dshUk-Button-pill {\n  border-radius: 9999px;\n  corner-shape: round;\n}\n\n.dshUk-Button-squircle {\n  border-radius: 8px;\n  corner-shape: superellipse(1.5);\n}\n\n.dshUk-Button-squircle.dshUk-Button-sm,\n.dshUk-Button-squircle.dshUk-Button-xs {\n  border-radius: 6px;\n}\n\n.dshUk-Button-iconOnly.dshUk-Button-primary,\n.dshUk-Button-iconOnly.dshUk-Button-ink,\n.dshUk-Button-iconOnly.dshUk-Button-tonal,\n.dshUk-Button-iconOnly.dshUk-Button-danger,\n.dshUk-Button-iconOnly.dshUk-Button-ghost,\n.dshUk-Button-iconOnly.dshUk-Button-pill {\n  padding: 0;\n}\n\n.dshUk-Button-iconOnly.dshUk-Button-primary:not(.dshUk-Button-squircle),\n.dshUk-Button-iconOnly.dshUk-Button-ink:not(.dshUk-Button-squircle),\n.dshUk-Button-iconOnly.dshUk-Button-tonal:not(.dshUk-Button-squircle),\n.dshUk-Button-iconOnly.dshUk-Button-danger:not(.dshUk-Button-squircle),\n.dshUk-Button-iconOnly.dshUk-Button-ghost:not(.dshUk-Button-squircle),\n.dshUk-Button-iconOnly.dshUk-Button-pill {\n  border-radius: 9999px;\n  corner-shape: round;\n}\n\n.dshUk-Button-ghost[aria-pressed=\"true\"],\n.dshUk-Button-secondary[aria-pressed=\"true\"] {\n  background: var(--dsw-alias-button-ghost-active-fill);\n  box-shadow: inset 0 0 0 1px var(--dsw-alias-button-ghost-active-border);\n}\n\n/* Outline already owns a real 1px border. Keep pressed fill/border as\n * declarations — do not share the ghost/secondary inset box-shadow or the\n * pressed state would double-stroke. */\n.dshUk-Button-outline[aria-pressed=\"true\"] {\n  background: var(--dsw-alias-button-ghost-active-fill);\n  border-color: var(--dsw-alias-button-ghost-active-border);\n  color: var(--dsw-alias-label-primary);\n}\n\n/* Hover specificity defense: `.dshUk-Button-outline:hover` (and ghost/secondary hover)\n * would otherwise wash the pressed fill/border back to the idle hover tokens. */\n.dshUk-Button-ghost[aria-pressed=\"true\"]:hover:not(:disabled):not([aria-disabled=\"true\"]),\n.dshUk-Button-secondary[aria-pressed=\"true\"]:hover:not(:disabled):not([aria-disabled=\"true\"]),\n.dshUk-Button-outline[aria-pressed=\"true\"]:hover:not(:disabled):not([aria-disabled=\"true\"]) {\n  background: var(--dsw-alias-button-ghost-active-hover);\n}\n\n.dshUk-Button-outline[aria-pressed=\"true\"]:hover:not(:disabled):not([aria-disabled=\"true\"]) {\n  border-color: var(--dsw-alias-button-ghost-active-border);\n}\n\n.dshUk-Button-slot {\n  display: inline-flex;\n  width: 16px;\n  height: 16px;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n}\n\n.dshUk-Button-xs .dshUk-Button-slot {\n  width: 14px;\n  height: 14px;\n}\n\n.dshUk-Button-spinner {\n  animation: dshUkSpin 0.7s linear infinite;\n}\n\n.dshUk-Button-label {\n  min-width: 0;\n}\n\n/* Composite buttons passing 2+ element children expect outer flex/grid\n * rules (`flex-direction`, `gap`, `justify-content`) to apply directly\n * to those children. Keep (0,1,0) specificity so existing `> span` rules\n * at (0,1,1)+ still win, and leave single-label buttons on the normal\n * min-width: 0 box for truncation and loading opacity. */\n.dshUk-Button-labelContents {\n  display: contents;\n}\n\n.dshUk-Button-loadingLabel {\n  opacity: 0.84;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-Button-button {\n    transition: var(--omnimux-motion-reduced-opacity-transition, opacity 120ms linear);\n  }\n\n  .dshUk-Button-button:active:not(:disabled):not([aria-disabled=\"true\"]) {\n    transform: none;\n  }\n\n  .dshUk-Button-spinner {\n    animation: dshUkPulseReduced 1.6s ease-in-out infinite;\n  }\n}\n\n@keyframes dshUkSpin {\n  from {\n    transform: rotate(0deg);\n  }\n  to {\n    transform: rotate(360deg);\n  }\n}\n\n@keyframes dshUkPulseReduced {\n  0%,\n  100% {\n    opacity: 1;\n  }\n  50% {\n    opacity: 0.42;\n  }\n}\n");
var Button_module_css_default = {
	"button": "dshUk-Button-button",
	"staticScale": "dshUk-Button-staticScale",
	"sm": "dshUk-Button-sm",
	"xs": "dshUk-Button-xs",
	"iconOnly": "dshUk-Button-iconOnly",
	"primary": "dshUk-Button-primary",
	"ink": "dshUk-Button-ink",
	"tonal": "dshUk-Button-tonal",
	"danger": "dshUk-Button-danger",
	"hasLeading": "dshUk-Button-hasLeading",
	"hasTrailing": "dshUk-Button-hasTrailing",
	"pill": "dshUk-Button-pill",
	"secondary": "dshUk-Button-secondary",
	"ghost": "dshUk-Button-ghost",
	"composite": "dshUk-Button-composite",
	"squircle": "dshUk-Button-squircle",
	"outline": "dshUk-Button-outline",
	"slot": "dshUk-Button-slot",
	"spinner": "dshUk-Button-spinner",
	"label": "dshUk-Button-label",
	"labelContents": "dshUk-Button-labelContents",
	"loadingLabel": "dshUk-Button-loadingLabel"
};
// src/button/Button.tsx
const VARIANT_CLASS = {
	primary: cssClass(Button_module_css_default.primary, "primary"),
	ink: cssClass(Button_module_css_default.ink, "ink"),
	tonal: cssClass(Button_module_css_default.tonal, "tonal"),
	secondary: cssClass(Button_module_css_default.secondary, "secondary"),
	ghost: cssClass(Button_module_css_default.ghost, "ghost"),
	outline: cssClass(Button_module_css_default.outline, "outline"),
	danger: cssClass(Button_module_css_default.danger, "danger")
};
const SIZE_CLASS = {
	default: void 0,
	sm: cssClass(Button_module_css_default.sm, "sm"),
	xs: cssClass(Button_module_css_default.xs, "xs")
};
const REACT_ELEMENT_TYPE = Symbol.for("react.element");
const REACT_TRANSITIONAL_ELEMENT_TYPE = Symbol.for("react.transitional.element");
const REACT_FRAGMENT_TYPE = Symbol.for("react.fragment");
function isReactElementNode(node) {
	if (typeof node !== "object" || node === null) return false;
	const tag = node.$$typeof;
	return tag === REACT_ELEMENT_TYPE || tag === REACT_TRANSITIONAL_ELEMENT_TYPE;
}
function countElementChildren(children) {
	if (children == null || typeof children !== "object") return 0;
	if (isReactElementNode(children)) return children.type === REACT_FRAGMENT_TYPE ? countElementChildren(children.props?.children) : 1;
	if (Symbol.iterator in children) {
		let count = 0;
		for (const item of children) {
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
function hasMultipleElementChildren(children) {
	return countElementChildren(children) >= 2;
}
/**
* 32 / 28 / 24 workbench button. Consumes `--dsw-alias-*` tokens so light and
* dark both follow the host theme (including OmniMux full-shell tint).
*/
const Button = forwardRef(function Button({ variant = "secondary", size = "default", shape, loading = false, staticScale = false, leadingIcon, trailingIcon, type = "button", className, disabled, children, ...rest }, ref) {
	const isDisabled = Boolean(disabled) || loading;
	const multiElementChildren = hasMultipleElementChildren(children);
	const hasText = children != null && children !== "";
	const hasLeading = (loading || leadingIcon != null) && hasText;
	const hasTrailing = !loading && trailingIcon != null && hasText;
	return /* @__PURE__ */ jsxs("button", {
		...rest,
		ref,
		type,
		className: cx(Button_module_css_default.button, VARIANT_CLASS[variant], SIZE_CLASS[size], shape === "pill" && Button_module_css_default.pill, shape === "default" && Button_module_css_default.squircle, multiElementChildren && Button_module_css_default.composite, hasLeading && Button_module_css_default.hasLeading, hasTrailing && Button_module_css_default.hasTrailing, staticScale && Button_module_css_default.staticScale, className),
		disabled: isDisabled,
		"aria-busy": loading || void 0,
		"aria-disabled": isDisabled || void 0,
		children: [
			loading ? /* @__PURE__ */ jsx("span", {
				className: cx(Button_module_css_default.slot, Button_module_css_default.spinner),
				"aria-hidden": "true",
				children: /* @__PURE__ */ jsx(IconLoadingOutline16, { size: size === "xs" ? 14 : 16 })
			}) : leadingIcon != null ? /* @__PURE__ */ jsx("span", {
				className: Button_module_css_default.slot,
				"aria-hidden": "true",
				children: leadingIcon
			}) : null,
			children != null && children !== "" ? /* @__PURE__ */ jsx("span", {
				className: cx(Button_module_css_default.label, multiElementChildren && Button_module_css_default.labelContents, loading && Button_module_css_default.loadingLabel),
				children
			}) : null,
			!loading && trailingIcon != null ? /* @__PURE__ */ jsx("span", {
				className: Button_module_css_default.slot,
				"aria-hidden": "true",
				children: trailingIcon
			}) : null
		]
	});
});
/** Square icon-only button with an official Tooltip and a required aria-label. */
const IconButton = forwardRef(function IconButton({ variant = "ghost", size = "default", shape, loading = false, staticScale = false, type = "button", className, disabled, children, title, tooltipSide = "bottom", "aria-label": ariaLabel, ...rest }, ref) {
	const isDisabled = Boolean(disabled) || loading;
	const tooltip = title ?? ariaLabel;
	const button = /* @__PURE__ */ jsx("button", {
		...rest,
		ref,
		type,
		className: cx(Button_module_css_default.button, VARIANT_CLASS[variant], SIZE_CLASS[size], shape === "pill" && Button_module_css_default.pill, shape === "default" && Button_module_css_default.squircle, Button_module_css_default.iconOnly, staticScale && Button_module_css_default.staticScale, className),
		disabled: isDisabled,
		"aria-label": ariaLabel,
		"aria-busy": loading || void 0,
		"aria-disabled": isDisabled || void 0,
		children: /* @__PURE__ */ jsx("span", {
			className: cx(Button_module_css_default.slot, loading && Button_module_css_default.spinner),
			"aria-hidden": "true",
			children: loading ? /* @__PURE__ */ jsx(IconLoadingOutline16, { size: size === "xs" ? 14 : 16 }) : children
		})
	});
	if (!tooltip) return button;
	return /* @__PURE__ */ jsx(Tooltip, {
		label: tooltip,
		side: tooltipSide,
		delayMs: 280,
		children: /* @__PURE__ */ jsx("span", {
			style: {
				display: "inline-flex",
				cursor: isDisabled ? "not-allowed" : void 0
			},
			children: button
		})
	});
});
export { IconCheckOutline16 as a, IconCloseOutline16 as c, IconLoadingOutline16 as d, IconPlusOutline16 as f, IconTrashOutline16 as g, IconSearchOutline16 as h, cssClass as i, IconCopyOutline16 as l, IconRightUpOutline14 as m, IconButton as n, IconChevronDownOutline14 as o, IconRefreshOutline14 as p, cx as r, IconCloseFill14 as s, Button as t, IconEditOutline16 as u };

//# sourceMappingURL=Button-BHQteTaH.js.map