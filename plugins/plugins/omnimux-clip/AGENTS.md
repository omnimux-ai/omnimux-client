# omnimux-clip

Video editor plugin (`omnimux-clip`), embedding OpenReel with Host-backed project storage, managed media handoff, and Agent editing tools. Root [AGENTS.md](../../../AGENTS.md) and [plugins/AGENTS.md](../../AGENTS.md) apply; product overview lives in [README.md](README.md).

## Priority engineering benchmarks

Before designing or evolving `omnimux-clip` Agent tools, headless preview/rendering, shadow drafts, timeline semantics, or recreation workflows, study the three reference projects registered in [领域对标索引](../../../docs/benchmarks.yaml) (`video-editor-agent-and-timeline`) and [研究与决策指引](../../../docs/development-research.md):

- **`Augani/openreel-video`** (MIT, pinned `ed150e8900a6b75713d4fd57418ea132e1a0a888`; current vendored baseline `v1.0.0` / `c8f33f212c8d39ff9cfabb3302a44423d8dad83d`): native upstream reference for windowless hidden-renderer MCP bridge, typed lazy tool groups, `get_capabilities`, error-code fix hints, and snapshot-rollback `HeadlessHost`.
- **`nexu-io/openmotion`** (Apache-2.0, pinned `7390abc9237e80bf1846d5975f00a532c5c5466c`): reference for strict composite edit schemas with runnable examples, revision/idempotency conflict boundaries, deterministic headless export verification, and video recreation workflows.
- **`robbietilton/Editroom`** (MIT, pinned `v1.7.2` / `34eefa77b8a76a6d012d4a7f98cae8efae62f0bd`): reference for Agent-ergonomic timeline instructions (explicit Z-order and overwrite receipts), engine-direct frame snapshots including drafts without focus stealing, exact-timestamp contact sheets, and self-healing bounds errors.

Adopt engineering ideas as original Node/React/WebCodecs implementations or contract-compliant upstream syncs only; never copy third-party code, copy, or assets outside [openreel-vendor-contract.md](../../docs/contracts/openreel-vendor-contract.md).

## Hard bounds

- **Vendor seam discipline**: Keep UI/theme/presence/simple-mode adaptations outside `src/client/openreel/` with minimal declarative seams documented in [openreel-vendor-contract.md](../../docs/contracts/openreel-vendor-contract.md).
- **Managed media & security**: Resolve cross-plugin media through Hub `mediaResolver` and Host authorization seams only; never allow raw host path bypasses or leak filesystem paths in errors; keep motion code execution sandboxed.
- **State, revision & confirmation truth**: Keep live/headless edits bound to `baseRevision` and `baseRevisionEpoch`; never report degraded/simulated previews as live renderer output; require `confirm: true` for exports and `confirmDestructive: true` for destructive track/timeline clears per [clip-live-control.md](../../docs/contracts/clip-live-control.md).

## Verify

- Docs / rules only: `git diff --check` and `node --test plugins/scripts/verify-agents-md.test.mjs`
- Plugin build & unit tests: `corepack pnpm --dir plugins run build:all && corepack pnpm --filter omnimux-clip test`
- Tool contracts: `corepack pnpm --dir plugins run verify:tools && corepack pnpm --dir plugins run test:agent-tools`
