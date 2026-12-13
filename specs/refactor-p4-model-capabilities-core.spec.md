# Phase 4 Batch 4.4a — Model Capabilities & Catalog Core Convergence (#875)

## 规范演进背景

在模型能力与目录契约（`@omnimux/generation-capabilities`、`@omnimux/client-shared/model-contracts`、`dsh-ui-kit/model-brands`）跨插件收口期间，发现 `omnimux` 的 `BYOK_PROVIDER_DISPLAY_MAP` 徽章仍含仓库 UI 规范明文禁止的中点分隔符 `·`（`'自备 API Key · 直连专线'`），而 `omnimux-workflow` 已统一采用 `'自备 API Key / 直连专线'` 并由 `ux-overhaul-workflow.test.mjs` 禁止中点复发。

本次将 `BYOK_PROVIDER_DISPLAY_MAP` 收归 `@omnimux/client-shared/model-contracts` 作为跨插件唯一真源，统一消除中点分隔符。

## 旧标准变更

- `plugins/plugins/omnimux/src/catalog/serving/channel-groups.test.js` :: `exports BYOK_PROVIDER_DISPLAY_MAP conforming to spec`
  - 原断言：`BYOK_PROVIDER_DISPLAY_MAP.fal.badge === '自备 API Key · 直连专线'`
  - 变更理由：仓库全局 UI 规范禁止在界面展示文案中使用中点 `·` 作为分隔符，且 `omnimux-workflow` 侧已统一使用斜杠 `'自备 API Key / 直连专线'`；跨插件收归唯一真源后，`omnimux` 与 `omnimux-workflow` 共用同一份 `BYOK_PROVIDER_DISPLAY_MAP`。
  - 新期望：`BYOK_PROVIDER_DISPLAY_MAP.fal.badge === '自备 API Key / 直连专线'`。
- `plugins/plugins/omnimux/src/catalog/serving/channel-groups.test.js` :: `appends byok-fal channel group when fal is configured and verified`
  - 原断言：`byok.badge === '自备 API Key · 直连专线'`
  - 变更理由：同上，`resolveModelChannelGroups` 统一引用 `@omnimux/client-shared/model-contracts` 的 `BYOK_PROVIDER_DISPLAY_MAP` 与 `BYOK_DEFAULT_BADGE`，消除中点分隔符并实现 Hub 与 Canvas 展示语义一致。
  - 新期望：`byok.badge === '自备 API Key / 直连专线'`。
