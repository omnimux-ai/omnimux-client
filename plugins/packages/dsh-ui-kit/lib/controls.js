import { a as IconCheckOutline16, c as IconCloseOutline16, d as IconLoadingOutline16, f as IconPlusOutline16, g as IconTrashOutline16, h as IconSearchOutline16, i as cssClass, l as IconCopyOutline16, m as IconRightUpOutline14, n as IconButton, o as IconChevronDownOutline14, p as IconRefreshOutline14, r as cx, s as IconCloseFill14, t as Button, u as IconEditOutline16 } from "./Button-BHQteTaH.js";
import { t as injectCss } from "./injectCss-B7-qzzJF.js";
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as primitives from "@deepseek-ai/dsh-client-ui-primitives";
import { Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { createPortal } from "react-dom";
// \0dsh-ui-kit-css:src/badge/Badge.module.css.mjs
injectCss("Badge.module.css", ".dshUk-Badge-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  box-sizing: border-box;\n  font-family: inherit;\n  font-weight: 500;\n  line-height: 1;\n  white-space: nowrap;\n  vertical-align: middle;\n  user-select: none;\n  border: 1px solid transparent;\n  font-variant-numeric: tabular-nums;\n  transition:\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n/* Shapes */\n.dshUk-Badge-capsule {\n  border-radius: 9999px;\n  corner-shape: round;\n}\n\n.dshUk-Badge-square {\n  border-radius: 4px;\n}\n\n.dshUk-Badge-dotShape {\n  border-radius: 9999px;\n  corner-shape: round;\n  padding: 0;\n  min-width: 0;\n}\n\n/* Sizes for text/capsule/square */\n.dshUk-Badge-sm {\n  height: 16px;\n  padding: 0 6px;\n  font-size: 11px;\n  gap: 3px;\n}\n\n.dshUk-Badge-md {\n  height: 20px;\n  padding: 0 8px;\n  font-size: 12px;\n  gap: 4px;\n}\n\n.dshUk-Badge-lg {\n  height: 24px;\n  padding: 0 10px;\n  font-size: 13px;\n  gap: 6px;\n}\n\n/* Dot sizes when standalone */\n.dshUk-Badge-dotShape.dshUk-Badge-sm {\n  width: 6px;\n  height: 6px;\n}\n\n.dshUk-Badge-dotShape.dshUk-Badge-md {\n  width: 8px;\n  height: 8px;\n}\n\n.dshUk-Badge-dotShape.dshUk-Badge-lg {\n  width: 10px;\n  height: 10px;\n}\n\n/* Inline dot indicator inside badge */\n.dshUk-Badge-statusDot {\n  display: inline-block;\n  width: 6px;\n  height: 6px;\n  border-radius: 9999px;\n  corner-shape: round;\n  background-color: currentColor;\n  flex-shrink: 0;\n}\n\n.dshUk-Badge-iconSlot {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n}\n\n/* Semantic Variants (Tonal borderless style per DESIGN.dshUk-Badge-md §3.4) */\n.dshUk-Badge-default {\n  background-color: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2));\n  border-color: transparent;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dshUk-Badge-neutral {\n  background-color: var(--dsw-alias-card-fill);\n  border-color: var(--dsw-alias-border-l2);\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dshUk-Badge-brand {\n  background-color: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active));\n  border-color: transparent;\n  color: var(--omnimux-accent-on-container, var(--dsw-alias-brand-primary));\n}\n\n.dshUk-Badge-success {\n  background-color: var(--dsw-alias-state-success-tertiary);\n  border-color: transparent;\n  color: var(--dsw-alias-state-success-primary);\n}\n\n.dshUk-Badge-warning {\n  background-color: var(--dsw-alias-state-warn-tertiary);\n  border-color: transparent;\n  color: var(--dsw-alias-state-warn-label);\n}\n\n.dshUk-Badge-error {\n  background-color: var(--dsw-alias-interactive-bg-hover-danger);\n  border-color: transparent;\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dshUk-Badge-info {\n  background-color: var(--dsw-alias-state-business-tertiary);\n  border-color: transparent;\n  color: var(--dsw-alias-state-business-primary);\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-Badge-badge {\n    transition: var(--omnimux-motion-reduced-opacity-transition, opacity 120ms linear);\n  }\n}\n");
var Badge_module_css_default = {
	"badge": "dshUk-Badge-badge",
	"capsule": "dshUk-Badge-capsule",
	"square": "dshUk-Badge-square",
	"dotShape": "dshUk-Badge-dotShape",
	"sm": "dshUk-Badge-sm",
	"md": "dshUk-Badge-md",
	"lg": "dshUk-Badge-lg",
	"statusDot": "dshUk-Badge-statusDot",
	"iconSlot": "dshUk-Badge-iconSlot",
	"default": "dshUk-Badge-default",
	"neutral": "dshUk-Badge-neutral",
	"brand": "dshUk-Badge-brand",
	"success": "dshUk-Badge-success",
	"warning": "dshUk-Badge-warning",
	"error": "dshUk-Badge-error",
	"info": "dshUk-Badge-info"
};
// src/badge/Badge.tsx
const VARIANT_CLASS = {
	default: cssClass(Badge_module_css_default.default, "default"),
	neutral: cssClass(Badge_module_css_default.neutral, "neutral"),
	brand: cssClass(Badge_module_css_default.brand, "brand"),
	success: cssClass(Badge_module_css_default.success, "success"),
	warning: cssClass(Badge_module_css_default.warning, "warning"),
	error: cssClass(Badge_module_css_default.error, "error"),
	info: cssClass(Badge_module_css_default.info, "info")
};
const SHAPE_CLASS = {
	capsule: cssClass(Badge_module_css_default.capsule, "capsule"),
	dot: cssClass(Badge_module_css_default.dotShape, "dotShape"),
	square: cssClass(Badge_module_css_default.square, "square")
};
const SIZE_CLASS$1 = {
	sm: cssClass(Badge_module_css_default.sm, "sm"),
	md: cssClass(Badge_module_css_default.md, "md"),
	lg: cssClass(Badge_module_css_default.lg, "lg")
};
/**
* Universal badge / status indicator conforming to official `--dsw-alias-*` tokens.
*/
const Badge = forwardRef(function Badge({ variant = "default", shape = "capsule", size = "md", dot = false, count, maxCount = 99, icon, className, children, ...rest }, ref) {
	const isPureDot = dot || shape === "dot";
	const resolvedShape = isPureDot ? "dot" : shape;
	let displayContent = children;
	if (!isPureDot && count !== void 0 && (children == null || children === "")) displayContent = count > maxCount ? `${maxCount}+` : String(count);
	return /* @__PURE__ */ jsx("span", {
		...rest,
		ref,
		className: cx(Badge_module_css_default.badge, VARIANT_CLASS[variant], SHAPE_CLASS[resolvedShape], SIZE_CLASS$1[size], className),
		role: isPureDot ? "status" : void 0,
		children: isPureDot ? null : /* @__PURE__ */ jsxs(Fragment, { children: [icon != null ? /* @__PURE__ */ jsx("span", {
			className: Badge_module_css_default.iconSlot,
			"aria-hidden": "true",
			children: icon
		}) : null, displayContent != null && displayContent !== "" ? displayContent : null] })
	});
});
// src/internal/clipboard.ts
/**
* Robust asynchronous clipboard write with legacy document.execCommand fallback.
*/
async function copyToClipboard(text) {
	if (typeof window === "undefined" || typeof document === "undefined") return false;
	if (navigator.clipboard && window.isSecureContext) try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {}
	try {
		const textarea = document.createElement("textarea");
		textarea.value = text;
		textarea.setAttribute("readonly", "");
		textarea.style.position = "fixed";
		textarea.style.left = "-9999px";
		textarea.style.top = "-9999px";
		textarea.style.opacity = "0";
		textarea.style.pointerEvents = "none";
		document.body.appendChild(textarea);
		textarea.focus();
		textarea.select();
		const successful = document.execCommand("copy");
		document.body.removeChild(textarea);
		return successful;
	} catch {
		return false;
	}
}
// src/internal/locale.ts
/**
* Resolve UI kit default copy language from explicit locale, `<html lang>`, or navigator language.
* Falls back to Simplified Chinese when no English tag is present.
*/
function resolveKitLocale(explicit) {
	const explicitTrimmed = explicit?.trim();
	if (explicitTrimmed) return explicitTrimmed.toLowerCase().startsWith("en") ? "en" : "zh";
	const docLang = typeof document !== "undefined" ? document.documentElement?.lang?.trim() : "";
	if (docLang) return docLang.toLowerCase().startsWith("en") ? "en" : "zh";
	const navLang = typeof navigator !== "undefined" ? navigator.language?.trim() : "";
	if (navLang) return navLang.toLowerCase().startsWith("en") ? "en" : "zh";
	return "zh";
}
// \0dsh-ui-kit-css:src/motion/IconSwap.module.css.mjs
injectCss("IconSwap.module.css", ".dshUk-IconSwap-root {\n  display: inline-grid;\n  place-items: center;\n  flex-shrink: 0;\n}\n\n.dshUk-IconSwap-layer {\n  grid-area: 1 / 1;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  transition:\n    transform var(--omnimux-motion-dur-spring, 320ms) var(--omnimux-motion-ease-spring, cubic-bezier(0.16, 1, 0.3, 1)),\n    opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-IconSwap-active {\n  opacity: 1;\n  transform: scale(1);\n}\n\n.dshUk-IconSwap-inactive {\n  opacity: 0;\n  transform: scale(0.65);\n  pointer-events: none;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-IconSwap-layer {\n    transition: var(--omnimux-motion-reduced-opacity-transition, opacity 120ms linear);\n  }\n\n  .dshUk-IconSwap-inactive {\n    transform: none;\n  }\n}\n");
var IconSwap_module_css_default = {
	"root": "dshUk-IconSwap-root",
	"layer": "dshUk-IconSwap-layer",
	"active": "dshUk-IconSwap-active",
	"inactive": "dshUk-IconSwap-inactive"
};
// src/motion/IconSwap.tsx
const ROOT_CLASS = cssClass(IconSwap_module_css_default.root, "root");
const LAYER_CLASS = cssClass(IconSwap_module_css_default.layer, "layer");
const ACTIVE_CLASS$1 = cssClass(IconSwap_module_css_default.active, "active");
const INACTIVE_CLASS = cssClass(IconSwap_module_css_default.inactive, "inactive");
/**
* Pure-compositor dual-layer icon swap (`scale(0.65 -> 1) + opacity`, zero blur).
* Both icons remain stacked in a single grid cell so the swap never shifts layout.
*/
function IconSwap({ active, primary, secondary, className }) {
	return /* @__PURE__ */ jsxs("span", {
		className: cx(ROOT_CLASS, className),
		"aria-hidden": "true",
		children: [/* @__PURE__ */ jsx("span", {
			className: cx(LAYER_CLASS, active ? INACTIVE_CLASS : ACTIVE_CLASS$1),
			"data-icon-slot": "primary",
			children: primary
		}), /* @__PURE__ */ jsx("span", {
			className: cx(LAYER_CLASS, active ? ACTIVE_CLASS$1 : INACTIVE_CLASS),
			"data-icon-slot": "secondary",
			children: secondary
		})]
	});
}
// \0dsh-ui-kit-css:src/button/CopyButton.module.css.mjs
injectCss("CopyButton.module.css", ".dshUk-CopyButton-copySuccessIcon {\n  color: var(--dsw-alias-state-success-primary);\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n}\n\n.dshUk-CopyButton-copyErrorIcon {\n  color: var(--dsw-alias-state-error-primary);\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n}\n\n.dshUk-CopyButton-copyButtonSuccess {\n  color: var(--dsw-alias-state-success-primary);\n}\n\n.dshUk-CopyButton-copyButtonError {\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dshUk-CopyButton-labelSlot {\n  display: inline-grid;\n  align-items: center;\n  justify-items: center;\n  vertical-align: middle;\n}\n\n.dshUk-CopyButton-labelSlot[data-idle-label]::before {\n  content: attr(data-idle-label);\n  grid-area: 1 / 1;\n  visibility: hidden;\n  overflow: hidden;\n  user-select: none;\n  pointer-events: none;\n  white-space: nowrap;\n}\n\n.dshUk-CopyButton-labelSlot[data-copied-label]::after {\n  content: attr(data-copied-label);\n  grid-area: 1 / 1;\n  visibility: hidden;\n  overflow: hidden;\n  user-select: none;\n  pointer-events: none;\n  white-space: nowrap;\n}\n\n.dshUk-CopyButton-labelCurrent {\n  grid-area: 1 / 1;\n  white-space: nowrap;\n}\n");
var CopyButton_module_css_default = {
	"copySuccessIcon": "dshUk-CopyButton-copySuccessIcon",
	"copyErrorIcon": "dshUk-CopyButton-copyErrorIcon",
	"copyButtonSuccess": "dshUk-CopyButton-copyButtonSuccess",
	"copyButtonError": "dshUk-CopyButton-copyButtonError",
	"labelSlot": "dshUk-CopyButton-labelSlot",
	"labelCurrent": "dshUk-CopyButton-labelCurrent"
};
// src/button/CopyButton.tsx
/**
* One-click copy button with 2s automatic reset state machine and clipboard fallback.
*/
const CopyButton = forwardRef(function CopyButton({ text, timeout = 2e3, label, copiedLabel, errorLabel, size = "sm", variant = "ghost", onCopy, onError, showIcon = true, onClick, className, disabled, ...rest }, ref) {
	const isEn = resolveKitLocale() === "en";
	const resolvedLabel = label !== void 0 ? label : isEn ? "Copy" : "复制";
	const resolvedCopiedLabel = copiedLabel !== void 0 ? copiedLabel : isEn ? "Copied" : "已复制";
	const resolvedErrorLabel = errorLabel !== void 0 ? errorLabel : isEn ? "Copy failed" : "复制失败";
	const [state, setState] = useState("idle");
	const timerRef = useRef(null);
	const mountedRef = useRef(true);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (timerRef.current) clearTimeout(timerRef.current);
		};
	}, []);
	const handleClick = async (e) => {
		onClick?.(e);
		if (disabled) return;
		if (timerRef.current) clearTimeout(timerRef.current);
		try {
			const resolvedText = typeof text === "function" ? await text() : text;
			if (!mountedRef.current) return;
			const success = await copyToClipboard(resolvedText);
			if (!mountedRef.current) return;
			if (success) {
				setState("copied");
				onCopy?.(resolvedText);
			} else throw new Error("Clipboard copy failed");
		} catch (err) {
			if (!mountedRef.current) return;
			const error = err instanceof Error ? err : new Error(String(err));
			setState("error");
			onError?.(error);
		}
		if (!mountedRef.current) return;
		timerRef.current = setTimeout(() => {
			if (mountedRef.current) setState("idle");
		}, timeout);
	};
	let currentLabel = resolvedLabel;
	if (state === "copied") currentLabel = resolvedCopiedLabel;
	else if (state === "error") currentLabel = resolvedErrorLabel;
	const iconSize = size === "xs" ? 14 : 16;
	const iconNode = showIcon ? /* @__PURE__ */ jsx(IconSwap, {
		active: state === "copied",
		primary: /* @__PURE__ */ jsx("span", {
			className: state === "error" ? cssClass(CopyButton_module_css_default.copyErrorIcon, "copyErrorIcon") : void 0,
			children: /* @__PURE__ */ jsx(IconCopyOutline16, { size: iconSize })
		}),
		secondary: /* @__PURE__ */ jsx("span", {
			className: cssClass(CopyButton_module_css_default.copySuccessIcon, "copySuccessIcon"),
			children: /* @__PURE__ */ jsx(IconCheckOutline16, { size: iconSize })
		})
	}) : null;
	const stateClass = state === "copied" ? cssClass(CopyButton_module_css_default.copyButtonSuccess, "copyButtonSuccess") : state === "error" ? cssClass(CopyButton_module_css_default.copyButtonError, "copyButtonError") : void 0;
	return /* @__PURE__ */ jsx(Button, {
		...rest,
		ref,
		size,
		variant,
		disabled,
		leadingIcon: iconNode,
		className: cx(stateClass, className),
		onClick: handleClick,
		"aria-live": "polite",
		children: currentLabel != null && currentLabel !== "" ? /* @__PURE__ */ jsx("span", {
			className: cssClass(CopyButton_module_css_default.labelSlot, "labelSlot"),
			"data-idle-label": resolvedLabel || void 0,
			"data-copied-label": resolvedCopiedLabel || void 0,
			children: /* @__PURE__ */ jsx("span", {
				className: cssClass(CopyButton_module_css_default.labelCurrent, "labelCurrent"),
				children: currentLabel
			})
		}) : null
	});
});
// \0dsh-ui-kit-css:src/dialog/Dialog.module.css.mjs
injectCss("Dialog.module.css", ".dshUk-Dialog-dialog.dshUk-Dialog-dialog {\n  width: min(480px, 100%);\n  max-height: min(82vh, 760px);\n  border-radius: 16px;\n}\n\n.dshUk-Dialog-dialog.dshUk-Dialog-sm {\n  width: min(380px, 100%);\n}\n\n.dshUk-Dialog-dialog.dshUk-Dialog-lg {\n  width: min(640px, 100%);\n}\n\n.dshUk-Dialog-dialog.dshUk-Dialog-headlessDialog {\n  padding: 0;\n  gap: 0;\n}\n\n.dshUk-Dialog-body {\n  overflow: auto;\n  max-height: min(56vh, 480px);\n}\n\n.dshUk-Dialog-iconContent {\n  display: flex;\n  flex: 1 1 auto;\n  flex-direction: column;\n  min-height: 0;\n}\n\n.dshUk-Dialog-header {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  flex: none;\n  padding: 20px 20px 0 24px;\n}\n\n.dshUk-Dialog-title {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  min-width: 0;\n  margin: 0;\n  color: var(--dsw-alias-label-primary);\n  font-size: 16px;\n  font-weight: 600;\n  line-height: 24px;\n  overflow-wrap: anywhere;\n}\n\n.dshUk-Dialog-titleIcon {\n  display: inline-flex;\n  flex: none;\n  align-items: center;\n}\n\n.dshUk-Dialog-description {\n  margin: 8px 0 0;\n  padding: 0 24px;\n  color: var(--dsw-alias-label-secondary);\n  font-size: 14px;\n  line-height: 22px;\n}\n\n.dshUk-Dialog-iconBody {\n  flex: 1 1 auto;\n  min-height: 0;\n  max-height: none;\n  margin-top: 14px;\n  padding: 0 24px 20px;\n}\n\n.dshUk-Dialog-iconContent:last-child .dshUk-Dialog-iconBody {\n  padding-bottom: 24px;\n}\n\n.dshUk-Dialog-footer {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 8px;\n  width: 100%;\n}\n\n.dshUk-Dialog-iconFooter {\n  box-sizing: border-box;\n  flex: none;\n  padding: 12px 24px 20px;\n  border-top: 1px solid var(--dsw-alias-border-l1);\n}\n\n.dshUk-Dialog-message {\n  margin: 0;\n  font-size: 14px;\n  line-height: 22px;\n  color: var(--dsw-alias-label-primary);\n}\n");
var Dialog_module_css_default = {
	"dialog": "dshUk-Dialog-dialog",
	"sm": "dshUk-Dialog-sm",
	"lg": "dshUk-Dialog-lg",
	"headlessDialog": "dshUk-Dialog-headlessDialog",
	"body": "dshUk-Dialog-body",
	"iconContent": "dshUk-Dialog-iconContent",
	"header": "dshUk-Dialog-header",
	"title": "dshUk-Dialog-title",
	"titleIcon": "dshUk-Dialog-titleIcon",
	"description": "dshUk-Dialog-description",
	"iconBody": "dshUk-Dialog-iconBody",
	"footer": "dshUk-Dialog-footer",
	"iconFooter": "dshUk-Dialog-iconFooter",
	"message": "dshUk-Dialog-message"
};
// src/dialog/Dialog.tsx
const SIZE_CLASS = {
	sm: cssClass(Dialog_module_css_default.sm, "sm"),
	md: void 0,
	lg: cssClass(Dialog_module_css_default.lg, "lg")
};
/**
* Official Modal with kit geometry: 16px radius, scrollable body, right-aligned
* action footer. Icon headings use the primitive's headless surface.
*/
function ModalDialog({ open, onClose, title, titleIcon, description, children, footer, size = "md", closeLabel, className, contentClassName }) {
	const resolvedCloseLabel = closeLabel ?? (resolveKitLocale() === "en" ? "Close" : "关闭");
	const hasTitleIcon = titleIcon != null && titleIcon !== false;
	const modalProps = {
		open,
		onClose,
		title,
		className: cx(Dialog_module_css_default.dialog, SIZE_CLASS[size], hasTitleIcon && Dialog_module_css_default.headlessDialog, className)
	};
	if (hasTitleIcon) return /* @__PURE__ */ jsxs(Modal, {
		...modalProps,
		headless: true,
		children: [/* @__PURE__ */ jsxs("div", {
			className: Dialog_module_css_default.iconContent,
			children: [
				/* @__PURE__ */ jsxs("div", {
					className: Dialog_module_css_default.header,
					children: [/* @__PURE__ */ jsxs("h2", {
						className: Dialog_module_css_default.title,
						children: [/* @__PURE__ */ jsx("span", {
							className: Dialog_module_css_default.titleIcon,
							"aria-hidden": "true",
							children: titleIcon
						}), title]
					}), /* @__PURE__ */ jsx(IconButton, {
						variant: "ghost",
						size: "sm",
						"aria-label": resolvedCloseLabel,
						onClick: onClose,
						children: /* @__PURE__ */ jsx(IconCloseOutline16, { size: 14 })
					})]
				}),
				description ? /* @__PURE__ */ jsx("p", {
					className: Dialog_module_css_default.description,
					children: description
				}) : null,
				children !== void 0 ? /* @__PURE__ */ jsx("div", {
					className: cx(Dialog_module_css_default.body, Dialog_module_css_default.iconBody, contentClassName),
					children
				}) : null
			]
		}), footer !== void 0 ? /* @__PURE__ */ jsx("div", {
			className: cx(Dialog_module_css_default.footer, Dialog_module_css_default.iconFooter),
			children: footer
		}) : null]
	});
	return /* @__PURE__ */ jsx(Modal, {
		...modalProps,
		closeLabel: resolvedCloseLabel,
		contentClassName: cx(Dialog_module_css_default.body, contentClassName),
		...description !== void 0 ? { description } : {},
		...footer !== void 0 ? { footer } : {},
		children
	});
}
/** Two-button confirm dialog. Destructive flows should pass `confirmVariant="danger"`. */
function ConfirmModal({ message, children, confirmLabel, cancelLabel, confirmVariant = "primary", confirmLoading = false, onConfirm, onClose, size = "sm", ...rest }) {
	const isEn = resolveKitLocale() === "en";
	const resolvedConfirmLabel = confirmLabel ?? (isEn ? "Confirm" : "确认");
	const resolvedCancelLabel = cancelLabel ?? (isEn ? "Cancel" : "取消");
	const cancelRef = useRef(null);
	useEffect(() => {
		if (!rest.open || confirmVariant !== "danger") return;
		const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => cancelRef.current?.focus()) : 0;
		if (!raf) cancelRef.current?.focus();
		return () => {
			if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
		};
	}, [rest.open, confirmVariant]);
	const guardedOnClose = () => {
		if (!confirmLoading) onClose();
	};
	return /* @__PURE__ */ jsx(ModalDialog, {
		...rest,
		size,
		onClose: guardedOnClose,
		footer: /* @__PURE__ */ jsxs("div", {
			className: Dialog_module_css_default.footer,
			children: [/* @__PURE__ */ jsx(Button, {
				ref: cancelRef,
				variant: "outline",
				onClick: guardedOnClose,
				disabled: confirmLoading,
				children: resolvedCancelLabel
			}), /* @__PURE__ */ jsx(Button, {
				variant: confirmVariant,
				loading: confirmLoading,
				onClick: onConfirm,
				children: resolvedConfirmLabel
			})]
		}),
		children: message != null ? /* @__PURE__ */ jsx("p", {
			className: Dialog_module_css_default.message,
			children: message
		}) : children
	});
}
// \0dsh-ui-kit-css:src/divider/Divider.module.css.mjs
injectCss("Divider.module.css", ".dshUk-Divider-divider {\n  display: block;\n  box-sizing: border-box;\n  flex-shrink: 0;\n  border: none;\n}\n\n.dshUk-Divider-horizontal {\n  width: 100%;\n  height: 1px;\n  min-height: 1px;\n  max-height: 1px;\n  background: var(--dsw-alias-border-l2);\n  margin: 12px 0 8px;\n  padding: 0;\n  border: none;\n  flex-shrink: 0;\n}\n\n.dshUk-Divider-vertical {\n  display: inline-block;\n  width: 1px;\n  min-width: 1px;\n  max-width: 1px;\n  height: 100%;\n  min-height: 16px;\n  max-height: none;\n  background: var(--dsw-alias-border-l2);\n  margin: 0;\n  padding: 0;\n  border: none;\n}\n");
var Divider_module_css_default = {
	"divider": "dshUk-Divider-divider",
	"horizontal": "dshUk-Divider-horizontal",
	"vertical": "dshUk-Divider-vertical"
};
// src/divider/Divider.tsx
const DIVIDER_CLASS = cssClass(Divider_module_css_default.divider, "divider");
const HORIZONTAL_CLASS = cssClass(Divider_module_css_default.horizontal, "horizontal");
const VERTICAL_CLASS = cssClass(Divider_module_css_default.vertical, "vertical");
/**
* Standard 1px divider consuming var(--dsw-alias-border-l2).
*/
const Divider = forwardRef(function Divider({ orientation = "horizontal", className, ...rest }, ref) {
	return /* @__PURE__ */ jsx("div", {
		...rest,
		ref,
		role: "separator",
		"aria-orientation": orientation,
		className: cx(DIVIDER_CLASS, orientation === "vertical" ? VERTICAL_CLASS : HORIZONTAL_CLASS, className)
	});
});
// \0dsh-ui-kit-css:src/empty/EmptyState.module.css.mjs
injectCss("EmptyState.module.css", ".dshUk-EmptyState-emptyState {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  text-align: center;\n  padding: 48px 24px;\n  min-height: 240px;\n  box-sizing: border-box;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dshUk-EmptyState-emptyState.dshUk-EmptyState-compact {\n  padding: 24px 16px;\n  min-height: 140px;\n}\n\n.dshUk-EmptyState-iconWrap {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  margin-bottom: 12px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dshUk-EmptyState-title {\n  margin: 0 0 6px;\n  font-size: 15px;\n  font-weight: 600;\n  line-height: 20px;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-EmptyState-description {\n  margin: 0;\n  font-size: 13px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-secondary);\n  max-width: 360px;\n}\n\n.dshUk-EmptyState-actions {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  margin-top: 16px;\n}\n");
var EmptyState_module_css_default = {
	"emptyState": "dshUk-EmptyState-emptyState",
	"compact": "dshUk-EmptyState-compact",
	"iconWrap": "dshUk-EmptyState-iconWrap",
	"title": "dshUk-EmptyState-title",
	"description": "dshUk-EmptyState-description",
	"actions": "dshUk-EmptyState-actions"
};
// src/empty/EmptyState.tsx
const EMPTY_CLASS = cssClass(EmptyState_module_css_default.emptyState, "emptyState");
const COMPACT_CLASS = cssClass(EmptyState_module_css_default.compact, "compact");
const ICON_WRAP_CLASS = cssClass(EmptyState_module_css_default.iconWrap, "iconWrap");
const TITLE_CLASS = cssClass(EmptyState_module_css_default.title, "title");
const DESCRIPTION_CLASS = cssClass(EmptyState_module_css_default.description, "description");
const ACTIONS_CLASS = cssClass(EmptyState_module_css_default.actions, "actions");
const EmptyState = forwardRef(function EmptyState({ icon, title, description, action, secondaryAction, compact = false, className, ...rest }, ref) {
	return /* @__PURE__ */ jsxs("div", {
		...rest,
		ref,
		className: cx(EMPTY_CLASS, compact && COMPACT_CLASS, className),
		children: [
			icon && /* @__PURE__ */ jsx("div", {
				className: ICON_WRAP_CLASS,
				children: icon
			}),
			/* @__PURE__ */ jsx("h3", {
				className: TITLE_CLASS,
				children: title
			}),
			description && /* @__PURE__ */ jsx("p", {
				className: DESCRIPTION_CLASS,
				children: description
			}),
			(action || secondaryAction) && /* @__PURE__ */ jsxs("div", {
				className: ACTIONS_CLASS,
				children: [action, secondaryAction]
			})
		]
	});
});
// src/field/dropdown-model.ts
function filterDropdownOptions(options, query) {
	const needle = query.trim().toLowerCase();
	if (!needle) return [...options];
	return options.filter((option) => {
		return [
			option.searchText ?? "",
			typeof option.label === "string" ? option.label : "",
			option.group ?? "",
			option.value,
			typeof option.meta === "string" ? option.meta : ""
		].some((part) => part.toLowerCase().includes(needle));
	});
}
function buildDropdownMenuEntries(options, createItem) {
	if (!options.some((option) => typeof option.group === "string" && option.group.trim() !== "")) return options.map(createItem);
	const buckets = /* @__PURE__ */ new Map();
	for (const option of options) {
		const group = typeof option.group === "string" ? option.group.trim() : "";
		const existing = buckets.get(group);
		if (existing) existing.push(option);
		else buckets.set(group, [option]);
	}
	const entries = [];
	let groupIndex = 0;
	for (const [group, groupOptions] of buckets.entries()) {
		if (entries.length > 0) entries.push({
			type: "separator",
			id: `__group-sep-${groupIndex}`
		});
		if (group) entries.push({
			type: "label",
			id: `__group-label-${groupIndex}`,
			text: group
		});
		groupIndex += 1;
		for (const option of groupOptions) entries.push(createItem(option));
	}
	return entries;
}
// \0dsh-ui-kit-css:src/field/DropdownSelect.module.css.mjs
injectCss("DropdownSelect.module.css", ".dshUk-DropdownSelect-anchor {\n  display: inline-flex;\n  flex-shrink: 0;\n  min-width: 0;\n}\n\n.dshUk-DropdownSelect-trigger {\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n  box-sizing: border-box;\n  width: 100%;\n  min-width: 112px;\n  height: 32px;\n  margin: 0;\n  padding: 0 10px;\n  border: 1px solid var(--dsw-alias-border-l2);\n  border-radius: 8px;\n  background: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-primary);\n  cursor: pointer;\n  font: inherit;\n  font-size: 13px;\n  line-height: 18px;\n  text-align: left;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DropdownSelect-trigger:hover:not(:disabled) {\n  border-color: var(--dsw-alias-border-l3);\n  background: var(--dsw-alias-interactive-bg-hover);\n}\n\n.dshUk-DropdownSelect-trigger:focus {\n  outline: none;\n}\n\n.dshUk-DropdownSelect-trigger:focus-visible {\n  outline: 2px solid var(--dsw-alias-brand-primary);\n  outline-offset: 2px;\n}\n\n.dshUk-DropdownSelect-trigger:disabled {\n  opacity: 0.4;\n  cursor: not-allowed;\n}\n\n.dshUk-DropdownSelect-open {\n  border-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-DropdownSelect-prefix {\n  flex: none;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 12px;\n  line-height: 16px;\n  white-space: nowrap;\n}\n\n.dshUk-DropdownSelect-label {\n  flex: 1;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dshUk-DropdownSelect-placeholder {\n  color: var(--dsw-alias-label-secondary);\n}\n\nbody[data-ds-dark-theme] .dshUk-DropdownSelect-placeholder {\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dshUk-DropdownSelect-chevron {\n  display: inline-flex;\n  width: 14px;\n  height: 14px;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  color: var(--dsw-alias-label-tertiary);\n  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DropdownSelect-chevronOpen {\n  transform: rotate(180deg);\n}\n\n.dshUk-DropdownSelect-optionRow {\n  display: flex;\n  align-items: baseline;\n  justify-content: space-between;\n  gap: 10px;\n  width: 100%;\n  min-width: 0;\n}\n\n.dshUk-DropdownSelect-optionLabel {\n  flex: 1 1 auto;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dshUk-DropdownSelect-optionMeta {\n  flex: 0 0 auto;\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n  white-space: nowrap;\n}\n\nbody[data-ds-dark-theme] .dshUk-DropdownSelect-optionMeta {\n  color: var(--dsw-alias-label-tertiary);\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-DropdownSelect-trigger,\n  .dshUk-DropdownSelect-chevron {\n    transition: none;\n  }\n}\n");
var DropdownSelect_module_css_default = {
	"anchor": "dshUk-DropdownSelect-anchor",
	"trigger": "dshUk-DropdownSelect-trigger",
	"open": "dshUk-DropdownSelect-open",
	"prefix": "dshUk-DropdownSelect-prefix",
	"label": "dshUk-DropdownSelect-label",
	"placeholder": "dshUk-DropdownSelect-placeholder",
	"chevron": "dshUk-DropdownSelect-chevron",
	"chevronOpen": "dshUk-DropdownSelect-chevronOpen",
	"optionRow": "dshUk-DropdownSelect-optionRow",
	"optionLabel": "dshUk-DropdownSelect-optionLabel",
	"optionMeta": "dshUk-DropdownSelect-optionMeta"
};
// src/field/DropdownSelect.tsx
const Menu = primitives.Menu;
/**
* 32px select built on the official Menu. Never renders a native `<select>`.
*/
function DropdownSelect({ value, options, onChange, placeholder, disabled = false, className, "aria-label": ariaLabel, id, align = "start", searchable = false, searchPlaceholder, emptyText, maxVisibleRows, prefix }) {
	const locale = resolveKitLocale();
	const resolvedPlaceholder = placeholder ?? (locale === "en" ? "Select" : "请选择");
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const triggerRef = useRef(null);
	const generatedId = useId();
	const triggerId = id ?? generatedId;
	const selected = options.find((option) => option.value === value);
	const items = useMemo(() => {
		return buildDropdownMenuEntries(searchable ? filterDropdownOptions(options, query) : options, (option) => {
			const label = option.meta !== void 0 ? /* @__PURE__ */ jsxs("span", {
				className: DropdownSelect_module_css_default.optionRow,
				children: [/* @__PURE__ */ jsx("span", {
					className: DropdownSelect_module_css_default.optionLabel,
					children: option.label
				}), /* @__PURE__ */ jsx("span", {
					className: DropdownSelect_module_css_default.optionMeta,
					children: option.meta
				})]
			}) : option.label;
			const item = {
				id: option.value,
				label
			};
			if (option.disabled === true) item.disabled = true;
			if (option.icon !== void 0) item.icon = option.icon;
			if (option.danger === true) item.danger = true;
			return item;
		});
	}, [
		options,
		query,
		searchable
	]);
	const handleTriggerKeyDown = (event) => {
		if (disabled || open) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			setOpen(true);
		}
	};
	return /* @__PURE__ */ jsx(Menu, {
		open: open && !disabled,
		portal: true,
		compact: true,
		autoFocus: true,
		minWidthFromAnchor: true,
		maxVisibleRows: maxVisibleRows ?? (searchable ? 9 : void 0),
		align,
		anchorRef: triggerRef,
		returnFocus: () => triggerRef.current,
		selectedId: value,
		items,
		search: searchable ? {
			label: searchPlaceholder ?? (locale === "en" ? "Search…" : "搜索…"),
			clearLabel: locale === "en" ? "Clear" : "清空",
			value: query,
			onChange: setQuery,
			emptyMessage: emptyText ?? (locale === "en" ? "No matching options" : "没有匹配项")
		} : void 0,
		onSelect: (next) => {
			onChange(next);
			setQuery("");
			setOpen(false);
		},
		onClose: () => {
			setQuery("");
			setOpen(false);
		},
		className: cx(DropdownSelect_module_css_default.anchor, className),
		anchor: /* @__PURE__ */ jsxs("button", {
			ref: triggerRef,
			type: "button",
			id: triggerId,
			className: cx(DropdownSelect_module_css_default.trigger, open && DropdownSelect_module_css_default.open),
			"aria-label": ariaLabel,
			"aria-haspopup": "listbox",
			"aria-expanded": open,
			disabled,
			onClick: () => {
				if (!disabled) setOpen((prev) => {
					if (prev) setQuery("");
					return !prev;
				});
			},
			onKeyDown: handleTriggerKeyDown,
			children: [
				prefix != null && /* @__PURE__ */ jsx("span", {
					className: DropdownSelect_module_css_default.prefix,
					children: prefix
				}),
				/* @__PURE__ */ jsx("span", {
					className: cx(DropdownSelect_module_css_default.label, !selected && DropdownSelect_module_css_default.placeholder),
					children: selected ? selected.label : resolvedPlaceholder
				}),
				/* @__PURE__ */ jsx("span", {
					className: cx(DropdownSelect_module_css_default.chevron, open && DropdownSelect_module_css_default.chevronOpen),
					"aria-hidden": "true",
					children: /* @__PURE__ */ jsx(IconChevronDownOutline14, { size: 14 })
				})
			]
		})
	});
}
// \0dsh-ui-kit-css:src/field/InputField.module.css.mjs
injectCss("InputField.module.css", ".dshUk-InputField-root {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  min-width: 0;\n}\n\n.dshUk-InputField-label {\n  display: block;\n  font-size: 12px;\n  line-height: 16px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dshUk-InputField-required {\n  margin-left: 2px;\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dshUk-InputField-control {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  box-sizing: border-box;\n  height: 32px;\n  padding: 0 10px;\n  border: 1px solid var(--dsw-alias-border-l2);\n  border-radius: 8px;\n  background: var(--dsw-alias-bg-layer-1);\n  transition:\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-InputField-control:hover:not(.dshUk-InputField-disabled) {\n  border-color: var(--dsw-alias-border-l3);\n}\n\n.dshUk-InputField-control:focus-within {\n  border-color: var(--dsw-alias-brand-primary);\n  box-shadow: 0 0 0 2px var(--dsw-alias-state-business-tertiary);\n}\n\n.dshUk-InputField-invalid {\n  border-color: var(--dsw-alias-state-error-primary);\n}\n\n.dshUk-InputField-invalid:focus-within {\n  border-color: var(--dsw-alias-state-error-primary);\n  box-shadow: 0 0 0 2px var(--dsw-alias-interactive-bg-hover-danger);\n}\n\n.dshUk-InputField-disabled {\n  opacity: 0.4;\n  cursor: not-allowed;\n}\n\n.dshUk-InputField-affix {\n  display: inline-flex;\n  align-items: center;\n  flex: none;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 12px;\n  line-height: 16px;\n}\n\n.dshUk-InputField-input {\n  flex: 1;\n  min-width: 0;\n  height: 100%;\n  border: none;\n  outline: none;\n  background: transparent;\n  font: inherit;\n  font-size: 13px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-InputField-input::placeholder {\n  color: var(--dsw-alias-label-secondary);\n}\n\nbody[data-ds-dark-theme] .dshUk-InputField-input::placeholder {\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dshUk-InputField-input:disabled {\n  cursor: not-allowed;\n}\n\n.dshUk-InputField-meta {\n  min-height: 16px;\n  font-size: 12px;\n  line-height: 16px;\n}\n\n.dshUk-InputField-hint {\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dshUk-InputField-error {\n  color: var(--dsw-alias-state-error-primary);\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-InputField-control {\n    transition: none;\n  }\n}\n");
var InputField_module_css_default = {
	"root": "dshUk-InputField-root",
	"label": "dshUk-InputField-label",
	"required": "dshUk-InputField-required",
	"control": "dshUk-InputField-control",
	"disabled": "dshUk-InputField-disabled",
	"invalid": "dshUk-InputField-invalid",
	"affix": "dshUk-InputField-affix",
	"input": "dshUk-InputField-input",
	"meta": "dshUk-InputField-meta",
	"hint": "dshUk-InputField-hint",
	"error": "dshUk-InputField-error"
};
// src/field/InputField.tsx
/**
* Labeled single-line field with prefix / suffix slots, hint, and error text.
* Height stays 32px to line up with Button and SearchField.
*/
const InputField = forwardRef(function InputField({ label, hint, error, prefix, suffix, className, disabled, id, required, ...rest }, ref) {
	const generatedId = useId();
	const inputId = id ?? generatedId;
	const hintId = `${inputId}-hint`;
	const errorId = `${inputId}-error`;
	const invalid = Boolean(error);
	const describedBy = [
		rest["aria-describedby"],
		hint ? hintId : void 0,
		invalid ? errorId : void 0
	].filter(Boolean).join(" ") || void 0;
	return /* @__PURE__ */ jsxs("label", {
		className: cx(InputField_module_css_default.root, className),
		htmlFor: inputId,
		children: [
			label != null && label !== "" ? /* @__PURE__ */ jsxs("span", {
				className: InputField_module_css_default.label,
				children: [label, required ? /* @__PURE__ */ jsx("span", {
					className: InputField_module_css_default.required,
					"aria-hidden": "true",
					children: "*"
				}) : null]
			}) : null,
			/* @__PURE__ */ jsxs("span", {
				className: cx(InputField_module_css_default.control, invalid && InputField_module_css_default.invalid, disabled && InputField_module_css_default.disabled),
				children: [
					prefix != null ? /* @__PURE__ */ jsx("span", {
						className: InputField_module_css_default.affix,
						children: prefix
					}) : null,
					/* @__PURE__ */ jsx("input", {
						...rest,
						ref,
						id: inputId,
						className: InputField_module_css_default.input,
						disabled,
						required,
						"aria-invalid": invalid || void 0,
						"aria-describedby": describedBy
					}),
					suffix != null ? /* @__PURE__ */ jsx("span", {
						className: InputField_module_css_default.affix,
						children: suffix
					}) : null
				]
			}),
			invalid ? /* @__PURE__ */ jsx("span", {
				className: cx(InputField_module_css_default.meta, InputField_module_css_default.error),
				id: errorId,
				role: "alert",
				children: error
			}) : hint ? /* @__PURE__ */ jsx("span", {
				className: cx(InputField_module_css_default.meta, InputField_module_css_default.hint),
				id: hintId,
				children: hint
			}) : null
		]
	});
});
// \0dsh-ui-kit-css:src/search/SearchField.module.css.mjs
injectCss("SearchField.module.css", ".dshUk-SearchField-root {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  box-sizing: border-box;\n  height: 32px;\n  min-width: 140px;\n  max-width: 260px;\n  width: 100%;\n  padding: 0 8px 0 10px;\n  border: 1px solid var(--dsw-alias-border-l2);\n  border-radius: 8px;\n  background: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-primary);\n  transition:\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-SearchField-stretch {\n  flex: 1 1 200px;\n  max-width: none;\n}\n\n.dshUk-SearchField-root:hover:not(.dshUk-SearchField-disabled) {\n  border-color: var(--dsw-alias-border-l3);\n}\n\n.dshUk-SearchField-root:focus-within {\n  border-color: var(--dsw-alias-brand-primary);\n  box-shadow: 0 0 0 2px var(--dsw-alias-state-business-tertiary);\n}\n\n.dshUk-SearchField-disabled {\n  opacity: 0.4;\n  cursor: not-allowed;\n}\n\n.dshUk-SearchField-icon {\n  display: inline-flex;\n  width: 16px;\n  height: 16px;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  color: var(--dsw-alias-label-tertiary);\n  transition: color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-SearchField-root:focus-within .dshUk-SearchField-icon {\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-SearchField-input {\n  flex: 1;\n  min-width: 0;\n  height: 100%;\n  border: none;\n  outline: none;\n  background: transparent;\n  font: inherit;\n  font-size: 13px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-SearchField-input::placeholder {\n  color: var(--dsw-alias-label-secondary);\n}\n\nbody[data-ds-dark-theme] .dshUk-SearchField-input::placeholder {\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dshUk-SearchField-input:disabled {\n  cursor: not-allowed;\n}\n\n.dshUk-SearchField-input::-webkit-search-decoration,\n.dshUk-SearchField-input::-webkit-search-cancel-button,\n.dshUk-SearchField-input::-webkit-search-results-button,\n.dshUk-SearchField-input::-webkit-search-results-decoration {\n  -webkit-appearance: none;\n  appearance: none;\n}\n\n.dshUk-SearchField-input[type=\"search\"] {\n  -webkit-appearance: none;\n  appearance: none;\n}\n\n.dshUk-SearchField-shortcut {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  min-width: 18px;\n  height: 18px;\n  padding: 0 5px;\n  border: 1px solid var(--dsw-alias-border-l2);\n  border-radius: 4px;\n  background: var(--dsw-alias-bg-layer-2);\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 11px;\n  line-height: 16px;\n  font-weight: 500;\n  letter-spacing: 0;\n}\n\n.dshUk-SearchField-clear {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  width: 20px;\n  height: 20px;\n  margin: 0;\n  padding: 0;\n  border: none;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--dsw-alias-label-tertiary);\n  cursor: pointer;\n  animation: dshUkSearchPopIn var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) both;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-SearchField-clear:hover:not(:disabled) {\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-SearchField-clear:active:not(:disabled) {\n  transform: scale(0.92);\n}\n\n.dshUk-SearchField-clear:focus {\n  outline: none;\n}\n\n.dshUk-SearchField-clear:focus-visible {\n  outline: 2px solid var(--dsw-alias-brand-primary);\n  outline-offset: 1px;\n}\n\n@keyframes dshUkSearchPopIn {\n  from {\n    opacity: 0;\n    transform: scale(0.8);\n  }\n  to {\n    opacity: 1;\n    transform: scale(1);\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-SearchField-root,\n  .dshUk-SearchField-icon,\n  .dshUk-SearchField-clear {\n    transition: none;\n    animation: none;\n  }\n\n  .dshUk-SearchField-clear:active:not(:disabled) {\n    transform: none;\n  }\n}\n");
var SearchField_module_css_default = {
	"root": "dshUk-SearchField-root",
	"stretch": "dshUk-SearchField-stretch",
	"disabled": "dshUk-SearchField-disabled",
	"icon": "dshUk-SearchField-icon",
	"input": "dshUk-SearchField-input",
	"shortcut": "dshUk-SearchField-shortcut",
	"clear": "dshUk-SearchField-clear"
};
// src/search/SearchField.tsx
function isTypingTarget(target) {
	if (!(target instanceof HTMLElement)) return false;
	const tag = target.tagName;
	if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
	return target.isContentEditable;
}
function isApplePlatform() {
	if (typeof navigator === "undefined") return false;
	const nav = navigator;
	const platform = nav.userAgentData?.platform || nav.platform || nav.userAgent || "";
	return /mac|iphone|ipad|ipod/i.test(platform);
}
function matchesShortcut(event, shortcut) {
	const raw = shortcut.trim();
	if (!raw) return false;
	const lower = raw.toLowerCase();
	const hasExplicitMeta = /\b(cmd|meta)\b/.test(lower);
	const hasCmdGlyph = /⌘/.test(lower);
	const hasExplicitCtrl = /\bctrl\b|⌃/.test(lower);
	const wantsMod = /\bmod\b/.test(lower) || hasCmdGlyph && !hasExplicitMeta && !hasExplicitCtrl;
	const wantsMeta = wantsMod ? isApplePlatform() : hasExplicitMeta || hasCmdGlyph;
	const wantsCtrl = wantsMod ? !isApplePlatform() : hasExplicitCtrl;
	const wantsAlt = /\balt\b|⌥/.test(lower);
	const wantsShift = /\bshift\b|⇧/.test(lower);
	const key = raw.replace(/⌘|⌃|⌥|⇧|mod|cmd|meta|ctrl|alt|shift|\+/gi, "").trim().toLowerCase();
	if (!key) return false;
	if (Boolean(event.metaKey) !== wantsMeta) return false;
	if (Boolean(event.ctrlKey) !== wantsCtrl) return false;
	if (Boolean(event.altKey) !== wantsAlt) return false;
	if (Boolean(event.shiftKey) !== wantsShift) return false;
	return event.key.toLowerCase() === key;
}
/**
* Search field: leading search icon, optional shortcut kbd, and a clear control.
* Uncontrolled `debounceMs` (default 200) batches `onValueChange`. Pass `0`
* (or a controlled `value`) to emit immediately.
*/
const SearchField = forwardRef(function SearchField({ value, defaultValue = "", onValueChange, onClear, debounceMs = 200, shortcut, stretch = false, clearLabel, className, disabled, id, placeholder, ...rest }, ref) {
	const isEn = resolveKitLocale() === "en";
	const resolvedClearLabel = clearLabel ?? (isEn ? "Clear" : "清空");
	const resolvedPlaceholder = placeholder ?? (isEn ? "Search" : "搜索");
	const generatedId = useId();
	const inputId = id ?? generatedId;
	const inputRef = useRef(null);
	const timerRef = useRef(null);
	const controlled = value !== void 0;
	const [inner, setInner] = useState(defaultValue);
	const current = controlled ? value : inner;
	const immediate = controlled || debounceMs <= 0 || !onValueChange;
	function clearPendingEmit() {
		if (timerRef.current) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}
	useEffect(() => clearPendingEmit, [immediate, onValueChange]);
	useEffect(() => {
		if (!shortcut || disabled) return;
		const onKey = (event) => {
			if (event.defaultPrevented || event.isComposing) return;
			if (isTypingTarget(event.target)) return;
			if (!matchesShortcut(event, shortcut)) return;
			event.preventDefault();
			inputRef.current?.focus();
			inputRef.current?.select();
		};
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("keydown", onKey);
		};
	}, [shortcut, disabled]);
	function emit(next) {
		clearPendingEmit();
		if (immediate) {
			onValueChange?.(next);
			return;
		}
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			onValueChange?.(next);
		}, debounceMs);
	}
	function apply(next) {
		if (!controlled) setInner(next);
		emit(next);
	}
	function onChange(event) {
		apply(event.target.value);
	}
	function handleClear() {
		clearPendingEmit();
		if (!controlled) setInner("");
		onValueChange?.("");
		onClear?.();
		inputRef.current?.focus();
	}
	useImperativeHandle(ref, () => ({
		focus: () => {
			inputRef.current?.focus();
		},
		clear: handleClear
	}));
	function onKeyDown(event) {
		rest.onKeyDown?.(event);
		if (event.defaultPrevented) return;
		if (event.key === "Escape" && current) {
			event.preventDefault();
			event.stopPropagation();
			handleClear();
		}
	}
	return /* @__PURE__ */ jsxs("span", {
		className: cx(SearchField_module_css_default.root, stretch && SearchField_module_css_default.stretch, disabled && SearchField_module_css_default.disabled, className),
		children: [
			/* @__PURE__ */ jsx("span", {
				className: SearchField_module_css_default.icon,
				"aria-hidden": "true",
				children: /* @__PURE__ */ jsx(IconSearchOutline16, { size: 16 })
			}),
			/* @__PURE__ */ jsx("input", {
				...rest,
				ref: inputRef,
				id: inputId,
				type: "search",
				className: SearchField_module_css_default.input,
				value: current,
				disabled,
				placeholder: resolvedPlaceholder,
				autoComplete: "off",
				spellCheck: false,
				onChange,
				onKeyDown
			}),
			current ? /* @__PURE__ */ jsx("button", {
				type: "button",
				className: SearchField_module_css_default.clear,
				"aria-label": resolvedClearLabel,
				title: resolvedClearLabel,
				disabled,
				onClick: handleClear,
				children: /* @__PURE__ */ jsx(IconCloseFill14, { size: 14 })
			}) : shortcut ? /* @__PURE__ */ jsx("kbd", {
				className: SearchField_module_css_default.shortcut,
				children: shortcut
			}) : null
		]
	});
});
// src/motion/usePrefersReducedMotion.ts
const QUERY = "(prefers-reduced-motion: reduce)";
function getPrefersReducedMotion() {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
	return window.matchMedia(QUERY).matches;
}
// src/tabs/tab-order.js
const TAB_ORDER_CHANGE_EVENT = "omnimux:tab-order-change";
/**
* Filter saved IDs against known item IDs, deduplicate, and append any newly
* added item IDs in their default order.
* @param {readonly string[] | null | undefined} savedIds
* @param {readonly string[]} itemIds
* @returns {string[]}
*/
function normalizeTabOrder(savedIds, itemIds) {
	const defaults = Array.isArray(itemIds) ? itemIds.map((id) => String(id)) : [];
	const allowed = new Set(defaults);
	const result = [];
	const seen = /* @__PURE__ */ new Set();
	if (Array.isArray(savedIds)) for (const raw of savedIds) {
		if (typeof raw !== "string") continue;
		if (allowed.has(raw) && !seen.has(raw)) {
			seen.add(raw);
			result.push(raw);
		}
	}
	for (const id of defaults) if (!seen.has(id)) {
		seen.add(id);
		result.push(id);
	}
	return result;
}
/**
* Order tab item objects according to a saved/preferred ID sequence.
* @template {{ id: string }} T
* @param {readonly T[]} items
* @param {readonly string[] | null | undefined} orderIds
* @returns {T[]}
*/
function applyTabOrder(items, orderIds) {
	const list = Array.isArray(items) ? items : [];
	if (list.length <= 1 || !Array.isArray(orderIds) || orderIds.length === 0) return list.slice();
	const byId = /* @__PURE__ */ new Map();
	const itemIds = [];
	for (const item of list) {
		byId.set(item.id, item);
		itemIds.push(item.id);
	}
	return normalizeTabOrder(orderIds, itemIds).map((id) => byId.get(id)).filter((item) => item !== void 0);
}
/**
* Immutably move one ID from `fromIndex` to `toIndex`.
* @param {readonly string[]} ids
* @param {number} fromIndex
* @param {number} toIndex
* @returns {string[]}
*/
function reorderTabIds(ids, fromIndex, toIndex) {
	const list = Array.isArray(ids) ? ids.slice() : [];
	if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length) return list;
	const [moved] = list.splice(fromIndex, 1);
	list.splice(toIndex, 0, moved);
	return list;
}
function resolveStorage(explicitStorage) {
	if (explicitStorage !== void 0) return explicitStorage;
	try {
		return typeof window !== "undefined" ? window.localStorage ?? null : null;
	} catch (err) {
		console.debug?.("[dsh-ui-kit/tab-order] localStorage unavailable", err);
		return null;
	}
}
/**
* Safely read persisted tab order from storage. Returns null when absent,
* corrupt, empty, or storage access fails.
* @param {string | undefined} storageKey
* @param {Pick<Storage, 'getItem'> | null} [storage]
* @returns {string[] | null}
*/
function readTabOrder(storageKey, storage) {
	if (typeof storageKey !== "string" || !storageKey) return null;
	const store = resolveStorage(storage);
	if (!store || typeof store.getItem !== "function") return null;
	try {
		const raw = store.getItem(storageKey);
		if (!raw) return null;
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed) || parsed.length === 0) {
			console.debug?.("[dsh-ui-kit/tab-order] readTabOrder ignored empty or non-array value", storageKey);
			return null;
		}
		const valid = parsed.filter((id) => typeof id === "string" && id.length > 0);
		if (valid.length === 0) {
			console.debug?.("[dsh-ui-kit/tab-order] readTabOrder ignored invalid entries", storageKey);
			return null;
		}
		return valid;
	} catch (err) {
		console.debug?.("[dsh-ui-kit/tab-order] readTabOrder failed", storageKey, err);
		return null;
	}
}
/**
* Safely persist tab order and notify listeners in the same window.
* @param {string | undefined} storageKey
* @param {readonly string[]} orderIds
* @param {Pick<Storage, 'setItem'> | null} [storage]
* @returns {boolean}
*/
function writeTabOrder(storageKey, orderIds, storage) {
	if (typeof storageKey !== "string" || !storageKey || !Array.isArray(orderIds)) return false;
	const store = resolveStorage(storage);
	if (!store || typeof store.setItem !== "function") return false;
	const clean = orderIds.filter((id) => typeof id === "string" && id.length > 0);
	try {
		store.setItem(storageKey, JSON.stringify(clean));
	} catch (err) {
		console.debug?.("[dsh-ui-kit/tab-order] writeTabOrder failed", storageKey, err);
		return false;
	}
	try {
		if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") window.dispatchEvent(new CustomEvent(TAB_ORDER_CHANGE_EVENT, { detail: {
			storageKey,
			orderIds: clean
		} }));
	} catch (err) {
		console.debug?.("[dsh-ui-kit/tab-order] dispatch change event skipped", storageKey, err);
	}
	return true;
}
/**
* Resolve the initial active tab ID from a persisted order. When at least one
* saved ID matches `defaultIds`, returns the first valid ID in saved order;
* otherwise falls back to `fallbackId ?? defaultIds[0] ?? ''`.
* @param {string | undefined} storageKey
* @param {readonly string[]} defaultIds
* @param {string} [fallbackId]
* @param {Pick<Storage, 'getItem'> | null} [storage]
* @returns {string}
*/
function resolveInitialTabId(storageKey, defaultIds, fallbackId, storage) {
	const defaults = Array.isArray(defaultIds) ? defaultIds.map((id) => String(id)) : [];
	const defaultFallback = fallbackId !== void 0 ? String(fallbackId) : defaults[0] ?? "";
	const saved = readTabOrder(storageKey, storage);
	if (!saved || defaults.length === 0) return defaultFallback;
	const allowed = new Set(defaults);
	if (!saved.some((id) => allowed.has(id))) {
		console.debug?.("[dsh-ui-kit/tab-order] resolveInitialTabId ignored stale-only order", storageKey);
		return defaultFallback;
	}
	return normalizeTabOrder(saved, defaults)[0] ?? defaultFallback;
}
/**
* Compute resting horizontal slot positions and translateX deltas for all items
* in the initial snapshot order when the item at `fromIndex` moves to `overIndex`.
* @param {readonly { left: number, width: number }[]} rects
* @param {number} fromIndex
* @param {number} overIndex
* @param {number} gap
* @returns {{ order: number[], slots: number[], shifts: number[], targetLeft: number }}
*/
function computeDragReorderLayout(rects, fromIndex, overIndex, gap = 0) {
	const count = Array.isArray(rects) ? rects.length : 0;
	if (count === 0) return {
		order: [],
		slots: [],
		shifts: [],
		targetLeft: 0
	};
	const indices = Array.from({ length: count }, (_, i) => i);
	const safeFrom = Math.max(0, Math.min(count - 1, fromIndex));
	const safeOver = Math.max(0, Math.min(count - 1, overIndex));
	const order = indices.slice();
	if (safeFrom !== safeOver) {
		const [moved] = order.splice(safeFrom, 1);
		order.splice(safeOver, 0, moved);
	}
	const safeGap = Number.isFinite(gap) ? gap : 0;
	const slots = new Array(count).fill(0);
	const shifts = new Array(count).fill(0);
	let cursor = rects[0].left;
	for (const idx of order) {
		slots[idx] = cursor;
		shifts[idx] = cursor - rects[idx].left;
		cursor += rects[idx].width + safeGap;
	}
	return {
		order,
		slots,
		shifts,
		targetLeft: slots[safeFrom]
	};
}
/**
* Resolve the target slot index for a horizontally dragged variable-width item.
* Directional threshold loops check the dragged edge against each neighbor's
* visual midpoint in the current virtual layout, keeping a natural deadband
* (at least `gap` pixels wide) between forward and backward crossings.
* @param {readonly { left: number, width: number }[]} rects
* @param {number} fromIndex
* @param {number} currentOverIndex
* @param {number} dragDx
* @param {number} gap
* @returns {number}
*/
function resolveDragTargetIndex(rects, fromIndex, currentOverIndex, dragDx, gap = 0) {
	const count = Array.isArray(rects) ? rects.length : 0;
	if (count <= 1) return 0;
	const safeFrom = Math.max(0, Math.min(count - 1, fromIndex));
	let nextOver = Math.max(0, Math.min(count - 1, currentOverIndex));
	const dragged = rects[safeFrom];
	const dragLeft = dragged.left + dragDx;
	const dragRight = dragLeft + dragged.width;
	while (nextOver < count - 1) {
		const layout = computeDragReorderLayout(rects, safeFrom, nextOver, gap);
		const neighborIndex = layout.order[nextOver + 1];
		if (dragRight > layout.slots[neighborIndex] + rects[neighborIndex].width / 2) nextOver += 1;
		else break;
	}
	if (nextOver === currentOverIndex) while (nextOver > 0) {
		const layout = computeDragReorderLayout(rects, safeFrom, nextOver, gap);
		const neighborIndex = layout.order[nextOver - 1];
		if (dragLeft < layout.slots[neighborIndex] + rects[neighborIndex].width / 2) nextOver -= 1;
		else break;
	}
	return nextOver;
}
// \0dsh-ui-kit-css:src/tabs/Tabs.module.css.mjs
injectCss("Tabs.module.css", "/* Base container */\n.dshUk-Tabs-tabs {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  box-sizing: border-box;\n  flex-shrink: 0;\n  user-select: none;\n  background: transparent;\n  border: none;\n  border-radius: 0;\n  box-shadow: none;\n}\n\n.dshUk-Tabs-indicator {\n  position: absolute;\n  pointer-events: none;\n  opacity: 0;\n}\n\n/* Pill variant (classic capsule) */\n.dshUk-Tabs-pill {\n  gap: 2px;\n  padding: 2px;\n  height: 32px;\n  background: var(--dsw-alias-bg-module-platform);\n  border: none;\n  box-shadow: var(--dsw-elevation-stroke);\n  border-radius: 9999px;\n  corner-shape: round;\n}\n\nbody[data-ds-dark-theme] .dshUk-Tabs-pill,\n[data-theme=\"dark\"] .dshUk-Tabs-pill {\n  background: var(--dsw-alias-card-fill);\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-sm {\n  height: 28px;\n  padding: 2px;\n  border-radius: 9999px;\n  corner-shape: round;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-indicator {\n  top: 2px;\n  left: 0;\n  height: calc(100% - 4px);\n  border-radius: 9999px;\n  corner-shape: round;\n  background: var(--dsw-alias-bg-layer-3);\n  box-shadow: var(--dsw-elevation-soft);\n  transform: translate3d(var(--ind-x, 2px), 0, 0);\n  width: var(--ind-w, 0px);\n  z-index: 0;\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-sm .dshUk-Tabs-indicator {\n  border-radius: 9999px;\n  corner-shape: round;\n}\n\n.dshUk-Tabs-pill[data-indicator=\"ready\"] .dshUk-Tabs-indicator {\n  opacity: 1;\n  transition:\n    transform var(--omnimux-motion-dur-spring, 320ms) var(--omnimux-motion-ease-spring, cubic-bezier(0.32, 0.72, 0, 1)),\n    width var(--omnimux-motion-dur-spring, 320ms) var(--omnimux-motion-ease-spring, cubic-bezier(0.32, 0.72, 0, 1));\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem {\n  position: relative;\n  z-index: 1;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  height: 26px;\n  padding: 0 12px;\n  border-radius: 9999px;\n  corner-shape: round;\n  border: none;\n  background: transparent;\n  color: var(--dsw-alias-label-secondary);\n  font: inherit;\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 18px;\n  cursor: pointer;\n  white-space: nowrap;\n  box-sizing: border-box;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-sm .dshUk-Tabs-tabItem {\n  height: 22px;\n  padding: 0 10px;\n  border-radius: 9999px;\n  corner-shape: round;\n  font-size: 12px;\n  line-height: 16px;\n  gap: 4px;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem:hover:not(:disabled):not([aria-selected=\"true\"]) {\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem:focus {\n  outline: none;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem:focus-visible {\n  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));\n  outline-offset: 1px;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem:disabled {\n  cursor: not-allowed;\n  opacity: 0.4;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem.dshUk-Tabs-active {\n  background: var(--dsw-alias-bg-layer-3);\n  color: var(--dsw-alias-label-primary);\n  font-weight: 600;\n  box-shadow: 0 1px 2px var(--dsw-alias-border-l1);\n}\n\n.dshUk-Tabs-pill[data-indicator=\"ready\"] .dshUk-Tabs-tabItem.dshUk-Tabs-active,\n.dshUk-Tabs-pill[data-indicator=\"ready\"] .dshUk-Tabs-tabItem.dshUk-Tabs-active:hover {\n  background: transparent;\n  box-shadow: none;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem.dshUk-Tabs-active:hover {\n  background: var(--dsw-alias-bg-layer-3);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 16px;\n  height: 16px;\n  padding: 0 5px;\n  box-sizing: border-box;\n  border-radius: 9999px;\n  corner-shape: round;\n  font-size: 12px;\n  font-weight: 600;\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-secondary);\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-sm .dshUk-Tabs-badge {\n  min-width: 16px;\n  height: 16px;\n  padding: 0 4px;\n  font-size: 12px;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem.dshUk-Tabs-active .dshUk-Tabs-badge {\n  background: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active));\n  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));\n}\n\n/* Underline variant (pure text + 2px bottom highlight line) */\n.dshUk-Tabs-underline {\n  /* 标签左右热区宽度。容器两端用等量负边距抵消它，首末标签的文字才落在容器\n     内容边缘、与所在页面的内容基准线对齐；激活下划线也用同一变量内缩，保证\n     与文字等宽。改热区只改这一个值。 */\n  --underline-tab-pad-x: 4px;\n  display: inline-flex;\n  align-items: center;\n  gap: 24px;\n  padding: 0 !important;\n  margin-inline: calc(-1 * var(--underline-tab-pad-x));\n  height: 44px;\n  background: transparent !important;\n  border: none !important;\n  border-radius: 0 !important;\n  box-shadow: none !important;\n}\n\n.dshUk-Tabs-underline.dshUk-Tabs-sm {\n  height: 36px;\n  gap: 16px;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-indicator {\n  bottom: 0;\n  left: 0;\n  height: 2px;\n  border-radius: 1px;\n  background: var(--omnimux-accent-solid, var(--dsw-alias-label-primary));\n  transform: translate3d(var(--ind-x, 0px), 0, 0);\n  width: var(--ind-w, 0px);\n}\n\n.dshUk-Tabs-underline[data-indicator=\"ready\"] .dshUk-Tabs-indicator {\n  opacity: 1;\n  transition:\n    transform var(--omnimux-motion-dur-spring, 320ms) var(--omnimux-motion-ease-spring, cubic-bezier(0.32, 0.72, 0, 1)),\n    width var(--omnimux-motion-dur-spring, 320ms) var(--omnimux-motion-ease-spring, cubic-bezier(0.32, 0.72, 0, 1));\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  height: 100%;\n  padding: 0 var(--underline-tab-pad-x) !important;\n  border: none !important;\n  border-radius: 0 !important;\n  background: transparent !important;\n  box-shadow: none !important;\n  color: var(--dsw-alias-label-secondary);\n  font: inherit;\n  font-size: 14px;\n  font-weight: 500;\n  line-height: 20px;\n  cursor: pointer;\n  white-space: nowrap;\n  box-sizing: border-box;\n  transition: color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Tabs-underline.dshUk-Tabs-sm .dshUk-Tabs-tabItem {\n  font-size: 13px;\n  line-height: 18px;\n  gap: 4px;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem:hover {\n  color: var(--dsw-alias-label-primary) !important;\n  background: transparent !important;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem:focus {\n  outline: none;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem:focus-visible {\n  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));\n  outline-offset: 2px;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem:disabled {\n  cursor: not-allowed;\n  opacity: 0.4;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem.dshUk-Tabs-active {\n  color: var(--dsw-alias-label-primary) !important;\n  font-weight: 600;\n  background: transparent !important;\n  box-shadow: none !important;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem.dshUk-Tabs-active::after {\n  content: \"\";\n  position: absolute;\n  bottom: 0;\n  left: var(--underline-tab-pad-x);\n  right: var(--underline-tab-pad-x);\n  height: 2px;\n  background: var(--omnimux-accent-solid, var(--dsw-alias-label-primary));\n  border-radius: 1px;\n}\n\n.dshUk-Tabs-underline[data-indicator=\"ready\"] .dshUk-Tabs-tabItem.dshUk-Tabs-active::after {\n  display: none;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 16px;\n  height: 16px;\n  padding: 0 5px;\n  box-sizing: border-box;\n  border-radius: 9999px;\n  corner-shape: round;\n  font-size: 12px;\n  font-weight: 600;\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-secondary);\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Tabs-underline.dshUk-Tabs-sm .dshUk-Tabs-badge {\n  min-width: 16px;\n  height: 16px;\n  padding: 0 4px;\n  font-size: 12px;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem.dshUk-Tabs-active .dshUk-Tabs-badge {\n  background: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active));\n  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));\n}\n\n/* Shared element styles — zero bold-weight horizontal width jitter via CSS ::after (no DOM text duplication) */\n.dshUk-Tabs-label {\n  display: inline-block;\n  text-align: center;\n  min-width: 0;\n  max-width: 100%;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.dshUk-Tabs-label[data-label]::after {\n  content: attr(data-label);\n  display: block;\n  height: 0;\n  line-height: 0;\n  visibility: hidden;\n  overflow: hidden;\n  user-select: none;\n  pointer-events: none;\n  font-weight: 600;\n  white-space: nowrap;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-Tabs-pill[data-indicator=\"ready\"] .dshUk-Tabs-indicator,\n  .dshUk-Tabs-underline[data-indicator=\"ready\"] .dshUk-Tabs-indicator,\n  .dshUk-Tabs-pill .dshUk-Tabs-tabItem,\n  .dshUk-Tabs-underline .dshUk-Tabs-tabItem,\n  .dshUk-Tabs-pill .dshUk-Tabs-badge,\n  .dshUk-Tabs-underline .dshUk-Tabs-badge,\n  .dshUk-Tabs-reorderable .dshUk-Tabs-tabItem::before {\n    transition: none;\n  }\n}\n\n/* Reorderable long-press drag states (opt-in via reorderable prop) */\n.dshUk-Tabs-reorderable {\n  touch-action: pan-y;\n  -webkit-app-region: no-drag;\n}\n\n.dshUk-Tabs-reorderable .dshUk-Tabs-tabItem {\n  position: relative;\n  isolation: isolate;\n  transition:\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-reorderable .dshUk-Tabs-tabItem {\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));\n}\n\n.dshUk-Tabs-reorderable .dshUk-Tabs-tabItem::before {\n  content: \"\";\n  position: absolute;\n  inset-block: 6px;\n  inset-inline: -2px;\n  border-radius: 9999px;\n  corner-shape: round;\n  background: transparent;\n  pointer-events: none;\n  z-index: -1;\n  transition:\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Tabs-underline.dshUk-Tabs-sm.dshUk-Tabs-reorderable .dshUk-Tabs-tabItem::before {\n  inset-block: 4px;\n  inset-inline: -2px;\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-reorderable .dshUk-Tabs-tabItem::before {\n  inset: 0;\n}\n\n.dshUk-Tabs-reorderable .dshUk-Tabs-tabItem[data-drag-pending=\"true\"] {\n  transform: scale(0.96);\n}\n\n.dshUk-Tabs-reorderable[data-dragging=\"true\"],\n.dshUk-Tabs-reorderable[data-dragging=\"true\"] .dshUk-Tabs-tabItem {\n  cursor: grabbing;\n}\n\n.dshUk-Tabs-reorderable[data-dragging-active=\"true\"] .dshUk-Tabs-indicator {\n  transition: none !important;\n}\n\n.dshUk-Tabs-reorderable .dshUk-Tabs-tabItem[data-drag-item=\"true\"] {\n  z-index: 3;\n  color: var(--dsw-alias-label-primary) !important;\n  transition: none;\n}\n\n.dshUk-Tabs-underline.dshUk-Tabs-reorderable .dshUk-Tabs-tabItem[data-drag-item=\"true\"]::before {\n  background: var(--dsw-alias-bg-module-platform);\n  box-shadow: var(--dsw-elevation-stroke), var(--dsw-elevation-soft);\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-reorderable .dshUk-Tabs-tabItem[data-drag-item=\"true\"]::before {\n  background: var(--dsw-alias-bg-layer-3);\n  box-shadow: var(--dsw-elevation-stroke), var(--dsw-elevation-soft);\n}\n");
var Tabs_module_css_default = {
	"tabs": "dshUk-Tabs-tabs",
	"indicator": "dshUk-Tabs-indicator",
	"pill": "dshUk-Tabs-pill",
	"sm": "dshUk-Tabs-sm",
	"tabItem": "dshUk-Tabs-tabItem",
	"active": "dshUk-Tabs-active",
	"badge": "dshUk-Tabs-badge",
	"underline": "dshUk-Tabs-underline",
	"label": "dshUk-Tabs-label",
	"reorderable": "dshUk-Tabs-reorderable"
};
// src/tabs/Tabs.tsx
const DEFAULT_DRAG_HOLD_MS = 250;
const DRAG_HOLD_TOLERANCE_PX = 6;
const TABS_CLASS = cssClass(Tabs_module_css_default.tabs, "tabs");
const PILL_CLASS = cssClass(Tabs_module_css_default.pill, "pill");
const UNDERLINE_CLASS = cssClass(Tabs_module_css_default.underline, "underline");
const SM_CLASS = cssClass(Tabs_module_css_default.sm, "sm");
const REORDERABLE_CLASS = cssClass(Tabs_module_css_default.reorderable, "reorderable");
const INDICATOR_CLASS = cssClass(Tabs_module_css_default.indicator, "indicator");
const TAB_ITEM_CLASS = cssClass(Tabs_module_css_default.tabItem, "tabItem");
const ACTIVE_CLASS = cssClass(Tabs_module_css_default.active, "active");
const BADGE_CLASS = cssClass(Tabs_module_css_default.badge, "badge");
const LABEL_CLASS = cssClass(Tabs_module_css_default.label, "label");
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
const Tabs = forwardRef(function Tabs({ items, activeId, onChange, size = "default", variant = "underline", className, reorderable = false, orderStorageKey, order, onReorder, dragHoldMs = DEFAULT_DRAG_HOLD_MS, ...rest }, ref) {
	const isPill = variant === "pill";
	const listRef = useRef(null);
	const buttonRefs = useRef(/* @__PURE__ */ new Map());
	const [storedOrder, setStoredOrder] = useState(() => order === void 0 && orderStorageKey ? readTabOrder(orderStorageKey) : null);
	const [localOrder, setLocalOrder] = useState(null);
	useEffect(() => {
		if (order !== void 0 || !orderStorageKey) {
			setStoredOrder(null);
			return;
		}
		setStoredOrder(readTabOrder(orderStorageKey));
		if (typeof window === "undefined") return void 0;
		const handleCustomChange = (event) => {
			const detail = event.detail;
			if (detail?.storageKey === orderStorageKey && Array.isArray(detail.orderIds)) setStoredOrder(detail.orderIds);
		};
		const handleStorage = (event) => {
			if (event.key === null || event.key === orderStorageKey) setStoredOrder(readTabOrder(orderStorageKey));
		};
		window.addEventListener(TAB_ORDER_CHANGE_EVENT, handleCustomChange);
		window.addEventListener("storage", handleStorage);
		return () => {
			window.removeEventListener(TAB_ORDER_CHANGE_EVENT, handleCustomChange);
			window.removeEventListener("storage", handleStorage);
		};
	}, [order, orderStorageKey]);
	const effectiveOrder = order !== void 0 ? order : orderStorageKey ? storedOrder : localOrder;
	const orderedItems = useMemo(() => reorderable || order !== void 0 || Boolean(orderStorageKey) ? applyTabOrder(items, effectiveOrder) : items, [
		items,
		effectiveOrder,
		reorderable,
		order,
		orderStorageKey
	]);
	const orderedIds = useMemo(() => orderedItems.map((item) => item.id), [orderedItems]);
	const activeIdRef = useRef(activeId);
	activeIdRef.current = activeId;
	const orderedIdsRef = useRef(orderedIds);
	orderedIdsRef.current = orderedIds;
	const isPillRef = useRef(isPill);
	isPillRef.current = isPill;
	const orderRef = useRef(order);
	orderRef.current = order;
	const orderStorageKeyRef = useRef(orderStorageKey);
	orderStorageKeyRef.current = orderStorageKey;
	const onReorderRef = useRef(onReorder);
	onReorderRef.current = onReorder;
	const reorderableRef = useRef(reorderable);
	reorderableRef.current = reorderable;
	const dragHoldMsRef = useRef(dragHoldMs);
	dragHoldMsRef.current = dragHoldMs;
	const gestureRef = useRef(null);
	const suppressClickRef = useRef(false);
	const suppressTimerRef = useRef(null);
	const settleTimerRef = useRef(null);
	const pendingSettleRef = useRef(null);
	const setListRef = (node) => {
		listRef.current = node;
		if (typeof ref === "function") ref(node);
		else if (ref) ref.current = node;
	};
	const measureIndicatorAt = useCallback((x, w) => {
		const list = listRef.current;
		if (!list) return;
		list.style.setProperty("--ind-x", `${x}px`);
		list.style.setProperty("--ind-w", `${Math.max(0, w)}px`);
	}, []);
	const measureIndicator = useCallback(() => {
		const list = listRef.current;
		if (!list) return false;
		const btn = buttonRefs.current.get(activeIdRef.current);
		if (!btn) {
			list.removeAttribute("data-indicator");
			return false;
		}
		const padX = isPillRef.current ? 0 : Number.parseFloat(getComputedStyle(list).getPropertyValue("--underline-tab-pad-x")) || 4;
		const width = btn.offsetWidth;
		const x = btn.offsetLeft + padX;
		const w = Math.max(0, width - padX * 2);
		if (w <= 0) {
			list.removeAttribute("data-indicator");
			return false;
		}
		list.style.setProperty("--ind-x", `${x}px`);
		list.style.setProperty("--ind-w", `${w}px`);
		return true;
	}, []);
	useIsomorphicLayoutEffect(() => {
		const list = listRef.current;
		if (!list) return;
		let rafId = 0;
		const measure = () => {
			if (gestureRef.current?.active) return;
			if (!measureIndicator()) return;
			if (list.getAttribute("data-indicator") !== "ready") {
				if (typeof requestAnimationFrame === "function") {
					if (rafId) cancelAnimationFrame(rafId);
					rafId = requestAnimationFrame(() => {
						rafId = 0;
						if (listRef.current === list) list.setAttribute("data-indicator", "ready");
					});
				} else list.setAttribute("data-indicator", "ready");
			}
		};
		measure();
		let observer = null;
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver(() => measure());
			observer.observe(list);
			const activeBtn = buttonRefs.current.get(activeId);
			if (activeBtn) observer.observe(activeBtn);
		}
		let cancelled = false;
		if (typeof document !== "undefined" && document.fonts?.ready) document.fonts.ready.then(() => {
			if (!cancelled) measure();
		});
		return () => {
			cancelled = true;
			if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
			observer?.disconnect();
		};
	}, [
		activeId,
		isPill,
		size,
		orderedItems,
		measureIndicator
	]);
	useIsomorphicLayoutEffect(() => {
		const settle = pendingSettleRef.current;
		if (!settle) return;
		pendingSettleRef.current = null;
		if (getPrefersReducedMotion()) return;
		const dropped = buttonRefs.current.get(settle.id);
		if (!dropped || Math.abs(settle.offset) <= .5) return;
		if (settleTimerRef.current !== null) {
			clearTimeout(settleTimerRef.current);
			settleTimerRef.current = null;
		}
		dropped.style.transition = "none";
		dropped.style.transform = `translate3d(${settle.offset}px, 0, 0) scale(1.03)`;
		dropped.getBoundingClientRect();
		dropped.style.transition = "transform 180ms var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1))";
		dropped.style.transform = "";
		settleTimerRef.current = setTimeout(() => {
			settleTimerRef.current = null;
			dropped.style.transition = "";
		}, 200);
	}, [orderedIds]);
	const commitOrder = useCallback((nextIds) => {
		const key = orderStorageKeyRef.current;
		if (key) writeTabOrder(key, nextIds);
		if (orderRef.current === void 0) {
			if (key) setStoredOrder(nextIds);
			else setLocalOrder(nextIds);
		}
		onReorderRef.current?.(nextIds);
	}, []);
	const clearDragVisuals = useCallback(() => {
		if (settleTimerRef.current !== null) {
			clearTimeout(settleTimerRef.current);
			settleTimerRef.current = null;
		}
		for (const el of buttonRefs.current.values()) {
			el.style.transform = "";
			el.style.transition = "";
			el.removeAttribute("data-drag-pending");
			el.removeAttribute("data-drag-item");
		}
		const list = listRef.current;
		if (list) {
			list.removeAttribute("data-dragging");
			list.removeAttribute("data-dragging-active");
		}
	}, []);
	const detachWindowListenersRef = useRef(() => {});
	const detachPendingReleaseRef = useRef(() => {});
	const releaseCapture = useCallback((gesture) => {
		const target = gesture.capturedTarget;
		if (!target) return;
		gesture.capturedTarget = null;
		try {
			if (typeof target.hasPointerCapture === "function" && target.hasPointerCapture(gesture.pointerId)) target.releasePointerCapture(gesture.pointerId);
		} catch {}
	}, []);
	const clearClickSuppression = useCallback(() => {
		suppressClickRef.current = false;
		detachPendingReleaseRef.current();
		if (suppressTimerRef.current !== null) {
			clearTimeout(suppressTimerRef.current);
			suppressTimerRef.current = null;
		}
	}, []);
	const scheduleClickSuppression = useCallback(() => {
		suppressClickRef.current = true;
		if (suppressTimerRef.current !== null) clearTimeout(suppressTimerRef.current);
		suppressTimerRef.current = setTimeout(() => {
			suppressTimerRef.current = null;
			suppressClickRef.current = false;
		}, 60);
	}, []);
	const suppressUntilPointerRelease = useCallback((pointerId) => {
		clearClickSuppression();
		suppressClickRef.current = true;
		if (typeof window === "undefined") return;
		const onRelease = (event) => {
			if (event.pointerId !== pointerId) return;
			detachPendingReleaseRef.current();
			scheduleClickSuppression();
		};
		const cleanup = () => {
			window.removeEventListener("pointerup", onRelease, true);
			window.removeEventListener("pointercancel", onRelease, true);
			detachPendingReleaseRef.current = () => {};
		};
		detachPendingReleaseRef.current = cleanup;
		window.addEventListener("pointerup", onRelease, true);
		window.addEventListener("pointercancel", onRelease, true);
	}, [clearClickSuppression, scheduleClickSuppression]);
	const cancelGesture = useCallback((options) => {
		const gesture = gestureRef.current;
		if (!gesture) return;
		gestureRef.current = null;
		if (gesture.timer !== null) {
			clearTimeout(gesture.timer);
			gesture.timer = null;
		}
		detachWindowListenersRef.current();
		releaseCapture(gesture);
		clearDragVisuals();
		if (gesture.active) {
			if (options?.suppressClick !== false) {
				if (options?.waitForRelease) suppressUntilPointerRelease(gesture.pointerId);
				else scheduleClickSuppression();
			}
			measureIndicator();
		}
	}, [
		clearDragVisuals,
		measureIndicator,
		releaseCapture,
		scheduleClickSuppression,
		suppressUntilPointerRelease
	]);
	useEffect(() => {
		if (typeof window === "undefined") return void 0;
		const handlePointerMove = (event) => {
			const gesture = gestureRef.current;
			if (!gesture || event.pointerId !== gesture.pointerId) return;
			const dxRaw = event.clientX - gesture.startX;
			const dyRaw = event.clientY - gesture.startY;
			if (!gesture.active) {
				if (Math.hypot(dxRaw, dyRaw) > DRAG_HOLD_TOLERANCE_PX) cancelGesture();
				return;
			}
			if (event.cancelable) event.preventDefault();
			const dx = Math.max(gesture.minDx, Math.min(gesture.maxDx, dxRaw));
			const nextOver = resolveDragTargetIndex(gesture.rects, gesture.fromIndex, gesture.overIndex, dx, gesture.gap);
			gesture.overIndex = nextOver;
			const layout = computeDragReorderLayout(gesture.rects, gesture.fromIndex, nextOver, gesture.gap);
			gesture.currentDx = dx;
			gesture.lastTargetLeft = layout.targetLeft;
			for (let i = 0; i < gesture.orderIds.length; i += 1) {
				const itemId = gesture.orderIds[i];
				if (itemId === void 0) continue;
				const el = buttonRefs.current.get(itemId);
				if (!el) continue;
				if (i === gesture.fromIndex) el.style.transform = `translate3d(${dx}px, 0, 0) scale(1.03)`;
				else el.style.transform = `translate3d(${layout.shifts[i] ?? 0}px, 0, 0)`;
			}
			const activeIdx = gesture.orderIds.indexOf(activeIdRef.current);
			const activeRect = activeIdx !== -1 ? gesture.rects[activeIdx] : void 0;
			const list = listRef.current;
			if (activeRect && list) {
				const padX = isPillRef.current ? 0 : Number.parseFloat(getComputedStyle(list).getPropertyValue("--underline-tab-pad-x")) || 4;
				const activeLeft = activeIdx === gesture.fromIndex ? activeRect.left + dx : activeRect.left + (layout.shifts[activeIdx] ?? 0);
				measureIndicatorAt(activeLeft + padX, activeRect.width - padX * 2);
			}
		};
		const handlePointerUp = (event) => {
			const gesture = gestureRef.current;
			if (!gesture || event.pointerId !== gesture.pointerId) return;
			gestureRef.current = null;
			if (gesture.timer !== null) {
				clearTimeout(gesture.timer);
				gesture.timer = null;
			}
			detachWindowListenersRef.current();
			releaseCapture(gesture);
			if (!gesture.active) {
				buttonRefs.current.get(gesture.id)?.removeAttribute("data-drag-pending");
				return;
			}
			scheduleClickSuppression();
			const originRect = gesture.rects[gesture.fromIndex];
			const settleOffset = originRect ? originRect.left + gesture.currentDx - gesture.lastTargetLeft : 0;
			const changed = gesture.overIndex !== gesture.fromIndex;
			const nextIds = reorderTabIds(gesture.orderIds, gesture.fromIndex, gesture.overIndex);
			clearDragVisuals();
			if (changed) {
				pendingSettleRef.current = {
					id: gesture.id,
					offset: settleOffset
				};
				commitOrder(nextIds);
			} else {
				if (!getPrefersReducedMotion() && Math.abs(settleOffset) > .5) {
					const dropped = buttonRefs.current.get(gesture.id);
					if (dropped) {
						if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
						dropped.style.transition = "none";
						dropped.style.transform = `translate3d(${settleOffset}px, 0, 0) scale(1.03)`;
						dropped.getBoundingClientRect();
						dropped.style.transition = "transform 180ms var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1))";
						dropped.style.transform = "";
						settleTimerRef.current = setTimeout(() => {
							settleTimerRef.current = null;
							dropped.style.transition = "";
						}, 200);
					}
				}
				measureIndicator();
			}
		};
		const handleKeyDown = (event) => {
			if (event.key === "Escape" && gestureRef.current) {
				event.preventDefault();
				event.stopPropagation();
				cancelGesture({ waitForRelease: true });
			}
		};
		const handleVisibilityChange = () => {
			if (document.visibilityState === "hidden") cancelGesture();
		};
		const blockNative = (event) => {
			if (gestureRef.current?.active) event.preventDefault();
		};
		const handleCancelEvent = () => cancelGesture();
		const detach = () => {
			window.removeEventListener("pointermove", handlePointerMove);
			window.removeEventListener("pointerup", handlePointerUp);
			window.removeEventListener("pointercancel", handleCancelEvent);
			window.removeEventListener("blur", handleCancelEvent);
			window.removeEventListener("keydown", handleKeyDown, true);
			window.removeEventListener("dragstart", blockNative, true);
			window.removeEventListener("contextmenu", blockNative, true);
			document.removeEventListener("visibilitychange", handleVisibilityChange);
		};
		detachWindowListenersRef.current = () => {
			detach();
		};
		const attach = () => {
			window.addEventListener("pointermove", handlePointerMove, { passive: false });
			window.addEventListener("pointerup", handlePointerUp);
			window.addEventListener("pointercancel", handleCancelEvent);
			window.addEventListener("blur", handleCancelEvent);
			window.addEventListener("keydown", handleKeyDown, true);
			window.addEventListener("dragstart", blockNative, true);
			window.addEventListener("contextmenu", blockNative, true);
			document.addEventListener("visibilitychange", handleVisibilityChange);
		};
		attachWindowListenersRef.current = attach;
		return () => {
			cancelGesture({ suppressClick: false });
			detach();
			clearClickSuppression();
			if (settleTimerRef.current !== null) {
				clearTimeout(settleTimerRef.current);
				settleTimerRef.current = null;
			}
		};
	}, [
		cancelGesture,
		clearClickSuppression,
		clearDragVisuals,
		commitOrder,
		measureIndicator,
		measureIndicatorAt,
		releaseCapture,
		scheduleClickSuppression
	]);
	const attachWindowListenersRef = useRef(() => {});
	useEffect(() => {
		if (!reorderable) cancelGesture();
	}, [reorderable, cancelGesture]);
	const handleTabPointerDown = (event, item) => {
		clearClickSuppression();
		if (!reorderableRef.current || item.disabled || event.button !== 0 || gestureRef.current) return;
		const currentOrderIds = orderedIdsRef.current;
		if (currentOrderIds.length <= 1) return;
		const fromIndex = currentOrderIds.indexOf(item.id);
		if (fromIndex === -1) return;
		const targetBtn = event.currentTarget;
		targetBtn.setAttribute("data-drag-pending", "true");
		const gesture = {
			pointerId: event.pointerId,
			id: item.id,
			fromIndex,
			overIndex: fromIndex,
			orderIds: currentOrderIds.slice(),
			startX: event.clientX,
			startY: event.clientY,
			currentDx: 0,
			lastTargetLeft: 0,
			active: false,
			rects: [],
			gap: 0,
			minDx: 0,
			maxDx: 0,
			timer: null,
			capturedTarget: null
		};
		gestureRef.current = gesture;
		attachWindowListenersRef.current();
		const holdMs = Math.max(0, Number.isFinite(dragHoldMsRef.current) ? dragHoldMsRef.current : DEFAULT_DRAG_HOLD_MS);
		gesture.timer = setTimeout(() => {
			if (gestureRef.current !== gesture) return;
			gesture.timer = null;
			const list = listRef.current;
			if (!list) {
				cancelGesture();
				return;
			}
			const rects = [];
			for (const id of gesture.orderIds) {
				const el = buttonRefs.current.get(id);
				if (!el) {
					cancelGesture();
					return;
				}
				rects.push({
					left: el.offsetLeft,
					width: el.offsetWidth
				});
			}
			const firstRect = rects[0];
			const secondRect = rects[1];
			const lastRect = rects[rects.length - 1];
			const fromRect = rects[gesture.fromIndex];
			if (!firstRect || !lastRect || !fromRect) {
				cancelGesture();
				return;
			}
			const gap = secondRect ? Math.max(0, secondRect.left - (firstRect.left + firstRect.width)) : 0;
			const listRect = list.getBoundingClientRect();
			const parentRect = list.parentElement?.getBoundingClientRect();
			const minLeftInList = parentRect ? Math.max(firstRect.left, parentRect.left - listRect.left) : firstRect.left;
			const maxRightInList = parentRect ? Math.min(lastRect.left + lastRect.width, parentRect.right - listRect.left) : lastRect.left + lastRect.width;
			const visualExpandX = isPillRef.current ? 0 : Math.ceil(fromRect.width * .015) + 2;
			gesture.rects = rects;
			gesture.gap = gap;
			gesture.minDx = minLeftInList + visualExpandX - fromRect.left;
			gesture.maxDx = Math.max(gesture.minDx, maxRightInList - visualExpandX - (fromRect.left + fromRect.width));
			gesture.lastTargetLeft = fromRect.left;
			gesture.active = true;
			try {
				if (typeof targetBtn.setPointerCapture === "function") {
					targetBtn.setPointerCapture(gesture.pointerId);
					gesture.capturedTarget = targetBtn;
				}
			} catch {}
			targetBtn.removeAttribute("data-drag-pending");
			targetBtn.setAttribute("data-drag-item", "true");
			list.setAttribute("data-dragging", "true");
			if (gesture.id === activeIdRef.current) list.setAttribute("data-dragging-active", "true");
		}, holdMs);
	};
	const enabledItems = orderedItems.filter((item) => !item.disabled);
	const focusableTabId = enabledItems.some((item) => item.id === activeId) ? activeId : enabledItems[0]?.id ?? "";
	const handleTabKeyDown = (event, currentId) => {
		if (event.defaultPrevented || event.key === "Escape") return;
		clearClickSuppression();
		if (reorderable && event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
			const idx = orderedIds.indexOf(currentId);
			const nextIdx = event.key === "ArrowLeft" ? idx - 1 : idx + 1;
			if (idx !== -1 && nextIdx >= 0 && nextIdx < orderedIds.length) {
				event.preventDefault();
				const nextIds = reorderTabIds(orderedIds, idx, nextIdx);
				commitOrder(nextIds);
				if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => buttonRefs.current.get(currentId)?.focus());
				else buttonRefs.current.get(currentId)?.focus();
			}
			return;
		}
		if (enabledItems.length === 0) return;
		const currentIndex = enabledItems.findIndex((item) => item.id === currentId);
		if (currentIndex === -1) return;
		let nextIndex = -1;
		if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (currentIndex + 1) % enabledItems.length;
		else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (currentIndex - 1 + enabledItems.length) % enabledItems.length;
		else if (event.key === "Home") nextIndex = 0;
		else if (event.key === "End") nextIndex = enabledItems.length - 1;
		else return;
		const target = enabledItems[nextIndex];
		if (!target) return;
		event.preventDefault();
		buttonRefs.current.get(target.id)?.focus();
		if (target.id !== activeId) onChange(target.id);
	};
	return /* @__PURE__ */ jsxs("div", {
		...rest,
		ref: setListRef,
		role: "tablist",
		className: cx(TABS_CLASS, isPill ? PILL_CLASS : UNDERLINE_CLASS, size === "sm" && SM_CLASS, reorderable && REORDERABLE_CLASS, className),
		children: [/* @__PURE__ */ jsx("span", {
			className: INDICATOR_CLASS,
			"aria-hidden": "true"
		}), orderedItems.map((item) => {
			const isActive = item.id === activeId;
			const isPrimitiveLabel = typeof item.label === "string" || typeof item.label === "number";
			return /* @__PURE__ */ jsxs("button", {
				ref: (el) => {
					if (el) buttonRefs.current.set(item.id, el);
					else buttonRefs.current.delete(item.id);
				},
				type: "button",
				role: "tab",
				"data-tab-id": item.id,
				"aria-selected": isActive,
				tabIndex: item.disabled ? -1 : item.id === focusableTabId ? 0 : -1,
				disabled: item.disabled,
				className: cx(TAB_ITEM_CLASS, isActive && ACTIVE_CLASS),
				onPointerDown: (event) => handleTabPointerDown(event, item),
				onClick: (event) => {
					if (suppressClickRef.current) {
						clearClickSuppression();
						event.preventDefault();
						return;
					}
					if (!item.disabled && item.id !== activeId) onChange(item.id);
				},
				onKeyDown: (event) => handleTabKeyDown(event, item.id),
				children: [/* @__PURE__ */ jsx("span", {
					className: LABEL_CLASS,
					"data-label": isPrimitiveLabel ? String(item.label) : void 0,
					children: item.label
				}), item.badge != null && item.badge !== "" ? /* @__PURE__ */ jsx("span", {
					className: BADGE_CLASS,
					children: item.badge
				}) : null]
			}, item.id);
		})]
	});
});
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
// src/internal/portal.ts
/**
* Resolves a portal container element safely, defaulting to `document.body` if available.
*/
function resolvePortalContainer(container) {
	if (typeof document === "undefined") return null;
	if (typeof container === "function") return container() ?? document.body;
	if (container) return container;
	return document.body;
}
/**
* Safely renders React children into a DOM portal with SSR protection.
*/
function createPortalSafe(children, container, key) {
	const target = resolvePortalContainer(container);
	if (!target) return null;
	return createPortal(children, target, key);
}
export { Badge, Button, ConfirmModal, CopyButton, Divider, DropdownSelect, DurationControl, EmptyState, IconButton, IconCheckOutline16, IconCloseOutline16, IconEditOutline16, IconLoadingOutline16, IconPlusOutline16, IconRefreshOutline14, IconRightUpOutline14, IconTrashOutline16, InputField, ModalDialog, SearchField, TAB_ORDER_CHANGE_EVENT, Tabs, applyTabOrder, computeDragReorderLayout, createPortalSafe, normalizeTabOrder, readTabOrder, reorderTabIds, resolveDragTargetIndex, resolveInitialTabId, resolvePortalContainer, writeTabOrder };

//# sourceMappingURL=controls.js.map