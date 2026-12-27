# Social Anti-Risk P1 Review Cleanup Spec (#1279)

- **Level**: L1 follow-up cleanup from PR #1274 (`specs/social-anti-risk-p1-hardening.spec.md`)
- **Scope**: `omnimux-social` only; no public API, MCP tool schema, or UI layout changes.

## Changes

1. **Bounded macOS `osx` / `os\s*x` matching (`src/engine/persona-picker.js`)**:
   - Anchor `osx` and `os\s*x` inside `MACOS_OS_RE` using the same non-letter prefix and digit/non-letter/end suffix boundaries as `macos|mac|darwin`.
   - Continues matching `osx`, `osx14`, `OS X`, `OS X 10.15`, `mac14`, `macos15`, `darwin` while rejecting `chaos x`, `boss x`, `os xtreme`, `posxd`, `macaroni`.
2. **Shared OS family check in ConsistencyGuard (`src/engine/consistency.js`)**:
   - Reuse `normalizePersonaOsFamily('', pid)` inside `checkPersonaHostOs` instead of separate regexes, aligning compact OS detection (`mac14`, `macos15`, `osx14`, `win11`) across `persona-picker.js`, `profile-overrides-guard.js`, and `consistency.js`.
3. **Expanded security guard & lock tests (`src/risk/anti-risk-p1.test.js`, `src/risk/anti-risk-p0.test.js`, `src/engine/persona-picker.test.js`)**:
   - Verify `evaluateAccountConsistency` flags compact cross-OS IDs and skips false substring hits.
   - Verify MCP URL guard denies `{ bad: 1 }`, `123`, `true`, `false`, `0`, `''`, and `'   '` across top-level `args.urls`, `args.plan.urls`, and `args.spec.urls`, while allowing omitted `undefined`/`null`.
   - Verify `confirmPublish` with `caller: 'agent'` cannot bypass a record carrying `overrideColdStartLock: true`, while `caller: 'ui'` can.
4. **Exported `parseStrictInt` & modal behavioral tests (`src/client/RiskGuardTab.jsx`, `src/client/risk-guard-modal.test.js`)**:
   - Hoist and export `parseStrictInt` from `RiskGuardTab.jsx` without changing validation semantics.
   - Add JSDOM behavioral tests in `src/client/risk-guard-modal.test.js` (leaving existing `src/client/anti-risk-ui.test.js` untouched) verifying `parseStrictInt` boundaries and inline error rendering/clearing/submission gating in the quick-warmup and multi-day farm modals.

## Verification

- `omnimux-social` build and full `build:all`.
- Targeted `node --test` on `persona-picker.test.js`, `anti-risk-p0.test.js`, `anti-risk-p1.test.js`, `anti-risk-ui.test.js`, and `risk-guard-modal.test.js`.
- `scan-ui-gates.mjs`, `bundle-lock.mjs --check`, `workspace-check.mjs --check`, and `corepack pnpm prepush:check`.
