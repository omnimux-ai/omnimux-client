# plugins（omnimux-client）

Out-of-tree OmniMux product plugins for official DeepSeek Harness. This directory is the plugin tree inside the `omnimux-client` repository; run repository commands from the repository root (`..`), not from any parent checkout. Root rules live in [../AGENTS.md](../AGENTS.md); each plugin's own rules live in its nested `AGENTS.md`.

## Working agreements

- Prose defaults to concise Simplified Chinese; code and identifiers stay English.
- The coordinator keeps shared Git state and final integration, and gives each delegate inputs, write scope, and completion evidence.
- Read product positioning before product-facing work; existing plugins and historical social-marketing plans do not expand the product scope or prove delivery.

## Hard bounds

- **Product baseline.** The baseline is a brand-new user's machine after install and sign-in, not the dev machine. Dev-only state (local model services, compat proxies, dev profiles, dev ports or model aliases, absolute checkout paths) MUST NOT be a default, first choice, or silent fallback — only an explicit opt-in that fails loudly (product baseline).
- **No exclusive runtime modes.** Official account, local CLI, and user API are coexisting channels, never a global mutually exclusive mode; models bind per consumption scenario (chat / multimodal analysis / media generation) and the hub resolves the permitted channel for each call and honors explicit group selection. Never disable a capability because the chat model lacks it, never tell users to "switch mode", never swallow upstream errors in an empty `catch` (hub § channels).
- **Hub owns integration.** Chrome, auth, credentials, provider HTTP, model routes, and execution seams (incl. `mediaResolver` for cross-plugin managed media) live only in `plugins/omnimux/`; domain plugins use `ctx.get` / `omnimux_*` seams, gate vertical prompt sections via `host-kit`, put dynamic prompt state in `systemPrompt.context({ ..., interpolate: false })`, own only their stores, and never import hub internals, ship provider clients, or store keys. Background AI analysis, extraction, or summary MUST read [headless-skill-execution.md](docs/contracts/headless-skill-execution.md) and call Hub `headlessSkill`. Hub-side rules: [plugins/omnimux/AGENTS.md](plugins/omnimux/AGENTS.md).
- **Secrets and irreversible writes.** Never log secrets; inject runtime secrets via `omnimux tokens exec` or the process environment. Account, credential, publication, and production writes need explicit authorization; real-money transactions are human-only.
- **Official DSH is read-only.** Product source stays here, never in `deepseek-harness/packages/` or upstream PRs; no `apps/desktop/` in the official clone. MUST NOT modify official DSH source, submodules, copies, or packages, including via patch/apply/reset scripts; use plugin/shell/config seams. Pin/RC changes follow harness-pin and the RC skill with its full report.
- **Packaging.** Install through packaged `dsh plugin`; keep `@deepseek-ai/dsh-base`, `@deepseek-ai/dsh-web-app`, and `omnimux`. Configuration uses official Settings seats; app pages use workbench Tabs; libraries never `claimProductStage`.
- **User-facing config.** Bind `configForms` scope on `plugins.item` / `plugins.detail.section`; model options come from the live `/omnimux/model-catalog`.
- **Licenses.** AGPL-3.0; no third-party (A)GPL ([LICENSE](LICENSE)). `omnimux-clip` vendors the full MIT OpenReel GUI and pipeline; no headless or parallel editor (vendor contract).
- **Public source publication.** Shipped desktop and plugin source lives in this repository (`omnimux-client`); the server gateway source lives in the public repo `omnimux-ai/omnimux-gateway`. There is no separate aggregate snapshot repository — never hand-copy shipped source elsewhere or widen an export scan allowlist to make a publish run pass.
- **Release publishing.** After the version-bump PR merges and release authorization is granted, run `node scripts/release-check.mjs` from `plugins/` before dispatching the [npm publishing workflow](../.github/workflows/publish.yml) (Trusted Publishing / OIDC). Never publish/delete from a local npm/pnpm CLI or bypass-2FA token.
- **Fix data at its source.** Never mask data or state inconsistencies in UI/DOM/CSS or with client blacklists (`LEGACY_*_IDS`, `HIDDEN_*_LIST`, `EXCLUDED_*`); filter only by `manifest.json` or schema whitelists (UI guidelines §1).
- **UI copy.** Labels, options, placeholders, badges, status text, and `locales.js` follow the [UI copy & naming contract](docs/contracts/ui-copy-naming.md); category/filter pills stay 2–5 CJK chars (4-char peer rhythm, no `A与B` joins) and a dropdown's first option is exactly `全部`, never `全部+维度`.
- **Node inputs.** Input, connection, generation controls, and submission follow the [canvas generation contract](docs/contracts/canvas-generation.md). Verify empty nodes and connected project graphs.
- **Model truth.** The gateway catalog owns official model and group availability. Consult official provider docs for research and validate the client projection through the [canvas generation contract](docs/contracts/canvas-generation.md#目录和协议). Record simulated and real results separately.
- **Real verification boundary.** Image/audio real-task verification is agent-allowed; video-generation live verification requires task-level approval (plugin QA).
- **State truth.** Degraded output (`ui` fixtures, cached results, fallbacks) is never reported as live or persisted; business-error or non-OK responses are failures even when the page still renders.
- **Validated write paths & security boundaries.** Delete, publish, quota, credential, and account writes verify ownership and references first — no fallback IDs, default permissions, or silent `catch`; referenced assets are preserved, failed physical cleanup never erases the record. Plugin HTTP/WS routes, outbound fetches, file I/O, media/HTML rendering, and archive extraction MUST obey [plugin security boundaries](docs/contracts/plugin-security-boundaries.md).
- **Native workbench & durable async tasks.** First-level app pages mount in native `ui-sidebar-right` via `__omnimuxWorkbench` (`dsh-better-sidebar` is retired; never add new `__omnimuxStage.claim`). Long-running background jobs and extracted/generated media MUST persist to project or managed storage with restart recovery.
- **Dual-surface parity & lazy tool budgets.** Every plugin business read, edit, or workflow action (anything not explicitly `UI-Only`) MUST ship UI/HTTP and `ctx.tools` over the same Store/Service in the same PR. Avoid tool bloat by aggregating related actions via parameters (`<= 2000` chars/tool), keeping list outputs compact (full nested payloads on `*_get`), registering vertical tools in on-demand allowlists (`plugins/omnimux/src/tools/domains.js` and `plugins/omnimux-market/src/expert-tool-domains.ts`), and updating `dsh.manifest.json`, [tool inventory](docs/contracts/plugin-agent-tools-inventory.md), and [route-tool parity](docs/contracts/plugin-route-tool-parity.json) (`pnpm verify:tools`, `pnpm test:agent-tools -- --budget`).

## MVP scope

The current MVP boundary and its admission and consent rules are owned by mvp-scope. Agents MUST NOT edit this section or the owning contract to bypass user confirmation. Before any out-of-scope or ambiguous change, pause and state the boundary, minimal scope, costs/risks, and alternatives; proceed only on explicit consent.

## Source map

| Path | Owns / read when | Does not own |
| --- | --- | --- |
| [Subsystem index](../docs/subsystems.md), [README](README.md), [tool contracts](docs/contracts/plugin-agent-tools-inventory.md) | Product and subsystem source, documentation and verification | Live deployment status or new authority |
| `pnpm hub:interfaces` | Generate the Hub interface panel from the current checkout | A deployed service |
| `plugins/omnimux/` | Hub implementation; [hub rules](plugins/omnimux/AGENTS.md) | Domain-private storage |
| `plugins/omnimux-*/` | Each business domain; nested `AGENTS.md` where present | Hub chrome, keys, provider routing |
| `../.agents/skills/` | Repo development skills; check symlink vs in-tree before editing, change only in-repo files | External shared skill sources |
| `plugins/*/skills/`, `plugins/omnimux-market/catalog/`, `presets/` | Product-distributed skills and expert workflows | Global agent configuration |
| `scripts/`, [package.json](package.json) | Build, worktree, and verification entrypoints | A second deployment system |
| `../app/` (`dsh-desktop-next`) | Desktop shell & `yarn omnimux:*` ops | Plugin source (`packages/` owns shared UI/host kits) |

Each layer declares one call surface in its contract or nested `AGENTS.md`; before adding code, fix which layer owns it and never add a parallel entry that bypasses the declared surface.

## Verification

Run the `pnpm`/`scripts/` commands below from `plugins/` (or prefix `--dir plugins` / `plugins/` from repo root). Select the minimal sufficient checks for the changed surfaces; never default to `pnpm test:all` / `pnpm verify:all` unless the user asks, CI is being diagnosed, or the change is irreducibly cross-cutting. Do not add tests that only restate a reversible low-impact edit.

| Change | Required local evidence |
| --- | --- |
| Instructions / Markdown | `git diff --check`; changed links and commands resolve; `node --test scripts/verify-agents-md.test.mjs` for `AGENTS.md` |
| Workflow contracts / gate scripts | `pnpm test:gates`, `pnpm verify:decision-research`, `pnpm audit:specs`, `pnpm test:gate-mutations` plus tests for the changed script |
| Skills & preset governance | `pnpm verify:skills` (incl. `verify:skill-quality`), `pnpm verify:preset-skills`, `pnpm verify:skill-kernel` |
| Product paths / model routing / local state | `pnpm verify:product-baseline` |
| Plugin behavior | `pnpm --filter <package> test` plus relevant boundary/registry checks from [package.json](package.json) |
| Agent tools / schema | `pnpm test:agent-tools` (optional live LLM replay: `pnpm eval:agent-tools:live`) |
| DSH contracts / inject | `pnpm verify:plugin-load` + `pnpm test:plugin-load` |
| Model contracts | `pnpm verify:model-contracts` (incl. cross-plugin) + `pnpm catalog:snapshot:check`; refresh `pnpm hub:interfaces` |
| Client / Stage / sidebar | Read [DESIGN.md](../DESIGN.md) (v3.0), [dsh-ui-kit exports](packages/dsh-ui-kit/package.json), and copy standards first; `pnpm verify:stages` + `pnpm verify:dsw-tokens` + `pnpm guard:popover` + `node --test scripts/verify-anti-slop.test.mjs`, then worktree browser evidence |

- **Quality Loop (Spec → Code → Verify → Test → Green)**: Apply the [research and design process](../AGENTS.md#从需求到方案) in the task spec before choosing a solution. The existing `scripts/guard-quality-loop.mjs` checks for an active spec on business changes and prior verification evidence for E2E tests.
- **Specs** live in the task's own worktree (`specs/<feature>.spec.md`, uncommitted or ahead of `origin/main`); never mirror drafts into the primary checkout, which stays a read-only mirror.
- **Browser acceptance** uses a real browser in the task worktree. Use ego-browser by default, or the worktree web QA runner if it exercises the required journey. Keep screenshots or a report. If neither can verify a required interaction, record it as blocked. Unit tests, HTTP 200, CI `qa:pass`, private harnesses and IAB do not count. For unpacked extensions use `scripts/lib/extension-e2e.mjs` (one browser per run, self-cleaning).
- **Test environments** use the worktree bootstrap: synthetic `ui` mode by default; `live` needs task-specific credential authorization; never copy shared profiles or type real keys into test pages.
- **Dev app acceptance is the desktop Bot's** responsibility. It owns the shared Dev instance and returns CDP evidence for the running build and affected journeys to the coordinating Agent.

## Delivery

- The coordinating Agent merges product PRs through the [repository merge and acceptance rules](../AGENTS.md#合并与复核). Use the ordinary PR workflow for product changes. For a documentation review pilot PR, `auto:run` hands off to the coordinating Agent for independent review and applicable end-to-end acceptance before enqueueing. Never push to `main` or bypass required checks.
- For installed runtime changes, use the [Dev sync procedure](README.md#本地开发与交付) after merge. Keep unmerged worktrees out of shared Dev/Prod. Prod `~/.omnimux`, `--prod` and `--all` need explicit release authorization.
- Keep code, merge, worktree verification, Dev materialization, and Dev acceptance as distinct states; materialization alone is not delivery.
- Retain the task worktree until all applicable post-merge checks pass and their evidence is saved. Clean up only this task's files and worktree.

## Editing these instructions

- `CLAUDE.md` is a pointer; edit this file. Nested `AGENTS.md` files own subtree rules and must not restate root rules.
- Keep one rule per bullet and one home per fact: put rationale, examples, and procedures in the linked contract or skill, not here.
- `scripts/verify-agents-md.test.mjs` enforces the size budget and resolvable links; raise its ceiling only when new hard bounds genuinely need the space.
