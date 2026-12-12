# 修复 DSH 自定义模型发现丢失推理档位与多模态输入字段

关联工单：#876

## 背景与根因

在 DSH `设置 → 模型` 中为自定义提供商（例如聚合 Responses / OpenAI / Anthropic / Gemini 兼容网关）执行「获取可用模型」时，即便上游 `/models` 响应已经返回了 `supported_reasoning_levels`、`reasoning_efforts`、`modalities.input` 或 `input_modalities`，导入后的自定义模型行依然缺少 `reasoningEfforts` 与图片输入模态：

1. `@deepseek-ai/dsh-llm-pi-ai`（`discoverModels()`）的 `readListing()` 与 `readGeminiListing()` 只解析 `id`、`name`、`contextWindow`、`maxTokens`，丢弃了上游返回的推理档位列表及自定义网关声明的 `inputModalities`。
2. `@deepseek-ai/dsh-llm`（`LlmRuntime.discoverModels()`、Typert Host/Client Zod Schema 与 `LlmDiscoveredModel` 类型定义）以及 `@deepseek-ai/dsh-api-remotes` 内联的 `llm/discoverModels:result` Zod Schema 未声明 `reasoningEfforts`，strict 解析会在 IPC/Remote 边界将该字段剥离。
3. `@deepseek-ai/dsh-client-ui-settings-models`（`ModelListEditor` / `adopt`）采纳新增候选模型时只拷贝 `id`、`name`、`contextWindow`、`maxTokens`、`input`，不透传 `reasoningEfforts`；再次拉取刷新已存在的自定义模型行时，也不会回填缺失的 `reasoningEfforts` 与 `input`。

因此，对于未在 `@earendil-works/pi-ai` 内置目录命中且带前缀 ID 的自定义网关模型，对话输入框只展示基础模型项并隐藏「推理等级」开关。

## 方案与兄弟路径排查

- **遵循子模块只读约束（不改动 `app/deepseek-harness/`）**：全部运行时修复通过 `app/patches/*@0.3.0-alpha.1.patch` 与 `app/package.json` `resolutions` 维护，与现有 DSH 运行时补丁链一致：
  1. `app/patches/dsh-llm-pi-ai@0.3.0-alpha.1.patch`：在 `readListing()` 与 `readGeminiListing()` 中新增 `parseDiscoveryInputModalities()` 与 `parseDiscoveryReasoningEfforts()`，兼容 `supported_reasoning_levels` / `supported_reasoning_efforts` / `reasoning_efforts` / `reasoningEfforts` 及 `modalities.input` / `input_modalities` / `architecture.input_modalities` / `inputModalities` / `input`；将 `none` 映射为 `off: 'none'`，过滤未知档位（如 `ultra`），尊重显式关闭标记（`reasoning: false` / `reasoning_efforts: false`），并在 `google-generative-ai` 下收窄为 `minimal`..`xhigh`；目录路由（`catalogModels`）早返回路径保持原样不变。
  2. `app/patches/dsh-llm@0.3.0-alpha.1.patch`：`LlmRuntime.discoverModels()` 对 `reasoningEfforts` 做键集和值白名单清洗透传，并在 `lib/typert.host.js`、`lib/typert.remote-client.js` 与 `lib/types/types.d.ts` 中补齐 `reasoningEfforts`。
  3. `app/patches/dsh-api-remotes@0.3.0-alpha.1.patch`：同步更新内联的 `llm/discoverModels:result` Zod 与 JSON Schema，防止前端 Remote 校验层剥离 `reasoningEfforts`。
  4. `app/patches/dsh-client-ui-settings-models@0.3.0-alpha.1.patch`：在 `ModelListEditor` 中新增 `adoptReasoningEfforts()` 与 `backfillDiscoveredRow()`；新建候选行时按路由可用档位及 `levelsOnly` 约束采纳 `reasoningEfforts`；在自定义提供商（`catalogProvider === undefined`）刷新保留旧行时，仅当 `model.reasoningEfforts === undefined` 或缺少非空 `model.input` 时按最新发现结果回填，不覆盖用户已调优的 `reasoningEfforts`、显式 `false`、`name`、`contextWindow`、`maxTokens`，也不改动内置目录提供商保留行。
- **兄弟路径排查**：
  - **本机 CLI / ACP 路线（`plugins/plugins/omnimux/src/agents/`）**：PR #868 已覆盖订阅 CLI 与 ACP 的 `reasoningEfforts` 同步，`app/scripts/cli-reasoning-compat.test.mjs` 一并保留并通过。
  - **DSH 内置目录提供商（如 `provider: 'openai'`）**：`discoverModels()` 早返回路径及 `catalogProvider !== undefined` 的 `keptRows` 路径均保持零变更。

## 回归验证

### 模型发现透传推理档位与输入模态（含随机属性测试与跨层兼容性）

- 输入范围：通过 `fast-check` 与实测夹具覆盖四类协议（`openai-responses`、`openai-completions`、`anthropic-messages`、`google-generative-ai`）的上游 `/models` 响应（含对象数组 `supported_reasoning_levels`、字符串数组 `supported_reasoning_efforts`、字典形态 `reasoning_efforts`、`none`/`off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`、非法/未知档位 `ultra`/`auto`/空串、仅 `off`、显式 `reasoning: false`、嵌套 `modalities.input` / `architecture.input_modalities` / `input_modalities`），以及目录路由查询和 `ui-settings-models` 采纳/回填输入。
- 性质：对任意合法上游列表，`LlmRuntime.discoverModels` 输出的每个条目严格通过 `dsh-llm` Host、Remote-Client 与 `dsh-api-remotes` 三端 Zod Schema 且不丢失 `reasoningEfforts` 与 `inputModalities`；`reasoningEfforts` 仅含合法档位键且至少存在一个非 `off` 思考档位（`reasoning: false` 与仅 `off` 时省略；Gemini 收窄为 `minimal`..`xhigh`）；经 `adopt()` / `backfillDiscoveredRow()` 写入真实 `dsh-llm-pi-ai` 后可成功物化并在 `ModelController.prototype.catalog` 暴露推理档位与视觉输入，同时保留已有自定义覆盖（含 `reasoningEfforts: false`）与目录路由行为。
- 属性用例：`app/scripts/discovery-reasoning-compat.test.mjs`
- 撤回后失败：在未应用 4 个运行时补丁的原始 DSH `0.3.0-alpha.1` 运行时上执行 `node --test scripts/discovery-reasoning-compat.test.mjs` 退出码 `1`（3/3 全部失败）：`codex/gpt-6.3-astra` 返回 `reasoningEfforts: undefined`（断言预期 `{ off: 'none', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }`）、未补丁 `@deepseek-ai/dsh-llm/typert` 严格解析剥离 `reasoningEfforts`、`@deepseek-ai/dsh-client-ui-settings-models` 缺少 `adoptReasoningEfforts` 函数（`0 !== 1`）。
- 恢复后通过：应用 4 个补丁并执行 `node --test scripts/discovery-reasoning-compat.test.mjs` 退出码 `0`，3/3 全部通过（含 15 轮 `fast-check` 跨协议与真 `dsh-llm-pi-ai` 物化属性验证，0 skipped，耗时 391.4ms）。
- 覆盖边界：本测试通过本地 HTTP 模拟网关 `/v1/models`、`/v1beta/models` 响应，挂载真实 `dsh-llm-pi-ai`、`dsh-llm`、`dsh-api-remotes`、`dsh-api-settings-controller` 与真实编译 `ui-settings-models` 函数体运行验证；未驱动 Electron 完整桌面窗体 UI 点击或真实外部中转 API 发包，桌面界面交互待后续实装包验收。
