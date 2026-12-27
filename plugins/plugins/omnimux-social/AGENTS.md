# omnimux-social

Unified social media operations plugin (`omnimux-social`). Root [AGENTS.md](../../../AGENTS.md) and [plugins/AGENTS.md](../../AGENTS.md) apply; product overview lives in [README.md](README.md).

## Priority engineering benchmark

- Before designing or evolving `omnimux-social` browser automation, anti-detect interaction, proxy handling, scheduling, failure evidence, or alerting, study **`yushui2022/Moltskin-Browser`** (MIT, pinned `v1.0.19` / `98842a74ec2faca34d5ad3ea0d0c157c02f491d8`) first as the priority reference benchmark registered in [领域对标索引](../../../docs/benchmarks.yaml) (`social-ops-browser-automation`) and [研究与决策指引](../../../docs/development-research.md).
- Adopt engineering practices as original Node/React implementations only; never copy third-party code, copy, icons, or assets, and do not take on upstream Chromium source-patch maintenance.

## Hard bounds

- **CDP stealth**: Never invoke `Runtime.enable`; keep `mode: 'fast'` as default when adding humanized input behaviors.
- **Human authority & safety**: `agent_usable` and `manualOverride` are strictly UI-only; destructive writes and publish commits require `confirm: true`; `uncertain` tasks never auto-retry.
- **Out-of-process isolation**: Keep browser runtime decoupled behind [driver.js](src/engine/driver.js) (AGPL-3.0-or-later isolation); never bundle Widevine CDM or automate CAPTCHA/2FA bypasses.
- **Outbound & storage security**: Redact credentials/tokens/secrets in logs and API responses; pin public HTTPS hosts against SSRF for webhooks; serialize store writes per file.

## Verify

- Plugin build & unit tests: `corepack pnpm --dir plugins --filter omnimux-social build && corepack pnpm --dir plugins --filter omnimux-social test`
- Docs / rules only: `git diff --check` and `node --test plugins/scripts/verify-agents-md.test.mjs`
