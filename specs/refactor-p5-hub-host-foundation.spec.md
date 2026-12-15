# Phase 5 Batch 5.1: Hub Host 基础原语收口与死代码清理

## 背景与目标

本批对应重构规划阶段 5 Batch 5.1：为 `plugins/plugins/omnimux` 宿主收口错误/脱敏基础层、HTTP 请求准入/响应原语与原子文件写入，并删除经跨仓调用审计确认零调用方或已失效的历史兼容代码。

## 假设

1. 将共享异常基类与适配器错误解包上收至 [omnimux-error.js](plugins/plugins/omnimux/src/errors/omnimux-error.js)、将脱敏正则收口至 [redact.js](plugins/plugins/omnimux/src/errors/redact.js)，并由 [media/errors.js](plugins/plugins/omnimux/src/media/errors.js) 保留兼容重导出，即可消除非媒体模块对媒体子域的反向依赖，且不改变任意错误码与脱敏契约。
2. 通过 [server.js](plugins/plugins/omnimux/src/http/server.js) 与 [host-kit](plugins/packages/host-kit/src/atomic-write.js) 统一各 HTTP 路由与落盘路径后，移除零调用方兼容桥与死函数（`src/host/request-authorization.js`、`src/apps/origin.js`、`src/agents/qwen-cli.js`、`isAuthenticOfficialToken` / `resolveSyncOfficialToken`、`gatewayTextRows`、`DEFAULT_MEDIA_MODELS` / `resolveRuntimeChoice` 旧版媒体就绪分支）以及伪装成功的静默 `catch`，可使宿主保持单一权威实现并通过全部构建、契约与静态门禁。

## 证伪方式

1. 若 `corepack pnpm --dir plugins --filter omnimux test`、`corepack pnpm --dir plugins run build:all`、`verify-host-kit-bundles.mjs`、`verify-plugin-boundaries.mjs`、`verify-no-cycles.mjs`、`verify-test-standard-declarations.mjs`、`auto-qa-gate.mjs` 或 `workspace-check.mjs --check` 任一项失败，即证伪当前重构与兼容性成立。
2. 本次包含旧兼容桥/退役函数测试调整及静默失败修复回归用例，所有删除/迁移的既有测试均在下方逐条声明；未在下方列出的既有断言不得被删除或弱化。

## 旧标准变更

随本批移除零调用方兼容桥与旧版 `resolveRuntimeChoice` 就绪函数，以下既有单测用例不再对应存活生产接口或已按新权威路径合并覆盖：

- `plugins/plugins/omnimux/src/apps/origin.test.js` :: `apps/origin.js compatibility re-export`
  - 变更理由：旧兼容桥 `src/apps/origin.js` 与对应独立套件文件已随本批整体删除，权威准入契约继续由 `src/http/local-origin.test.js` 与 `src/http/server.test.js` 覆盖。
- `plugins/plugins/omnimux/src/apps/origin.test.js` :: `re-exports the shared primitives by identity`
  - 变更理由：旧兼容桥 `src/apps/origin.js` 经全仓调用核对已无任何引用并随本批删除，原同源重导出断言不再有独立测试对象；权威原语继续由 `src/http/local-origin.js` 与 `src/http/server.js` 覆盖。
- `plugins/plugins/omnimux/src/apps/origin.test.js` :: `keeps the admission contract through the old import path`
  - 变更理由：旧兼容桥 `src/apps/origin.js` 已删除，对应准入契约由 `src/http/local-origin.test.js` 与 `src/http/server.test.js` 持续覆盖。
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `resolveRuntimeChoice`
  - 变更理由：历史外层 `describe('resolveRuntimeChoice', ...)` 已移除并整改为 `describe('runtime mode and fallback schema', ...)` 以仅覆盖现存的 `requiresOfficialSignIn` 与 `allowOfficialMediaFallback` 契约。
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `keeps an unset install on the official route`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `blocks an unverified local agent and never marks media ready`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `allows only text after a verified local agent`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `keeps an unfinished custom key unavailable`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `enables only the media kinds a verified custom key selected`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `checks media kinds one by one: an image-only key never lets video through`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `stops an unconfigured media request before it can fall back`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `allows media in agent mode when media provider is verified and capability is enabled`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `allows media when allowOfficialMediaFallback is true even in unconfigured agent mode`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `blocks allowOfficialMediaFallback when user is unverified and has no official credentials`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `narrows triple undefined media capabilities in byokProviders and prevents unauthorized bypass`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `strictly validates endpoint and model readiness in key mode`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `does not falsely block independent verified media providers in agent mode even if agent is unverified`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `supports pure media custom endpoint with endpoint and verified gate without textReady`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `strictly validates endpoint in byokProviders when provider is custom`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `strictly prohibits direct reading of process.env.OMNIMUX_API_KEY in runtime-mode.js`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `smoothly defaults to fal in key mode when runtimeMediaProvider is unconfigured`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `prioritizes item.capabilities array in mediaReadyFor and prevents generic model field leakage in hasCapModel`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `restricts allowOfficialMediaFallback to verified providers that support the specific capability`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `strictly handles whitespace-only runtimeMediaProvider as unconfigured in key mode`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `strictly validates MEDIA_PROVIDERS whitelist in byokProviders`
- `plugins/plugins/omnimux/src/settings/runtime-mode.test.js` :: `strictly validates custom endpoint protocol requiring http or https`
  - 变更理由：上述 22 条用例仅测试已无生产调用方的历史函数 `resolveRuntimeChoice`、`resolveMediaProviderChoice`、`assertRuntimeReady` 及 `mediaReadyFor`；对应场景绑定与凭据模型现由 `resolveScenarioBindings` / `resolveScenarioChoice` 及 `runtime-mode.test.js` 中保留的 `requiresOfficialSignIn` / `allowOfficialMediaFallback` 契约用例覆盖。
