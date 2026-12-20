import { injectCss } from "../internal/injectCss.ts";

export const L1_SURFACE_ATTR = "data-omnimux-surface";
export const L1_SURFACE_VALUE = "l1-glass";

/**
 * Shared L1 optical frosted glass surface variables (--omnimux-surface-l1-*).
 * Raw rgba() values live here rather than in .module.css so dsh-ui-kit CSS
 * modules stay strictly token-only. Reduced transparency collapses cleanly to
 * the opaque host base canvas without blur.
 */
export const MATERIAL_VARS = {
  l1LightBg: "rgba(255, 255, 255, 0.78)",
  l1DarkBg: "rgba(27, 27, 29, 0.76)",
  l1LightBorder: "rgba(0, 0, 0, 0.06)",
  l1DarkBorder: "rgba(255, 255, 255, 0.08)",
  l1Backdrop: "blur(20px) saturate(180%)",
  l1Shadow: "var(--dsw-elevation-soft, 0 1px 2px rgba(0, 0, 0, 0.04))",
} as const;

export const MATERIAL_TOKENS_CSS = `:root {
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

export function ensureMaterialTokens(): void {
  injectCss("omnimux-material-tokens", MATERIAL_TOKENS_CSS);
}

ensureMaterialTokens();
