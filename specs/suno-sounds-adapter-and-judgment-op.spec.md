# Spec: 支持 suno-sounds 音效适配器并注册 judgment 操作

- 任务：`suno-sounds-adapter-judgment-op`
- 日期：2026-12-08
- 基线：`main` / `5a30990a`

## 背景与目标

1. 网关已在售 `suno-sounds`（`family: "audio"`、`operations: ["sound_effect_generation"]`，`POST /v1/video/generations`），但客户端 `adapter-profiles.json` 的 `audioGenerate` 未包含 `sound_effect_generation`，且 `operation-registry.json` / `operationLabels.ts` 未注册该操作，导致 `suno-sounds` 在目录中被判为 `executionStatus: 'unsupported'`、`availabilityReason: 'adapter_missing'`、`selectable: false`。
2. 网关对 TypeSafe System One 判定模型（`jev` 系列）收敛为 `operations: ["judgment"]`（非聊天流式判定接口），客户端操作注册表与展示词典需补充 `judgment` 中英名称，同时保持其无 `textComplete` 适配器、不可进入聊天选择器。

## 方案与改动范围

- `plugins/plugins/omnimux/src/catalog/contract/adapter-profiles.json` 与 `submit-guard/map-contract.js`：
  - `audioGenerate.operations` 增加 `"sound_effect_generation"`。
  - `audioGenerate.operationVendorShapes.sound_effect_generation` 仅允许 `["model", "prompt"]`，要求 `["prompt"]`，拒绝音乐参数（如 `style`、`instrumental`）透传。
- `plugins/plugins/omnimux/src/catalog/contract/operation-registry.json` 与 `plugins/plugins/omnimux-workflow/src/shared/validation/operationLabels.ts`：
  - 新增 `sound_effect_generation`（中文「音效生成」/ 英文 `Sound effect`）与 `judgment`（中文「结构化判定」/ 英文 `Structured judgment`）。
- `plugins/plugins/omnimux/src/catalog/contract/schemas/commonSchema.js` 与 `schemas.test.js`：
  - `EXPECTED_OPERATION_COUNT` 由 `22` 更新为 `24`。
- 测试更新与回归覆盖：
  - 更新 `gateway-truth-p1b.test.js`、`gateway-contract.test.js`、`list.test.js`、`voices/options.test.js`、`model-catalog-availability.test.mjs`、`inputCapability.test.mjs` 对 `suno-sounds` 的预期，同时改用 `judgment` 判定模型 / 合成未适配操作保留原有的 `adapterUnsupported`、`selectable: false`、`compat` 拒选回归覆盖。
  - 在 `gateway-contract.test.js` 增加 `suno-sounds` 提交放行与多余字段拒绝断言、`jev` `judgment`（`adapter_missing`）断言及 `gemini-4-argon` 完整上限（`ready`）断言；在 `media/audio.test.js` 增加 `suno-sounds` 路径与负载映射断言。
  - 不修改 `bundled/pricing.json`（等网关发布后再同步快照）。

## 验收标准

- 目录构建中 `suno-sounds` 为 `visible: true`、`selectable: true`、`executionStatus: 'ready'`，进入 `catalog.audio`，操作标签显示「音效生成」/ `Sound effect`，`adapterUnsupported` 归零。
- `guardSubmit` 与 `mapOmnimuxInput` 对 `suno-sounds` + `sound_effect_generation` 输出仅含 `prompt` 的负载并路由至 `video/generations`；携带 `style`/`instrumental` 时被拒绝。
- `judgment` 在 `operation-registry.json` 与 `operationLabels.ts` 严格对齐；网关下发 `judgment` 操作时在目录中呈 `visible: true`、`selectable: false`、`availabilityReason: 'adapter_missing'`。
- 工作区构建、`workspace-check`、`verify:model-contracts`、`verify:cross-plugin-models`、`verify:product-baseline`、`catalog:snapshot:check`、`typecheck`、`test:agent-tools` 与 `omnimux` / `omnimux-workflow` 测试全绿通过。

## 旧标准变更

以下既有测试原先以「`suno-sounds` 尚无本地 `audioGenerate` 适配器而不可选 / 不进入音频列表」作为唯一预期；本次为 `audioGenerate` 补齐 `sound_effect_generation` 适配器与载荷约束后，同步更新 `suno-sounds` 预期，并通过 `synthetic-unadapted-audio` 与 `jev`（`judgment`）保留原 `adapter_missing` / 不可选回归覆盖：

- `plugins/plugins/omnimux-workflow/src/shared/validation/inputCapability.test.mjs` :: `suno keeps its text operation and suno-sounds stays unlisted with or without audio`
  - 原断言期望 `suno-sounds` 返回 `selectedOperationId: undefined`、`blocked: true`、`reasonCode: 'not_listed'`。
  - 原因与新期望：补齐 `sound_effect_generation` 适配器后，`suno-sounds` 进入 `audio` 可选列表，新断言验证 `selectedOperationId === 'sound_effect_generation'`、`blocked: false`、`hasMedia: false`，同时继续保留无适配器/未上架模型的拒选回归覆盖。
- `plugins/plugins/omnimux-workflow/tests/model-catalog-availability.test.mjs` :: `stale unsupported preference never wins auto-adaptation`
  - 原断言以 `suno-sounds` 作为 `preferredModelId` 验证自动适配拒绝选择无适配器模型且不出现在 `options` 中。
  - 原因与新期望：`suno-sounds` 现已具备可用适配器并进入 `options`，改为在克隆快照上注入带 `contractPresent: true` 的 `synthetic-unadapted-audio` 保留原拒绝自动适配及过滤断言，并新增 `suno-sounds` 出现在 `options` 中的正向断言。
- `plugins/plugins/omnimux/src/catalog/contract/schemas/schemas.test.js` :: `schemas modular architecture: exports parity with facade`
  - 原断言固定校验 `EXPECTED_OPERATION_COUNT === 22`。
  - 原因与新期望：`operation-registry.json` 新增 `judgment` 与 `sound_effect_generation` 两个规范操作后，同步更新断言为 `24`，与 `commonSchema.js` 和全量操作标签一致性校验保持一致。
- `plugins/plugins/omnimux/src/catalog/gateway-contract.test.js` :: `Gateway Contract v2 fills text and image buckets without local YAML`
  - 原断言校验内置快照构建目录时 `catalog.gateway.adapterUnsupported` 为 `['suno-sounds']`。
  - 原因与新期望：`suno-sounds` 已有 `audioGenerate` 适配器，`adapterUnsupported` 更新为 `[]`；并在文件末尾新增独立用例用 `jev`（`judgment`）继续校验未适配操作映射为 `unsupported` / `adapter_missing` / `adapterUnsupported: ['jev']`。
- `plugins/plugins/omnimux/src/catalog/gateway-contract.test.js` :: `a v1 cached snapshot supplements missing contracts from bundled v2`
  - 原断言校验 `catalog.gateway.adapterUnsupported` 为 `['suno-sounds']`。
  - 原因与新期望：内置快照现已为 `suno-sounds` 匹配本地 `audioGenerate` 适配器，更新为 `[]`。
- `plugins/plugins/omnimux/src/catalog/gateway-contract.test.js` :: `video/audio gateway contracts overlay without per-model YAML`
  - 原断言校验 `catalog.audio.some((row) => row.id === 'suno-sounds') === false`。
  - 原因与新期望：`suno-sounds` 补齐适配器后进入 `catalog.audio`，改为校验 `executionStatus === 'ready'`、`selectable === true` 且 `operations` 包含 `['sound_effect_generation']`。
- `plugins/plugins/omnimux/src/catalog/gateway-truth-p1b.test.js` :: `⑤ gateway-sold models without a local adapter stay visible and are marked unsupported`
  - 原断言直接对内置快照校验 `catalog.gateway.adapterUnsupported` 为 `['suno-sounds']`。
  - 原因与新期望：校验内置快照中 `suno-sounds` 为 `ready`/`selectable: true` 且进入 `catalog.audio`，同时注入 `jev`（`judgment`）保持 `visible: true`、`selectable: false`、`executionStatus: 'unsupported'`、`availabilityReason: 'adapter_missing'` 的原 P1b 契约不变量。
- `plugins/plugins/omnimux/src/catalog/list.test.js` :: `returns Catalog v1.1: models[] authority + listed-only four lists + defaults`
  - 原断言校验内置快照 `catalog.audio.map((row) => row.id)` 为 `['indextts-2', 'suno']`、`catalog.gateway.adapterUnsupported` 为 `['suno-sounds']`。
  - 原因与新期望：同步更新 `catalog.audio` 为 `['indextts-2', 'suno', 'suno-sounds']`、`adapterUnsupported: []` 并校验 `suno-sounds` 为 `ready`/`selectable: true` 且进入 `catalog.audio`。
- `plugins/plugins/omnimux/src/catalog/voices/options.test.js` :: `catalog DTO and contract expose the same 509 rich options with one canonical default`
  - 原断言校验 `catalog.audio.map((model) => model.id)` 为 `['indextts-2', 'suno']`。
  - 原因与新期望：`suno-sounds` 现进入音频可选列表，更新为 `['indextts-2', 'suno', 'suno-sounds']`。
- `plugins/plugins/omnimux/src/media/catalog.test.js` :: `mediaModelIds matches the table rows`
  - 原断言校验 `mediaModelIds('audio')` 为 `AUDIO_MODEL_SPECS.map((row) => row.id)`。
  - 原因与新期望：随着 `suno-sounds` 具备 `audioGenerate` 适配器，纯网关音频模型一并纳入 `mediaModelIds('audio')` 列表（与第 125 行纯网关图片模型语义一致），更新为 `[...AUDIO_MODEL_SPECS.map((row) => row.id), 'suno-sounds']`。
- `plugins/plugins/omnimux/src/settings/omitted-model-defaults.test.js` :: `3312: saved defaults pointing at delisted models resolve only to the fixed real published catalog`
  - 原断言校验 `catalog.audio.map(row => row.id)` 为 `['indextts-2', 'suno']`。
  - 原因与新期望：`suno-sounds` 现可在目录中被选择且默认回落仍保持为 `'suno'`，更新列表期望为 `['indextts-2', 'suno', 'suno-sounds']`。
