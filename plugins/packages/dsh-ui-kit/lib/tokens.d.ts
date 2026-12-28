/**
 * Unified OmniMux motion language (--omnimux-motion-* CSS custom properties).
 * Intentionally uses `--omnimux-motion-*` instead of `--dsw-*` because upstream runtime
 * `--dsw-*` tokens are strictly allowlist-locked by verify-dsw-tokens.mjs.
 */
declare const MOTION_VARS: {
  readonly easeOut: "cubic-bezier(0.16, 1, 0.3, 1)";
  readonly easeSpatial: "cubic-bezier(0.32, 0.72, 0, 1)";
  readonly easeExit: "cubic-bezier(0.32, 0, 0.67, 0)";
  readonly easeLinear: "linear";
  readonly easeSpring: "linear(0, 0.009, 0.035 2.1%, 0.141 4.4%, 0.723 12.9%, 0.938 16.7%, 1.017 19.3%, 1.044 21.8%, 1.048 24.5%, 1.038 27.9%, 1.011 36.1%, 0.998 44.6%, 1.001 58.6%, 1)";
  readonly durPress: "90ms";
  readonly durFast: "140ms";
  readonly durBase: "200ms";
  readonly durSheet: "260ms";
  readonly durSpring: "320ms";
  readonly durReducedOpacity: "120ms";
  readonly pressScale: "0.96";
  readonly pressScaleSubtle: "0.985";
};
declare const MOTION_TOKENS_CSS: string;
declare function ensureMotionTokens(): void;
declare function ensureAccentTokens(): void;
export { MOTION_TOKENS_CSS, MOTION_VARS, ensureAccentTokens, ensureMotionTokens };
//# sourceMappingURL=tokens.d.ts.map