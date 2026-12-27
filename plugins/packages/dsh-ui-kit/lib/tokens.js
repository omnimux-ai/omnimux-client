import { t as injectCss } from "./injectCss-B7-qzzJF.js";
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
function initAccentPreference(options = {}) {
	const root = options.root === void 0 ? typeof document !== "undefined" ? document.documentElement : null : options.root;
	const existing = root?.getAttribute(ACCENT_DATA_ATTR);
	if (isAccentPresetId(existing)) return existing;
	const stored = readAccentPreset(options.storage);
	if (root) root.setAttribute(ACCENT_DATA_ATTR, stored);
	return stored;
}
function ensureAccentTokens() {
	injectCss("omnimux-accent-tokens", ACCENT_TOKENS_CSS);
}
ensureAccentTokens();
if (typeof document !== "undefined") initAccentPreference();
export { MOTION_TOKENS_CSS, MOTION_VARS, ensureAccentTokens, ensureMotionTokens };

//# sourceMappingURL=tokens.js.map