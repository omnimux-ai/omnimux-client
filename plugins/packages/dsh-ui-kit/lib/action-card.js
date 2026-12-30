import { r as cx, t as Button } from "./Button-BHQteTaH.js";
import { t as injectCss } from "./injectCss-B7-qzzJF.js";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
// \0dsh-ui-kit-css:src/action-card/ChecklistActionCardBody.module.css.mjs
injectCss("ChecklistActionCardBody.module.css", ".dshUk-ChecklistActionCardBody-body {\n  padding: 12px 20px 20px;\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-ChecklistActionCardBody-headerMeta {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.dshUk-ChecklistActionCardBody-toolbar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n\n.dshUk-ChecklistActionCardBody-toolbarCount {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dshUk-ChecklistActionCardBody-toolbarExtra {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.dshUk-ChecklistActionCardBody-list {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.dshUk-ChecklistActionCardBody-item {\n  display: flex;\n  align-items: flex-start;\n  gap: 10px;\n  box-sizing: border-box;\n  width: 100%;\n  padding: 10px 12px;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l2);\n  background-color: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-primary);\n  cursor: pointer;\n  text-align: left;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-ChecklistActionCardBody-item:hover:not(.dshUk-ChecklistActionCardBody-itemLocked):not(.dshUk-ChecklistActionCardBody-itemDisabled) {\n  background-color: var(--dsw-alias-interactive-bg-hover);\n  border-color: var(--dsw-alias-border-l3);\n}\n\n.dshUk-ChecklistActionCardBody-item:focus {\n  outline: none;\n}\n\n.dshUk-ChecklistActionCardBody-item:focus-visible {\n  outline: 2px solid var(--dsw-alias-brand-primary);\n  outline-offset: 2px;\n}\n\n.dshUk-ChecklistActionCardBody-itemSelected {\n  background-color: var(--dsw-alias-interactive-bg-active);\n  border-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-ChecklistActionCardBody-itemSelected:hover:not(.dshUk-ChecklistActionCardBody-itemLocked):not(.dshUk-ChecklistActionCardBody-itemDisabled) {\n  background-color: var(--dsw-alias-interactive-bg-active);\n  border-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-ChecklistActionCardBody-itemLocked {\n  cursor: default;\n  background-color: var(--dsw-alias-bg-layer-2);\n}\n\n.dshUk-ChecklistActionCardBody-itemDisabled {\n  cursor: not-allowed;\n  opacity: 0.6;\n}\n\n.dshUk-ChecklistActionCardBody-checkbox {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n  width: 16px;\n  height: 16px;\n  margin-top: 2px;\n  border-radius: 4px;\n  border: 1px solid var(--dsw-alias-border-l3);\n  background-color: var(--dsw-alias-bg-layer-2);\n  transition:\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-ChecklistActionCardBody-itemSelected .dshUk-ChecklistActionCardBody-checkbox {\n  border-color: var(--dsw-alias-brand-primary);\n  background-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-ChecklistActionCardBody-itemLocked .dshUk-ChecklistActionCardBody-checkbox {\n  opacity: 0.45;\n}\n\n.dshUk-ChecklistActionCardBody-checkmark {\n  width: 10px;\n  height: 10px;\n  stroke: var(--dsw-alias-label-primary-foreground);\n  stroke-width: 2.2;\n  fill: none;\n  stroke-linecap: round;\n  stroke-linejoin: round;\n  opacity: 0;\n}\n\n.dshUk-ChecklistActionCardBody-itemSelected .dshUk-ChecklistActionCardBody-checkmark {\n  opacity: 1;\n}\n\n.dshUk-ChecklistActionCardBody-thumbSlot {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n}\n\n.dshUk-ChecklistActionCardBody-thumbSquare {\n  width: 48px;\n  height: 48px;\n  border-radius: 8px;\n  overflow: hidden;\n  border: 1px solid var(--dsw-alias-border-l1);\n  background-color: var(--dsw-alias-bg-layer-2);\n}\n\n.dshUk-ChecklistActionCardBody-thumbCircle {\n  width: 40px;\n  height: 40px;\n  border-radius: 9999px;\n  overflow: visible;\n}\n\n.dshUk-ChecklistActionCardBody-itemHasThumb .dshUk-ChecklistActionCardBody-checkbox {\n  margin-top: 16px;\n}\n\n.dshUk-ChecklistActionCardBody-itemHasCircleThumb .dshUk-ChecklistActionCardBody-checkbox {\n  margin-top: 12px;\n}\n\n.dshUk-ChecklistActionCardBody-content {\n  display: flex;\n  flex-direction: column;\n  flex: 1;\n  min-width: 0;\n  gap: 4px;\n}\n\n.dshUk-ChecklistActionCardBody-itemHead {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 6px;\n}\n\n.dshUk-ChecklistActionCardBody-itemTitle {\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n  overflow-wrap: anywhere;\n}\n\n.dshUk-ChecklistActionCardBody-itemSubtitle {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n  overflow-wrap: anywhere;\n}\n\n.dshUk-ChecklistActionCardBody-itemDetail {\n  margin-top: 2px;\n  min-width: 0;\n}\n\n.dshUk-ChecklistActionCardBody-itemError {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-state-error-primary);\n  overflow-wrap: anywhere;\n}\n\n.dshUk-ChecklistActionCardBody-itemExtra {\n  display: flex;\n  align-items: center;\n  flex-shrink: 0;\n  gap: 6px;\n  margin-left: auto;\n}\n\n.dshUk-ChecklistActionCardBody-statusBanner {\n  padding: 10px 12px;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1);\n  background-color: var(--dsw-alias-bg-layer-2);\n  color: var(--dsw-alias-label-secondary);\n  font-size: 12px;\n  line-height: 18px;\n  overflow-wrap: anywhere;\n}\n\n.dshUk-ChecklistActionCardBody-statusSuccess {\n  border-color: var(--dsw-alias-state-success-primary);\n  background-color: var(--dsw-alias-state-success-tertiary);\n  color: var(--dsw-alias-state-success-primary);\n}\n\n.dshUk-ChecklistActionCardBody-statusWarning {\n  border-color: var(--dsw-alias-state-warn-primary);\n  background-color: var(--dsw-alias-state-warn-tertiary);\n  color: var(--dsw-alias-state-warn-label);\n}\n\n.dshUk-ChecklistActionCardBody-statusDanger {\n  border-color: var(--dsw-alias-state-error-primary);\n  background-color: var(--dsw-alias-interactive-bg-hover-danger);\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dshUk-ChecklistActionCardBody-receipt {\n  min-width: 0;\n}\n\n.dshUk-ChecklistActionCardBody-footer {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  flex-wrap: wrap;\n  gap: 8px;\n  margin-top: 2px;\n}\n\n@media (max-width: 520px) {\n  .dshUk-ChecklistActionCardBody-body {\n    padding: 12px 14px 16px;\n  }\n\n  .dshUk-ChecklistActionCardBody-item {\n    flex-wrap: wrap;\n  }\n\n  .dshUk-ChecklistActionCardBody-itemExtra {\n    margin-left: 26px;\n    width: calc(100% - 26px);\n  }\n\n  .dshUk-ChecklistActionCardBody-itemHasThumb .dshUk-ChecklistActionCardBody-itemExtra {\n    margin-left: 0;\n    width: 100%;\n    justify-content: flex-end;\n  }\n\n  .dshUk-ChecklistActionCardBody-footer {\n    justify-content: stretch;\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-ChecklistActionCardBody-item,\n  .dshUk-ChecklistActionCardBody-checkbox {\n    transition: none;\n  }\n}\n");
var ChecklistActionCardBody_module_css_default = {
	"body": "dshUk-ChecklistActionCardBody-body",
	"headerMeta": "dshUk-ChecklistActionCardBody-headerMeta",
	"toolbar": "dshUk-ChecklistActionCardBody-toolbar",
	"toolbarCount": "dshUk-ChecklistActionCardBody-toolbarCount",
	"toolbarExtra": "dshUk-ChecklistActionCardBody-toolbarExtra",
	"list": "dshUk-ChecklistActionCardBody-list",
	"item": "dshUk-ChecklistActionCardBody-item",
	"itemLocked": "dshUk-ChecklistActionCardBody-itemLocked",
	"itemDisabled": "dshUk-ChecklistActionCardBody-itemDisabled",
	"itemSelected": "dshUk-ChecklistActionCardBody-itemSelected",
	"checkbox": "dshUk-ChecklistActionCardBody-checkbox",
	"checkmark": "dshUk-ChecklistActionCardBody-checkmark",
	"thumbSlot": "dshUk-ChecklistActionCardBody-thumbSlot",
	"thumbSquare": "dshUk-ChecklistActionCardBody-thumbSquare",
	"thumbCircle": "dshUk-ChecklistActionCardBody-thumbCircle",
	"itemHasThumb": "dshUk-ChecklistActionCardBody-itemHasThumb",
	"itemHasCircleThumb": "dshUk-ChecklistActionCardBody-itemHasCircleThumb",
	"content": "dshUk-ChecklistActionCardBody-content",
	"itemHead": "dshUk-ChecklistActionCardBody-itemHead",
	"itemTitle": "dshUk-ChecklistActionCardBody-itemTitle",
	"itemSubtitle": "dshUk-ChecklistActionCardBody-itemSubtitle",
	"itemDetail": "dshUk-ChecklistActionCardBody-itemDetail",
	"itemError": "dshUk-ChecklistActionCardBody-itemError",
	"itemExtra": "dshUk-ChecklistActionCardBody-itemExtra",
	"statusBanner": "dshUk-ChecklistActionCardBody-statusBanner",
	"statusSuccess": "dshUk-ChecklistActionCardBody-statusSuccess",
	"statusWarning": "dshUk-ChecklistActionCardBody-statusWarning",
	"statusDanger": "dshUk-ChecklistActionCardBody-statusDanger",
	"receipt": "dshUk-ChecklistActionCardBody-receipt",
	"footer": "dshUk-ChecklistActionCardBody-footer"
};
// src/action-card/ChecklistActionCardBody.tsx
const CHECKMARK_PATH = "M2 5.5 L4.5 8 L8.5 2.5";
function isInteractiveNestedTarget(target) {
	if (!target || typeof target !== "object") return false;
	const el = target;
	if (typeof el.closest !== "function") return false;
	return Boolean(el.closest("input, textarea, select, button, a, [data-checklist-stop-toggle]"));
}
/**
* Shared checklist body for DSH `action-card` proposals.
* Conforms to official `--dsw-alias-*` tokens and avoids native `<button>` elements.
*/
function ChecklistActionCardBody({ summary, headerMeta, toolbarExtra, selectionCountLabel, showSelectAll = true, selectAllLabel = "Select all", clearAllLabel = "Clear all", items, onToggle, onToggleAll, receiptContent, statusMessage, statusTone = "neutral", errorMessage, settled = false, busy = false, dismissLabel, onDismiss, secondaryAction, primaryLabel, primaryDisabled = false, primaryLoading = false, onPrimary, className }) {
	const selectableItems = items.filter((item) => !item.locked && !item.disabled);
	const allSelected = selectableItems.length > 0 && selectableItems.every((item) => Boolean(item.checked));
	const showToolbar = !settled && (selectionCountLabel != null || showSelectAll && selectableItems.length >= 2 && Boolean(onToggleAll));
	const statusClass = statusTone === "success" ? ChecklistActionCardBody_module_css_default.statusSuccess : statusTone === "warning" ? ChecklistActionCardBody_module_css_default.statusWarning : statusTone === "danger" ? ChecklistActionCardBody_module_css_default.statusDanger : void 0;
	return /* @__PURE__ */ jsxs("div", {
		className: cx(ChecklistActionCardBody_module_css_default.body, className),
		children: [
			/* @__PURE__ */ jsx("div", { children: summary }),
			headerMeta != null ? /* @__PURE__ */ jsx("div", {
				className: ChecklistActionCardBody_module_css_default.headerMeta,
				children: headerMeta
			}) : null,
			statusMessage != null && statusMessage !== "" ? /* @__PURE__ */ jsx("div", {
				role: "status",
				className: cx(ChecklistActionCardBody_module_css_default.statusBanner, statusClass),
				children: statusMessage
			}) : null,
			errorMessage != null && errorMessage !== "" ? /* @__PURE__ */ jsx("div", {
				role: "alert",
				className: cx(ChecklistActionCardBody_module_css_default.statusBanner, ChecklistActionCardBody_module_css_default.statusDanger),
				children: errorMessage
			}) : null,
			receiptContent != null ? /* @__PURE__ */ jsx("div", {
				className: ChecklistActionCardBody_module_css_default.receipt,
				children: receiptContent
			}) : null,
			!settled ? /* @__PURE__ */ jsxs(Fragment, { children: [
				toolbarExtra != null ? /* @__PURE__ */ jsx("div", {
					className: ChecklistActionCardBody_module_css_default.toolbarExtra,
					children: toolbarExtra
				}) : null,
				showToolbar ? /* @__PURE__ */ jsxs("div", {
					className: ChecklistActionCardBody_module_css_default.toolbar,
					children: [/* @__PURE__ */ jsx("span", {
						className: ChecklistActionCardBody_module_css_default.toolbarCount,
						children: selectionCountLabel
					}), showSelectAll && selectableItems.length >= 2 && onToggleAll ? /* @__PURE__ */ jsx(Button, {
						variant: "ghost",
						size: "sm",
						disabled: busy,
						onClick: () => onToggleAll(!allSelected),
						children: allSelected ? clearAllLabel : selectAllLabel
					}) : null]
				}) : null,
				items.length > 0 ? /* @__PURE__ */ jsx("div", {
					className: ChecklistActionCardBody_module_css_default.list,
					children: items.map((item) => {
						const locked = Boolean(item.locked);
						const disabled = Boolean(item.disabled) || busy;
						const interactive = !locked && !disabled && Boolean(onToggle);
						const checked = !locked && Boolean(item.checked);
						const handleClick = (event) => {
							if (!interactive) return;
							if (isInteractiveNestedTarget(event.target)) return;
							onToggle?.(item.id, !checked);
						};
						const handleKeyDown = (event) => {
							if (!interactive) return;
							if (isInteractiveNestedTarget(event.target)) return;
							if (event.key === " " || event.key === "Enter") {
								event.preventDefault();
								onToggle?.(item.id, !checked);
							}
						};
						return /* @__PURE__ */ jsxs("div", {
							role: "checkbox",
							"aria-checked": checked,
							"aria-disabled": !interactive || void 0,
							tabIndex: interactive ? 0 : -1,
							"data-checklist-item": item.id,
							onClick: handleClick,
							onKeyDown: handleKeyDown,
							className: cx(ChecklistActionCardBody_module_css_default.item, item.thumbnail != null && ChecklistActionCardBody_module_css_default.itemHasThumb, item.thumbnail != null && item.thumbnailShape === "circle" && ChecklistActionCardBody_module_css_default.itemHasCircleThumb, checked && ChecklistActionCardBody_module_css_default.itemSelected, locked && ChecklistActionCardBody_module_css_default.itemLocked, disabled && ChecklistActionCardBody_module_css_default.itemDisabled),
							children: [
								/* @__PURE__ */ jsx("span", {
									className: ChecklistActionCardBody_module_css_default.checkbox,
									"aria-hidden": "true",
									children: /* @__PURE__ */ jsx("svg", {
										viewBox: "0 0 11 11",
										className: ChecklistActionCardBody_module_css_default.checkmark,
										children: /* @__PURE__ */ jsx("path", { d: CHECKMARK_PATH })
									})
								}),
								item.thumbnail != null ? /* @__PURE__ */ jsx("span", {
									className: cx(ChecklistActionCardBody_module_css_default.thumbSlot, item.thumbnailShape === "circle" ? ChecklistActionCardBody_module_css_default.thumbCircle : ChecklistActionCardBody_module_css_default.thumbSquare),
									"data-checklist-thumb": item.thumbnailShape === "circle" ? "circle" : "square",
									"aria-hidden": "true",
									children: item.thumbnail
								}) : null,
								/* @__PURE__ */ jsxs("div", {
									className: ChecklistActionCardBody_module_css_default.content,
									children: [
										/* @__PURE__ */ jsxs("div", {
											className: ChecklistActionCardBody_module_css_default.itemHead,
											children: [/* @__PURE__ */ jsx("span", {
												className: ChecklistActionCardBody_module_css_default.itemTitle,
												children: item.title
											}), item.badge]
										}),
										item.subtitle != null && item.subtitle !== "" ? /* @__PURE__ */ jsx("span", {
											className: ChecklistActionCardBody_module_css_default.itemSubtitle,
											children: item.subtitle
										}) : null,
										item.detail != null ? /* @__PURE__ */ jsx("div", {
											className: ChecklistActionCardBody_module_css_default.itemDetail,
											"data-checklist-stop-toggle": "true",
											children: item.detail
										}) : null,
										item.error != null && item.error !== "" ? /* @__PURE__ */ jsx("span", {
											className: ChecklistActionCardBody_module_css_default.itemError,
											children: item.error
										}) : null
									]
								}),
								item.extra != null ? /* @__PURE__ */ jsx("div", {
									className: ChecklistActionCardBody_module_css_default.itemExtra,
									"data-checklist-stop-toggle": "true",
									children: item.extra
								}) : null
							]
						}, item.id);
					})
				}) : null,
				onDismiss || secondaryAction || onPrimary ? /* @__PURE__ */ jsxs("footer", {
					className: ChecklistActionCardBody_module_css_default.footer,
					children: [
						onDismiss && dismissLabel != null ? /* @__PURE__ */ jsx(Button, {
							variant: "ghost",
							size: "sm",
							disabled: busy,
							onClick: onDismiss,
							children: dismissLabel
						}) : null,
						secondaryAction ? /* @__PURE__ */ jsx(Button, {
							variant: "secondary",
							size: "sm",
							disabled: busy || Boolean(secondaryAction.disabled),
							loading: Boolean(secondaryAction.loading),
							onClick: secondaryAction.onClick,
							children: secondaryAction.label
						}) : null,
						onPrimary && primaryLabel != null ? /* @__PURE__ */ jsx(Button, {
							variant: "primary",
							size: "sm",
							disabled: busy || primaryDisabled,
							loading: primaryLoading,
							onClick: onPrimary,
							children: primaryLabel
						}) : null
					]
				}) : null
			] }) : null
		]
	});
}
export { ChecklistActionCardBody };

//# sourceMappingURL=action-card.js.map