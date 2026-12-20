import { injectCss } from "../internal/injectCss.ts";

export type AccentPresetId = "indigo" | "sky" | "mint" | "coral";

export interface AccentPalette {
  readonly solid: string;
  readonly hover: string;
  readonly onSolid: string;
  readonly container: string;
  readonly onContainer: string;
  readonly ring: string;
  readonly halo: string;
}

export interface AccentPresetSpec {
  readonly id: AccentPresetId;
  readonly label: string;
  readonly labelEn: string;
  readonly light: AccentPalette;
  readonly dark: AccentPalette;
}

export const DEFAULT_ACCENT_PRESET: AccentPresetId = "indigo";
export const ACCENT_PRESET_IDS: readonly AccentPresetId[] = ["indigo", "sky", "mint", "coral"] as const;
export const ACCENT_STORAGE_KEY = "omnimux.ui.accent";
export const ACCENT_DATA_ATTR = "data-omnimux-accent";
export const ACCENT_CHANGE_EVENT = "omnimux-accent-change";

export const ACCENT_PRESETS: Readonly<Record<AccentPresetId, AccentPresetSpec>> = {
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
      halo: "rgba(99, 102, 241, 0.16)",
    },
    dark: {
      solid: "#b0b2ff",
      hover: "#c4c5ff",
      onSolid: "#0b0d12",
      container: "rgba(176, 178, 255, 0.17)",
      onContainer: "#ceceff",
      ring: "rgba(176, 178, 255, 0.62)",
      halo: "rgba(129, 140, 248, 0.22)",
    },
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
      halo: "rgba(59, 130, 246, 0.16)",
    },
    dark: {
      solid: "#8cc2ff",
      hover: "#a8d2ff",
      onSolid: "#0b0d12",
      container: "rgba(140, 194, 255, 0.17)",
      onContainer: "#b8dcff",
      ring: "rgba(140, 194, 255, 0.62)",
      halo: "rgba(96, 165, 250, 0.22)",
    },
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
      halo: "rgba(16, 185, 129, 0.16)",
    },
    dark: {
      solid: "#6ee7b7",
      hover: "#86efac",
      onSolid: "#0b0d12",
      container: "rgba(110, 231, 183, 0.17)",
      onContainer: "#a7f3d0",
      ring: "rgba(110, 231, 183, 0.62)",
      halo: "rgba(52, 211, 153, 0.22)",
    },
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
      halo: "rgba(234, 88, 12, 0.16)",
    },
    dark: {
      solid: "#fdba74",
      hover: "#fed7aa",
      onSolid: "#0b0d12",
      container: "rgba(253, 186, 116, 0.17)",
      onContainer: "#fed7aa",
      ring: "rgba(253, 186, 116, 0.62)",
      halo: "rgba(251, 146, 60, 0.22)",
    },
  },
};

function paletteToCssDecls(palette: AccentPalette): string {
  return [
    `  --omnimux-accent-solid: ${palette.solid};`,
    `  --omnimux-accent-hover: ${palette.hover};`,
    `  --omnimux-accent-on-solid: ${palette.onSolid};`,
    `  --omnimux-accent-container: ${palette.container};`,
    `  --omnimux-accent-on-container: ${palette.onContainer};`,
    `  --omnimux-accent-ring: ${palette.ring};`,
    `  --omnimux-accent-halo: ${palette.halo};`,
  ].join("\n");
}

function buildAccentTokensCss(): string {
  const def = ACCENT_PRESETS[DEFAULT_ACCENT_PRESET];
  const blocks: string[] = [
    `:root {\n${paletteToCssDecls(def.light)}\n}`,
    `body[data-ds-dark-theme],\n:root[data-theme="dark"],\n[data-theme="dark"] {\n${paletteToCssDecls(def.dark)}\n}`,
  ];

  for (const id of ACCENT_PRESET_IDS) {
    const spec = ACCENT_PRESETS[id];
    blocks.push(
      `:root[${ACCENT_DATA_ATTR}="${id}"],\n[${ACCENT_DATA_ATTR}="${id}"] {\n${paletteToCssDecls(spec.light)}\n}`,
    );
    blocks.push(
      `:root[${ACCENT_DATA_ATTR}="${id}"] body[data-ds-dark-theme],\n:root[${ACCENT_DATA_ATTR}="${id}"] [data-theme="dark"],\n:root[${ACCENT_DATA_ATTR}="${id}"][data-theme="dark"],\nbody[data-ds-dark-theme][${ACCENT_DATA_ATTR}="${id}"],\nbody[data-ds-dark-theme] [${ACCENT_DATA_ATTR}="${id}"],\n[data-theme="dark"] [${ACCENT_DATA_ATTR}="${id}"],\n[data-theme="dark"][${ACCENT_DATA_ATTR}="${id}"] {\n${paletteToCssDecls(spec.dark)}\n}`,
    );
  }

  return `${blocks.join("\n\n")}\n`;
}

export const ACCENT_TOKENS_CSS = buildAccentTokensCss();

export interface AccentStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface AccentTargetLike {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

export interface ApplyAccentOptions {
  root?: AccentTargetLike | null;
  storage?: AccentStorageLike | null;
  persist?: boolean;
}

export function isAccentPresetId(value: unknown): value is AccentPresetId {
  return typeof value === "string" && (ACCENT_PRESET_IDS as readonly string[]).includes(value);
}

export function normalizeAccentPreset(value: unknown): AccentPresetId {
  return isAccentPresetId(value) ? value : DEFAULT_ACCENT_PRESET;
}

function defaultStorage(): AccentStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch (error) {
    console.warn("[dsh-ui-kit/accent] localStorage unavailable:", error);
    return null;
  }
}

export function readAccentPreset(storage?: AccentStorageLike | null): AccentPresetId {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return DEFAULT_ACCENT_PRESET;
  try {
    return normalizeAccentPreset(store.getItem(ACCENT_STORAGE_KEY));
  } catch (error) {
    console.warn("[dsh-ui-kit/accent] failed to read accent preference:", error);
    return DEFAULT_ACCENT_PRESET;
  }
}

export function applyAccentPreset(
  preset: AccentPresetId | string,
  options: ApplyAccentOptions = {},
): AccentPresetId {
  const resolved = normalizeAccentPreset(preset);
  const root = options.root === undefined
    ? (typeof document !== "undefined" ? document.documentElement : null)
    : options.root;
  if (root) {
    root.setAttribute(ACCENT_DATA_ATTR, resolved);
  }
  if (options.persist !== false) {
    const store = options.storage === undefined ? defaultStorage() : options.storage;
    if (store) {
      try {
        store.setItem(ACCENT_STORAGE_KEY, resolved);
      } catch (error) {
        console.warn("[dsh-ui-kit/accent] failed to persist accent preference:", error);
      }
    }
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent<AccentPresetId>(ACCENT_CHANGE_EVENT, { detail: resolved }));
    } catch (error) {
      console.warn("[dsh-ui-kit/accent] failed to dispatch accent change event:", error);
    }
  }
  return resolved;
}

export function initAccentPreference(options: Omit<ApplyAccentOptions, "persist"> = {}): AccentPresetId {
  const root = options.root === undefined
    ? (typeof document !== "undefined" ? document.documentElement : null)
    : options.root;
  const existing = root?.getAttribute(ACCENT_DATA_ATTR);
  if (isAccentPresetId(existing)) {
    return existing;
  }
  const stored = readAccentPreset(options.storage);
  if (root) {
    root.setAttribute(ACCENT_DATA_ATTR, stored);
  }
  return stored;
}

export function subscribeAccentPreset(listener: (preset: AccentPresetId) => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return () => {};
  }
  const onCustomEvent = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    listener(normalizeAccentPreset(detail));
  };
  const onStorageEvent = (event: StorageEvent) => {
    if (event.key !== ACCENT_STORAGE_KEY) return;
    listener(normalizeAccentPreset(event.newValue));
  };
  window.addEventListener(ACCENT_CHANGE_EVENT, onCustomEvent);
  window.addEventListener("storage", onStorageEvent);
  return () => {
    window.removeEventListener(ACCENT_CHANGE_EVENT, onCustomEvent);
    window.removeEventListener("storage", onStorageEvent);
  };
}

export function ensureAccentTokens(): void {
  injectCss("omnimux-accent-tokens", ACCENT_TOKENS_CSS);
}

ensureAccentTokens();
if (typeof document !== "undefined") {
  initAccentPreference();
}
