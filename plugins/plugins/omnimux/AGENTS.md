# omnimux (execution hub)

Product scope follows product positioning and root rules; the existing domain mission does not authorize matrix-publishing expansion or prove shipped capability.


The hub is the only place OmniMux talks to providers. Root [AGENTS.md](../../AGENTS.md) still applies; this file adds hub-only rules. Video catalog, protocol selection and execution follow the [canvas generation contract](../../docs/contracts/canvas-generation.md).

## Owns / does not own

| Hub owns | Hub never owns |
| --- | --- |
| Product chrome, sign-in, credentials and `OMNIMUX_*` secrets | Any domain plugin's store (`series/`, 货盘, `library.json`, …) |
| Provider HTTP, polling, downloads, model routes (`src/media`, `src/text`, `src/headless`, `src/catalog`) | Domain workflow logic or domain UI |
| Neutral seams (`ctx.provide`, incl. `headlessSkill`) and `omnimux_*` official-only tools | A second chat tool; chat stays on the `llm-pi-ai` `omnimux` route |
| `mediaResolver` handle registry, `tools/pre-execute` guard (`src/tools/runtime-guard.js`), on-demand tool activation (`omnimux_activate_tools`), and cache-safe context (`src/session/{task-anchor,cache-telemetry}.js`) | Raw cross-plugin file reads bypassing `mediaResolver` or plugin-private prompt prefix mutation |
| The composer model list (`cordis.patch.yml`) and canvas model catalog | Vendor-specific fields on a seam |

## Hard bounds

- Call it the execution hub, never a "gateway"; no second router, hub-chrome plugin, or OmniMux HTTP client anywhere else.
- Never import a domain plugin's private modules, including from tests; consume only public APIs or seams (`pnpm check:boundaries`).
- A seam returns a result object or throws. Missing provider → `needs-provider`; official-only tool while unconfigured or signed out → `needs-omnimux`. Never return 500, an empty success, or `mode: "live"` for a stub.
- Keep vendor fields and protocol paths inside the protocol/vendor-map layers; never copy cloud channel integers into the hub. Unknown provider or protocol fails at resolve, not mid-HTTP.
- Deployment-varying choices (brand strings, `media.providers`, `text.models`, `gate`) are validated `Config` fields, not constants inside `apply()`.
- Resolve each call against permitted channels. For a new task with an explicit group, use that group only. A capability is independent of the chat model or a global mode.
- Propagate upstream auth/capability errors with their real cause; no empty `catch {}`.
- Hub events go through the single event WebSocket (workbench sync); domain plugins emit via `ctx.get('hubEvents')`, never a private socket.
- Background headless AI execution follows [headless-skill-execution.md](../../docs/contracts/headless-skill-execution.md): resolve prompts via `ctx.skills`, validate JSON Schema with at most one repair attempt, enforce per-modality concurrency, and emit `omnimux:headless-skill` via `hubEvents`.
- The gateway publishes official model and group eligibility. Select the protocol from the effective contract and verify the consumer end to end with a previously unseen model ID. Onboarding a model on a supported protocol requires no client allowlist or model-specific adapter. Use [the cross-repo checks](../../docs/contracts/canvas-generation.md#跨仓验证与交接).
- Read and propagate one gateway snapshot per call; resolve models by `explicit → toolModel → defaultAnalysisModel/defaultTextModel → session model → live snapshot default`, isolating BYOK channels by modality.
- Expose cross-plugin managed media only through a `mediaResolver` provider and read-only domain seam (new/updated providers follow `omnimux-products`: frozen read-only seam, `O_NOFOLLOW`, ancestor non-symlink, magic-byte allowlist sniffing); keep client-sent managed URLs as canonical relative paths (heal legacy `dsh-app://` or loopback origins only at ingress), initialize `mediaResolver` before HTTP routes with a scoped resolver (never forward unverified HTTP `sessionId`), and fail closed when a resolver is missing.
- Enforce credential denies and live-publish/high-cost media approvals in `src/tools/runtime-guard.js` (`tools/pre-execute`, [security contract §7](../../docs/contracts/plugin-security-boundaries.md#7-宿主-toolspre-execute-运行时硬护栏与高危操作审批)); emit `OmnimuxError` self-healing envelopes (`remediation` / `nextAction` / `missingPrerequisite`) on high-frequency tool failures.
- Put session-varying prompt text in `systemPrompt.context({ ..., interpolate: false })` instead of mutating static `systemPrompt.section` prefixes; gate vertical domain sections on tool activation via `host-kit`.
- Validate tool model enums, defaults, aliases, and fallback suggestions against a mutated live snapshot (delisted legacy model removed, unseen Contract v2 model added, `omnimux/model-catalog-updated` emitted), never only the bundled static floor.
- Before fixing a runtime tool failure, reproduce it from `pnpm tool:errors` (or a sanitized fixture) as a failing regression test asserting actionable remediation, and verify cross-plugin media handoffs through Hub `mediaResolver`.
- Scope every DSH host DOM/CSS selector (`[class*=...]`) and `document.body` portal observer to its target region with explicit sibling-region exclusion plus a content-marker fallback; verify `list` slot UI inside real `[data-slot-item]` wrappers, parse colon-namespaced IDs by longest registered `kind` prefix, apply production Alpha gating symmetrically to every merged menu branch, and audit sibling entry surfaces (e.g. right-sidebar Guide "More Tools") whenever retiring or migrating a sidebar/workbench entry.
- Keep official local CLI ACP channels aligned with [local-agent-connection.md](../../docs/contracts/local-agent-connection.md#有状态本地-acp-模型通道契约) and declare `sessionMode`, `defaultContextWindow`, `maxPromptBytes`, `cleanupPolicy`, and `security` in `src/agents/cli-registry.js`; run `node plugins/scripts/verify-local-cli-acp-contract.mjs` on every ACP change.

## Verify

Run from `plugins/` (or add `--dir plugins` from repository root):

| Change | Command |
| --- | --- |
| Any hub source | `pnpm --filter omnimux test` + `pnpm check:boundaries` |
| Routes, providers, local paths | `pnpm verify:product-baseline` |
| Model rows, operations, aliases | `pnpm verify:model-contracts` — already includes cross-plugin alignment (`verify:cross-plugin-models`), the modality matrix, the bundled-snapshot drop gate and the listed ↔ on-sale reconciliation |
| On-sale truth (gateway snapshot) | `pnpm catalog:snapshot:check`; the snapshot is the membership floor, not `cordis.patch.yml` |
| Agent tools & eval | `pnpm test:agent-tools` (50-case coordinator replay); optional live trajectory eval: `pnpm eval:agent-tools:live` (explicit env vars required) |
| Runtime tool errors | `pnpm tool:errors` (summarize local rolling NDJSON tool-error logs under `$DSH_HOME/omnimux/tool-error-logs/` before and after fixes) |
