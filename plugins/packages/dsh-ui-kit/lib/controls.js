import { a as IconCheckOutline16, c as IconCloseOutline16, d as IconLoadingOutline16, f as IconPlusOutline16, g as IconTrashOutline16, h as IconSearchOutline16, i as cssClass, l as IconCopyOutline16, m as IconRightUpOutline14, n as IconButton, o as IconChevronDownOutline14, p as IconRefreshOutline14, r as cx, s as IconCloseFill14, t as Button, u as IconEditOutline16 } from "./Button-BHQteTaH.js";
import { t as injectCss } from "./injectCss-B7-qzzJF.js";
import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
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
// \0dsh-ui-kit-css:src/tabs/Tabs.module.css.mjs
injectCss("Tabs.module.css", "/* Base container */\n.dshUk-Tabs-tabs {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  box-sizing: border-box;\n  flex-shrink: 0;\n  user-select: none;\n  background: transparent;\n  border: none;\n  border-radius: 0;\n  box-shadow: none;\n}\n\n.dshUk-Tabs-indicator {\n  position: absolute;\n  pointer-events: none;\n  opacity: 0;\n}\n\n/* Pill variant (classic capsule) */\n.dshUk-Tabs-pill {\n  gap: 2px;\n  padding: 2px;\n  height: 32px;\n  background: var(--dsw-alias-bg-module-platform);\n  border: none;\n  box-shadow: var(--dsw-elevation-stroke);\n  border-radius: 9999px;\n  corner-shape: round;\n}\n\nbody[data-ds-dark-theme] .dshUk-Tabs-pill,\n[data-theme=\"dark\"] .dshUk-Tabs-pill {\n  background: var(--dsw-alias-card-fill);\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-sm {\n  height: 28px;\n  padding: 2px;\n  border-radius: 9999px;\n  corner-shape: round;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-indicator {\n  top: 2px;\n  left: 0;\n  height: calc(100% - 4px);\n  border-radius: 9999px;\n  corner-shape: round;\n  background: var(--dsw-alias-bg-layer-3);\n  box-shadow: var(--dsw-elevation-soft);\n  transform: translate3d(var(--ind-x, 2px), 0, 0);\n  width: var(--ind-w, 0px);\n  z-index: 0;\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-sm .dshUk-Tabs-indicator {\n  border-radius: 9999px;\n  corner-shape: round;\n}\n\n.dshUk-Tabs-pill[data-indicator=\"ready\"] .dshUk-Tabs-indicator {\n  opacity: 1;\n  transition:\n    transform var(--omnimux-motion-dur-spring, 320ms) var(--omnimux-motion-ease-spring, cubic-bezier(0.32, 0.72, 0, 1)),\n    width var(--omnimux-motion-dur-spring, 320ms) var(--omnimux-motion-ease-spring, cubic-bezier(0.32, 0.72, 0, 1));\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem {\n  position: relative;\n  z-index: 1;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  height: 26px;\n  padding: 0 12px;\n  border-radius: 9999px;\n  corner-shape: round;\n  border: none;\n  background: transparent;\n  color: var(--dsw-alias-label-secondary);\n  font: inherit;\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 18px;\n  cursor: pointer;\n  white-space: nowrap;\n  box-sizing: border-box;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-sm .dshUk-Tabs-tabItem {\n  height: 22px;\n  padding: 0 10px;\n  border-radius: 9999px;\n  corner-shape: round;\n  font-size: 12px;\n  line-height: 16px;\n  gap: 4px;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem:hover:not(:disabled):not([aria-selected=\"true\"]) {\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem:focus {\n  outline: none;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem:focus-visible {\n  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));\n  outline-offset: 1px;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem:disabled {\n  cursor: not-allowed;\n  opacity: 0.4;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem.dshUk-Tabs-active {\n  background: var(--dsw-alias-bg-layer-3);\n  color: var(--dsw-alias-label-primary);\n  font-weight: 600;\n  box-shadow: 0 1px 2px var(--dsw-alias-border-l1);\n}\n\n.dshUk-Tabs-pill[data-indicator=\"ready\"] .dshUk-Tabs-tabItem.dshUk-Tabs-active,\n.dshUk-Tabs-pill[data-indicator=\"ready\"] .dshUk-Tabs-tabItem.dshUk-Tabs-active:hover {\n  background: transparent;\n  box-shadow: none;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem.dshUk-Tabs-active:hover {\n  background: var(--dsw-alias-bg-layer-3);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 16px;\n  height: 16px;\n  padding: 0 5px;\n  box-sizing: border-box;\n  border-radius: 9999px;\n  corner-shape: round;\n  font-size: 12px;\n  font-weight: 600;\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-secondary);\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Tabs-pill.dshUk-Tabs-sm .dshUk-Tabs-badge {\n  min-width: 16px;\n  height: 16px;\n  padding: 0 4px;\n  font-size: 12px;\n}\n\n.dshUk-Tabs-pill .dshUk-Tabs-tabItem.dshUk-Tabs-active .dshUk-Tabs-badge {\n  background: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active));\n  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));\n}\n\n/* Underline variant (pure text + 2px bottom highlight line) */\n.dshUk-Tabs-underline {\n  /* 标签左右热区宽度。容器两端用等量负边距抵消它，首末标签的文字才落在容器\n     内容边缘、与所在页面的内容基准线对齐；激活下划线也用同一变量内缩，保证\n     与文字等宽。改热区只改这一个值。 */\n  --underline-tab-pad-x: 4px;\n  display: inline-flex;\n  align-items: center;\n  gap: 24px;\n  padding: 0 !important;\n  margin-inline: calc(-1 * var(--underline-tab-pad-x));\n  height: 44px;\n  background: transparent !important;\n  border: none !important;\n  border-radius: 0 !important;\n  box-shadow: none !important;\n}\n\n.dshUk-Tabs-underline.dshUk-Tabs-sm {\n  height: 36px;\n  gap: 16px;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-indicator {\n  bottom: 0;\n  left: 0;\n  height: 2px;\n  border-radius: 1px;\n  background: var(--omnimux-accent-solid, var(--dsw-alias-label-primary));\n  transform: translate3d(var(--ind-x, 0px), 0, 0);\n  width: var(--ind-w, 0px);\n}\n\n.dshUk-Tabs-underline[data-indicator=\"ready\"] .dshUk-Tabs-indicator {\n  opacity: 1;\n  transition:\n    transform var(--omnimux-motion-dur-spring, 320ms) var(--omnimux-motion-ease-spring, cubic-bezier(0.32, 0.72, 0, 1)),\n    width var(--omnimux-motion-dur-spring, 320ms) var(--omnimux-motion-ease-spring, cubic-bezier(0.32, 0.72, 0, 1));\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  height: 100%;\n  padding: 0 var(--underline-tab-pad-x) !important;\n  border: none !important;\n  border-radius: 0 !important;\n  background: transparent !important;\n  box-shadow: none !important;\n  color: var(--dsw-alias-label-secondary);\n  font: inherit;\n  font-size: 14px;\n  font-weight: 500;\n  line-height: 20px;\n  cursor: pointer;\n  white-space: nowrap;\n  box-sizing: border-box;\n  transition: color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Tabs-underline.dshUk-Tabs-sm .dshUk-Tabs-tabItem {\n  font-size: 13px;\n  line-height: 18px;\n  gap: 4px;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem:hover {\n  color: var(--dsw-alias-label-primary) !important;\n  background: transparent !important;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem:focus {\n  outline: none;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem:focus-visible {\n  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));\n  outline-offset: 2px;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem:disabled {\n  cursor: not-allowed;\n  opacity: 0.4;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem.dshUk-Tabs-active {\n  color: var(--dsw-alias-label-primary) !important;\n  font-weight: 600;\n  background: transparent !important;\n  box-shadow: none !important;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem.dshUk-Tabs-active::after {\n  content: \"\";\n  position: absolute;\n  bottom: 0;\n  left: var(--underline-tab-pad-x);\n  right: var(--underline-tab-pad-x);\n  height: 2px;\n  background: var(--omnimux-accent-solid, var(--dsw-alias-label-primary));\n  border-radius: 1px;\n}\n\n.dshUk-Tabs-underline[data-indicator=\"ready\"] .dshUk-Tabs-tabItem.dshUk-Tabs-active::after {\n  display: none;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 16px;\n  height: 16px;\n  padding: 0 5px;\n  box-sizing: border-box;\n  border-radius: 9999px;\n  corner-shape: round;\n  font-size: 12px;\n  font-weight: 600;\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n  background: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-secondary);\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Tabs-underline.dshUk-Tabs-sm .dshUk-Tabs-badge {\n  min-width: 16px;\n  height: 16px;\n  padding: 0 4px;\n  font-size: 12px;\n}\n\n.dshUk-Tabs-underline .dshUk-Tabs-tabItem.dshUk-Tabs-active .dshUk-Tabs-badge {\n  background: var(--omnimux-accent-container, var(--dsw-alias-interactive-bg-active));\n  color: var(--omnimux-accent-on-container, var(--dsw-alias-label-primary));\n}\n\n/* Shared element styles — zero bold-weight horizontal width jitter via CSS ::after (no DOM text duplication) */\n.dshUk-Tabs-label {\n  display: inline-block;\n  text-align: center;\n  min-width: 0;\n  max-width: 100%;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.dshUk-Tabs-label[data-label]::after {\n  content: attr(data-label);\n  display: block;\n  height: 0;\n  line-height: 0;\n  visibility: hidden;\n  overflow: hidden;\n  user-select: none;\n  pointer-events: none;\n  font-weight: 600;\n  white-space: nowrap;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-Tabs-pill[data-indicator=\"ready\"] .dshUk-Tabs-indicator,\n  .dshUk-Tabs-underline[data-indicator=\"ready\"] .dshUk-Tabs-indicator,\n  .dshUk-Tabs-pill .dshUk-Tabs-tabItem,\n  .dshUk-Tabs-underline .dshUk-Tabs-tabItem,\n  .dshUk-Tabs-pill .dshUk-Tabs-badge,\n  .dshUk-Tabs-underline .dshUk-Tabs-badge {\n    transition: none;\n  }\n}\n");
var Tabs_module_css_default = {
	"tabs": "dshUk-Tabs-tabs",
	"indicator": "dshUk-Tabs-indicator",
	"pill": "dshUk-Tabs-pill",
	"sm": "dshUk-Tabs-sm",
	"tabItem": "dshUk-Tabs-tabItem",
	"active": "dshUk-Tabs-active",
	"badge": "dshUk-Tabs-badge",
	"underline": "dshUk-Tabs-underline",
	"label": "dshUk-Tabs-label"
};
// src/tabs/Tabs.tsx
const TABS_CLASS = cssClass(Tabs_module_css_default.tabs, "tabs");
const PILL_CLASS = cssClass(Tabs_module_css_default.pill, "pill");
const UNDERLINE_CLASS = cssClass(Tabs_module_css_default.underline, "underline");
const SM_CLASS = cssClass(Tabs_module_css_default.sm, "sm");
const INDICATOR_CLASS = cssClass(Tabs_module_css_default.indicator, "indicator");
const TAB_ITEM_CLASS = cssClass(Tabs_module_css_default.tabItem, "tabItem");
const ACTIVE_CLASS = cssClass(Tabs_module_css_default.active, "active");
const BADGE_CLASS = cssClass(Tabs_module_css_default.badge, "badge");
const LABEL_CLASS = cssClass(Tabs_module_css_default.label, "label");
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
const Tabs = forwardRef(function Tabs({ items, activeId, onChange, size = "default", variant = "underline", className, ...rest }, ref) {
	const isPill = variant === "pill";
	const listRef = useRef(null);
	const buttonRefs = useRef(/* @__PURE__ */ new Map());
	const setListRef = (node) => {
		listRef.current = node;
		if (typeof ref === "function") ref(node);
		else if (ref) ref.current = node;
	};
	useIsomorphicLayoutEffect(() => {
		const list = listRef.current;
		if (!list) return;
		let rafId = 0;
		const measure = () => {
			const btn = buttonRefs.current.get(activeId);
			if (!btn || !listRef.current) {
				list.removeAttribute("data-indicator");
				return;
			}
			const padX = isPill ? 0 : Number.parseFloat(getComputedStyle(list).getPropertyValue("--underline-tab-pad-x")) || 4;
			const width = btn.offsetWidth;
			const x = btn.offsetLeft + padX;
			const w = Math.max(0, width - padX * 2);
			if (w <= 0) {
				list.removeAttribute("data-indicator");
				return;
			}
			list.style.setProperty("--ind-x", `${x}px`);
			list.style.setProperty("--ind-w", `${w}px`);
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
		items
	]);
	const enabledItems = items.filter((item) => !item.disabled);
	const focusableTabId = enabledItems.some((item) => item.id === activeId) ? activeId : enabledItems[0]?.id ?? "";
	const handleTabKeyDown = (event, currentId) => {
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
		className: cx(TABS_CLASS, isPill ? PILL_CLASS : UNDERLINE_CLASS, size === "sm" && SM_CLASS, className),
		children: [/* @__PURE__ */ jsx("span", {
			className: INDICATOR_CLASS,
			"aria-hidden": "true"
		}), items.map((item) => {
			const isActive = item.id === activeId;
			const isPrimitiveLabel = typeof item.label === "string" || typeof item.label === "number";
			return /* @__PURE__ */ jsxs("button", {
				ref: (el) => {
					if (el) buttonRefs.current.set(item.id, el);
					else buttonRefs.current.delete(item.id);
				},
				type: "button",
				role: "tab",
				"aria-selected": isActive,
				tabIndex: item.disabled ? -1 : item.id === focusableTabId ? 0 : -1,
				disabled: item.disabled,
				className: cx(TAB_ITEM_CLASS, isActive && ACTIVE_CLASS),
				onClick: () => {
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
export { Badge, Button, ConfirmModal, CopyButton, Divider, DropdownSelect, EmptyState, IconButton, IconCheckOutline16, IconCloseOutline16, IconEditOutline16, IconLoadingOutline16, IconPlusOutline16, IconRefreshOutline14, IconRightUpOutline14, IconTrashOutline16, InputField, ModalDialog, SearchField, Tabs, createPortalSafe, resolvePortalContainer };

//# sourceMappingURL=controls.js.map