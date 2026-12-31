---
name: agent-release-ops
description: >-
  Agent-first runbook for OmniMux local desktop release qualification, plugin
  tier gating, decoupled beta-to-stable promotion, monotonic canary rollout,
  zero-sudo loopback update drills, and audited emergency stop-bleed rollback.
  Use when running `release:ctl`, `release:drill`, changing plugin release
  tiers in `app/config/plugin-tiers.json`, preparing desktop release candidates,
  or responding to a faulty desktop release.
---

# Agent Release Operations

Use this runbook to operate OmniMux's local desktop release control plane as an
Agent-driven, deterministic state machine. Every command emits structured
`--json` output, enforces immutable candidate records, and requires explicit
human approval (`approvalHash`) before any live publication write.

## Core Invariants

1. **Whole-package lock & single runtime version**: Desktop shell and bundled
   product plugins ship together from the repository root (`app/` + `plugins/`).
   Installed apps never hot-update executable plugins on launch.
2. **Module maturity gating (`app/config/plugin-tiers.json`)**:
   - `alpha`: local Dev R&D only (excluded from `app.asar`, market index, and npm).
   - `beta`: bundled inside the app, off-by-default for users, marked with beta suffix.
   - `preview`: default-on and listed in the market.
   - Never land unfinished or unverified features directly in `preview`.
3. **Build once, promote across channels**: Plain `x.y.z` signed installers are
   promoted to `beta` first without touching `releases/latest/*` or
   `plugins/dsh-index.json`, then the exact same verified bytes promote to
   `stable` at a 10% canary rollout before advancing monotonically (`10 -> 30 -> 100`).
4. **No auto-downgrade**: Clients reject equal or older versions. Emergency
   `stop-bleed` rollback only re-points the channel feed to a verified older
   snapshot so un-updated clients stop receiving the faulty build; already-updated
   clients require a higher forward-fix patch version.

## Standard Agent State Machine

Run all commands from the repository root:

1. **Inspect current state and next legal actions**:
   `corepack pnpm release:ctl status --json`
2. **Run local deterministic preflight (version sync, plugin tiers, DSH metadata, public boundaries, channel admission)**:
   `corepack pnpm release:ctl preflight --version <x.y.z> --channel beta --json`
3. **Register signed installers into the immutable candidate ledger** (re-registering identical hashes is idempotent; hash drift fails loudly):
   `corepack pnpm release:ctl register --version <x.y.z> --dir <signed-artifacts-dir> --json`
4. **Qualify candidate via zero-sudo real-code loopback drill** (exercises real `manifest.ts` and `downloader.ts` across all 7 scenarios):
   `corepack pnpm release:ctl qualify --version <x.y.z> --json`
   (Standalone synthetic drill without a candidate: `corepack pnpm release:drill --json`.)
5. **Plan `beta` promotion** (leaves `releases/latest/*` untouched):
   `corepack pnpm release:ctl plan-promote --version <x.y.z> --channel beta --json`
6. **Plan `stable` canary promotion** (defaults to `10%` rollout; requires a recorded `beta` promotion or explicit `--allow-direct-stable-reason`):
   `corepack pnpm release:ctl plan-promote --version <x.y.z> --channel stable --rollout-percentage 10 --json`
7. **Plan monotonic rollout expansion** (`10 -> 30 -> 100`; decreases and artifact drift are rejected):
   `corepack pnpm release:ctl plan-rollout --version <x.y.z> --channel stable --rollout-percentage 30 --json`

## Emergency Stop-Bleed Protocol

When a severe regression is confirmed on a live channel:

1. Generate an audited rollback plan referencing a verified archived snapshot:
   `corepack pnpm release:ctl plan-stop-bleed --channel stable --expected-live-version <bad-ver> --target-version <good-ver> --reason "<at least 10 chars>" --json`
2. Present the returned `approvalSummaryZh`, `warningZh`, and `approvalHash` to the user.
3. After explicit human approval, execute with `--confirm-human-approval <approvalHash>`.
4. Ship a strictly higher patch version forward-fix through the standard state machine for devices that already updated to `<bad-ver>`.

## Authorization & Safety Boundaries

- Present the plan's `approvalSummaryZh` and exact `approvalHash` before running
  `execute-plan` without `--dry-run`. Never run live R2 syncs, CDN purges,
  public Git tags, GitHub Releases, or npm publishes without explicit user approval.
- Dry-run verification is always safe without credentials:
  `corepack pnpm release:ctl execute-plan --plan <plan.json> --confirm-human-approval <approvalHash> --dry-run --json`
- Never commit `app/.build/release-ledger/`, secrets, signing keys, tokens,
  internal endpoints, or local absolute paths.
- Each `approvalHash` is single-use: `execute-plan` blocks replay of executed
  or in-progress approvals (and locks `partial-executed` approvals with
  `purgePending: true` if R2 upload succeeded before CDN purge failed), while
  releasing the claim on pre-upload failures so transient setup errors can be
  retried cleanly. Always generate a fresh plan before re-running after a
  successful or partial execution; for `partial-executed` locks, run the
  reported `node app/scripts/cf-purge-cache.mjs --version <ver> --channel <channel>`
  command to finish pending CDN cache invalidation instead of re-uploading artifacts.

## Cloud Workflow (`r2-publish.yml`)

After explicit approval to publish or mutate live CDN state from `main` or
`release/v<semver>`:

1. **Promote plain `x.y.z` to `beta` first** (never updates `releases/latest/*`,
   `plugins/dsh-index.json`, or `stable` manifests; archives snapshots under
   `api/desktop/snapshots/beta/v<ver>/`):
   `mode=publish`, `channel=beta`, `version=<x.y.z>`, `rollout_percentage=100` (or `10` for canary test)
2. **Promote same verified bytes to `stable`** (defaults to `10%` canary, syncs
   market index and `releases/latest/*`):
   `mode=publish`, `channel=stable`, `version=<x.y.z>`, `rollout_percentage=10`
3. **Expand rollout monotonically** (`10 -> 30 -> 100`; supports `dry_run=true`):
   `mode=rollout`, `channel=<beta|stable>`, `version=<x.y.z>`, `rollout_percentage=<next>`
4. **Cloud emergency `stop-bleed`** (fetches archived snapshot directly from R2
   `api/desktop/snapshots/<channel>/v<target>/`, verifies signature and artifact HEAD;
   supports `dry_run=true`):
   `mode=stop-bleed`, `channel=<beta|stable>`, `version=<good-ver>`, `expected_live_version=<bad-ver>`, `reason="<>=10 chars>"`

## Automated Progressive Rollout (`r2-auto-rollout.yml`)

After `r2-publish.yml` promotes a release to `stable` (default `10%`), the hourly
`.github/workflows/r2-auto-rollout.yml` workflow evaluates safety gates and
advances monotonically (`10 -> 30 -> 100`) without local machine dependency:

- **Cadence & window**: `12h` soak at `10%`, `12h` soak at `30%` (measured from
  `rollout.stageUpdatedAt`, falling back to `publishedAt`), promoting only inside
  `09:00-22:00 Asia/Shanghai`.
- **Shared lock**: Shares concurrency group `r2-live-stable` with manual
  `r2-publish.yml` dispatches so promotions and rollbacks never race. Because
  GitHub Actions retains at most 1 running and 1 pending run per group, if you
  queue `stop-bleed` while a long `publish` is running, verify the pending
  `stop-bleed` run is not evicted by the hourly `:15` cron trigger.
- **Fail-closed brakes**:
  - Manual pause: set repository variable `OMNIMUX_AUTO_ROLLOUT_PAUSED=true`.
  - Blocker issues: open any GitHub issue labeled `release-blocker`.
  - Rollback lock: `stop-bleed` writes `api/desktop/rollout-state/<channel>.json`
    with `halted: true`; only a new full `publish` clears it.
  - Integrity & smoke: verifies v1+v2 parity, Ed25519 signature, 3-platform HEAD
    sizes, and authoritative `desktop-packaged-smoke.yml` (prefers
    `release/v<ver>` or release tag commit over `main`).
- **Dry-run preview**: `gh workflow run r2-auto-rollout.yml --ref main -f dry_run=true`.
