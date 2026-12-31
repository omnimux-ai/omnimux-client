import { i as cssClass, n as injectCss, r as cx, t as IconSwap } from "./IconSwap-CgEwcq6G.js";
import * as primitives from "@deepseek-ai/dsh-client-ui-primitives";
import { Modal, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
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
const IconChevronUpOutline14 = resolve("IconChevronUpOutline14", "IconChevronUpOutlineRegular");
const IconChevronLeftOutline14 = resolve("IconChevronLeftOutline14", "IconChevronLeftOutlineRegular");
const IconCloseFill14 = resolve("IconCloseFill14", "IconCloseFillRegular");
const IconCloseOutline16 = resolve("IconCloseOutline16", "IconCloseOutlineRegular");
const IconCopyOutline16 = resolve("IconCopyOutline16", "IconCopyOutlineRegular");
const IconDownloadOutline16 = resolve("IconDownloadOutline16", "IconDownloadOutlineRegular");
const IconEditOutline16 = resolve("IconEditOutline16", "IconEditOutlineRegular");
const IconEllipsisOutline16 = resolve("IconEllipsisOutline16", "IconEllipsisOutlineRegular");
const IconLoadingOutline16 = resolve("IconLoadingOutline16", "IconLoadingOutlineRegular");
const IconPaperclipOutline16 = resolve("IconPaperclipOutline16", "IconPaperclipOutlineRegular");
const IconPlayOutline16 = resolve("IconPlayOutline16", "IconPlayOutlineRegular");
const IconPlusOutline16 = resolve("IconPlusOutline16", "IconPlusOutlineRegular");
const IconRefreshOutline14 = resolve("IconRefreshOutline14", "IconRefreshOutlineRegular");
const IconRefreshOutline16 = resolve("IconRefreshOutline16", "IconRefreshOutlineRegular");
const IconRightUpOutline14 = resolve("IconRightUpOutline14", "IconRightUpOutlineRegular");
const IconSearchOutline16 = resolve("IconSearchOutline16", "IconSearchOutlineRegular");
const IconSendOutline16 = resolve("IconSendOutline16", "IconSendOutlineRegular");
const IconStopFill16 = resolve("IconStopFill16", "IconStopFillRegular");
const IconTrashOutline16 = resolve("IconTrashOutline16", "IconTrashOutlineRegular");
// src/motion/tokens.ts
/**
* Unified OmniMux motion language (--omnimux-motion-* CSS custom properties).
* Intentionally uses `--omnimux-motion-*` instead of `--dsw-*` because upstream runtime
* `--dsw-*` tokens are strictly allowlist-locked by verify-dsw-tokens.mjs.
*/
const MOTION_VARS = {
	easeOut: "cubic-bezier(0.16, 1, 0.3, 1)",
	easeSpatial: "cubic-bezier(0.32, 0.72, 0, 1)",
	easeExit: "cubic-bezier(0.32, 0, 0.67, 0)",
	easeLinear: "linear",
	easeSpring: "linear(0, 0.009, 0.035 2.1%, 0.141 4.4%, 0.723 12.9%, 0.938 16.7%, 1.017 19.3%, 1.044 21.8%, 1.048 24.5%, 1.038 27.9%, 1.011 36.1%, 0.998 44.6%, 1.001 58.6%, 1)",
	durPress: "90ms",
	durFast: "140ms",
	durBase: "200ms",
	durSheet: "260ms",
	durSpring: "320ms",
	durReducedOpacity: "120ms",
	pressScale: "0.96",
	pressScaleSubtle: "0.985"
};
const MOTION_TOKENS_CSS = `:root {
  --omnimux-motion-ease-out: ${MOTION_VARS.easeOut};
  --omnimux-motion-ease-spatial: ${MOTION_VARS.easeSpatial};
  --omnimux-motion-ease-exit: ${MOTION_VARS.easeExit};
  --omnimux-motion-ease-linear: ${MOTION_VARS.easeLinear};
  --omnimux-motion-ease-spring: ${MOTION_VARS.easeSpring};
  --omnimux-motion-dur-press: ${MOTION_VARS.durPress};
  --omnimux-motion-dur-fast: ${MOTION_VARS.durFast};
  --omnimux-motion-dur-base: ${MOTION_VARS.durBase};
  --omnimux-motion-dur-sheet: ${MOTION_VARS.durSheet};
  --omnimux-motion-dur-spring: ${MOTION_VARS.durSpring};
  --omnimux-motion-dur-reduced-opacity: ${MOTION_VARS.durReducedOpacity};
  --omnimux-motion-reduced-opacity-transition: opacity ${MOTION_VARS.durReducedOpacity} linear;
  --omnimux-motion-press-scale: ${MOTION_VARS.pressScale};
  --omnimux-motion-press-scale-subtle: ${MOTION_VARS.pressScaleSubtle};
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --omnimux-motion-dur-press: 0ms;
    --omnimux-motion-dur-fast: 0ms;
    --omnimux-motion-dur-base: 0ms;
    --omnimux-motion-dur-sheet: 0ms;
    --omnimux-motion-dur-spring: 0ms;
    --omnimux-motion-ease-spring: linear;
    --omnimux-motion-press-scale: 1;
    --omnimux-motion-press-scale-subtle: 1;
  }
}
`;
function ensureMotionTokens() {
	injectCss("omnimux-motion-tokens", MOTION_TOKENS_CSS);
}
ensureMotionTokens();
// src/theme/accent.ts
const DEFAULT_ACCENT_PRESET = "indigo";
const ACCENT_PRESET_IDS = [
	"indigo",
	"sky",
	"mint",
	"coral"
];
const ACCENT_STORAGE_KEY = "omnimux.ui.accent";
const ACCENT_DATA_ATTR = "data-omnimux-accent";
const ACCENT_CHANGE_EVENT = "omnimux-accent-change";
const ACCENT_PRESETS = {
	indigo: {
		id: "indigo",
		label: "电光紫靛",
		labelEn: "Electric Indigo",
		light: {
			solid: "#4f46e5",
			hover: "#4338ca",
			onSolid: "#ffffff",
			container: "rgba(79, 70, 229, 0.11)",
			onContainer: "#4338ca",
			ring: "rgba(79, 70, 229, 0.75)",
			halo: "rgba(99, 102, 241, 0.16)"
		},
		dark: {
			solid: "#b0b2ff",
			hover: "#c4c5ff",
			onSolid: "#0b0d12",
			container: "rgba(176, 178, 255, 0.17)",
			onContainer: "#ceceff",
			ring: "rgba(176, 178, 255, 0.62)",
			halo: "rgba(129, 140, 248, 0.22)"
		}
	},
	sky: {
		id: "sky",
		label: "晴空靛蓝",
		labelEn: "Sky Cobalt",
		light: {
			solid: "#2563eb",
			hover: "#1d4ed8",
			onSolid: "#ffffff",
			container: "rgba(37, 99, 235, 0.11)",
			onContainer: "#1d4ed8",
			ring: "rgba(37, 99, 235, 0.75)",
			halo: "rgba(59, 130, 246, 0.16)"
		},
		dark: {
			solid: "#8cc2ff",
			hover: "#a8d2ff",
			onSolid: "#0b0d12",
			container: "rgba(140, 194, 255, 0.17)",
			onContainer: "#b8dcff",
			ring: "rgba(140, 194, 255, 0.62)",
			halo: "rgba(96, 165, 250, 0.22)"
		}
	},
	mint: {
		id: "mint",
		label: "青柠森翠",
		labelEn: "Forest Mint",
		light: {
			solid: "#047857",
			hover: "#065f46",
			onSolid: "#ffffff",
			container: "rgba(4, 120, 87, 0.11)",
			onContainer: "#065f46",
			ring: "rgba(4, 120, 87, 0.75)",
			halo: "rgba(16, 185, 129, 0.16)"
		},
		dark: {
			solid: "#6ee7b7",
			hover: "#86efac",
			onSolid: "#0b0d12",
			container: "rgba(110, 231, 183, 0.17)",
			onContainer: "#a7f3d0",
			ring: "rgba(110, 231, 183, 0.62)",
			halo: "rgba(52, 211, 153, 0.22)"
		}
	},
	coral: {
		id: "coral",
		label: "暖光珊瑚",
		labelEn: "Warm Coral",
		light: {
			solid: "#c2410c",
			hover: "#9a3412",
			onSolid: "#ffffff",
			container: "rgba(194, 65, 12, 0.11)",
			onContainer: "#9a3412",
			ring: "rgba(194, 65, 12, 0.75)",
			halo: "rgba(234, 88, 12, 0.16)"
		},
		dark: {
			solid: "#fdba74",
			hover: "#fed7aa",
			onSolid: "#0b0d12",
			container: "rgba(253, 186, 116, 0.17)",
			onContainer: "#fed7aa",
			ring: "rgba(253, 186, 116, 0.62)",
			halo: "rgba(251, 146, 60, 0.22)"
		}
	}
};
function paletteToCssDecls(palette) {
	return [
		`  --omnimux-accent-solid: ${palette.solid};`,
		`  --omnimux-accent-hover: ${palette.hover};`,
		`  --omnimux-accent-on-solid: ${palette.onSolid};`,
		`  --omnimux-accent-container: ${palette.container};`,
		`  --omnimux-accent-on-container: ${palette.onContainer};`,
		`  --omnimux-accent-ring: ${palette.ring};`,
		`  --omnimux-accent-halo: ${palette.halo};`
	].join("\n");
}
function buildAccentTokensCss() {
	const def = ACCENT_PRESETS[DEFAULT_ACCENT_PRESET];
	const blocks = [`:root {\n${paletteToCssDecls(def.light)}\n}`, `body[data-ds-dark-theme],\n:root[data-theme="dark"],\n[data-theme="dark"] {\n${paletteToCssDecls(def.dark)}\n}`];
	for (const id of ACCENT_PRESET_IDS) {
		const spec = ACCENT_PRESETS[id];
		blocks.push(`:root[${ACCENT_DATA_ATTR}="${id}"],\n[${ACCENT_DATA_ATTR}="${id}"] {\n${paletteToCssDecls(spec.light)}\n}`);
		blocks.push(`:root[${ACCENT_DATA_ATTR}="${id}"] body[data-ds-dark-theme],\n:root[${ACCENT_DATA_ATTR}="${id}"] [data-theme="dark"],\n:root[${ACCENT_DATA_ATTR}="${id}"][data-theme="dark"],\nbody[data-ds-dark-theme][${ACCENT_DATA_ATTR}="${id}"],\nbody[data-ds-dark-theme] [${ACCENT_DATA_ATTR}="${id}"],\n[data-theme="dark"] [${ACCENT_DATA_ATTR}="${id}"],\n[data-theme="dark"][${ACCENT_DATA_ATTR}="${id}"] {\n${paletteToCssDecls(spec.dark)}\n}`);
	}
	return `${blocks.join("\n\n")}\n`;
}
const ACCENT_TOKENS_CSS = buildAccentTokensCss();
function isAccentPresetId(value) {
	return typeof value === "string" && ACCENT_PRESET_IDS.includes(value);
}
function normalizeAccentPreset(value) {
	return isAccentPresetId(value) ? value : DEFAULT_ACCENT_PRESET;
}
function defaultStorage() {
	if (typeof window === "undefined") return null;
	try {
		return window.localStorage ?? null;
	} catch (error) {
		console.warn("[dsh-ui-kit/accent] localStorage unavailable:", error);
		return null;
	}
}
function readAccentPreset(storage) {
	const store = storage === void 0 ? defaultStorage() : storage;
	if (!store) return DEFAULT_ACCENT_PRESET;
	try {
		return normalizeAccentPreset(store.getItem(ACCENT_STORAGE_KEY));
	} catch (error) {
		console.warn("[dsh-ui-kit/accent] failed to read accent preference:", error);
		return DEFAULT_ACCENT_PRESET;
	}
}
function applyAccentPreset(preset, options = {}) {
	const resolved = normalizeAccentPreset(preset);
	const root = options.root === void 0 ? typeof document !== "undefined" ? document.documentElement : null : options.root;
	if (root) root.setAttribute(ACCENT_DATA_ATTR, resolved);
	if (options.persist !== false) {
		const store = options.storage === void 0 ? defaultStorage() : options.storage;
		if (store) try {
			store.setItem(ACCENT_STORAGE_KEY, resolved);
		} catch (error) {
			console.warn("[dsh-ui-kit/accent] failed to persist accent preference:", error);
		}
	}
	if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") try {
		window.dispatchEvent(new CustomEvent(ACCENT_CHANGE_EVENT, { detail: resolved }));
	} catch (error) {
		console.warn("[dsh-ui-kit/accent] failed to dispatch accent change event:", error);
	}
	return resolved;
}
function initAccentPreference(options = {}) {
	const root = options.root === void 0 ? typeof document !== "undefined" ? document.documentElement : null : options.root;
	const existing = root?.getAttribute(ACCENT_DATA_ATTR);
	if (isAccentPresetId(existing)) return existing;
	const stored = readAccentPreset(options.storage);
	if (root) root.setAttribute(ACCENT_DATA_ATTR, stored);
	return stored;
}
function subscribeAccentPreset(listener) {
	if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => {};
	const onCustomEvent = (event) => {
		const detail = event.detail;
		listener(normalizeAccentPreset(detail));
	};
	const onStorageEvent = (event) => {
		if (event.key !== "omnimux.ui.accent") return;
		listener(normalizeAccentPreset(event.newValue));
	};
	window.addEventListener(ACCENT_CHANGE_EVENT, onCustomEvent);
	window.addEventListener("storage", onStorageEvent);
	return () => {
		window.removeEventListener(ACCENT_CHANGE_EVENT, onCustomEvent);
		window.removeEventListener("storage", onStorageEvent);
	};
}
function ensureAccentTokens() {
	injectCss("omnimux-accent-tokens", ACCENT_TOKENS_CSS);
}
ensureAccentTokens();
if (typeof document !== "undefined") initAccentPreference();
// src/theme/materials.ts
const L1_SURFACE_ATTR = "data-omnimux-surface";
const L1_SURFACE_VALUE = "l1-glass";
/**
* Shared L1 optical frosted glass surface variables (--omnimux-surface-l1-*).
* Raw rgba() values live here rather than in .module.css so dsh-ui-kit CSS
* modules stay strictly token-only. Reduced transparency collapses cleanly to
* the opaque host base canvas without blur.
*/
const MATERIAL_VARS = {
	l1LightBg: "rgba(255, 255, 255, 0.78)",
	l1DarkBg: "rgba(27, 27, 29, 0.76)",
	l1LightBorder: "rgba(0, 0, 0, 0.06)",
	l1DarkBorder: "rgba(255, 255, 255, 0.08)",
	l1Backdrop: "blur(20px) saturate(180%)",
	l1Shadow: "var(--dsw-elevation-soft, 0 1px 2px rgba(0, 0, 0, 0.04))"
};
const MATERIAL_TOKENS_CSS = `:root {
  --omnimux-surface-l1-bg: ${MATERIAL_VARS.l1LightBg};
  --omnimux-surface-l1-border: ${MATERIAL_VARS.l1LightBorder};
  --omnimux-surface-l1-backdrop: ${MATERIAL_VARS.l1Backdrop};
  --omnimux-surface-l1-shadow: ${MATERIAL_VARS.l1Shadow};
}

body[data-ds-dark-theme],
:root[data-theme="dark"],
[data-theme="dark"] {
  --omnimux-surface-l1-bg: ${MATERIAL_VARS.l1DarkBg};
  --omnimux-surface-l1-border: ${MATERIAL_VARS.l1DarkBorder};
}

@media (prefers-reduced-transparency: reduce) {
  :root,
  body[data-ds-dark-theme],
  :root[data-theme="dark"],
  [data-theme="dark"] {
    --omnimux-surface-l1-bg: var(--dsw-alias-bg-base);
    --omnimux-surface-l1-backdrop: none;
  }
}
`;
function ensureMaterialTokens() {
	injectCss("omnimux-material-tokens", MATERIAL_TOKENS_CSS);
}
ensureMaterialTokens();
// \0dsh-ui-kit-css:src/composer/ComposerCard.module.css.mjs
injectCss("ComposerCard.module.css", ".dshUk-ComposerCard-card {\n  box-sizing: border-box;\n  position: relative;\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n  width: 100%;\n  max-width: var(--dsh-composer-card-max-width, min(100%, 912px));\n  min-width: 0;\n  padding-top: 8px;\n  border: 0;\n  --dsw-elevation-stroke-color: var(--dsw-alias-border-l2);\n  border-radius: var(--dsw-radius-panel, 28px);\n  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-2));\n  box-shadow: var(--dsw-elevation-soft, 0 0 0 0.5px var(--dsw-alias-border-l2));\n  font-size: var(--dsh-content-font-size, 14px);\n  line-height: calc(24px + var(--dsh-content-font-delta, 0px));\n  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);\n  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);\n  transition: box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-ComposerCard-card:focus-within {\n  box-shadow:\n    var(--dsw-elevation-soft, 0 0 0 0.5px var(--dsw-alias-border-l2)),\n    0 8px 24px -12px var(--omnimux-accent-halo);\n}\n\n.dshUk-ComposerCard-glass {\n  background: var(--omnimux-surface-l1-bg);\n  backdrop-filter: var(--omnimux-surface-l1-backdrop);\n  -webkit-backdrop-filter: var(--omnimux-surface-l1-backdrop);\n  box-shadow: var(--omnimux-surface-l1-shadow), inset 0 0 0 0.5px var(--omnimux-surface-l1-border);\n}\n\n.dshUk-ComposerCard-glass:focus-within {\n  box-shadow:\n    var(--omnimux-surface-l1-shadow),\n    inset 0 0 0 0.5px var(--omnimux-surface-l1-border),\n    0 8px 24px -12px var(--omnimux-accent-halo);\n}\n\n.dshUk-ComposerCard-accessory {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 2px 12px 0;\n  min-width: 0;\n}\n\n.dshUk-ComposerCard-scroll {\n  max-height: var(--dsh-composer-text-max-height, 336px);\n  overflow-y: auto;\n  margin-right: 4px;\n  min-width: 0;\n}\n\n/* Keep scrollbar thumb clear of the 28px rounded top corner */\n.dshUk-ComposerCard-scroll::-webkit-scrollbar-track {\n  margin-top: 8px;\n}\n\n.dshUk-ComposerCard-row {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 4px 8px 8px;\n  min-width: 0;\n  container-type: inline-size;\n}\n\n.dshUk-ComposerCard-tools {\n  display: flex;\n  align-items: center;\n  gap: 12px;\n  min-width: 0;\n}\n\n.dshUk-ComposerCard-trailing {\n  display: flex;\n  align-items: center;\n  flex: none;\n  margin-left: auto;\n  gap: 12px;\n  min-width: 0;\n}\n\n@container (max-width: 560px) {\n  .dshUk-ComposerCard-tools,\n  .dshUk-ComposerCard-trailing {\n    gap: 8px;\n  }\n}\n\n.dshUk-ComposerCard-primary {\n  display: grid;\n  place-items: center;\n  flex: none;\n  width: 32px;\n  height: 32px;\n  padding: 0;\n  border: none;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--omnimux-accent-solid, var(--dsw-alias-button-info-fill));\n  color: var(--omnimux-accent-on-solid, var(--dsw-alias-label-on-color));\n  cursor: pointer;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-ComposerCard-primary:focus {\n  outline: none;\n}\n\n.dshUk-ComposerCard-primary:focus-visible {\n  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));\n  outline-offset: 2px;\n}\n\n.dshUk-ComposerCard-primary:active:not(:disabled) {\n  transform: scale(var(--omnimux-motion-press-scale, 0.96));\n}\n\n@media (hover: hover) {\n  .dshUk-ComposerCard-primary:hover:not(:disabled) {\n    background: var(--omnimux-accent-hover, var(--dsw-alias-button-info-hover));\n  }\n}\n\n.dshUk-ComposerCard-primary:disabled {\n  opacity: 0.4;\n  cursor: default;\n}\n\n.dshUk-ComposerCard-primary[data-sending=\"true\"]:disabled {\n  opacity: 1;\n  cursor: progress;\n}\n\n.dshUk-ComposerCard-icon {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 16px;\n  height: 16px;\n}\n\n.dshUk-ComposerCard-spinner {\n  animation: dshUkComposerSpin 800ms var(--omnimux-motion-ease-linear, linear) infinite;\n}\n\n.dshUk-ComposerCard-srOnly {\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  padding: 0;\n  margin: -1px;\n  overflow: hidden;\n  clip: rect(0, 0, 0, 0);\n  white-space: nowrap;\n  border: 0;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-ComposerCard-card,\n  .dshUk-ComposerCard-primary {\n    transition: var(--omnimux-motion-reduced-opacity-transition, opacity 120ms linear);\n  }\n\n  .dshUk-ComposerCard-primary:active:not(:disabled) {\n    transform: none;\n  }\n\n  .dshUk-ComposerCard-spinner {\n    animation-duration: 2400ms;\n  }\n}\n\n@keyframes dshUkComposerSpin {\n  to {\n    transform: rotate(360deg);\n  }\n}\n");
var ComposerCard_module_css_default = {
	"card": "dshUk-ComposerCard-card",
	"glass": "dshUk-ComposerCard-glass",
	"accessory": "dshUk-ComposerCard-accessory",
	"scroll": "dshUk-ComposerCard-scroll",
	"row": "dshUk-ComposerCard-row",
	"tools": "dshUk-ComposerCard-tools",
	"trailing": "dshUk-ComposerCard-trailing",
	"primary": "dshUk-ComposerCard-primary",
	"icon": "dshUk-ComposerCard-icon",
	"spinner": "dshUk-ComposerCard-spinner",
	"srOnly": "dshUk-ComposerCard-srOnly"
};
// src/composer/ComposerCard.tsx
const INTERACTIVE_TARGET_SELECTOR = "button, a, input, textarea, select, [role=\"button\"], [contenteditable=\"true\"]";
function findTargetElement(target) {
	if (!target || typeof target !== "object") return null;
	const candidate = target;
	if (typeof candidate.closest === "function") return candidate;
	return candidate.parentElement ?? null;
}
const CLASSES = {
	card: cssClass(ComposerCard_module_css_default.card, "card"),
	glass: cssClass(ComposerCard_module_css_default.glass, "glass"),
	accessory: cssClass(ComposerCard_module_css_default.accessory, "accessory"),
	scroll: cssClass(ComposerCard_module_css_default.scroll, "scroll"),
	row: cssClass(ComposerCard_module_css_default.row, "row"),
	tools: cssClass(ComposerCard_module_css_default.tools, "tools"),
	trailing: cssClass(ComposerCard_module_css_default.trailing, "trailing"),
	primary: cssClass(ComposerCard_module_css_default.primary, "primary"),
	icon: cssClass(ComposerCard_module_css_default.icon, "icon"),
	spinner: cssClass(ComposerCard_module_css_default.spinner, "spinner"),
	srOnly: cssClass(ComposerCard_module_css_default.srOnly, "srOnly")
};
/**
* Floating elevated composer card aligned with the host conversation InputBar.
* Uses `data-dsh-ui-kit-composer-card` so host single-session density hooks
* targeting `[data-composer-card]` do not collide with custom plugin slots.
*/
function ComposerCard({ cardRef, cardClassName, toolbarClassName, surface = "solid", accessory, leadingTools, trailingTools, primaryAction, onFocusRequest, children }) {
	const isSending = primaryAction.mode === "sending";
	const isStop = primaryAction.mode === "stop";
	const isDisabled = Boolean(primaryAction.disabled) || isSending;
	const isGlass = surface === "glass";
	function handleCardMouseDown(event) {
		if (!onFocusRequest) return;
		if (findTargetElement(event.target)?.closest(INTERACTIVE_TARGET_SELECTOR)) return;
		event.preventDefault();
		onFocusRequest();
	}
	return /* @__PURE__ */ jsxs("div", {
		ref: cardRef,
		className: cx(CLASSES.card, isGlass && CLASSES.glass, cardClassName),
		"data-dsh-ui-kit-composer-card": "",
		"data-omnimux-surface": isGlass ? L1_SURFACE_VALUE : void 0,
		onMouseDown: handleCardMouseDown,
		children: [
			accessory != null ? /* @__PURE__ */ jsx("div", {
				className: CLASSES.accessory,
				children: accessory
			}) : null,
			/* @__PURE__ */ jsx("div", {
				className: CLASSES.scroll,
				children
			}),
			/* @__PURE__ */ jsxs("div", {
				className: cx(CLASSES.row, toolbarClassName),
				children: [/* @__PURE__ */ jsx("div", {
					className: CLASSES.tools,
					children: leadingTools
				}), /* @__PURE__ */ jsxs("div", {
					className: CLASSES.trailing,
					children: [trailingTools, /* @__PURE__ */ jsxs("button", {
						type: "button",
						className: CLASSES.primary,
						"aria-label": primaryAction.label,
						title: primaryAction.label,
						"data-composer-action": primaryAction.mode,
						"data-sending": isSending ? "true" : void 0,
						"aria-busy": isSending || void 0,
						disabled: isDisabled,
						onClick: () => {
							if (!isDisabled) primaryAction.onClick?.();
						},
						children: [/* @__PURE__ */ jsx("span", {
							className: cx(CLASSES.icon, isSending && CLASSES.spinner),
							"aria-hidden": "true",
							children: isSending ? /* @__PURE__ */ jsx(IconLoadingOutline16, { size: 16 }) : isStop ? /* @__PURE__ */ jsx(IconStopFill16, { size: 14 }) : /* @__PURE__ */ jsx(IconSendOutline16, { size: 16 })
						}), primaryAction.mode === "send" ? /* @__PURE__ */ jsx("span", {
							className: CLASSES.srOnly,
							children: primaryAction.label
						}) : null]
					})]
				})]
			})
		]
	});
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
const VARIANT_CLASS$1 = {
	primary: cssClass(Button_module_css_default.primary, "primary"),
	ink: cssClass(Button_module_css_default.ink, "ink"),
	tonal: cssClass(Button_module_css_default.tonal, "tonal"),
	secondary: cssClass(Button_module_css_default.secondary, "secondary"),
	ghost: cssClass(Button_module_css_default.ghost, "ghost"),
	outline: cssClass(Button_module_css_default.outline, "outline"),
	danger: cssClass(Button_module_css_default.danger, "danger")
};
const SIZE_CLASS$2 = {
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
		className: cx(Button_module_css_default.button, VARIANT_CLASS$1[variant], SIZE_CLASS$2[size], shape === "pill" && Button_module_css_default.pill, shape === "default" && Button_module_css_default.squircle, multiElementChildren && Button_module_css_default.composite, hasLeading && Button_module_css_default.hasLeading, hasTrailing && Button_module_css_default.hasTrailing, staticScale && Button_module_css_default.staticScale, className),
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
		className: cx(Button_module_css_default.button, VARIANT_CLASS$1[variant], SIZE_CLASS$2[size], shape === "pill" && Button_module_css_default.pill, shape === "default" && Button_module_css_default.squircle, Button_module_css_default.iconOnly, staticScale && Button_module_css_default.staticScale, className),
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
// \0dsh-ui-kit-css:src/tile/SelectableTile.module.css.mjs
injectCss("SelectableTile.module.css", ".dshUk-SelectableTile-tile {\n  display: flex;\n  align-items: flex-start;\n  gap: 12px;\n  box-sizing: border-box;\n  width: 100%;\n  min-height: 48px;\n  padding: 12px 14px;\n  margin: 0;\n  border: 1px solid var(--dsw-alias-border-l2);\n  border-radius: 8px;\n  background-color: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-primary);\n  cursor: pointer;\n  user-select: none;\n  text-align: left;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-SelectableTile-tile:hover:not(.dshUk-SelectableTile-disabled):not(.dshUk-SelectableTile-loading) {\n  background-color: var(--dsw-alias-interactive-bg-hover);\n  border-color: var(--dsw-alias-border-l3);\n}\n\n.dshUk-SelectableTile-tile:active:not(.dshUk-SelectableTile-disabled):not(.dshUk-SelectableTile-loading) {\n  transform: scale(var(--omnimux-motion-press-scale-subtle, 0.985));\n}\n\n.dshUk-SelectableTile-tile:focus {\n  outline: none;\n}\n\n.dshUk-SelectableTile-tile:focus-visible {\n  outline: 2px solid var(--dsw-alias-brand-primary);\n  outline-offset: 2px;\n}\n\n.dshUk-SelectableTile-selected {\n  background-color: var(--dsw-alias-interactive-bg-active);\n  border-color: var(--dsw-alias-brand-primary);\n  box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary);\n}\n\n.dshUk-SelectableTile-selected:hover:not(.dshUk-SelectableTile-disabled):not(.dshUk-SelectableTile-loading) {\n  background-color: var(--dsw-alias-interactive-bg-active);\n  border-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-SelectableTile-disabled {\n  cursor: not-allowed;\n  opacity: 0.45;\n}\n\n.dshUk-SelectableTile-loading {\n  cursor: wait;\n  opacity: 0.8;\n}\n\n/* Custom indicator icon for radio / checkbox */\n.dshUk-SelectableTile-indicator {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 16px;\n  height: 16px;\n  margin-top: 2px;\n  flex-shrink: 0;\n  border: 1px solid var(--dsw-alias-border-l3);\n  background-color: var(--dsw-alias-bg-layer-2);\n  transition:\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-SelectableTile-checkboxIndicator {\n  border-radius: 4px;\n}\n\n.dshUk-SelectableTile-radioIndicator {\n  border-radius: 9999px;\n}\n\n.dshUk-SelectableTile-selected .dshUk-SelectableTile-indicator {\n  border-color: var(--dsw-alias-brand-primary);\n  background-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-SelectableTile-checkmark {\n  width: 10px;\n  height: 10px;\n  stroke: var(--dsw-alias-label-primary-foreground);\n  stroke-width: 2;\n  fill: none;\n  stroke-linecap: round;\n  stroke-linejoin: round;\n}\n\n.dshUk-SelectableTile-checkmark path {\n  stroke-dasharray: 14;\n  stroke-dashoffset: 14;\n  transition: stroke-dashoffset var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-SelectableTile-selected .dshUk-SelectableTile-checkmark path {\n  stroke-dashoffset: 0;\n}\n\n.dshUk-SelectableTile-radioDot {\n  width: 6px;\n  height: 6px;\n  border-radius: 9999px;\n  background-color: var(--dsw-alias-label-primary-foreground);\n  transform: scale(0);\n  opacity: 0;\n  transition:\n    transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    opacity var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-SelectableTile-selected .dshUk-SelectableTile-radioDot {\n  transform: scale(1);\n  opacity: 1;\n}\n\n.dshUk-SelectableTile-iconSlot {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n  margin-top: 2px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dshUk-SelectableTile-content {\n  display: flex;\n  flex-direction: column;\n  flex: 1;\n  min-width: 0;\n  gap: 4px;\n}\n\n.dshUk-SelectableTile-headerRow {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n.dshUk-SelectableTile-title {\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n  word-break: break-word;\n}\n\n.dshUk-SelectableTile-description {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n  word-break: break-word;\n}\n\n.dshUk-SelectableTile-extraSlot {\n  display: inline-flex;\n  align-items: center;\n  flex-shrink: 0;\n  margin-left: auto;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-SelectableTile-tile,\n  .dshUk-SelectableTile-indicator,\n  .dshUk-SelectableTile-checkmark path,\n  .dshUk-SelectableTile-radioDot {\n    transition: none;\n  }\n\n  .dshUk-SelectableTile-tile:active:not(.dshUk-SelectableTile-disabled):not(.dshUk-SelectableTile-loading) {\n    transform: none;\n  }\n}\n");
var SelectableTile_module_css_default = {
	"tile": "dshUk-SelectableTile-tile",
	"disabled": "dshUk-SelectableTile-disabled",
	"loading": "dshUk-SelectableTile-loading",
	"selected": "dshUk-SelectableTile-selected",
	"indicator": "dshUk-SelectableTile-indicator",
	"checkboxIndicator": "dshUk-SelectableTile-checkboxIndicator",
	"radioIndicator": "dshUk-SelectableTile-radioIndicator",
	"checkmark": "dshUk-SelectableTile-checkmark",
	"radioDot": "dshUk-SelectableTile-radioDot",
	"iconSlot": "dshUk-SelectableTile-iconSlot",
	"content": "dshUk-SelectableTile-content",
	"headerRow": "dshUk-SelectableTile-headerRow",
	"title": "dshUk-SelectableTile-title",
	"description": "dshUk-SelectableTile-description",
	"extraSlot": "dshUk-SelectableTile-extraSlot"
};
// src/tile/SelectableTile.tsx
const CHECKMARK_PATH$2 = "M2 5.5 L4.5 8 L8.5 2.5";
/**
* Multi-line block-level selectable tile solving the 32px Button constraint.
* Supports keyboard navigation (Space / Enter) and official `--dsw-alias-*` tokens.
*/
const SelectableTile = forwardRef(function SelectableTile({ id, selected = false, title, description, badge, icon, extra, disabled = false, loading = false, selectionType = "checkbox", onChange, className, ...rest }, ref) {
	const isInteractive = !disabled && !loading;
	const handleClick = (e) => {
		if (!isInteractive) return;
		onChange?.(!selected, id);
	};
	const handleKeyDown = (e) => {
		if (!isInteractive) return;
		if (e.key === " " || e.key === "Enter") {
			e.preventDefault();
			onChange?.(!selected, id);
		}
	};
	return /* @__PURE__ */ jsxs("div", {
		...rest,
		ref,
		role: selectionType === "radio" ? "radio" : "checkbox",
		"aria-checked": selected,
		"aria-disabled": !isInteractive || void 0,
		tabIndex: isInteractive ? 0 : -1,
		onClick: handleClick,
		onKeyDown: handleKeyDown,
		className: cx(cssClass(SelectableTile_module_css_default.tile, "tile"), selected && cssClass(SelectableTile_module_css_default.selected, "selected"), disabled && cssClass(SelectableTile_module_css_default.disabled, "disabled"), loading && cssClass(SelectableTile_module_css_default.loading, "loading"), className),
		children: [
			/* @__PURE__ */ jsx("span", {
				className: cx(cssClass(SelectableTile_module_css_default.indicator, "indicator"), selectionType === "radio" ? cssClass(SelectableTile_module_css_default.radioIndicator, "radioIndicator") : cssClass(SelectableTile_module_css_default.checkboxIndicator, "checkboxIndicator")),
				"aria-hidden": "true",
				children: selectionType === "radio" ? /* @__PURE__ */ jsx("span", { className: cssClass(SelectableTile_module_css_default.radioDot, "radioDot") }) : /* @__PURE__ */ jsx("svg", {
					viewBox: "0 0 11 11",
					className: cssClass(SelectableTile_module_css_default.checkmark, "checkmark"),
					children: /* @__PURE__ */ jsx("path", { d: CHECKMARK_PATH$2 })
				})
			}),
			icon != null ? /* @__PURE__ */ jsx("span", {
				className: cssClass(SelectableTile_module_css_default.iconSlot, "iconSlot"),
				"aria-hidden": "true",
				children: icon
			}) : null,
			/* @__PURE__ */ jsxs("div", {
				className: cssClass(SelectableTile_module_css_default.content, "content"),
				children: [/* @__PURE__ */ jsxs("div", {
					className: cssClass(SelectableTile_module_css_default.headerRow, "headerRow"),
					children: [/* @__PURE__ */ jsx("span", {
						className: cssClass(SelectableTile_module_css_default.title, "title"),
						children: title
					}), badge != null ? /* @__PURE__ */ jsx("span", { children: badge }) : null]
				}), description != null && description !== "" ? /* @__PURE__ */ jsx("div", {
					className: cssClass(SelectableTile_module_css_default.description, "description"),
					children: description
				}) : null]
			}),
			extra != null ? /* @__PURE__ */ jsx("div", {
				className: cssClass(SelectableTile_module_css_default.extraSlot, "extraSlot"),
				children: extra
			}) : null
		]
	});
});
// \0dsh-ui-kit-css:src/switch/Switch.module.css.mjs
injectCss("Switch.module.css", ".dshUk-Switch-switch {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  flex: 0 0 auto;\n  box-sizing: border-box;\n  width: 36px;\n  height: 20px;\n  padding: 2px;\n  margin: 0;\n  border: 0;\n  border-radius: 9999px;\n  corner-shape: round;\n  background: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2));\n  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);\n  cursor: pointer;\n  user-select: none;\n  transition:\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Switch-switch::after {\n  content: \"\";\n  position: absolute;\n  inset: -10px -4px;\n  border-radius: 9999px;\n}\n\n.dshUk-Switch-switch:hover:not(:disabled) {\n  background: var(--dsw-alias-border-l4, var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)));\n}\n\n.dshUk-Switch-switch[aria-checked=\"true\"] {\n  background: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));\n  box-shadow: none;\n}\n\n.dshUk-Switch-switch[aria-checked=\"true\"]:hover:not(:disabled) {\n  background: var(--omnimux-accent-hover, var(--dsw-alias-button-primary-hover));\n}\n\n.dshUk-Switch-switch:focus {\n  outline: none;\n}\n\n.dshUk-Switch-switch:focus-visible {\n  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));\n  outline-offset: 2px;\n}\n\n.dshUk-Switch-switch:disabled {\n  opacity: 0.45;\n  cursor: not-allowed;\n}\n\n.dshUk-Switch-sm {\n  width: 32px;\n  height: 18px;\n  padding: 2px;\n}\n\n.dshUk-Switch-sm::after {\n  inset: -11px -4px;\n}\n\n.dshUk-Switch-thumb {\n  display: block;\n  width: 16px;\n  height: 16px;\n  border-radius: 50%;\n  corner-shape: round;\n  pointer-events: none;\n  background: var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground));\n  box-shadow: var(--dsw-elevation-soft);\n  transform: translateX(0);\n  transition:\n    transform var(--omnimux-motion-dur-spring, 320ms) var(--omnimux-motion-ease-spring, cubic-bezier(0.32, 0.72, 0, 1)),\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Switch-sm .dshUk-Switch-thumb {\n  width: 14px;\n  height: 14px;\n}\n\n.dshUk-Switch-switch[aria-checked=\"true\"] .dshUk-Switch-thumb {\n  transform: translateX(16px);\n  background: var(--omnimux-accent-on-solid, var(--dsw-alias-label-primary-foreground));\n}\n\n.dshUk-Switch-sm[aria-checked=\"true\"] .dshUk-Switch-thumb {\n  transform: translateX(14px);\n}\n\n.dshUk-Switch-switch:active:not(:disabled) .dshUk-Switch-thumb {\n  transform: scale(var(--omnimux-motion-press-scale, 0.96));\n}\n\n.dshUk-Switch-switch[aria-checked=\"true\"]:active:not(:disabled) .dshUk-Switch-thumb {\n  transform: translateX(16px) scale(var(--omnimux-motion-press-scale, 0.96));\n}\n\n.dshUk-Switch-sm[aria-checked=\"true\"]:active:not(:disabled) .dshUk-Switch-thumb {\n  transform: translateX(14px) scale(var(--omnimux-motion-press-scale, 0.96));\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-Switch-switch,\n  .dshUk-Switch-thumb {\n    transition: none;\n  }\n\n  .dshUk-Switch-switch:active:not(:disabled) .dshUk-Switch-thumb {\n    transform: translateX(0);\n  }\n\n  .dshUk-Switch-switch[aria-checked=\"true\"]:active:not(:disabled) .dshUk-Switch-thumb {\n    transform: translateX(16px);\n  }\n\n  .dshUk-Switch-sm[aria-checked=\"true\"]:active:not(:disabled) .dshUk-Switch-thumb {\n    transform: translateX(14px);\n  }\n}\n");
var Switch_module_css_default = {
	"switch": "dshUk-Switch-switch",
	"sm": "dshUk-Switch-sm",
	"thumb": "dshUk-Switch-thumb"
};
// src/switch/Switch.tsx
/**
* macOS-style capsule toggle switch driven strictly by `aria-checked`,
* `--omnimux-accent-solid`, and `--omnimux-motion-ease-spring`.
*/
const Switch = forwardRef(function Switch({ checked, onChange, disabled = false, size = "default", className, onClick, ...rest }, ref) {
	const handleClick = (event) => {
		onClick?.(event);
		if (event.defaultPrevented || disabled) return;
		onChange?.(!checked);
	};
	return /* @__PURE__ */ jsx("button", {
		...rest,
		ref,
		type: "button",
		role: "switch",
		"aria-checked": checked,
		disabled,
		onClick: handleClick,
		className: cx(cssClass(Switch_module_css_default.switch, "switch"), size === "sm" && cssClass(Switch_module_css_default.sm, "sm"), className),
		children: /* @__PURE__ */ jsx("span", {
			className: cssClass(Switch_module_css_default.thumb, "thumb"),
			"aria-hidden": "true"
		})
	});
});
// \0dsh-ui-kit-css:src/table/Table.module.css.mjs
injectCss("Table.module.css", ".dshUk-Table-table {\n  width: 100%;\n  border-collapse: collapse;\n  box-sizing: border-box;\n  font-family: inherit;\n  font-size: 13px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n  background-color: var(--dsw-alias-bg-layer-1);\n  text-align: left;\n}\n\n.dshUk-Table-bordered {\n  border: 1px solid var(--dsw-alias-border-l1);\n}\n\n.dshUk-Table-bordered th,\n.dshUk-Table-bordered td {\n  border: 1px solid var(--dsw-alias-border-l1);\n}\n\n.dshUk-Table-tableHeader {\n  background-color: var(--dsw-alias-bg-layer-2);\n}\n\n.dshUk-Table-stickyHeader .dshUk-Table-headCell {\n  position: sticky;\n  top: 0;\n  z-index: 2;\n  background-color: var(--dsw-alias-bg-layer-2);\n}\n\n.dshUk-Table-headCell {\n  padding: 10px 12px;\n  font-size: 12px;\n  font-weight: 500;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n  border-bottom: 1px solid var(--dsw-alias-border-l2);\n  user-select: none;\n  box-sizing: border-box;\n  white-space: nowrap;\n}\n\n.dshUk-Table-dense .dshUk-Table-headCell {\n  padding: 6px 8px;\n}\n\n.dshUk-Table-headCellSortable {\n  cursor: pointer;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Table-headCellSortable:hover {\n  background-color: var(--dsw-alias-interactive-bg-hover);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-Table-headCellSortable:focus-visible {\n  outline: 2px solid var(--dsw-alias-brand-primary);\n  outline-offset: -2px;\n}\n\n.dshUk-Table-headCellContent {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n}\n\n.dshUk-Table-sortIcon {\n  display: inline-grid;\n  place-items: center;\n  width: 14px;\n  height: 14px;\n  flex-shrink: 0;\n  color: var(--dsw-alias-label-tertiary);\n  transition: color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Table-sortGlyph {\n  grid-area: 1 / 1;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  transition:\n    transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Table-sortGlyphHidden {\n  opacity: 0;\n  transform: scale(0.75);\n}\n\n.dshUk-Table-sortGlyphDesc {\n  transform: rotate(180deg);\n}\n\n.dshUk-Table-sortIconActive {\n  color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-Table-tableBody {\n  background-color: var(--dsw-alias-bg-layer-1);\n}\n\n.dshUk-Table-row {\n  border-bottom: 1px solid var(--dsw-alias-border-l1);\n  transition: background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Table-row:hover {\n  background-color: var(--dsw-alias-interactive-bg-hover);\n}\n\n.dshUk-Table-rowSelected {\n  background-color: var(--dsw-alias-interactive-bg-active);\n}\n\n.dshUk-Table-rowSelected:hover {\n  background-color: var(--dsw-alias-interactive-bg-active);\n}\n\n.dshUk-Table-cell {\n  padding: 10px 12px;\n  font-size: 13px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n  box-sizing: border-box;\n  font-variant-numeric: tabular-nums;\n}\n\n.dshUk-Table-dense .dshUk-Table-cell {\n  padding: 6px 8px;\n}\n\n.dshUk-Table-alignLeft {\n  text-align: left;\n}\n\n.dshUk-Table-alignCenter {\n  text-align: center;\n}\n\n.dshUk-Table-alignRight {\n  text-align: right;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-Table-headCellSortable,\n  .dshUk-Table-sortIcon,\n  .dshUk-Table-sortGlyph,\n  .dshUk-Table-row {\n    transition: none;\n  }\n}\n");
var Table_module_css_default = {
	"table": "dshUk-Table-table",
	"bordered": "dshUk-Table-bordered",
	"tableHeader": "dshUk-Table-tableHeader",
	"stickyHeader": "dshUk-Table-stickyHeader",
	"headCell": "dshUk-Table-headCell",
	"dense": "dshUk-Table-dense",
	"headCellSortable": "dshUk-Table-headCellSortable",
	"headCellContent": "dshUk-Table-headCellContent",
	"sortIcon": "dshUk-Table-sortIcon",
	"sortGlyph": "dshUk-Table-sortGlyph",
	"sortGlyphHidden": "dshUk-Table-sortGlyphHidden",
	"sortGlyphDesc": "dshUk-Table-sortGlyphDesc",
	"sortIconActive": "dshUk-Table-sortIconActive",
	"tableBody": "dshUk-Table-tableBody",
	"row": "dshUk-Table-row",
	"rowSelected": "dshUk-Table-rowSelected",
	"cell": "dshUk-Table-cell",
	"alignLeft": "dshUk-Table-alignLeft",
	"alignCenter": "dshUk-Table-alignCenter",
	"alignRight": "dshUk-Table-alignRight"
};
// src/table/Table.tsx
const Table = forwardRef(function Table({ stickyHeader = false, bordered = false, dense = false, className, children, ...rest }, ref) {
	return /* @__PURE__ */ jsx("table", {
		...rest,
		ref,
		className: cx(cssClass(Table_module_css_default.table, "table"), stickyHeader && cssClass(Table_module_css_default.stickyHeader, "stickyHeader"), bordered && cssClass(Table_module_css_default.bordered, "bordered"), dense && cssClass(Table_module_css_default.dense, "dense"), className),
		children
	});
});
const TableHeader = forwardRef(function TableHeader({ className, children, ...rest }, ref) {
	return /* @__PURE__ */ jsx("thead", {
		...rest,
		ref,
		className: cx(cssClass(Table_module_css_default.tableHeader, "tableHeader"), className),
		children
	});
});
const TableBody = forwardRef(function TableBody({ className, children, ...rest }, ref) {
	return /* @__PURE__ */ jsx("tbody", {
		...rest,
		ref,
		className: cx(cssClass(Table_module_css_default.tableBody, "tableBody"), className),
		children
	});
});
const TableRow = forwardRef(function TableRow({ selected = false, className, children, ...rest }, ref) {
	return /* @__PURE__ */ jsx("tr", {
		...rest,
		ref,
		"aria-selected": selected || void 0,
		className: cx(cssClass(Table_module_css_default.row, "row"), selected && cssClass(Table_module_css_default.rowSelected, "rowSelected"), className),
		children
	});
});
const ALIGN_CLASS = {
	left: cssClass(Table_module_css_default.alignLeft, "alignLeft"),
	center: cssClass(Table_module_css_default.alignCenter, "alignCenter"),
	right: cssClass(Table_module_css_default.alignRight, "alignRight")
};
const TableCell = forwardRef(function TableCell({ align = "left", className, children, ...rest }, ref) {
	return /* @__PURE__ */ jsx("td", {
		...rest,
		ref,
		className: cx(cssClass(Table_module_css_default.cell, "cell"), ALIGN_CLASS[align], className),
		children
	});
});
const TableHead = forwardRef(function TableHead({ align = "left", sortable = false, sortDirection = null, className, children, onClick, onKeyDown, tabIndex, ...rest }, ref) {
	const ariaSort = sortDirection === "asc" ? "ascending" : sortDirection === "desc" ? "descending" : sortable ? "none" : void 0;
	const handleKeyDown = (e) => {
		onKeyDown?.(e);
		if (e.defaultPrevented) return;
		if (sortable && onClick && (e.key === "Enter" || e.key === " ")) {
			e.preventDefault();
			e.currentTarget.click();
		}
	};
	return /* @__PURE__ */ jsx("th", {
		...rest,
		ref,
		"aria-sort": ariaSort,
		tabIndex: tabIndex ?? (sortable && onClick ? 0 : void 0),
		onClick,
		onKeyDown: onKeyDown || sortable && onClick ? handleKeyDown : void 0,
		className: cx(cssClass(Table_module_css_default.headCell, "headCell"), sortable && cssClass(Table_module_css_default.headCellSortable, "headCellSortable"), ALIGN_CLASS[align], className),
		children: /* @__PURE__ */ jsxs("div", {
			className: cssClass(Table_module_css_default.headCellContent, "headCellContent"),
			children: [/* @__PURE__ */ jsx("span", { children }), sortable ? /* @__PURE__ */ jsxs("span", {
				className: cx(cssClass(Table_module_css_default.sortIcon, "sortIcon"), sortDirection !== null && cssClass(Table_module_css_default.sortIconActive, "sortIconActive")),
				"aria-hidden": "true",
				children: [/* @__PURE__ */ jsx("span", {
					className: cx(cssClass(Table_module_css_default.sortGlyph, "sortGlyph"), sortDirection !== null && cssClass(Table_module_css_default.sortGlyphHidden, "sortGlyphHidden")),
					children: /* @__PURE__ */ jsx("svg", {
						width: "10",
						height: "10",
						viewBox: "0 0 10 10",
						fill: "currentColor",
						opacity: "0.4",
						children: /* @__PURE__ */ jsx("path", { d: "M5 2L7.5 5H2.5L5 2ZM5 8L2.5 5H7.5L5 8Z" })
					})
				}), /* @__PURE__ */ jsx("span", {
					className: cx(cssClass(Table_module_css_default.sortGlyph, "sortGlyph"), sortDirection === null && cssClass(Table_module_css_default.sortGlyphHidden, "sortGlyphHidden"), sortDirection === "desc" && cssClass(Table_module_css_default.sortGlyphDesc, "sortGlyphDesc")),
					children: /* @__PURE__ */ jsx("svg", {
						width: "10",
						height: "10",
						viewBox: "0 0 10 10",
						fill: "currentColor",
						children: /* @__PURE__ */ jsx("path", { d: "M5 2L8.5 7H1.5L5 2Z" })
					})
				})]
			}) : null]
		})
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
const TITLE_CLASS$1 = cssClass(EmptyState_module_css_default.title, "title");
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
				className: TITLE_CLASS$1,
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
// \0dsh-ui-kit-css:src/table/DataTable.module.css.mjs
injectCss("DataTable.module.css", ".dshUk-DataTable-tableWrap {\n  position: relative;\n  width: 100%;\n  box-sizing: border-box;\n  background-color: var(--dsw-alias-bg-layer-1);\n  border: 1px solid var(--dsw-alias-border-l1);\n  border-radius: 8px;\n  overflow: hidden;\n}\n\n/* Horizontal scroll indicators via pseudo-elements */\n.dshUk-DataTable-tableWrap::before {\n  content: \"\";\n  position: absolute;\n  top: 0;\n  bottom: 0;\n  left: 0;\n  width: 16px;\n  background: linear-gradient(90deg, var(--dsw-alias-border-l2), transparent);\n  opacity: 0;\n  pointer-events: none;\n  z-index: 3;\n  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DataTable-tableWrap::after {\n  content: \"\";\n  position: absolute;\n  top: 0;\n  bottom: 0;\n  right: 0;\n  width: 16px;\n  background: linear-gradient(270deg, var(--dsw-alias-border-l2), transparent);\n  opacity: 0;\n  pointer-events: none;\n  z-index: 3;\n  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DataTable-hasScrollLeft::before {\n  opacity: 1;\n}\n\n.dshUk-DataTable-hasScrollRight::after {\n  opacity: 1;\n}\n\n.dshUk-DataTable-scrollContainer {\n  width: 100%;\n  overflow-x: auto;\n  box-sizing: border-box;\n}\n\n.dshUk-DataTable-clickableRow {\n  cursor: pointer;\n}\n\n.dshUk-DataTable-clickableRow:focus-visible {\n  outline: 2px solid var(--dsw-alias-brand-primary);\n  outline-offset: -2px;\n}\n\n/* Custom accessible checkbox/radio indicator for table rows */\n.dshUk-DataTable-selectCell {\n  width: 40px;\n  min-width: 40px;\n  max-width: 40px;\n  text-align: center;\n  padding: 10px 8px;\n  vertical-align: middle;\n}\n\n.dshUk-DataTable-checkboxIndicator {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 16px;\n  height: 16px;\n  border: 1px solid var(--dsw-alias-border-l3);\n  border-radius: 4px;\n  background-color: var(--dsw-alias-bg-layer-2);\n  cursor: pointer;\n  box-sizing: border-box;\n  transition:\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DataTable-radioIndicator {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 16px;\n  height: 16px;\n  border: 1px solid var(--dsw-alias-border-l3);\n  border-radius: 9999px;\n  background-color: var(--dsw-alias-bg-layer-2);\n  cursor: pointer;\n  box-sizing: border-box;\n  transition:\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DataTable-checkboxIndicator:focus-visible,\n.dshUk-DataTable-radioIndicator:focus-visible {\n  outline: 2px solid var(--dsw-alias-brand-primary);\n  outline-offset: 1px;\n}\n\n.dshUk-DataTable-checkboxSelected,\n.dshUk-DataTable-radioSelected {\n  background-color: var(--dsw-alias-brand-primary);\n  border-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-DataTable-checkboxIndeterminate {\n  background-color: var(--dsw-alias-brand-primary);\n  border-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-DataTable-checkmark {\n  width: 10px;\n  height: 10px;\n  stroke: var(--dsw-alias-label-primary-foreground);\n  stroke-width: 2;\n  fill: none;\n  stroke-linecap: round;\n  stroke-linejoin: round;\n}\n\n.dshUk-DataTable-checkmark path {\n  stroke-dasharray: 14;\n  stroke-dashoffset: 14;\n  transition: stroke-dashoffset var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DataTable-checkboxSelected .dshUk-DataTable-checkmark path {\n  stroke-dashoffset: 0;\n}\n\n.dshUk-DataTable-minusMark {\n  width: 8px;\n  height: 2px;\n  background-color: var(--dsw-alias-label-primary-foreground);\n  border-radius: 1px;\n}\n\n.dshUk-DataTable-radioDot {\n  width: 6px;\n  height: 6px;\n  border-radius: 9999px;\n  background-color: var(--dsw-alias-label-primary-foreground);\n  transform: scale(0);\n  opacity: 0;\n  transition:\n    transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    opacity var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-DataTable-radioSelected .dshUk-DataTable-radioDot {\n  transform: scale(1);\n  opacity: 1;\n}\n\n/* Empty container */\n.dshUk-DataTable-emptyContainer {\n  padding: 32px 16px;\n  text-align: center;\n}\n\n/* Skeleton loader */\n.dshUk-DataTable-skeletonRow td {\n  padding: 12px;\n}\n\n.dshUk-DataTable-skeletonBar {\n  height: 14px;\n  border-radius: 4px;\n  background: var(--dsw-alias-bg-layer-2);\n  animation: pulse 1.5s ease-in-out infinite;\n}\n\n@keyframes pulse {\n  0% {\n    opacity: 0.5;\n  }\n  50% {\n    opacity: 0.9;\n  }\n  100% {\n    opacity: 0.5;\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-DataTable-tableWrap::before,\n  .dshUk-DataTable-tableWrap::after,\n  .dshUk-DataTable-checkboxIndicator,\n  .dshUk-DataTable-radioIndicator,\n  .dshUk-DataTable-checkmark path,\n  .dshUk-DataTable-radioDot {\n    transition: none;\n  }\n\n  .dshUk-DataTable-skeletonBar {\n    animation: none;\n    opacity: 0.7;\n  }\n}\n");
var DataTable_module_css_default = {
	"tableWrap": "dshUk-DataTable-tableWrap",
	"hasScrollLeft": "dshUk-DataTable-hasScrollLeft",
	"hasScrollRight": "dshUk-DataTable-hasScrollRight",
	"scrollContainer": "dshUk-DataTable-scrollContainer",
	"clickableRow": "dshUk-DataTable-clickableRow",
	"selectCell": "dshUk-DataTable-selectCell",
	"checkboxIndicator": "dshUk-DataTable-checkboxIndicator",
	"radioIndicator": "dshUk-DataTable-radioIndicator",
	"checkboxSelected": "dshUk-DataTable-checkboxSelected",
	"radioSelected": "dshUk-DataTable-radioSelected",
	"checkboxIndeterminate": "dshUk-DataTable-checkboxIndeterminate",
	"checkmark": "dshUk-DataTable-checkmark",
	"minusMark": "dshUk-DataTable-minusMark",
	"radioDot": "dshUk-DataTable-radioDot",
	"emptyContainer": "dshUk-DataTable-emptyContainer",
	"skeletonRow": "dshUk-DataTable-skeletonRow",
	"skeletonBar": "dshUk-DataTable-skeletonBar"
};
// src/table/DataTable.tsx
const CHECKMARK_PATH$1 = "M2 5.5 L4.5 8 L8.5 2.5";
/**
* Generic declarative high-level data table with sorting, multi-selection,
* horizontal scroll indicators, and EmptyState integration.
*/
function DataTable({ data, columns, rowKey, selectedRowKeys = [], onSelectionChange, selectionMode = "none", sortKey = null, sortDirection = null, onSortChange, loading = false, emptyContent, emptyTitle, selectAllLabel, selectRowLabel, stickyHeader = false, scrollX = true, className, rowClassName, onRowClick }) {
	const isEn = resolveKitLocale() === "en";
	const emptyTitleText = emptyTitle ?? (isEn ? "No data" : "暂无数据");
	const selectAllAriaLabel = selectAllLabel ?? (isEn ? "Select all rows" : "全选所有行");
	const selectRowAriaLabel = selectRowLabel ?? ((rowIndex) => isEn ? `Select row ${rowIndex + 1}` : `选择第 ${rowIndex + 1} 行`);
	const scrollContainerRef = useRef(null);
	const [hasScrollLeft, setHasScrollLeft] = useState(false);
	const [hasScrollRight, setHasScrollRight] = useState(false);
	const getRowKey = useCallback((row) => {
		if (typeof rowKey === "function") return rowKey(row);
		return String(row[rowKey]);
	}, [rowKey]);
	const updateScrollShadows = useCallback(() => {
		const el = scrollContainerRef.current;
		if (!el || !scrollX) return;
		if (!(el.scrollWidth > el.clientWidth + 2)) {
			setHasScrollLeft(false);
			setHasScrollRight(false);
			return;
		}
		setHasScrollLeft(el.scrollLeft > 2);
		setHasScrollRight(el.scrollLeft < el.scrollWidth - el.clientWidth - 2);
	}, [scrollX]);
	useEffect(() => {
		updateScrollShadows();
		const el = scrollContainerRef.current;
		if (!el) return;
		el.addEventListener("scroll", updateScrollShadows, { passive: true });
		let observer = null;
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver(() => updateScrollShadows());
			observer.observe(el);
		}
		return () => {
			el.removeEventListener("scroll", updateScrollShadows);
			observer?.disconnect();
		};
	}, [
		updateScrollShadows,
		data,
		columns
	]);
	const selectedKeySet = useMemo(() => new Set(selectedRowKeys), [selectedRowKeys]);
	const isAllSelected = useMemo(() => {
		if (data.length === 0) return false;
		return data.every((row) => selectedKeySet.has(getRowKey(row)));
	}, [
		data,
		getRowKey,
		selectedKeySet
	]);
	const isPartiallySelected = useMemo(() => {
		if (isAllSelected || data.length === 0) return false;
		return data.some((row) => selectedKeySet.has(getRowKey(row)));
	}, [
		data,
		getRowKey,
		isAllSelected,
		selectedKeySet
	]);
	const toggleSort = (colId) => {
		if (!onSortChange) return;
		if (sortKey !== colId) {
			onSortChange(colId, "desc");
			return;
		}
		if (sortDirection === "desc") onSortChange(colId, "asc");
		else if (sortDirection === "asc") onSortChange(null, null);
		else onSortChange(colId, "desc");
	};
	const handleSelectAll = (e) => {
		e?.stopPropagation();
		if (!onSelectionChange) return;
		if (isAllSelected) onSelectionChange([], []);
		else onSelectionChange(data.map(getRowKey), [...data]);
	};
	const handleRowSelect = (row, key, e) => {
		e?.stopPropagation();
		if (!onSelectionChange) return;
		if (selectionMode === "single") {
			if (selectedKeySet.has(key)) onSelectionChange([], []);
			else onSelectionChange([key], [row]);
			return;
		}
		if (selectionMode === "multiple") {
			const nextKeys = new Set(selectedKeySet);
			if (nextKeys.has(key)) nextKeys.delete(key);
			else nextKeys.add(key);
			onSelectionChange(Array.from(nextKeys), data.filter((r) => nextKeys.has(getRowKey(r))));
		}
	};
	const getCellValue = (row, column) => {
		if (column.accessorFn) return column.accessorFn(row);
		if (column.accessorKey) return row[column.accessorKey];
	};
	const showSelection = selectionMode === "single" || selectionMode === "multiple";
	return /* @__PURE__ */ jsx("div", {
		className: cx(cssClass(DataTable_module_css_default.tableWrap, "tableWrap"), scrollX && hasScrollLeft && cssClass(DataTable_module_css_default.hasScrollLeft, "hasScrollLeft"), scrollX && hasScrollRight && cssClass(DataTable_module_css_default.hasScrollRight, "hasScrollRight"), className),
		children: /* @__PURE__ */ jsx("div", {
			ref: scrollContainerRef,
			className: cssClass(DataTable_module_css_default.scrollContainer, "scrollContainer"),
			children: /* @__PURE__ */ jsxs(Table, {
				stickyHeader,
				children: [/* @__PURE__ */ jsx(TableHeader, { children: /* @__PURE__ */ jsxs(TableRow, { children: [showSelection ? /* @__PURE__ */ jsx(TableHead, {
					className: cssClass(DataTable_module_css_default.selectCell, "selectCell"),
					children: selectionMode === "multiple" ? /* @__PURE__ */ jsx("span", {
						role: "checkbox",
						"aria-checked": isAllSelected ? "true" : isPartiallySelected ? "mixed" : "false",
						"aria-label": selectAllAriaLabel,
						tabIndex: 0,
						className: cx(cssClass(DataTable_module_css_default.checkboxIndicator, "checkboxIndicator"), isAllSelected && cssClass(DataTable_module_css_default.checkboxSelected, "checkboxSelected"), isPartiallySelected && cssClass(DataTable_module_css_default.checkboxIndeterminate, "checkboxIndeterminate")),
						onClick: (e) => handleSelectAll(e),
						onKeyDown: (e) => {
							if (e.key === " " || e.key === "Enter") {
								e.preventDefault();
								handleSelectAll(e);
							}
						},
						children: isPartiallySelected ? /* @__PURE__ */ jsx("span", { className: cssClass(DataTable_module_css_default.minusMark, "minusMark") }) : /* @__PURE__ */ jsx("svg", {
							viewBox: "0 0 11 11",
							className: cssClass(DataTable_module_css_default.checkmark, "checkmark"),
							children: /* @__PURE__ */ jsx("path", { d: CHECKMARK_PATH$1 })
						})
					}) : null
				}) : null, columns.map((column) => {
					const colSortDir = sortKey === column.id ? sortDirection : null;
					const headerContent = typeof column.header === "function" ? column.header({
						column,
						sortDirection: colSortDir,
						toggleSort: () => toggleSort(column.id)
					}) : column.header;
					return /* @__PURE__ */ jsx(TableHead, {
						align: column.align,
						sortable: column.sortable,
						sortDirection: colSortDir,
						style: {
							width: column.width,
							minWidth: column.minWidth
						},
						onClick: column.sortable ? () => toggleSort(column.id) : void 0,
						children: headerContent
					}, column.id);
				})] }) }), /* @__PURE__ */ jsx(TableBody, { children: loading ? [
					0,
					1,
					2
				].map((idx) => /* @__PURE__ */ jsxs(TableRow, {
					className: cssClass(DataTable_module_css_default.skeletonRow, "skeletonRow"),
					children: [showSelection ? /* @__PURE__ */ jsx(TableCell, {}) : null, columns.map((col) => /* @__PURE__ */ jsx(TableCell, { children: /* @__PURE__ */ jsx("div", { className: cssClass(DataTable_module_css_default.skeletonBar, "skeletonBar") }) }, col.id))]
				}, `skeleton-${idx}`)) : data.length === 0 ? /* @__PURE__ */ jsx(TableRow, { children: /* @__PURE__ */ jsx(TableCell, {
					colSpan: columns.length + (showSelection ? 1 : 0),
					className: cssClass(DataTable_module_css_default.emptyContainer, "emptyContainer"),
					children: emptyContent ?? /* @__PURE__ */ jsx(EmptyState, { title: emptyTitleText })
				}) }) : data.map((row, rowIndex) => {
					const key = getRowKey(row);
					const isSelected = selectedKeySet.has(key);
					const customRowClass = typeof rowClassName === "function" ? rowClassName(row, rowIndex) : rowClassName;
					return /* @__PURE__ */ jsxs(TableRow, {
						selected: isSelected,
						tabIndex: onRowClick ? 0 : void 0,
						className: cx(onRowClick && cssClass(DataTable_module_css_default.clickableRow, "clickableRow"), customRowClass),
						onClick: () => onRowClick?.(row, rowIndex),
						onKeyDown: onRowClick ? (e) => {
							if (e.target !== e.currentTarget) return;
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								onRowClick(row, rowIndex);
							}
						} : void 0,
						children: [showSelection ? /* @__PURE__ */ jsx(TableCell, {
							className: cssClass(DataTable_module_css_default.selectCell, "selectCell"),
							children: /* @__PURE__ */ jsx("span", {
								role: selectionMode === "single" ? "radio" : "checkbox",
								"aria-checked": isSelected,
								"aria-label": selectRowAriaLabel(rowIndex),
								tabIndex: 0,
								className: cx(selectionMode === "single" ? cssClass(DataTable_module_css_default.radioIndicator, "radioIndicator") : cssClass(DataTable_module_css_default.checkboxIndicator, "checkboxIndicator"), isSelected && (selectionMode === "single" ? cssClass(DataTable_module_css_default.radioSelected, "radioSelected") : cssClass(DataTable_module_css_default.checkboxSelected, "checkboxSelected"))),
								onClick: (e) => handleRowSelect(row, key, e),
								onKeyDown: (e) => {
									if (e.key === " " || e.key === "Enter") {
										e.preventDefault();
										handleRowSelect(row, key, e);
									}
								},
								children: selectionMode === "single" ? /* @__PURE__ */ jsx("span", { className: cssClass(DataTable_module_css_default.radioDot, "radioDot") }) : /* @__PURE__ */ jsx("svg", {
									viewBox: "0 0 11 11",
									className: cssClass(DataTable_module_css_default.checkmark, "checkmark"),
									children: /* @__PURE__ */ jsx("path", { d: CHECKMARK_PATH$1 })
								})
							})
						}) : null, columns.map((column) => {
							const value = getCellValue(row, column);
							const renderedCell = column.cell ? column.cell({
								row,
								rowIndex,
								column,
								value
							}) : value;
							return /* @__PURE__ */ jsx(TableCell, {
								align: column.align,
								style: {
									width: column.width,
									minWidth: column.minWidth
								},
								children: renderedCell
							}, column.id);
						})]
					}, key);
				}) })]
			})
		})
	});
}
// \0dsh-ui-kit-css:src/card/MediaCard.module.css.mjs
injectCss("MediaCard.module.css", ".dshUk-MediaCard-card {\n  display: flex;\n  flex-direction: column;\n  box-sizing: border-box;\n  width: 100%;\n  border: 1px solid var(--dsw-alias-border-l1);\n  border-radius: 8px;\n  background-color: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1));\n  color: var(--dsw-alias-label-primary);\n  overflow: hidden;\n  user-select: none;\n  cursor: pointer;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    box-shadow var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-MediaCard-card:hover:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading) {\n  border-color: var(--dsw-alias-border-l3);\n  background-color: var(--dsw-alias-card-fill-hover);\n}\n\n.dshUk-MediaCard-card:active:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading) {\n  transform: scale(var(--omnimux-motion-press-scale-subtle, 0.985));\n}\n\n.dshUk-MediaCard-card:focus {\n  outline: none;\n}\n\n.dshUk-MediaCard-card:focus-visible {\n  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-brand-primary));\n  outline-offset: 2px;\n}\n\n.dshUk-MediaCard-selected {\n  border-color: var(--dsw-alias-brand-primary);\n  box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary);\n  background-color: var(--dsw-alias-interactive-bg-active);\n}\n\n.dshUk-MediaCard-disabled {\n  cursor: not-allowed;\n  opacity: 0.45;\n}\n\n.dshUk-MediaCard-loading {\n  cursor: wait;\n  opacity: 0.8;\n}\n\n/* Media cover wrapper */\n.dshUk-MediaCard-coverWrapper {\n  position: relative;\n  width: 100%;\n  overflow: hidden;\n  background-color: var(--dsw-alias-bg-layer-2);\n}\n\n.dshUk-MediaCard-aspect16x9 {\n  aspect-ratio: 16 / 9;\n}\n\n.dshUk-MediaCard-aspect4x3 {\n  aspect-ratio: 4 / 3;\n}\n\n.dshUk-MediaCard-aspect1x1 {\n  aspect-ratio: 1 / 1;\n}\n\n.dshUk-MediaCard-aspect9x16 {\n  aspect-ratio: 9 / 16;\n}\n\n.dshUk-MediaCard-aspect16x10 {\n  aspect-ratio: 16 / 10;\n}\n\n.dshUk-MediaCard-coverImage {\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n  display: block;\n  transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-MediaCard-card:hover:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading) .dshUk-MediaCard-coverImage {\n  transform: scale(1.03);\n}\n\n.dshUk-MediaCard-coverPlaceholder {\n  width: 100%;\n  height: 100%;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dshUk-MediaCard-badgeSlot {\n  position: absolute;\n  top: 8px;\n  right: 8px;\n  z-index: 2;\n  pointer-events: none;\n}\n\n/* Hover overlay actions */\n.dshUk-MediaCard-actionsOverlay {\n  position: absolute;\n  bottom: 8px;\n  right: 8px;\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  padding: 4px 6px;\n  border-radius: 6px;\n  background-color: var(--dsw-alias-bg-layer-1);\n  border: 1px solid var(--dsw-alias-border-l2);\n  opacity: 0;\n  transform: translateY(4px);\n  pointer-events: none;\n  transition:\n    opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n  z-index: 3;\n}\n\n.dshUk-MediaCard-card:hover:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading) .dshUk-MediaCard-actionsOverlay,\n.dshUk-MediaCard-card:focus-within .dshUk-MediaCard-actionsOverlay {\n  opacity: 1;\n  transform: translateY(0);\n  pointer-events: auto;\n}\n\n/* Body */\n.dshUk-MediaCard-body {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  padding: 10px 12px 12px;\n  flex: 1;\n}\n\n.dshUk-MediaCard-title {\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dshUk-MediaCard-subtitle {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dshUk-MediaCard-footer {\n  margin-top: auto;\n  padding-top: 8px;\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-tertiary);\n  border-top: 1px solid var(--dsw-alias-border-l1);\n}\n\n/* Frameless matte tray variant (aligned with Asset Library cards, concentric 20px = 12px + 8px) */\n.dshUk-MediaCard-card.dshUk-MediaCard-tray {\n  border: none;\n  border-radius: var(--dsw-radius-xl, 20px);\n  overflow: visible;\n  background-color: transparent;\n  box-shadow: none;\n  gap: 8px;\n  min-width: 0;\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray:hover:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading),\n.dshUk-MediaCard-card.dshUk-MediaCard-tray:focus-within:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading),\n.dshUk-MediaCard-card.dshUk-MediaCard-tray.dshUk-MediaCard-selected {\n  border: none;\n  border-color: transparent;\n  box-shadow: none;\n  background-color: transparent;\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray:active:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading) {\n  transform: none;\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray .dshUk-MediaCard-coverWrapper {\n  padding: 8px;\n  box-sizing: border-box;\n  border-radius: var(--dsw-radius-xl, 20px);\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  background-color: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-1));\n  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1);\n  transition: box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray:hover:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading) .dshUk-MediaCard-coverWrapper,\n.dshUk-MediaCard-card.dshUk-MediaCard-tray:focus-within:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading) .dshUk-MediaCard-coverWrapper {\n  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3);\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray.dshUk-MediaCard-selected .dshUk-MediaCard-coverWrapper {\n  box-shadow: inset 0 0 0 2px var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray .dshUk-MediaCard-coverImage {\n  max-width: 100%;\n  max-height: 100%;\n  width: auto;\n  height: auto;\n  object-fit: contain;\n  object-position: center;\n  border-radius: var(--dsw-radius-md, 12px);\n  outline: 1px solid var(--dsw-alias-border-l1);\n  outline-offset: -1px;\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray:hover:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading) .dshUk-MediaCard-coverImage {\n  transform: scale(1.015);\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray .dshUk-MediaCard-badgeSlot {\n  top: 10px;\n  right: 10px;\n  display: flex;\n  align-items: center;\n  gap: 6px;\n}\n\n.dshUk-MediaCard-cornerActions {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  pointer-events: auto;\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray .dshUk-MediaCard-body {\n  padding: 0 2px;\n  gap: 2px;\n  background-color: transparent;\n  flex: 0 0 auto;\n}\n\n.dshUk-MediaCard-titleRow {\n  display: flex;\n  align-items: center;\n  gap: 4px;\n  min-width: 0;\n  min-height: 24px;\n}\n\n.dshUk-MediaCard-titleRow .dshUk-MediaCard-title {\n  flex: 1 1 auto;\n  min-width: 0;\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray .dshUk-MediaCard-title {\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 20px;\n}\n\n.dshUk-MediaCard-titleActions {\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n}\n\n.dshUk-MediaCard-card.dshUk-MediaCard-tray .dshUk-MediaCard-subtitle {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-tertiary);\n  font-variant-numeric: tabular-nums;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-MediaCard-card,\n  .dshUk-MediaCard-card.dshUk-MediaCard-tray .dshUk-MediaCard-coverWrapper,\n  .dshUk-MediaCard-coverImage,\n  .dshUk-MediaCard-actionsOverlay {\n    transition: none;\n  }\n\n  .dshUk-MediaCard-card:active:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading),\n  .dshUk-MediaCard-card:hover:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading) .dshUk-MediaCard-coverImage,\n  .dshUk-MediaCard-card.dshUk-MediaCard-tray:hover:not(.dshUk-MediaCard-disabled):not(.dshUk-MediaCard-loading) .dshUk-MediaCard-coverImage {\n    transform: none;\n  }\n}\n");
var MediaCard_module_css_default = {
	"card": "dshUk-MediaCard-card",
	"disabled": "dshUk-MediaCard-disabled",
	"loading": "dshUk-MediaCard-loading",
	"selected": "dshUk-MediaCard-selected",
	"coverWrapper": "dshUk-MediaCard-coverWrapper",
	"aspect16x9": "dshUk-MediaCard-aspect16x9",
	"aspect4x3": "dshUk-MediaCard-aspect4x3",
	"aspect1x1": "dshUk-MediaCard-aspect1x1",
	"aspect9x16": "dshUk-MediaCard-aspect9x16",
	"aspect16x10": "dshUk-MediaCard-aspect16x10",
	"coverImage": "dshUk-MediaCard-coverImage",
	"coverPlaceholder": "dshUk-MediaCard-coverPlaceholder",
	"badgeSlot": "dshUk-MediaCard-badgeSlot",
	"actionsOverlay": "dshUk-MediaCard-actionsOverlay",
	"body": "dshUk-MediaCard-body",
	"title": "dshUk-MediaCard-title",
	"subtitle": "dshUk-MediaCard-subtitle",
	"footer": "dshUk-MediaCard-footer",
	"tray": "dshUk-MediaCard-tray",
	"cornerActions": "dshUk-MediaCard-cornerActions",
	"titleRow": "dshUk-MediaCard-titleRow",
	"titleActions": "dshUk-MediaCard-titleActions"
};
// src/card/MediaCard.tsx
const ASPECT_CLASS = {
	"16:9": cssClass(MediaCard_module_css_default.aspect16x9, "aspect16x9"),
	"4:3": cssClass(MediaCard_module_css_default.aspect4x3, "aspect4x3"),
	"1:1": cssClass(MediaCard_module_css_default.aspect1x1, "aspect1x1"),
	"9:16": cssClass(MediaCard_module_css_default.aspect9x16, "aspect9x16"),
	"16:10": cssClass(MediaCard_module_css_default.aspect16x10, "aspect16x10")
};
/**
* Media display card with aspect ratio constraints, top-right badge,
* hover actions overlay, optional tray presentation, and footer metadata slot.
*/
const MediaCard = forwardRef(function MediaCard({ title, coverUrl, coverNode, aspectRatio = "16:9", variant = "boxed", subtitle, badge, cornerActions, titleActions, footer, actions, selected = false, disabled = false, loading = false, onClick, className, ...rest }, ref) {
	const isInteractive = !disabled && !loading && Boolean(onClick);
	const isNestedAction = (target) => Boolean(target?.closest?.(`.${cssClass(MediaCard_module_css_default.actionsOverlay, "actionsOverlay")}`) || target?.closest?.(`.${cssClass(MediaCard_module_css_default.titleActions, "titleActions")}`) || target?.closest?.(`.${cssClass(MediaCard_module_css_default.cornerActions, "cornerActions")}`));
	const handleClick = (e) => {
		if (isNestedAction(e.target)) return;
		if (!disabled && !loading) onClick?.();
	};
	const handleKeyDown = (e) => {
		if (isNestedAction(e.target)) return;
		if (isInteractive && (e.key === " " || e.key === "Enter")) {
			e.preventDefault();
			onClick?.();
		}
	};
	return /* @__PURE__ */ jsxs("div", {
		...rest,
		ref,
		role: isInteractive ? "button" : void 0,
		tabIndex: isInteractive ? 0 : void 0,
		"aria-disabled": disabled || loading || void 0,
		"aria-selected": selected || void 0,
		onClick: handleClick,
		onKeyDown: handleKeyDown,
		className: cx(cssClass(MediaCard_module_css_default.card, "card"), variant === "tray" && cssClass(MediaCard_module_css_default.tray, "tray"), selected && cssClass(MediaCard_module_css_default.selected, "selected"), disabled && cssClass(MediaCard_module_css_default.disabled, "disabled"), loading && cssClass(MediaCard_module_css_default.loading, "loading"), className),
		children: [/* @__PURE__ */ jsxs("div", {
			className: cx(cssClass(MediaCard_module_css_default.coverWrapper, "coverWrapper"), ASPECT_CLASS[aspectRatio]),
			children: [
				coverNode != null ? coverNode : coverUrl ? /* @__PURE__ */ jsx("img", {
					src: coverUrl,
					alt: "",
					className: cssClass(MediaCard_module_css_default.coverImage, "coverImage"),
					loading: "lazy"
				}) : /* @__PURE__ */ jsx("div", {
					className: cssClass(MediaCard_module_css_default.coverPlaceholder, "coverPlaceholder"),
					children: /* @__PURE__ */ jsxs("svg", {
						width: "24",
						height: "24",
						viewBox: "0 0 24 24",
						fill: "none",
						stroke: "currentColor",
						strokeWidth: "1.5",
						children: [
							/* @__PURE__ */ jsx("rect", {
								x: "3",
								y: "3",
								width: "18",
								height: "18",
								rx: "2"
							}),
							/* @__PURE__ */ jsx("circle", {
								cx: "8.5",
								cy: "8.5",
								r: "1.5"
							}),
							/* @__PURE__ */ jsx("path", { d: "M21 15l-5-5L5 21" })
						]
					})
				}),
				badge != null || cornerActions != null ? /* @__PURE__ */ jsxs("div", {
					className: cssClass(MediaCard_module_css_default.badgeSlot, "badgeSlot"),
					children: [cornerActions != null ? /* @__PURE__ */ jsx("div", {
						className: cssClass(MediaCard_module_css_default.cornerActions, "cornerActions"),
						onClick: (e) => e.stopPropagation(),
						onKeyDown: (e) => {
							if (e.key === "Enter" || e.key === " ") e.stopPropagation();
						},
						children: cornerActions
					}) : null, badge]
				}) : null,
				actions != null ? /* @__PURE__ */ jsx("div", {
					className: cssClass(MediaCard_module_css_default.actionsOverlay, "actionsOverlay"),
					onClick: (e) => e.stopPropagation(),
					children: actions
				}) : null
			]
		}), /* @__PURE__ */ jsxs("div", {
			className: cssClass(MediaCard_module_css_default.body, "body"),
			children: [
				titleActions != null ? /* @__PURE__ */ jsxs("div", {
					className: cssClass(MediaCard_module_css_default.titleRow, "titleRow"),
					children: [/* @__PURE__ */ jsx("div", {
						className: cssClass(MediaCard_module_css_default.title, "title"),
						children: title
					}), /* @__PURE__ */ jsx("div", {
						className: cssClass(MediaCard_module_css_default.titleActions, "titleActions"),
						onClick: (e) => e.stopPropagation(),
						onKeyDown: (e) => {
							if (e.key === "Enter" || e.key === " ") e.stopPropagation();
						},
						children: titleActions
					})]
				}) : /* @__PURE__ */ jsx("div", {
					className: cssClass(MediaCard_module_css_default.title, "title"),
					children: title
				}),
				subtitle != null && subtitle !== "" ? /* @__PURE__ */ jsx("div", {
					className: cssClass(MediaCard_module_css_default.subtitle, "subtitle"),
					children: subtitle
				}) : null,
				footer != null ? /* @__PURE__ */ jsx("div", {
					className: cssClass(MediaCard_module_css_default.footer, "footer"),
					children: footer
				}) : null
			]
		})]
	});
});
// \0dsh-ui-kit-css:src/card/CardGrid.module.css.mjs
injectCss("CardGrid.module.css", ".dshUk-CardGrid-grid {\n  display: grid;\n  grid-template-columns: repeat(\n    auto-fill,\n    minmax(var(--card-grid-min-width, 220px), 1fr)\n  );\n  gap: var(--card-grid-gap, 16px);\n  width: 100%;\n  box-sizing: border-box;\n}\n");
var CardGrid_module_css_default = { "grid": "dshUk-CardGrid-grid" };
// src/card/CardGrid.tsx
/**
* Responsive fluid card grid container for MediaCard and other card items.
*/
const CardGrid = forwardRef(function CardGrid({ children, minItemWidth = "220px", gap = "16px", maxColumns, className, style, ...rest }, ref) {
	const minWidthValue = typeof minItemWidth === "number" ? `${minItemWidth}px` : minItemWidth;
	const gapValue = typeof gap === "number" ? `${gap}px` : gap;
	const customStyle = {
		...style,
		["--card-grid-min-width"]: minWidthValue,
		["--card-grid-gap"]: gapValue,
		...maxColumns ? { gridTemplateColumns: `repeat(auto-fill, minmax(max(${minWidthValue}, calc((100% - (${gapValue} * ${maxColumns - 1})) / ${maxColumns})), 1fr))` } : {}
	};
	return /* @__PURE__ */ jsx("div", {
		...rest,
		ref,
		style: customStyle,
		className: cx(cssClass(CardGrid_module_css_default.grid, "grid"), className),
		children
	});
});
// src/internal/a11y.ts
const FOCUSABLE_SELECTOR = [
	"a[href]",
	"area[href]",
	"input:not([disabled]):not([type='hidden'])",
	"select:not([disabled])",
	"textarea:not([disabled])",
	"button:not([disabled]):not([aria-disabled='true'])",
	"iframe",
	"object",
	"embed",
	"[contenteditable]",
	"[tabindex]:not([tabindex='-1'])"
].join(", ");
/**
* Returns all currently focusable elements within a container element.
*/
function getFocusableElements(container) {
	const nodes = container.querySelectorAll(FOCUSABLE_SELECTOR);
	const elements = [];
	for (let i = 0; i < nodes.length; i++) {
		const node = nodes[i];
		if (node && node.offsetParent !== null && !node.hasAttribute("disabled")) elements.push(node);
	}
	return elements;
}
/**
* Traps Tab and Shift+Tab key navigation within the given container element.
*/
function trapFocus(container, event) {
	if (event.key !== "Tab") return;
	const focusable = getFocusableElements(container);
	if (focusable.length === 0) {
		event.preventDefault();
		return;
	}
	const first = focusable[0];
	const last = focusable[focusable.length - 1];
	if (!first || !last) return;
	if (event.shiftKey) {
		if (document.activeElement === first || !container.contains(document.activeElement)) {
			event.preventDefault();
			last.focus();
		}
	} else if (document.activeElement === last || !container.contains(document.activeElement)) {
		event.preventDefault();
		first.focus();
	}
}
/**
* Attempts to focus the first focusable descendant in a container.
*/
function focusFirstDescendant(container) {
	const focusable = getFocusableElements(container);
	if (focusable.length > 0 && focusable[0]) {
		focusable[0].focus();
		return true;
	}
	container.focus();
	return false;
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
// src/motion/usePrefersReducedMotion.ts
const QUERY = "(prefers-reduced-motion: reduce)";
function getPrefersReducedMotion() {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
	return window.matchMedia(QUERY).matches;
}
/**
* Subscribe to the OS/browser `(prefers-reduced-motion: reduce)` media query.
* Safe in SSR and JSDOM environments lacking `matchMedia`.
*/
function usePrefersReducedMotion() {
	const [reduced, setReduced] = useState(getPrefersReducedMotion);
	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const mql = window.matchMedia(QUERY);
		setReduced(mql.matches);
		const onChange = (event) => {
			setReduced(event.matches);
		};
		if (typeof mql.addEventListener === "function") {
			mql.addEventListener("change", onChange);
			return () => mql.removeEventListener("change", onChange);
		}
		mql.addListener(onChange);
		return () => mql.removeListener(onChange);
	}, []);
	return reduced;
}
// src/motion/usePresence.ts
/**
* Interruptible enter/exit lifecycle hook for drawers and overlaid sheets.
* Callers MUST bind modal side effects (focus trap, scroll lock, Escape) to `open`,
* keeping `mounted` solely for preserving DOM nodes during exit animation.
*/
function usePresence(open, exitMs = 200) {
	const reducedMotion = usePrefersReducedMotion();
	const hasRaf = typeof window !== "undefined" && typeof window.requestAnimationFrame === "function" && typeof window.matchMedia === "function";
	const [state, setState] = useState(() => open ? {
		mounted: true,
		phase: reducedMotion || !hasRaf ? "entered" : "entering"
	} : {
		mounted: false,
		phase: "unmounted"
	});
	const raf1Ref = useRef(0);
	const raf2Ref = useRef(0);
	const timerRef = useRef(null);
	const stateRef = useRef(state);
	stateRef.current = state;
	useEffect(() => {
		const clearPending = () => {
			if (raf1Ref.current && typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(raf1Ref.current);
				raf1Ref.current = 0;
			}
			if (raf2Ref.current && typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(raf2Ref.current);
				raf2Ref.current = 0;
			}
			if (timerRef.current !== null) {
				clearTimeout(timerRef.current);
				timerRef.current = null;
			}
		};
		clearPending();
		if (open) {
			if (reducedMotion || !hasRaf) {
				setState({
					mounted: true,
					phase: "entered"
				});
				return clearPending;
			}
			if (stateRef.current.phase === "entered") return clearPending;
			if (stateRef.current.mounted) {
				raf1Ref.current = requestAnimationFrame(() => {
					raf1Ref.current = 0;
					setState({
						mounted: true,
						phase: "entered"
					});
				});
				return clearPending;
			}
			setState({
				mounted: true,
				phase: "entering"
			});
			raf1Ref.current = requestAnimationFrame(() => {
				raf1Ref.current = 0;
				raf2Ref.current = requestAnimationFrame(() => {
					raf2Ref.current = 0;
					setState({
						mounted: true,
						phase: "entered"
					});
				});
			});
			return clearPending;
		}
		if (!stateRef.current.mounted) {
			setState({
				mounted: false,
				phase: "unmounted"
			});
			return clearPending;
		}
		if (reducedMotion || !hasRaf || exitMs <= 0) {
			setState({
				mounted: false,
				phase: "unmounted"
			});
			return clearPending;
		}
		setState({
			mounted: true,
			phase: "exiting"
		});
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			setState({
				mounted: false,
				phase: "unmounted"
			});
		}, exitMs);
		return clearPending;
	}, [
		open,
		exitMs,
		reducedMotion,
		hasRaf
	]);
	return state;
}
// src/drawer/DrawerPortal.tsx
/**
* Portal wrapper for Drawer with SSR safety and container resolution.
*/
function DrawerPortal({ children, container }) {
	return createPortalSafe(children, container);
}
// \0dsh-ui-kit-css:src/drawer/Drawer.module.css.mjs
injectCss("Drawer.module.css", ".dshUk-Drawer-root {\n  position: fixed;\n  inset: 0;\n  z-index: 1000;\n  overflow: hidden;\n}\n\n.dshUk-Drawer-root[data-phase=\"exiting\"] {\n  pointer-events: none;\n}\n\n.dshUk-Drawer-mask {\n  position: absolute;\n  inset: 0;\n  background: var(--dsw-alias-bg-mask-1);\n  opacity: 0;\n  transition: opacity var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-Drawer-mask[data-phase=\"entered\"] {\n  opacity: 1;\n}\n\n.dshUk-Drawer-mask[data-phase=\"exiting\"] {\n  transition-duration: var(--omnimux-motion-dur-fast, 140ms);\n}\n\n.dshUk-Drawer-drawer {\n  position: absolute;\n  display: flex;\n  flex-direction: column;\n  box-sizing: border-box;\n  background-color: var(--dsw-alias-bg-layer-2);\n  box-shadow: var(--dsw-shadow-lv3);\n  z-index: 1;\n  transition: transform var(--omnimux-motion-dur-sheet, 260ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1));\n}\n\n.dshUk-Drawer-drawer[data-phase=\"exiting\"] {\n  transition-duration: var(--omnimux-motion-dur-base, 200ms);\n}\n\n/* Placements */\n.dshUk-Drawer-placementRight {\n  top: 0;\n  right: 0;\n  bottom: 0;\n  border-left: 1px solid var(--dsw-alias-border-l2);\n  transform: translate3d(100%, 0, 0);\n}\n\n.dshUk-Drawer-placementLeft {\n  top: 0;\n  left: 0;\n  bottom: 0;\n  border-right: 1px solid var(--dsw-alias-border-l2);\n  transform: translate3d(-100%, 0, 0);\n}\n\n.dshUk-Drawer-placementTop {\n  top: 0;\n  left: 0;\n  right: 0;\n  border-bottom: 1px solid var(--dsw-alias-border-l2);\n  transform: translate3d(0, -100%, 0);\n}\n\n.dshUk-Drawer-placementBottom {\n  bottom: 0;\n  left: 0;\n  right: 0;\n  border-top: 1px solid var(--dsw-alias-border-l2);\n  transform: translate3d(0, 100%, 0);\n}\n\n.dshUk-Drawer-drawer[data-phase=\"entered\"] {\n  transform: translate3d(0, 0, 0);\n}\n\n/* Header */\n.dshUk-Drawer-header {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 18px 20px 14px;\n  border-bottom: 1px solid var(--dsw-alias-border-l1);\n  flex-shrink: 0;\n}\n\n.dshUk-Drawer-headerText {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  min-width: 0;\n  flex: 1;\n}\n\n.dshUk-Drawer-title {\n  margin: 0;\n  font-size: 16px;\n  line-height: 22px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-Drawer-description {\n  margin: 0;\n  font-size: 13px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n/* Body */\n.dshUk-Drawer-body {\n  flex: 1;\n  overflow-y: auto;\n  padding: 20px;\n  box-sizing: border-box;\n}\n\n/* Footer */\n.dshUk-Drawer-footer {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 8px;\n  padding: 14px 20px;\n  border-top: 1px solid var(--dsw-alias-border-l1);\n  background-color: var(--dsw-alias-bg-layer-2);\n  flex-shrink: 0;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-Drawer-mask,\n  .dshUk-Drawer-drawer {\n    transition: none;\n  }\n}\n");
var Drawer_module_css_default = {
	"root": "dshUk-Drawer-root",
	"mask": "dshUk-Drawer-mask",
	"drawer": "dshUk-Drawer-drawer",
	"placementRight": "dshUk-Drawer-placementRight",
	"placementLeft": "dshUk-Drawer-placementLeft",
	"placementTop": "dshUk-Drawer-placementTop",
	"placementBottom": "dshUk-Drawer-placementBottom",
	"header": "dshUk-Drawer-header",
	"headerText": "dshUk-Drawer-headerText",
	"title": "dshUk-Drawer-title",
	"description": "dshUk-Drawer-description",
	"body": "dshUk-Drawer-body",
	"footer": "dshUk-Drawer-footer"
};
// src/drawer/Drawer.tsx
const PLACEMENT_CLASS = {
	right: cssClass(Drawer_module_css_default.placementRight, "placementRight"),
	left: cssClass(Drawer_module_css_default.placementLeft, "placementLeft"),
	top: cssClass(Drawer_module_css_default.placementTop, "placementTop"),
	bottom: cssClass(Drawer_module_css_default.placementBottom, "placementBottom")
};
const openDrawerStack = [];
const scrollLockMap = /* @__PURE__ */ new WeakMap();
function acquireScrollLock(target) {
	const existing = scrollLockMap.get(target);
	if (existing) {
		existing.count += 1;
		return;
	}
	const previousOverflow = target.style.overflow;
	scrollLockMap.set(target, {
		count: 1,
		previousOverflow
	});
	target.style.overflow = "hidden";
}
function releaseScrollLock(target) {
	const existing = scrollLockMap.get(target);
	if (!existing) return;
	existing.count -= 1;
	if (existing.count <= 0) {
		const previousOverflow = existing.previousOverflow;
		scrollLockMap.delete(target);
		target.style.overflow = previousOverflow;
	}
}
function isActiveModalElement(el) {
	if (!el) return false;
	if (el.getAttribute("data-phase") === "exiting") return false;
	if (el.closest("[aria-hidden=\"true\"], [hidden]")) return false;
	return true;
}
function isRegisteredDrawerElement(el) {
	return openDrawerStack.some((entry) => entry.node === el);
}
function indexOfDrawerElement(el) {
	if (!el) return -1;
	return openDrawerStack.findIndex((entry) => entry.node === el);
}
function hasExternalNonDrawerModal(drawerEl) {
	if (typeof document === "undefined") return false;
	const dialogs = document.querySelectorAll("[role=\"dialog\"][aria-modal=\"true\"], [role=\"alertdialog\"][aria-modal=\"true\"]");
	for (const el of Array.from(dialogs)) {
		if (drawerEl && (el === drawerEl || drawerEl.contains(el))) continue;
		if (!isActiveModalElement(el)) continue;
		if (!isRegisteredDrawerElement(el)) return true;
	}
	return false;
}
function hasBlockingModalAbove(drawerEl) {
	if (typeof document === "undefined" || !drawerEl) return false;
	const topEntry = openDrawerStack.length > 0 ? openDrawerStack[openDrawerStack.length - 1] : null;
	if (topEntry && topEntry.node !== drawerEl) return true;
	return hasExternalNonDrawerModal(drawerEl);
}
/**
* Accessible slide-in drawer panel with multi-directional animation,
* FocusTrap, Escape key handling, and scroll lock prevention.
*/
function Drawer({ open, onClose, title, description, children, footer, placement = "right", width = 400, height = 320, closable = true, closeOnOverlayClick = true, closeOnEsc = true, container, closeLabel, className }) {
	const drawerRef = useRef(null);
	const previousActiveElementRef = useRef(null);
	const stackEntryRef = useRef(null);
	const focusTimerRef = useRef(null);
	const latestOpenRef = useRef(open);
	latestOpenRef.current = open;
	const { mounted, phase } = usePresence(open, 190);
	const resolvedContainer = mounted || open ? resolvePortalContainer(container) : null;
	const resolvedCloseLabel = closeLabel ?? (resolveKitLocale() === "en" ? "Close drawer" : "关闭抽屉");
	const titleId = useId();
	const descriptionId = useId();
	const clearFocusTimer = useCallback(() => {
		if (focusTimerRef.current !== null) {
			clearTimeout(focusTimerRef.current);
			focusTimerRef.current = null;
		}
	}, []);
	const scheduleFocusIntoNode = useCallback((el) => {
		clearFocusTimer();
		focusTimerRef.current = setTimeout(() => {
			focusTimerRef.current = null;
			const current = drawerRef.current;
			if (!current || current !== el || !latestOpenRef.current || hasBlockingModalAbove(current)) return;
			const rawActiveDialog = document.activeElement instanceof Element ? document.activeElement.closest("[role=\"dialog\"], [role=\"alertdialog\"]") : null;
			const activeDialog = rawActiveDialog && isActiveModalElement(rawActiveDialog) ? rawActiveDialog : null;
			if (activeDialog && activeDialog !== current && !isRegisteredDrawerElement(activeDialog)) return;
			focusFirstDescendant(current);
		}, 16);
	}, [clearFocusTimer]);
	const setDrawerNode = useCallback((el) => {
		drawerRef.current = el;
		if (stackEntryRef.current) stackEntryRef.current.node = el;
		if (!el) {
			clearFocusTimer();
			return;
		}
		if (latestOpenRef.current && stackEntryRef.current) scheduleFocusIntoNode(el);
	}, [clearFocusTimer, scheduleFocusIntoNode]);
	useEffect(() => {
		if (!open) return;
		const target = resolvedContainer;
		if (!target) return;
		acquireScrollLock(target);
		return () => {
			releaseScrollLock(target);
		};
	}, [open, resolvedContainer]);
	useEffect(() => {
		if (!open) return;
		if (typeof document !== "undefined") previousActiveElementRef.current = document.activeElement;
		const entry = { node: drawerRef.current };
		stackEntryRef.current = entry;
		openDrawerStack.push(entry);
		if (entry.node) scheduleFocusIntoNode(entry.node);
		return () => {
			clearFocusTimer();
			const idx = openDrawerStack.indexOf(entry);
			const wasTopDrawer = idx >= 0 && idx === openDrawerStack.length - 1;
			if (idx >= 0) openDrawerStack.splice(idx, 1);
			if (stackEntryRef.current === entry) stackEntryRef.current = null;
			if (wasTopDrawer && !hasExternalNonDrawerModal(entry.node)) {
				if (previousActiveElementRef.current && typeof previousActiveElementRef.current.focus === "function" && (typeof document === "undefined" || document.contains(previousActiveElementRef.current) && isActiveModalElement(previousActiveElementRef.current))) previousActiveElementRef.current.focus();
				else if (openDrawerStack.length > 0) {
					const nextTop = openDrawerStack[openDrawerStack.length - 1]?.node;
					if (nextTop) focusFirstDescendant(nextTop);
				}
			}
		};
	}, [
		open,
		clearFocusTimer,
		scheduleFocusIntoNode
	]);
	const isEscapeBlockedByNestedSurface = (target) => {
		if (target instanceof Element) {
			const targetMenu = target.closest("[role=\"menu\"]");
			if (targetMenu && isActiveModalElement(targetMenu)) return true;
			const targetDialog = target.closest("[role=\"dialog\"], [role=\"alertdialog\"]");
			if (targetDialog && targetDialog !== drawerRef.current && isActiveModalElement(targetDialog)) {
				const selfIdx = indexOfDrawerElement(drawerRef.current);
				const targetIdx = indexOfDrawerElement(targetDialog);
				if (!(selfIdx >= 0 && targetIdx >= 0 && targetIdx < selfIdx)) return true;
			}
		}
		if (typeof document !== "undefined") {
			const menus = document.querySelectorAll("[role=\"menu\"]");
			for (const menu of Array.from(menus)) if (isActiveModalElement(menu)) return true;
		}
		return hasBlockingModalAbove(drawerRef.current);
	};
	useEffect(() => {
		if (!open || !closeOnEsc || typeof document === "undefined") return;
		const onDocumentKeyDown = (e) => {
			if (e.defaultPrevented) return;
			if (e.key !== "Escape" || !closeOnEsc) return;
			if (isEscapeBlockedByNestedSurface(e.target)) return;
			e.preventDefault();
			e.stopPropagation();
			onClose();
		};
		document.addEventListener("keydown", onDocumentKeyDown);
		return () => {
			document.removeEventListener("keydown", onDocumentKeyDown);
		};
	}, [
		open,
		closeOnEsc,
		onClose
	]);
	const handleKeyDown = (e) => {
		if (!open || e.defaultPrevented) return;
		if (e.key === "Escape" && closeOnEsc) {
			if (e.target instanceof Node && drawerRef.current && !drawerRef.current.contains(e.target)) return;
			if (isEscapeBlockedByNestedSurface(e.target)) return;
			e.preventDefault();
			e.stopPropagation();
			onClose();
			return;
		}
		if (e.key === "Tab" && drawerRef.current) trapFocus(drawerRef.current, e.nativeEvent);
	};
	const handleMaskClick = (e) => {
		if (open && e.target === e.currentTarget && closeOnOverlayClick) onClose();
	};
	if (!mounted) return null;
	const sizeStyle = placement === "top" || placement === "bottom" ? { height: typeof height === "number" ? `${height}px` : height } : { width: typeof width === "number" ? `${width}px` : width };
	return /* @__PURE__ */ jsx(DrawerPortal, {
		container: resolvedContainer,
		children: /* @__PURE__ */ jsxs("div", {
			className: cssClass(Drawer_module_css_default.root, "root"),
			"data-phase": phase,
			"aria-hidden": !open || void 0,
			onKeyDown: handleKeyDown,
			children: [/* @__PURE__ */ jsx("div", {
				className: cssClass(Drawer_module_css_default.mask, "mask"),
				"data-phase": phase,
				onClick: handleMaskClick,
				"aria-hidden": "true"
			}), /* @__PURE__ */ jsxs("div", {
				ref: setDrawerNode,
				role: "dialog",
				"aria-modal": "true",
				"aria-labelledby": title ? titleId : void 0,
				"aria-describedby": description ? descriptionId : void 0,
				tabIndex: -1,
				"data-phase": phase,
				style: sizeStyle,
				className: cx(cssClass(Drawer_module_css_default.drawer, "drawer"), PLACEMENT_CLASS[placement], className),
				children: [
					title || description || closable ? /* @__PURE__ */ jsxs("div", {
						className: cssClass(Drawer_module_css_default.header, "header"),
						children: [/* @__PURE__ */ jsxs("div", {
							className: cssClass(Drawer_module_css_default.headerText, "headerText"),
							children: [title ? /* @__PURE__ */ jsx("h3", {
								id: titleId,
								className: cssClass(Drawer_module_css_default.title, "title"),
								children: title
							}) : null, description ? /* @__PURE__ */ jsx("p", {
								id: descriptionId,
								className: cssClass(Drawer_module_css_default.description, "description"),
								children: description
							}) : null]
						}), closable ? /* @__PURE__ */ jsx(IconButton, {
							"aria-label": resolvedCloseLabel,
							size: "sm",
							variant: "ghost",
							onClick: onClose,
							children: /* @__PURE__ */ jsx(IconCloseOutline16, { size: 16 })
						}) : null]
					}) : null,
					/* @__PURE__ */ jsx("div", {
						className: cssClass(Drawer_module_css_default.body, "body"),
						children
					}),
					footer ? /* @__PURE__ */ jsx("div", {
						className: cssClass(Drawer_module_css_default.footer, "footer"),
						children: footer
					}) : null
				]
			})]
		})
	});
}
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
// \0dsh-ui-kit-css:src/toolbar/Toolbar.module.css.mjs
injectCss("Toolbar.module.css", ".dshUk-Toolbar-bar {\n  display: flex;\n  flex-wrap: nowrap;\n  align-items: center;\n  gap: 8px;\n  box-sizing: border-box;\n  flex-shrink: 0;\n  height: 48px;\n  min-height: 44px;\n  max-height: 48px;\n  overflow: hidden;\n  white-space: nowrap;\n}\n\n/* 默认水平内边距走 :where() 的零优先级。使用方常在自己的类上声明 padding\n   来跟所在页面的内容基准线对齐（如 .dshUk-Toolbar-omnimux-assets-stage-toolbar 的 0 24px）。\n   两边同为单类选择器时由文档顺序决定胜负，而本包样式随各消费方打包、在文档中\n   后注入（同一规则实测有 10 份副本），使用方的声明会被静默吃掉，整行左右两侧\n   一起外扩。降到零优先级后使用方声明即可胜出；未声明的使用方仍是 12px。 */\n:where(.dshUk-Toolbar-bar) {\n  padding: 0 12px;\n}\n\n.dshUk-Toolbar-compact {\n  height: 44px;\n  min-height: 44px;\n}\n\n.dshUk-Toolbar-left,\n.dshUk-Toolbar-right {\n  display: flex;\n  flex-wrap: nowrap;\n  align-items: center;\n  gap: 8px;\n  min-width: 0;\n}\n\n.dshUk-Toolbar-left {\n  flex: 1 1 auto;\n  min-width: 0;\n  overflow-x: auto;\n  scrollbar-width: none;\n}\n\n.dshUk-Toolbar-left::-webkit-scrollbar {\n  display: none;\n}\n\n.dshUk-Toolbar-right {\n  flex: 0 0 auto;\n  margin-left: auto;\n}\n\n.dshUk-Toolbar-right > * {\n  flex-shrink: 0;\n}\n\n.dshUk-Toolbar-filters {\n  display: flex;\n  flex-wrap: nowrap;\n  align-items: center;\n  gap: 8px;\n  flex: 0 0 auto;\n}\n\n.dshUk-Toolbar-filters > * {\n  flex-shrink: 0;\n}\n");
var Toolbar_module_css_default = {
	"bar": "dshUk-Toolbar-bar",
	"omnimux-assets-stage-toolbar": "dshUk-Toolbar-omnimux-assets-stage-toolbar",
	"compact": "dshUk-Toolbar-compact",
	"left": "dshUk-Toolbar-left",
	"right": "dshUk-Toolbar-right",
	"filters": "dshUk-Toolbar-filters"
};
// src/toolbar/Toolbar.tsx
/**
* Single-row 44–48px toolbar. Left holds search + filters, right holds actions.
* Children never wrap.
*/
function Toolbar({ left, right, compact = false, className, children, ...rest }) {
	return /* @__PURE__ */ jsxs("div", {
		...rest,
		role: "toolbar",
		className: cx(Toolbar_module_css_default.bar, compact && Toolbar_module_css_default.compact, className),
		children: [/* @__PURE__ */ jsx("div", {
			className: Toolbar_module_css_default.left,
			children: left ?? children
		}), right != null ? /* @__PURE__ */ jsx("div", {
			className: Toolbar_module_css_default.right,
			children: right
		}) : null]
	});
}
/**
* FilterBar supporting two layout modes:
* 1. Standard 4-layer layout (New Spec): `filters` on the left, `search` + `tools` (sort/viewMode) on the right.
* 2. Classic layout (Legacy): `search` + `filters` on the left, `actions` on the right.
*/
function FilterBar({ left, search, filters, actions, right, tools, className, compact, ...rest }) {
	let leftContent;
	let rightContent;
	if (left != null) {
		leftContent = left;
		rightContent = right ?? (search != null || tools != null || actions != null ? /* @__PURE__ */ jsxs(Fragment, { children: [
			search,
			tools,
			actions
		] }) : null);
	} else if (filters != null && search != null && tools == null && actions != null && right == null) {
		leftContent = /* @__PURE__ */ jsxs(Fragment, { children: [search, /* @__PURE__ */ jsx("div", {
			className: Toolbar_module_css_default.filters,
			children: filters
		})] });
		rightContent = actions;
	} else {
		leftContent = filters != null ? /* @__PURE__ */ jsx("div", {
			className: Toolbar_module_css_default.filters,
			children: filters
		}) : null;
		rightContent = right ?? (search != null || tools != null || actions != null ? /* @__PURE__ */ jsxs(Fragment, { children: [
			search,
			tools,
			actions
		] }) : null);
	}
	return /* @__PURE__ */ jsx(Toolbar, {
		...rest,
		left: leftContent,
		right: rightContent,
		...compact !== void 0 ? { compact } : {},
		...className !== void 0 ? { className } : {}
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
// \0dsh-ui-kit-css:src/stage/StageContainer.module.css.mjs
injectCss("StageContainer.module.css", ".dshUk-StageContainer-stageContainer {\n  position: absolute;\n  top: var(--stage-top, 0px);\n  left: var(--stage-left, 56px);\n  width: var(--stage-width, calc(100vw - 56px));\n  height: var(--stage-height, 100vh);\n  background: var(--dsw-alias-bg-base);\n  color: var(--dsw-alias-label-primary);\n  z-index: 200;\n  display: flex;\n  flex-direction: column;\n  box-sizing: border-box;\n  overflow: hidden;\n}\n\n.dshUk-StageContainer-stageContainer[data-visible=\"false\"] {\n  display: none !important;\n  pointer-events: none !important;\n}\n");
// src/stage/StageContainer.tsx
const CONTAINER_CLASS = cssClass({ "stageContainer": "dshUk-StageContainer-stageContainer" }.stageContainer, "stageContainer");
/**
* Standard Stage Container for first-level product pages.
* Handles --stage-* CSS variable synchronization, keepalive lazy-mounting,
* and ResizeObserver layout tracking.
*/
const StageContainer = forwardRef(function StageContainer({ stageStore, title, className, style, children, ...rest }, ref) {
	const open = useSyncExternalStore(stageStore ? (onStoreChange) => stageStore.subscribe(onStoreChange) : () => () => {}, stageStore ? () => stageStore.getSnapshot() : () => false);
	const [everOpened, setEverOpened] = useState(false);
	const [box, setBox] = useState(() => stageStore ? stageStore.readBox() : {
		top: 0,
		left: 0,
		width: 0,
		height: 0
	});
	if (open && !everOpened) setEverOpened(true);
	useLayoutEffect(() => {
		if (!open || !stageStore) return void 0;
		const update = () => {
			setBox(stageStore.readBox());
		};
		update();
		const scroll = typeof document !== "undefined" ? document.querySelector("[data-conversation-scroll]") : null;
		const target = scroll instanceof HTMLElement ? scroll : typeof document !== "undefined" ? document.querySelector("[data-slot=\"conversation\"]")?.parentElement : null;
		const observer = typeof ResizeObserver === "function" && target ? new ResizeObserver(update) : null;
		if (target && observer) observer.observe(target);
		if (typeof window !== "undefined") window.addEventListener("resize", update);
		return () => {
			observer?.disconnect();
			if (typeof window !== "undefined") window.removeEventListener("resize", update);
		};
	}, [open, stageStore]);
	if (!stageStore || !everOpened) return null;
	const customStyle = {
		...style,
		display: open ? style?.display !== "none" ? style?.display : void 0 : "none",
		["--stage-top"]: `${box.top}px`,
		["--stage-left"]: `${box.left}px`,
		["--stage-width"]: `${box.width}px`,
		["--stage-height"]: `${box.height}px`
	};
	return /* @__PURE__ */ jsx("div", {
		...rest,
		ref,
		role: "region",
		"aria-label": title,
		"aria-hidden": open ? void 0 : true,
		"data-visible": open ? "true" : "false",
		className: cx(CONTAINER_CLASS, className),
		style: customStyle,
		children
	});
});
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
const LABEL_CLASS$1 = cssClass(Tabs_module_css_default.label, "label");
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
					className: LABEL_CLASS$1,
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
// \0dsh-ui-kit-css:src/stage/PageHeader.module.css.mjs
injectCss("PageHeader.module.css", ".dshUk-PageHeader-pageHeader {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  padding: 12px 20px;\n  min-height: 56px;\n  box-sizing: border-box;\n  flex: none;\n  gap: 16px;\n  border-bottom: none;\n  -webkit-app-region: drag;\n}\n\n.dshUk-PageHeader-glass {\n  background: var(--omnimux-surface-l1-bg);\n  backdrop-filter: var(--omnimux-surface-l1-backdrop);\n  -webkit-backdrop-filter: var(--omnimux-surface-l1-backdrop);\n  box-shadow: var(--omnimux-surface-l1-shadow), inset 0 -0.5px 0 var(--omnimux-surface-l1-border);\n}\n\n.dshUk-PageHeader-heading {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  min-width: 0;\n  flex: 1 1 auto;\n}\n\n.dshUk-PageHeader-breadcrumb {\n  display: flex;\n  align-items: center;\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n  margin-bottom: 2px;\n  -webkit-app-region: no-drag;\n}\n\n.dshUk-PageHeader-titleRow {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n\n.dshUk-PageHeader-title {\n  margin: 0;\n  font-size: 20px;\n  font-weight: 600;\n  line-height: 28px;\n  letter-spacing: -0.015em;\n  text-wrap: balance;\n  color: var(--dsw-alias-label-primary);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dshUk-PageHeader-subtitle {\n  margin: 0;\n  font-size: 13px;\n  font-weight: 400;\n  line-height: 18px;\n  color: var(--dsw-alias-label-secondary);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dshUk-PageHeader-tabsContainer {\n  display: flex;\n  align-items: center;\n  flex: none;\n  -webkit-app-region: no-drag;\n}\n\n.dshUk-PageHeader-controls {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  flex: none;\n  -webkit-app-region: no-drag;\n}\n\n.dshUk-PageHeader-refreshSpin svg {\n  animation: dshUkRefreshSpin 700ms linear infinite;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-PageHeader-refreshSpin svg {\n    animation: dshUkRefreshPulse 1.6s ease-in-out infinite;\n  }\n}\n\n@keyframes dshUkRefreshSpin {\n  from {\n    transform: rotate(0deg);\n  }\n  to {\n    transform: rotate(360deg);\n  }\n}\n\n@keyframes dshUkRefreshPulse {\n  0%,\n  100% {\n    opacity: 1;\n  }\n  50% {\n    opacity: 0.42;\n  }\n}\n");
var PageHeader_module_css_default = {
	"pageHeader": "dshUk-PageHeader-pageHeader",
	"glass": "dshUk-PageHeader-glass",
	"heading": "dshUk-PageHeader-heading",
	"breadcrumb": "dshUk-PageHeader-breadcrumb",
	"titleRow": "dshUk-PageHeader-titleRow",
	"title": "dshUk-PageHeader-title",
	"subtitle": "dshUk-PageHeader-subtitle",
	"tabsContainer": "dshUk-PageHeader-tabsContainer",
	"controls": "dshUk-PageHeader-controls",
	"refreshSpin": "dshUk-PageHeader-refreshSpin"
};
// src/stage/PageHeader.tsx
const PAGE_HEADER_CLASS = cssClass(PageHeader_module_css_default.pageHeader, "pageHeader");
const GLASS_CLASS = cssClass(PageHeader_module_css_default.glass, "glass");
const HEADING_CLASS = cssClass(PageHeader_module_css_default.heading, "heading");
const BREADCRUMB_CLASS = cssClass(PageHeader_module_css_default.breadcrumb, "breadcrumb");
const TITLE_ROW_CLASS = cssClass(PageHeader_module_css_default.titleRow, "titleRow");
const TITLE_CLASS = cssClass(PageHeader_module_css_default.title, "title");
const SUBTITLE_CLASS = cssClass(PageHeader_module_css_default.subtitle, "subtitle");
const TABS_CONTAINER_CLASS = cssClass(PageHeader_module_css_default.tabsContainer, "tabsContainer");
const CONTROLS_CLASS = cssClass(PageHeader_module_css_default.controls, "controls");
const REFRESH_SPIN_CLASS = cssClass(PageHeader_module_css_default.refreshSpin, "refreshSpin");
/**
* Standard Layer 1 Page Header for OmniMux first-level product stages.
* Typography single source of truth: 20px / 600 / 28px.
* Layout: heading (breadcrumb + title + subtitle) | tabs | controls (actions + refresh + close).
*/
const PageHeader = forwardRef(function PageHeader({ title, subtitle, badge, tabs, actions, onRefresh, refreshing = false, refreshTitle, onClose, closeTitle, breadcrumb, surface = "transparent", className, ...rest }, ref) {
	const isEn = resolveKitLocale() === "en";
	const resolvedRefreshTitle = refreshTitle ?? (isEn ? "Refresh" : "刷新");
	const resolvedCloseTitle = closeTitle ?? (isEn ? "Close" : "关闭");
	const isGlass = surface === "glass";
	return /* @__PURE__ */ jsxs("header", {
		...rest,
		ref,
		className: cx(PAGE_HEADER_CLASS, isGlass && GLASS_CLASS, className),
		"data-omnimux-surface": isGlass ? L1_SURFACE_VALUE : void 0,
		children: [
			/* @__PURE__ */ jsxs("div", {
				className: HEADING_CLASS,
				children: [
					breadcrumb && /* @__PURE__ */ jsx("div", {
						className: BREADCRUMB_CLASS,
						children: breadcrumb
					}),
					/* @__PURE__ */ jsxs("div", {
						className: TITLE_ROW_CLASS,
						children: [typeof title === "string" ? /* @__PURE__ */ jsx("h1", {
							className: TITLE_CLASS,
							children: title
						}) : title, badge]
					}),
					subtitle && (typeof subtitle === "string" ? /* @__PURE__ */ jsx("p", {
						className: SUBTITLE_CLASS,
						children: subtitle
					}) : subtitle)
				]
			}),
			tabs && /* @__PURE__ */ jsx("div", {
				className: TABS_CONTAINER_CLASS,
				children: /* @__PURE__ */ jsx(Tabs, {
					items: tabs.items,
					activeId: tabs.activeId,
					onChange: tabs.onChange,
					size: "sm"
				})
			}),
			/* @__PURE__ */ jsxs("div", {
				className: CONTROLS_CLASS,
				children: [
					actions,
					onRefresh && /* @__PURE__ */ jsx(IconButton, {
						variant: "ghost",
						size: "sm",
						"aria-label": resolvedRefreshTitle,
						title: resolvedRefreshTitle,
						"aria-busy": refreshing || void 0,
						className: refreshing ? REFRESH_SPIN_CLASS : void 0,
						disabled: refreshing,
						onClick: () => {
							if (!refreshing) onRefresh();
						},
						children: /* @__PURE__ */ jsx(IconRefreshOutline16, {})
					}),
					onClose && /* @__PURE__ */ jsx(IconButton, {
						variant: "ghost",
						size: "sm",
						"aria-label": resolvedCloseTitle,
						title: resolvedCloseTitle,
						onClick: () => {
							onClose();
						},
						children: /* @__PURE__ */ jsx(IconCloseOutline16, {})
					})
				]
			})
		]
	});
});
// \0dsh-ui-kit-css:src/stat/StatBar.module.css.mjs
injectCss("StatBar.module.css", ".dshUk-StatBar-statBar {\n  display: flex;\n  align-items: stretch;\n  gap: 0;\n  width: 100%;\n  box-sizing: border-box;\n  flex-wrap: wrap;\n  background: var(--dsw-alias-bg-layer-1);\n  border: 1px solid var(--dsw-alias-border-l1);\n  border-radius: 10px;\n}\n\n.dshUk-StatBar-item {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  flex: 1 1 140px;\n  min-width: 140px;\n  padding: 12px 16px;\n  background: transparent;\n  border: none;\n  border-left: 1px solid var(--dsw-alias-border-l1);\n  box-sizing: border-box;\n}\n\n.dshUk-StatBar-item:first-child {\n  border-left: none;\n}\n\n.dshUk-StatBar-label {\n  font-size: 12px;\n  font-weight: 400;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dshUk-StatBar-valueRow {\n  display: flex;\n  align-items: baseline;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n.dshUk-StatBar-value {\n  font-size: 20px;\n  font-weight: 600;\n  line-height: 28px;\n  color: var(--dsw-alias-label-primary);\n  letter-spacing: -0.01em;\n  font-variant-numeric: tabular-nums;\n}\n\n.dshUk-StatBar-trend {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  font-size: 12px;\n  font-weight: 500;\n  line-height: 16px;\n  font-variant-numeric: tabular-nums;\n  transition: color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-StatBar-trendUp {\n  color: var(--dsw-alias-state-success-primary);\n}\n\n.dshUk-StatBar-trendDown {\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dshUk-StatBar-trendNeutral {\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dshUk-StatBar-trendIcon {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 14px;\n  height: 14px;\n  flex: none;\n}\n\n.dshUk-StatBar-extra {\n  font-size: 12px;\n  font-weight: 400;\n  line-height: 16px;\n  color: var(--dsw-alias-label-tertiary);\n  margin-top: auto;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-StatBar-trend {\n    transition: none;\n  }\n}\n");
var StatBar_module_css_default = {
	"statBar": "dshUk-StatBar-statBar",
	"item": "dshUk-StatBar-item",
	"label": "dshUk-StatBar-label",
	"valueRow": "dshUk-StatBar-valueRow",
	"value": "dshUk-StatBar-value",
	"trend": "dshUk-StatBar-trend",
	"trendUp": "dshUk-StatBar-trendUp",
	"trendDown": "dshUk-StatBar-trendDown",
	"trendNeutral": "dshUk-StatBar-trendNeutral",
	"trendIcon": "dshUk-StatBar-trendIcon",
	"extra": "dshUk-StatBar-extra"
};
// src/stat/StatBar.tsx
const STAT_BAR_CLASS = cssClass(StatBar_module_css_default.statBar, "statBar");
const ITEM_CLASS = cssClass(StatBar_module_css_default.item, "item");
const LABEL_CLASS = cssClass(StatBar_module_css_default.label, "label");
const VALUE_ROW_CLASS = cssClass(StatBar_module_css_default.valueRow, "valueRow");
const VALUE_CLASS$1 = cssClass(StatBar_module_css_default.value, "value");
const TREND_CLASS = cssClass(StatBar_module_css_default.trend, "trend");
const TREND_UP_CLASS = cssClass(StatBar_module_css_default.trendUp, "trendUp");
const TREND_DOWN_CLASS = cssClass(StatBar_module_css_default.trendDown, "trendDown");
const TREND_NEUTRAL_CLASS = cssClass(StatBar_module_css_default.trendNeutral, "trendNeutral");
const TREND_ICON_CLASS = cssClass(StatBar_module_css_default.trendIcon, "trendIcon");
const EXTRA_CLASS = cssClass(StatBar_module_css_default.extra, "extra");
/**
* Metric indicator bar for accounts, analytics, and overview panels.
* Trends strictly consume official IconChevron* SVG icons and DSW semantic status tokens.
*/
const StatBar = forwardRef(function StatBar({ items, className, ...rest }, ref) {
	return /* @__PURE__ */ jsx("div", {
		...rest,
		ref,
		className: cx(STAT_BAR_CLASS, className),
		children: items.map((item) => {
			const trend = item.trend;
			return /* @__PURE__ */ jsxs("div", {
				className: ITEM_CLASS,
				children: [
					/* @__PURE__ */ jsx("div", {
						className: LABEL_CLASS,
						children: item.label
					}),
					/* @__PURE__ */ jsxs("div", {
						className: VALUE_ROW_CLASS,
						children: [/* @__PURE__ */ jsx("div", {
							className: VALUE_CLASS$1,
							children: item.value
						}), trend && /* @__PURE__ */ jsxs("div", {
							className: cx(TREND_CLASS, trend.direction === "up" && TREND_UP_CLASS, trend.direction === "down" && TREND_DOWN_CLASS, trend.direction === "neutral" && TREND_NEUTRAL_CLASS),
							children: [
								trend.direction === "up" && /* @__PURE__ */ jsx("span", {
									className: TREND_ICON_CLASS,
									"aria-hidden": "true",
									children: /* @__PURE__ */ jsx(IconChevronUpOutline14, { size: 14 })
								}),
								trend.direction === "down" && /* @__PURE__ */ jsx("span", {
									className: TREND_ICON_CLASS,
									"aria-hidden": "true",
									children: /* @__PURE__ */ jsx(IconChevronDownOutline14, { size: 14 })
								}),
								/* @__PURE__ */ jsx("span", { children: trend.value })
							]
						})]
					}),
					item.extra != null && item.extra !== "" ? /* @__PURE__ */ jsx("div", {
						className: EXTRA_CLASS,
						children: item.extra
					}) : null
				]
			}, item.key);
		})
	});
});
// \0dsh-ui-kit-css:src/gen-wave-card/GenWaveCard.module.css.mjs
injectCss("GenWaveCard.module.css", "/* GenWaveCard · 1:1 移植自 chatgpt-gen-loading-card.dshUk-GenWaveCard-html\n   色值全部来自根元素注入的 --gen-wave-* CSS 变量（见 GenWaveCard.dshUk-GenWaveCard-tsx，\n   常量真源在 genWavePalette.dshUk-GenWaveCard-ts，固定深色既定视觉）；\n   唯一例外是卡片底色：不再封装固定色，走 var(--gen-wave-card-bg,\n   var(--dsw-alias-bg-layer-2)) 跟随宿主层级底色，保证卡片与页面\n   （--dsw-alias-bg-base）有可区分的层次差。 */\n\n.dshUk-GenWaveCard-card {\n  position: relative;\n  display: flex;\n  flex-direction: column;\n  width: 100%;\n  height: 100%;\n  background: var(--gen-wave-card-bg, var(--dsw-alias-bg-layer-2));\n  border-radius: 8px;\n  padding: 10px 10px 23px;\n  overflow: hidden;\n  box-sizing: border-box;\n  font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto,\n    \"PingFang SC\", \"Microsoft YaHei\", \"Hiragino Sans GB\", sans-serif;\n  -webkit-font-smoothing: antialiased;\n}\n\n/* ---------- 顶部行：工具图标 + 状态文案 ---------- */\n.dshUk-GenWaveCard-head {\n  display: flex;\n  align-items: center;\n  gap: 11px; /* 实测: 图标右缘 ~34.5 → 文字 47 */\n  height: 14px;\n}\n\n.dshUk-GenWaveCard-icon {\n  width: 13.5px;\n  height: 13.5px;\n  flex: 0 0 auto;\n  border-radius: 4px;\n  border: 1.2px solid var(--gen-wave-icon); /* 实测描边 ~1.25px */\n  display: grid;\n  place-items: center;\n  color: var(--gen-wave-icon);\n}\n\n.dshUk-GenWaveCard-icon svg {\n  display: block;\n}\n\n.dshUk-GenWaveCard-status {\n  color: var(--gen-wave-status);\n  font-size: 16px; /* 字形 cap 高 23px@2x → ~16px */\n  font-weight: 400;\n  line-height: 1;\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  min-width: 0;\n}\n\n/* ---------- 点阵画布 ---------- */\n.dshUk-GenWaveCard-field {\n  display: block;\n  width: 100%;\n  flex: 1;\n  min-height: 0;\n  margin-top: 26px; /* 实测: 顶行底 ~24 → 首行点心 53 */\n}\n\n/* 无头行变体：点阵画布铺满整卡，彻底清除四周内缩空白间距 */\n.dshUk-GenWaveCard-cardFull {\n  padding: 0 !important;\n  border-radius: inherit !important;\n}\n\n.dshUk-GenWaveCard-fieldFull {\n  margin-top: 0 !important;\n  width: 100% !important;\n  height: 100% !important;\n}\n\n/* ---------- 右下角进度胶囊 ----------\n   视觉由点阵 canvas 同层绘制（DOM 元素保留作 ARIA/状态载体，\n   headless Chrome 下 absolute+大圆角浮层会屏蔽 canvas 合成） */\n.dshUk-GenWaveCard-badge {\n  position: absolute;\n  right: 19px;\n  bottom: 23px;\n  width: 58px;\n  height: 36px;\n  opacity: 0; /* 不可见但保留语义与 API 目标 */\n  user-select: none;\n  pointer-events: none;\n}\n");
var GenWaveCard_module_css_default = {
	"html": "dshUk-GenWaveCard-html",
	"tsx": "dshUk-GenWaveCard-tsx",
	"ts": "dshUk-GenWaveCard-ts",
	"card": "dshUk-GenWaveCard-card",
	"head": "dshUk-GenWaveCard-head",
	"icon": "dshUk-GenWaveCard-icon",
	"status": "dshUk-GenWaveCard-status",
	"field": "dshUk-GenWaveCard-field",
	"cardFull": "dshUk-GenWaveCard-cardFull",
	"fieldFull": "dshUk-GenWaveCard-fieldFull",
	"badge": "dshUk-GenWaveCard-badge"
};
// src/gen-wave-card/genWavePalette.ts
/**
* GenWaveCard 视觉参数与色值常量。
*
* 真源：omnimux-dsh/chatgpt-gen-loading-card.html（1:1 像素实测复刻实现）。
* 以下数值为参考截图（510×492 逻辑视口，2x DPR）逐帧实测反推结果，
* 本组件为深色既定视觉（固定暗色卡片），故色值不消费 --dsw-alias-* 动态主题，
* 而是封装为本文件常量；由于 kit-export 门禁禁止 .tsx / .module.css 中出现
* hex 与 rgb( 字面量，色值集中在此 .ts 文件并以 CSS 变量形式注入卡片根元素。
* 唯一例外是卡片底色：实测底色与页面底同色（无层次差），已改为 .card
* 样式声明 var(--gen-wave-card-bg, var(--dsw-alias-bg-layer-2)) 跟随
* 宿主层级底色，故本文件不再提供卡片底色常量。
*/
const GEN_WAVE_CONFIG = {
	COLS: 28,
	ROWS: 29,
	SPACING: 13.3333,
	PAD_X: 1,
	PAD_Y: 2.5,
	PAD_Y_BOT: 9.5,
	DOT_R_MIN: 1.15,
	DOT_R_MAX: 3.25,
	SIZE_LAMBDA: 28,
	SIZE_TILT: .8,
	SIZE_POW: .5,
	SIZE_PERIOD_MS: 5200,
	REVEAL_TILT: .35,
	REVEAL_SIGMA: .5,
	REVEAL_PERIOD_MS: 8600,
	REVEAL_S_MAX: 31,
	REVEAL_S_MIN: -10,
	MASKED_CELLS: [
		[0, 0],
		[27, 0],
		[0, 28]
	],
	BADGE_X_OFF: 10,
	BADGE_W: 58,
	BADGE_H: 35,
	BADGE_BOTTOM_GAP: 0,
	BADGE_FONT: 23,
	DEMO_TARGET: 96,
	DEMO_MS: 12e3
};
/** 参考截帧定格参数：尺寸波相位 φ=10.5、亮度锋面 T=22.5（reduced-motion / 首帧）。 */
const GEN_WAVE_FREEZE = {
	PHI: 10.5,
	T: 22.5
};
/** 卡片色值（参考截图实测均值，固定深色视觉；卡片底色除外——见文件头注释）。 */
const GEN_WAVE_COLORS = {
	/** 任务文案颜色（字形墨色实测均值 ~174-182）。 */
	status: "#b6b6b8",
	/** 图标描边与内 ›_ 符号色（实测 ~205）。 */
	icon: "#cdcdcd",
	/** 进度胶囊底（实测 33,33,33）。 */
	badgeBg: "rgb(33,33,33)",
	/** 进度百分比墨色（实测均值 ~218-226）。 */
	badgeFg: "rgb(226,226,226)",
	/** 暗点 --dot-dim（实测 ~62）。 */
	dimRgb: [
		62,
		62,
		62
	],
	/** 亮点 --dot-lit（实测 ~224）。 */
	litRgb: [
		224,
		224,
		224
	]
};
const GEN_WAVE_BADGE_FONT_FAMILY = "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"PingFang SC\", sans-serif";
/** 按亮度系数 k∈[0,1] 在暗点/亮点实测色之间插值，返回 canvas fillStyle。 */
function dotFillStyle(k) {
	const [dr, dg, db] = GEN_WAVE_COLORS.dimRgb;
	const [lr, lg, lb] = GEN_WAVE_COLORS.litRgb;
	return `rgb(${Math.round(dr + (lr - dr) * k)},${Math.round(dg + (lg - dg) * k)},${Math.round(db + (lb - db) * k)})`;
}
// src/gen-wave-card/GenWaveCard.tsx
/**
* 固定深色既定视觉：点阵/文案/胶囊色值不消费 --dsw-alias-* 动态主题，
* 真源为 genWavePalette.ts（实测色，见该文件注释），
* 以 CSS 变量注入根元素供 GenWaveCard.module.css 使用
*（色值字面量一律集中在 genWavePalette.ts，本文件与 module.css 不得出现）。
* 唯一例外是卡片底色：.card background 声明为
* var(--gen-wave-card-bg, var(--dsw-alias-bg-layer-2))，不再注入固定值，
* 默认跟随宿主 layer-2 层级底色与页面底色拉开层次；
* 需要自定义时由宿主在卡片上写 --gen-wave-card-bg 覆盖。
*/
const THEME_VARS = {
	"--gen-wave-status": GEN_WAVE_COLORS.status,
	"--gen-wave-icon": GEN_WAVE_COLORS.icon
};
/**
* 点阵 Loading 卡片（1:1 移植自 chatgpt-gen-loading-card.html）。
*
* canvas 绘 28×29 点阵：尺寸场 |cos|^0.5 周期波（s = col + 0.8·row）
* 叠加亮度场 sigmoid 单向锋面（s = col − 0.35·row，T 在 [-10,31] 往返），
* 左上 r0c0 / 右上 r0c27 / 左下 r28c0 三角位缺位；右下角 58×35 椭圆
* 进度胶囊与点阵同层绘制（DOM badge 保留为 ARIA/状态载体）。
* 自适应容器尺寸：画布撑满卡片剩余高度（.card 为 flex 列，.field flex:1），
* 点距取水平/垂直两个方向可容点距的较小值，点阵在画布内双向居中；
* prefers-reduced-motion 定格参考帧。
*/
const GenWaveCard = forwardRef(function GenWaveCard({ statusText, progress, autoProgress = false, className, style, ...rest }, ref) {
	const canvasRef = useRef(null);
	const badgeRef = useRef(null);
	const shouldShowBadge = progress !== void 0 || autoProgress === true;
	const showBadgeRef = useRef(shouldShowBadge);
	showBadgeRef.current = shouldShowBadge;
	/** reduced-motion 下外部更新进度时触发的单帧重绘钩子。 */
	const redrawRef = useRef(null);
	const setProgressText = (n) => {
		const el = badgeRef.current;
		if (!el) return;
		const v = Math.max(0, Math.min(100, Number(n) || 0));
		el.textContent = Math.round(v) + "%";
	};
	useEffect(() => {
		const canvas = canvasRef.current;
		const badgeEl = badgeRef.current;
		if (!canvas || !badgeEl) return;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		const C = GEN_WAVE_CONFIG;
		let cssW = 0;
		let cssH = 0;
		let spacingX = C.SPACING;
		let spacingY = C.SPACING;
		let gridOffX = 0;
		let gridOffY = 0;
		let rafId = 0;
		const layout = () => {
			const rect = canvas.getBoundingClientRect();
			cssW = rect.width;
			cssH = rect.height;
			if (!statusText) {
				const pad = 6;
				spacingX = (cssW - 12) / (C.COLS - 1);
				spacingY = (cssH - 12) / (C.ROWS - 1);
				gridOffX = pad;
				gridOffY = pad;
			} else {
				const spacing = Math.min((cssW - C.PAD_X * 2) / (C.COLS - 1), (cssH - C.PAD_Y - C.PAD_Y_BOT) / (C.ROWS - 1));
				spacingX = spacing;
				spacingY = spacing;
				const gridW = spacing * (C.COLS - 1);
				const gridH = spacing * (C.ROWS - 1);
				gridOffX = (cssW - gridW) / 2;
				gridOffY = (cssH - gridH) / 2;
			}
			const dpr = Math.min(window.devicePixelRatio || 1, 2);
			canvas.width = Math.round(cssW * dpr);
			canvas.height = Math.round(cssH * dpr);
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		};
		const MASKED = new Set(C.MASKED_CELLS.map(([c, r]) => c + "," + r));
		const maskedOut = (c, r) => MASKED.has(c + "," + r);
		const sizeWave = (col, row, phi) => {
			const s = col + C.SIZE_TILT * row;
			return Math.pow((1 + Math.cos(2 * Math.PI * (s - phi) / C.SIZE_LAMBDA)) / 2, C.SIZE_POW);
		};
		const brightWave = (col, row, T) => {
			const s = col - C.REVEAL_TILT * row;
			return 1 / (1 + Math.exp((s - T) / C.REVEAL_SIGMA));
		};
		const lerp = (a, b, k) => a + (b - a) * k;
		const drawField = (phi, T) => {
			ctx.clearRect(0, 0, cssW, cssH);
			for (let r = 0; r < C.ROWS; r++) for (let c = 0; c < C.COLS; c++) {
				if (maskedOut(c, r)) continue;
				const ks = sizeWave(c, r, phi);
				const kb = brightWave(c, r, T);
				const radius = lerp(C.DOT_R_MIN, C.DOT_R_MAX, ks);
				const x = gridOffX + c * spacingX;
				const y = gridOffY + r * spacingY;
				ctx.fillStyle = dotFillStyle(kb);
				ctx.beginPath();
				ctx.arc(x, y, radius, 0, Math.PI * 2);
				ctx.fill();
			}
			if (showBadgeRef.current) {
				const bw = C.BADGE_W;
				const bh = C.BADGE_H;
				const bx = cssW - (statusText ? C.BADGE_X_OFF : 12) - bw;
				const by = cssH - (statusText ? C.BADGE_BOTTOM_GAP : 12) - bh;
				ctx.fillStyle = GEN_WAVE_COLORS.badgeBg;
				ctx.beginPath();
				ctx.ellipse(bx + bw / 2, by + bh / 2, bw / 2, bh / 2, 0, 0, Math.PI * 2);
				ctx.fill();
				ctx.fillStyle = GEN_WAVE_COLORS.badgeFg;
				ctx.font = `500 ${C.BADGE_FONT}px ${GEN_WAVE_BADGE_FONT_FAMILY}`;
				ctx.textAlign = "center";
				ctx.textBaseline = "middle";
				ctx.fillText(badgeEl.textContent ?? "", bx + bw / 2, by + bh / 2 + .5);
			}
		};
		const frame = (now) => {
			const phi = now / C.SIZE_PERIOD_MS * C.SIZE_LAMBDA + GEN_WAVE_FREEZE.PHI;
			const span = C.REVEAL_S_MAX - C.REVEAL_S_MIN;
			const q = now % (C.REVEAL_PERIOD_MS * 2) / C.REVEAL_PERIOD_MS;
			const k = q <= 1 ? q : 2 - q;
			const T = C.REVEAL_S_MIN + span * (.5 - .5 * Math.cos(Math.PI * k));
			drawField(phi, T);
			rafId = requestAnimationFrame(frame);
		};
		const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const redrawStatic = () => {
			drawField(GEN_WAVE_FREEZE.PHI, GEN_WAVE_FREEZE.T);
		};
		redrawRef.current = reducedMotion ? redrawStatic : null;
		const relayout = () => {
			layout();
			if (reducedMotion) redrawStatic();
		};
		layout();
		if (reducedMotion) redrawStatic();
		else {
			drawField(GEN_WAVE_FREEZE.PHI, GEN_WAVE_FREEZE.T);
			rafId = requestAnimationFrame(frame);
		}
		let observer = null;
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver(relayout);
			observer.observe(canvas);
		}
		window.addEventListener("resize", relayout);
		return () => {
			cancelAnimationFrame(rafId);
			observer?.disconnect();
			window.removeEventListener("resize", relayout);
			redrawRef.current = null;
		};
	}, []);
	useEffect(() => {
		redrawRef.current?.();
	}, [shouldShowBadge]);
	useEffect(() => {
		if (progress === void 0) return;
		setProgressText(progress);
		redrawRef.current?.();
	}, [progress]);
	useEffect(() => {
		if (!(autoProgress ?? progress === void 0)) return;
		let running = true;
		const C = GEN_WAVE_CONFIG;
		const t0 = performance.now();
		const tick = (now) => {
			if (!running) return;
			const k = Math.min(1, (now - t0) / C.DEMO_MS);
			setProgressText(C.DEMO_TARGET * (1 - Math.pow(1 - k, 3)));
			redrawRef.current?.();
			if (k < 1) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
		return () => {
			running = false;
		};
	}, [autoProgress, progress === void 0]);
	return /* @__PURE__ */ jsxs("div", {
		...rest,
		ref,
		role: "status",
		"aria-live": "polite",
		"aria-label": resolveKitLocale() === "en" ? "Generation in progress" : "正在生成",
		className: cx(cssClass(GenWaveCard_module_css_default.card, "card"), statusText ? "" : cssClass(GenWaveCard_module_css_default.cardFull, "cardFull"), className),
		style: {
			...THEME_VARS,
			...style
		},
		children: [
			statusText ? /* @__PURE__ */ jsxs("div", {
				className: cssClass(GenWaveCard_module_css_default.head, "head"),
				children: [/* @__PURE__ */ jsx("span", {
					className: cssClass(GenWaveCard_module_css_default.icon, "icon"),
					"aria-hidden": "true",
					children: /* @__PURE__ */ jsxs("svg", {
						width: "8",
						height: "8",
						viewBox: "0 0 8 8",
						fill: "none",
						stroke: "currentColor",
						strokeWidth: "1",
						strokeLinecap: "round",
						strokeLinejoin: "round",
						children: [/* @__PURE__ */ jsx("path", { d: "M1.8 2 4.8 4 1.8 6" }), /* @__PURE__ */ jsx("path", { d: "M5.6 6h1.6" })]
					})
				}), /* @__PURE__ */ jsx("span", {
					className: cssClass(GenWaveCard_module_css_default.status, "status"),
					children: statusText
				})]
			}) : null,
			/* @__PURE__ */ jsx("canvas", {
				ref: canvasRef,
				className: cx(cssClass(GenWaveCard_module_css_default.field, "field"), statusText ? "" : cssClass(GenWaveCard_module_css_default.fieldFull, "fieldFull")),
				"aria-hidden": "true"
			}),
			/* @__PURE__ */ jsx("span", {
				ref: badgeRef,
				className: cssClass(GenWaveCard_module_css_default.badge, "badge"),
				children: shouldShowBadge ? "0%" : ""
			})
		]
	});
});
// src/stage/createStageStore.ts
const PRODUCT_STAGE_EVENT = "dsh-product-stage";
const ACTIVE_STAGE_STORAGE_KEY = "omnimux_active_product_stage";
/**
* Creates an idempotent StageStore for a first-level product page.
* Manages mutual exclusion with other product stages via `dsh-product-stage` event.
* @param stageId Unique product stage identifier (e.g. 'omnimux-assets')
* @param getStage Function resolving the host singleton (defaults to window.__omnimuxStage)
*/
function createStageStore(stageId, getStage = () => typeof window !== "undefined" ? window.__omnimuxStage : void 0) {
	let open = false;
	if (typeof window !== "undefined") try {
		open = window.localStorage.getItem(ACTIVE_STAGE_STORAGE_KEY) === stageId;
	} catch {}
	const listeners = /* @__PURE__ */ new Set();
	function emit() {
		for (const listener of listeners) try {
			listener();
		} catch (err) {
			console.error("StageStore listener error:", err);
		}
	}
	if (open && typeof window !== "undefined") {
		const restore = () => {
			try {
				const stage = getStage();
				if (stage && typeof stage.claim === "function") stage.claim(stageId);
			} catch {}
		};
		if (typeof queueMicrotask === "function") queueMicrotask(restore);
		else setTimeout(restore, 0);
	}
	if (typeof window !== "undefined") window.addEventListener(PRODUCT_STAGE_EVENT, (event) => {
		const id = event instanceof CustomEvent ? event.detail?.id : void 0;
		if (id !== stageId && open) {
			open = false;
			emit();
		} else if (id === stageId && !open) {
			open = true;
			emit();
		}
	});
	return {
		getSnapshot: () => open,
		readBox() {
			const stage = getStage();
			if (stage && typeof stage.readBox === "function") return stage.readBox();
			const left = 56;
			const winWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
			const winHeight = typeof window !== "undefined" ? window.innerHeight : 800;
			return {
				top: 0,
				left,
				width: Math.max(8, winWidth - left),
				height: Math.max(8, winHeight)
			};
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		set(next) {
			if (open === next) return;
			open = next;
			const stage = getStage();
			if (open) stage?.claim?.(stageId);
			else stage?.release?.(stageId);
			emit();
		},
		open() {
			this.set(true);
		},
		close() {
			this.set(false);
		}
	};
}
// src/workbench-stage-store.js
const EMPTY_STAGE_BOX = Object.freeze({
	top: 0,
	left: 0,
	width: 0,
	height: 0
});
const WORKBENCH_POLL_INTERVAL_MS = 50;
const WORKBENCH_POLL_TIMEOUT_MS = 8e3;
function resolveTitle(title) {
	return typeof title === "function" ? title() : title;
}
/**
* Lazily adapts the Hub `window.__omnimuxWorkbench.createSidebarStore(...)` seam
* into the six-method `StageStore` interface expected by `createSidebarEntry`.
* Zero React/CSS/primitives dependencies so Node unit tests can import directly
* via `dsh-ui-kit/workbench-stage-store`.
*
* @param {{ tabId: string, title: string | (() => string), path?: string }} options
*/
function createWorkbenchStageStore(options) {
	const { tabId, title, path } = options;
	let store = null;
	const ensure = () => {
		if (store) return store;
		const api = typeof window !== "undefined" ? window.__omnimuxWorkbench : void 0;
		if (!api || typeof api.createSidebarStore !== "function") return null;
		store = api.createSidebarStore({
			tabId,
			title: () => resolveTitle(title),
			...path ? { path } : {}
		});
		return store;
	};
	return {
		getSnapshot() {
			return Boolean(ensure()?.getSnapshot?.());
		},
		subscribe(listener) {
			if (typeof listener !== "function") return () => {};
			const ready = ensure();
			if (ready && typeof ready.subscribe === "function") return ready.subscribe(listener);
			let unsub = () => {};
			let disposed = false;
			const started = Date.now();
			const timer = setInterval(() => {
				if (disposed) {
					clearInterval(timer);
					return;
				}
				const next = ensure();
				if (next && typeof next.subscribe === "function") {
					clearInterval(timer);
					unsub = next.subscribe(listener);
					listener();
					return;
				}
				if (Date.now() - started > WORKBENCH_POLL_TIMEOUT_MS) clearInterval(timer);
			}, WORKBENCH_POLL_INTERVAL_MS);
			return () => {
				disposed = true;
				clearInterval(timer);
				if (typeof unsub === "function") unsub();
			};
		},
		open() {
			const s = ensure();
			if (!s || typeof s.open !== "function") return;
			s.open();
		},
		close() {
			ensure()?.close?.();
		},
		set(next) {
			if (next) this.open();
			else this.close();
		},
		readBox() {
			return ensure()?.readBox?.() || EMPTY_STAGE_BOX;
		}
	};
}
// src/stage/createSidebarEntry.ts
const SIDEBAR_ENTRY_COMMON_STYLES = `
.omnimux-sidebar-nav-entry {
  box-sizing: border-box; display: flex; align-items: center; gap: 6px; position: relative;
  width: calc(100% - 8px); height: 32px; margin: 0 4px; padding: 0 8px;
  border: none; border-radius: 8px; background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  font: var(--dsw-font-s-14, inherit); font-size: 14px; line-height: 20px;
  cursor: pointer; text-align: left;
  transition: background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-sidebar-nav-entry[data-hidden="true"],
.omnimux-sidebar-nav-entry.omnimux-sidebar-nav-entry-hidden {
  display: none !important;
}
.omnimux-sidebar-nav-entry:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-sidebar-nav-entry:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.omnimux-sidebar-nav-entry:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-sidebar-nav-entry { transition: none; }
  .omnimux-sidebar-nav-entry:active { transform: none; }
}
.omnimux-sidebar-nav-entry[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  font-weight: 500;
}
.omnimux-sidebar-nav-entry-icon {
  flex: none; display: inline-flex; width: 14px; height: 14px; align-items: center; justify-content: center;
}
.omnimux-sidebar-nav-entry-icon svg {
  display: block; width: 14px; height: 14px;
}
.omnimux-sidebar-nav-entry-label {
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 20px;
}
`;
function resolveLabel(label) {
	return typeof label === "function" ? label() : label;
}
function paintLabel(entry, labelText, titleAttr = true) {
	entry.setAttribute("aria-label", labelText);
	if (titleAttr) entry.title = labelText;
	const node = entry.querySelector(".omnimux-sidebar-nav-entry-label");
	if (node) node.textContent = labelText;
}
function registerWhenCoordinatorReady(row) {
	let unregister = () => {};
	let disposed = false;
	let registered = false;
	let timer;
	let delayMs = 100;
	const startedAt = Date.now();
	const maxWaitMs = 2e4;
	const onReady = () => {
		attempt();
	};
	const schedule = () => {
		if (disposed || registered || timer !== void 0) return;
		if (Date.now() - startedAt >= maxWaitMs) return;
		timer = setTimeout(() => {
			timer = void 0;
			attempt();
		}, delayMs);
		delayMs = Math.min(delayMs * 2, 1e3);
	};
	const cleanupWait = () => {
		if (timer !== void 0) {
			clearTimeout(timer);
			timer = void 0;
		}
		if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("omnimux:sidebar-ready", onReady);
	};
	const attempt = () => {
		if (disposed || registered) return;
		const api = (typeof window !== "undefined" ? window : void 0)?.__omnimuxSidebar;
		if (!api || typeof api.register !== "function") {
			schedule();
			return;
		}
		registered = true;
		cleanupWait();
		unregister = api.register(row);
	};
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("omnimux:sidebar-ready", onReady);
	attempt();
	return () => {
		disposed = true;
		cleanupWait();
		unregister();
	};
}
/**
* Creates and mounts a standardized sidebar entry under the 新会话 button.
* Uses idempotent activation (stageStore.open()) to guarantee persistent selection.
*/
function createSidebarEntry(options) {
	const { id, rank, label, iconSvg, stageStore, locale, customClassName, datasetKey, extraDatasetKeys, titleAttr = true, access = "offline", requireAuth, authReason } = options;
	const entry = document.createElement("button");
	entry.type = "button";
	if (datasetKey) entry.setAttribute(datasetKey, "");
	if (Array.isArray(extraDatasetKeys)) {
		for (const key of extraDatasetKeys) if (key) entry.setAttribute(key, "");
	}
	entry.className = `omnimux-sidebar-nav-entry ${customClassName || ""}`.trim();
	entry.innerHTML = `<span class="omnimux-sidebar-nav-entry-icon">${iconSvg}</span><span class="omnimux-sidebar-nav-entry-label"></span>`;
	const updateLabel = () => {
		paintLabel(entry, resolveLabel(label), titleAttr);
	};
	updateLabel();
	entry.addEventListener("click", () => {
		if (access === "cloud" || access === "offline" && requireAuth === true) {
			const auth = (typeof window !== "undefined" ? window : void 0)?.__omnimuxAuth;
			if (auth && typeof auth.ensureLogin === "function") {
				const reason = authReason ? resolveLabel(authReason) : resolveLabel(label);
				auth.ensureLogin({
					reason,
					kind: "explicit",
					onSuccess: () => {
						stageStore.open();
					}
				});
				return;
			}
		}
		stageStore.open();
	});
	const syncActive = () => {
		if (stageStore.getSnapshot()) entry.dataset.active = "true";
		else delete entry.dataset.active;
	};
	const unsubscribeStage = stageStore.subscribe(syncActive);
	syncActive();
	const unsubscribeLocale = typeof locale?.subscribe === "function" ? locale.subscribe(updateLabel) : () => {};
	const unregisterCoordinator = registerWhenCoordinatorReady({
		id: `${id}-entry`,
		rank,
		styles: SIDEBAR_ENTRY_COMMON_STYLES,
		styleId: "omnimux-sidebar-nav-entry-styles",
		create: () => entry
	});
	return () => {
		unregisterCoordinator();
		unsubscribeStage();
		unsubscribeLocale();
	};
}
/**
* Convenience helper for Workbench Tab sidebar entries.
* Wires `createWorkbenchStageStore` directly into `createSidebarEntry` so plugins
* do not copy-paste `window.__omnimuxWorkbench` polling boilerplate.
*/
function createWorkbenchSidebarEntry(options) {
	const { tabId, title, path, ...rest } = options;
	const stageStore = createWorkbenchStageStore({
		tabId,
		title: title ?? rest.label,
		...path ? { path } : {}
	});
	return createSidebarEntry({
		...rest,
		stageStore
	});
}
// \0dsh-ui-kit-css:src/motion/AnimatedNumber.module.css.mjs
injectCss("AnimatedNumber.module.css", ".dshUk-AnimatedNumber-value {\n  font-variant-numeric: tabular-nums;\n}\n");
// src/motion/AnimatedNumber.tsx
const VALUE_CLASS = cssClass({ "value": "dshUk-AnimatedNumber-value" }.value, "value");
function defaultFormat(v) {
	return Math.round(v).toLocaleString("en-US");
}
/**
* Tabular numeric readout with explicit opt-in live-delta interpolation.
* Skips initial-mount animation, throttles rapid streams, and honors reduced-motion.
*/
function AnimatedNumber({ value, animate = false, durationMs = 180, format = defaultFormat, className }) {
	const reducedMotion = usePrefersReducedMotion();
	const [display, setDisplay] = useState(value);
	const prevValueRef = useRef(value);
	const displayRef = useRef(value);
	const lastTriggerRef = useRef(0);
	const rafRef = useRef(0);
	displayRef.current = display;
	useEffect(() => {
		const canRaf = typeof window !== "undefined" && typeof window.requestAnimationFrame === "function";
		const now = typeof performance !== "undefined" ? performance.now() : Date.now();
		const rapid = now - lastTriggerRef.current < 100;
		lastTriggerRef.current = now;
		if (!animate || reducedMotion || !canRaf || durationMs <= 0 || !Number.isFinite(value) || !Number.isFinite(prevValueRef.current) || value === prevValueRef.current || rapid) {
			prevValueRef.current = value;
			setDisplay(value);
			return;
		}
		const from = displayRef.current;
		const to = value;
		prevValueRef.current = value;
		const start = now;
		if (rafRef.current) {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = 0;
		}
		const step = (ts) => {
			const t = Math.min(1, (ts - start) / durationMs);
			const eased = 1 - Math.pow(1 - t, 3);
			setDisplay(from + (to - from) * eased);
			if (t < 1) rafRef.current = requestAnimationFrame(step);
			else {
				rafRef.current = 0;
				setDisplay(to);
			}
		};
		rafRef.current = requestAnimationFrame(step);
		return () => {
			if (rafRef.current) {
				cancelAnimationFrame(rafRef.current);
				rafRef.current = 0;
			}
		};
	}, [
		value,
		animate,
		durationMs,
		reducedMotion
	]);
	return /* @__PURE__ */ jsx("span", {
		className: cx(VALUE_CLASS, className),
		children: format(display)
	});
}
// \0dsh-ui-kit-css:src/action-card/ChecklistActionCardBody.module.css.mjs
injectCss("ChecklistActionCardBody.module.css", ".dshUk-ChecklistActionCardBody-body {\n  padding: 12px 20px 20px;\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dshUk-ChecklistActionCardBody-headerMeta {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.dshUk-ChecklistActionCardBody-toolbar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n\n.dshUk-ChecklistActionCardBody-toolbarCount {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dshUk-ChecklistActionCardBody-toolbarExtra {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.dshUk-ChecklistActionCardBody-list {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.dshUk-ChecklistActionCardBody-item {\n  display: flex;\n  align-items: flex-start;\n  gap: 10px;\n  box-sizing: border-box;\n  width: 100%;\n  padding: 10px 12px;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l2);\n  background-color: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-primary);\n  cursor: pointer;\n  text-align: left;\n  transition:\n    background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    border-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-ChecklistActionCardBody-item:hover:not(.dshUk-ChecklistActionCardBody-itemLocked):not(.dshUk-ChecklistActionCardBody-itemDisabled) {\n  background-color: var(--dsw-alias-interactive-bg-hover);\n  border-color: var(--dsw-alias-border-l3);\n}\n\n.dshUk-ChecklistActionCardBody-item:focus {\n  outline: none;\n}\n\n.dshUk-ChecklistActionCardBody-item:focus-visible {\n  outline: 2px solid var(--dsw-alias-brand-primary);\n  outline-offset: 2px;\n}\n\n.dshUk-ChecklistActionCardBody-itemSelected {\n  background-color: var(--dsw-alias-interactive-bg-active);\n  border-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-ChecklistActionCardBody-itemSelected:hover:not(.dshUk-ChecklistActionCardBody-itemLocked):not(.dshUk-ChecklistActionCardBody-itemDisabled) {\n  background-color: var(--dsw-alias-interactive-bg-active);\n  border-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-ChecklistActionCardBody-itemLocked {\n  cursor: default;\n  background-color: var(--dsw-alias-bg-layer-2);\n}\n\n.dshUk-ChecklistActionCardBody-itemDisabled {\n  cursor: not-allowed;\n  opacity: 0.6;\n}\n\n.dshUk-ChecklistActionCardBody-checkbox {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n  width: 16px;\n  height: 16px;\n  margin-top: 2px;\n  border-radius: 4px;\n  border: 1px solid var(--dsw-alias-border-l3);\n  background-color: var(--dsw-alias-bg-layer-2);\n  transition:\n    border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),\n    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));\n}\n\n.dshUk-ChecklistActionCardBody-itemSelected .dshUk-ChecklistActionCardBody-checkbox {\n  border-color: var(--dsw-alias-brand-primary);\n  background-color: var(--dsw-alias-brand-primary);\n}\n\n.dshUk-ChecklistActionCardBody-itemLocked .dshUk-ChecklistActionCardBody-checkbox {\n  opacity: 0.45;\n}\n\n.dshUk-ChecklistActionCardBody-checkmark {\n  width: 10px;\n  height: 10px;\n  stroke: var(--dsw-alias-label-primary-foreground);\n  stroke-width: 2.2;\n  fill: none;\n  stroke-linecap: round;\n  stroke-linejoin: round;\n  opacity: 0;\n}\n\n.dshUk-ChecklistActionCardBody-itemSelected .dshUk-ChecklistActionCardBody-checkmark {\n  opacity: 1;\n}\n\n.dshUk-ChecklistActionCardBody-content {\n  display: flex;\n  flex-direction: column;\n  flex: 1;\n  min-width: 0;\n  gap: 4px;\n}\n\n.dshUk-ChecklistActionCardBody-itemHead {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 6px;\n}\n\n.dshUk-ChecklistActionCardBody-itemTitle {\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n  overflow-wrap: anywhere;\n}\n\n.dshUk-ChecklistActionCardBody-itemSubtitle {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n  overflow-wrap: anywhere;\n}\n\n.dshUk-ChecklistActionCardBody-itemDetail {\n  margin-top: 2px;\n  min-width: 0;\n}\n\n.dshUk-ChecklistActionCardBody-itemError {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-state-error-primary);\n  overflow-wrap: anywhere;\n}\n\n.dshUk-ChecklistActionCardBody-itemExtra {\n  display: flex;\n  align-items: center;\n  flex-shrink: 0;\n  gap: 6px;\n  margin-left: auto;\n}\n\n.dshUk-ChecklistActionCardBody-statusBanner {\n  padding: 10px 12px;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1);\n  background-color: var(--dsw-alias-bg-layer-2);\n  color: var(--dsw-alias-label-secondary);\n  font-size: 12px;\n  line-height: 18px;\n  overflow-wrap: anywhere;\n}\n\n.dshUk-ChecklistActionCardBody-statusSuccess {\n  border-color: var(--dsw-alias-state-success-primary);\n  background-color: var(--dsw-alias-state-success-tertiary);\n  color: var(--dsw-alias-state-success-primary);\n}\n\n.dshUk-ChecklistActionCardBody-statusWarning {\n  border-color: var(--dsw-alias-state-warn-primary);\n  background-color: var(--dsw-alias-state-warn-tertiary);\n  color: var(--dsw-alias-state-warn-label);\n}\n\n.dshUk-ChecklistActionCardBody-statusDanger {\n  border-color: var(--dsw-alias-state-error-primary);\n  background-color: var(--dsw-alias-interactive-bg-hover-danger);\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dshUk-ChecklistActionCardBody-receipt {\n  min-width: 0;\n}\n\n.dshUk-ChecklistActionCardBody-footer {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  flex-wrap: wrap;\n  gap: 8px;\n  margin-top: 2px;\n}\n\n@media (max-width: 520px) {\n  .dshUk-ChecklistActionCardBody-body {\n    padding: 12px 14px 16px;\n  }\n\n  .dshUk-ChecklistActionCardBody-item {\n    flex-wrap: wrap;\n  }\n\n  .dshUk-ChecklistActionCardBody-itemExtra {\n    margin-left: 26px;\n    width: calc(100% - 26px);\n  }\n\n  .dshUk-ChecklistActionCardBody-footer {\n    justify-content: stretch;\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dshUk-ChecklistActionCardBody-item,\n  .dshUk-ChecklistActionCardBody-checkbox {\n    transition: none;\n  }\n}\n");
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
							className: cx(ChecklistActionCardBody_module_css_default.item, checked && ChecklistActionCardBody_module_css_default.itemSelected, locked && ChecklistActionCardBody_module_css_default.itemLocked, disabled && ChecklistActionCardBody_module_css_default.itemDisabled),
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
export { ACCENT_CHANGE_EVENT, ACCENT_DATA_ATTR, ACCENT_PRESETS, ACCENT_PRESET_IDS, ACCENT_STORAGE_KEY, ACCENT_TOKENS_CSS, AnimatedNumber, Badge, Button, CardGrid, ChecklistActionCardBody, ComposerCard, ConfirmModal, CopyButton, DEFAULT_ACCENT_PRESET, DataTable, Divider, Drawer, DrawerPortal, DropdownSelect, DurationControl, EmptyState, FilterBar, GenWaveCard, IconButton, IconCheckOutline16, IconChevronDownOutline14, IconChevronLeftOutline14, IconChevronUpOutline14, IconCloseFill14, IconCloseOutline16, IconCopyOutline16, IconDownloadOutline16, IconEditOutline16, IconEllipsisOutline16, IconLoadingOutline16, IconPaperclipOutline16, IconPlayOutline16, IconPlusOutline16, IconRefreshOutline14, IconRefreshOutline16, IconRightUpOutline14, IconSearchOutline16, IconSendOutline16, IconStopFill16, IconSwap, IconTrashOutline16, InputField, L1_SURFACE_ATTR, L1_SURFACE_VALUE, MATERIAL_TOKENS_CSS, MATERIAL_VARS, MOTION_TOKENS_CSS, MOTION_VARS, MediaCard, ModalDialog, PageHeader, SearchField, SelectableTile, StageContainer, StatBar, Switch, TAB_ORDER_CHANGE_EVENT, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, Toolbar, applyAccentPreset, applyTabOrder, clampAndSnapDuration, computeDragReorderLayout, copyToClipboard, createPortalSafe, createSidebarEntry, createStageStore, createWorkbenchSidebarEntry, createWorkbenchStageStore, durationPercent, ensureAccentTokens, ensureMaterialTokens, ensureMotionTokens, focusFirstDescendant, formatDurationNumber, getPrefersReducedMotion, getStepPrecision, initAccentPreference, isAccentPresetId, normalizeAccentPreset, normalizeTabOrder, parseDurationInput, readAccentPreset, readTabOrder, reorderTabIds, resolveDragTargetIndex, resolveInitialTabId, resolvePortalContainer, roundToPrecision, stepDurationValue, subscribeAccentPreset, trapFocus, usePrefersReducedMotion, usePresence, writeTabOrder };

//# sourceMappingURL=index.js.map