---
name: tool-contract-testing
description: >-
  Runbook for turning OmniMux agent tool errors, model catalog drift, parameter
  validation mismatches, and cross-plugin media handoff failures into
  deterministic automated tests. Use when modifying plugin tool definitions,
  model catalog projections, capability aliases, mediaResolver providers or
  consumers, or triaging runtime failures reported by `pnpm tool:errors`.
---

# Tool Contract Testing

Use this runbook to ensure agent tool and model-catalog defects fail loudly in
automated tests so agents detect and fix regressions before merge.

## When to Activate

- Adding or changing any plugin business capability, HTTP write/action route, or domain Store/Service method (even if the task starts from UI).
- Changing any tool schema, description, `execute()` validator, or error message.
- Changing model catalog projection, Contract v2 aliases, default selection,
  replacement suggestions, or template model IDs.
- Adding or changing a `mediaResolver` provider or a tool that consumes
  `@inspiration`, `@asset`, `@product`, or local session media paths.
- Fixing a runtime failure surfaced in `pnpm tool:errors` or a live session.

## Five Required Regression Checks

### 1. Mutated Live Catalog Snapshot (Catalog Drift)

Never rely solely on the bundled static snapshot. Tests must inject an isolated
snapshot (temporary `DSH_HOME`) that simultaneously:
- Removes a previously bundled/legacy model ID and verifies it disappears from
  tool `model.enum`, defaults, templates, and fallback suggestions.
- Adds a previously unseen Contract v2 model ID declaring `chat` with `image` or
  `video` inputs and verifies read-only aliases (such as `vision_chat`) resolve
  from declared inputs without hardcoded allowlists.
- Emits `omnimux/model-catalog-updated` and verifies dynamic tool re-registration
  updates live schemas (and stays a no-op when unchanged, retries after failure,
  and disposes cleanly).

### 2. Full Enum Branches & Out-of-Range Self-Healing Errors

Because DSH JSON Schema omits `minimum`/`maximum`/`minLength` keywords, testing
only `integer: 1` or `enum[0]` misses real validation bugs. For every changed
tool parameter:
- Exercise every enum/mode branch (including conditional required fields such as
  `dest` for multi-capability calls).
- Pass out-of-range numbers, negative values, and oversized counts; assert the
  error is actionable (states the allowed range or required field and
  remediation), never a bare `invalid-json`.
- Assert no fake missing-parameter error occurs when required arguments are
  supplied, and outputs contain lossless JSON (no `undefined` or sparse holes).

### 3. Cross-Plugin Managed Media Handoff

Whenever a tool produces or consumes media handles:
- Resolve through the real Hub `mediaResolver` seam rather than mocking a local
  directory path inside a single plugin.
- Cover allowed managed handles (`@inspiration/{id}`, `@asset/{id}`,
  `@product/{id}` via `product-media` scope, or domain equivalent),
  in-workspace session files, and rejected paths (outside workspace, symlink
  escape, wrong magic bytes).
- Confirm error messages do not leak host absolute paths or secrets.

### 4. `tool:errors` to Failing-Test Loop

When triaging a real session failure:
1. Run `corepack pnpm --dir plugins run tool:errors --home "<target-dsh-home>" --json`
   (never print secrets or copy raw cookies/tokens into repo fixtures).
2. Capture a sanitized minimal repro as a permanent test under the owning
   plugin or `plugins/scripts/` that fails before the fix and passes after.
3. Prove revert/restore (or mutation failure) before shipping the fix.
4. Re-check `tool:errors` after live verification to confirm zero new failures
   of that bucket.

### 5. Dual-Surface Parity & Anti-Bloat Audit

When adding or changing plugin business capabilities or HTTP write/action routes:
1. Audit every plugin HTTP write/action route and domain Store operation; map
   each to a registered `ctx.tools` tool or an explicit `ui-only` exemption
   (with rationale >= 10 chars) in
   `plugins/docs/contracts/plugin-route-tool-parity.json` (never add new
   `legacy-ratchet` entries).
2. Prefer extending existing tools or aggregating related actions behind mode
   parameters instead of creating one tool per UI button (keep each tool schema
   `<= 2000` serialized chars).
3. Enforce progressive disclosure: list/search tools return compact summaries
   (no full nested blobs or full media galleries); detail tools (`*_get`) return
   full payloads and sanitized broken-media diagnostics.
4. Register every vertical plugin tool in
   `plugins/plugins/omnimux/src/tools/domains.js`,
   `plugins/plugins/omnimux-market/src/expert-tool-domains.ts`,
   `dsh.manifest.json`, and
   `plugins/docs/contracts/plugin-agent-tools-inventory.md` so cold-start
   sessions keep them lazily unloaded.
5. Run `corepack pnpm --dir plugins run verify:tools` and
   `node plugins/scripts/test-agent-tools.mjs --all --budget` to prove route
   coverage, lazy-domain membership, lossless JSON, and context budget parity.

## Minimal Verification Commands

Run from the repository root:

- Static tool declaration & inventory parity:
  `corepack pnpm --dir plugins run verify:tools`
- Layers 1 to 5 tool contract, sandbox execution, replay, security, budget:
  `node plugins/scripts/test-agent-tools.mjs --all --budget`
  and `node --test plugins/scripts/test-agent-tools.test.mjs`
- Model contracts, modality matrix, cross-plugin alignment, snapshot floor:
  `corepack pnpm --dir plugins run verify:model-contracts`
  and `corepack pnpm --dir plugins run catalog:snapshot:check`
- Pre-push aggregate gate:
  `corepack pnpm prepush:check`

## Public-Repo Safety

Keep all test fixtures, error messages, and documentation free of local absolute
paths, live tokens, cookies, internal endpoints, and private operational references.
