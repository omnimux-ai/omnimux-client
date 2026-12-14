# 门控模型发现中的 off 推理档位以保护默认思考能力

关联工单：#896

## 背景与根因

在 #878 让自定义模型发现解析网关返回的 `supported_reasoning_levels` 后，`parseDiscoveryReasoningEfforts` 会把列表中的 `"none"` 直接映射为 `off: "none"`（以及把字典/数组中的 `"off"` 直接写入 `reasoningEfforts.off`），即使端点并未声明 `default_reasoning_level`（或声明了 `"medium"` 等思考默认档）。

然而在 DSH `@deepseek-ai/dsh-llm-pi-ai`（`adapter.ts`）中，`impliedReasoningLevel()` 的语义是只要 `reasoningEfforts` 含 `off` 键就将其视为该模型的默认档：对话栏选择器不再显示「Default」，未显式选择档位时还会向 `openai-responses` 发送 `effort: "none"`，导致像 `codex/gpt-6.3-astra` 这类“支持关掉但默认开启思考”的聚合网关模型在未手动切换时静默关闭思考。

## 方案与兄弟路径排查

- **对齐模型自身默认档语义（不改动 `app/deepseek-harness/`）**：
  - 更新 `app/patches/dsh-llm-pi-ai@0.3.0-alpha.1.patch` 中的 `parseDiscoveryReasoningEfforts(entry, api)` 与对应 `app/yarn.lock` 校验和：仅当网关条目显式声明 `default_reasoning_level` / `default_reasoning_effort` / `defaultReasoningLevel` / `defaultReasoningEffort` 为 `"none"` 或 `"off"`（忽略大小写与空白）时，才在自动发现的 `reasoningEfforts` 中写入 `off`；否则省略 `off` 键并完整保留其余思考档位（如 `minimal`、`low`、`medium`、`high`、`xhigh`、`max`）。
- **兄弟路径排查**：
  - **对象字典输入分支（`reasoning_efforts` / `reasoningEfforts`）**：与数组输入分支同步受同一 `allowsOffDefault` 门控约束。
  - **Gemini 兼容分支（`google-generative-ai`）**：已限制在 `minimal`..`xhigh`，本身不包含 `off`。
  - **手工编辑器（`ui-settings-models` `ModelReasoningEfforts`）**：用户仍在设置页可按需手动添加/删除 `Off` 档位，未做限制或改写；`adoptReasoningEfforts` / `backfillDiscoveredRow` 负责按协议裁剪与回填，保持不变。
  - **ChatGPT Plan 专属认证（不适用于本仓但作为跨实现参照）**：同类思路亦要求仅当模型显式声明 `default_reasoning_level === 'none'` 时才暴露 `off`。

## 回归验证

### 默认推理档位与 off 键门控（含随机属性测试与真目录物化）

- 输入范围：通过 `fast-check` 与实测夹具覆盖无默认档（`codex/gpt-6.3-astra` 含 `none/low/medium/high/xhigh/max/ultra`）、显式 `default_reasoning_level: 'none'`（`custom/default-none`）、非关闭默认档 `default_reasoning_level: 'medium'`（`custom/default-medium`）、仅含 `none` 的条目（`custom/off-only`）、字典分支无默认档 vs `default_reasoning_effort: 'off'`（`custom/dict-efforts` / `custom/dict-default-off`），并跨 `openai-responses`、`openai-completions`、`anthropic-messages`、`google-generative-ai` 四协议随机生成 `default_reasoning_level` / `default_reasoning_effort` 与档位组合。
- 性质：对任意端点模型条目，只要第一个非空 `default_reasoning_level` / `default_reasoning_effort` 既不是 `"none"` 也不是 `"off"`，发现结果及其经 `ModelController.prototype.catalog()` 物化出的目录模型均不得包含 `"off"` 键且 `reasoning.defaultEffort` 保持为 `undefined`（保留 `Default`）；仅当明确声明 `"none"` 或 `"off"` 时保留 `off` 键且至少含 1 个非 `off` 档位（否则仍返回 `undefined`），同时完整通过 Host/Remote/Client 三端 Typert Schema 校验。
- 属性用例：`app/scripts/discovery-reasoning-compat.test.mjs`
- 撤回后失败：在应用本次补丁更新前执行 `node --test scripts/discovery-reasoning-compat.test.mjs` 退出码 `1`（2/3 失败）：`codex/gpt-6.3-astra` 多出 `+ off: 'none'` 导致深相等失败，`fast-check` 属性测试第 3 轮即收敛到反例 `["openai-responses",[{"id":"a",...,"default_reasoning_level":undefined,"default_reasoning_effort":undefined,"supported_reasoning_levels":[{"effort":"none"},{"effort":"high"}]}]]`（`true !== false`）。
- 恢复后通过：更新补丁与 `app/yarn.lock` 后重跑 `node --test scripts/discovery-reasoning-compat.test.mjs` 退出码 `0`，3/3 全部通过（0 skipped，耗时 792.5ms）。
- 覆盖边界：本测试使用本地 HTTP 模拟 `/v1/models` 与 `/v1beta/models` 端点驱动真实 `dsh-llm-pi-ai`、`dsh-llm`、`dsh-api-remotes`、`dsh-api-settings-controller` 与编译器提取的 `ui-settings-models` 运行时逻辑；实际桌面设置页与真实 Magpie 服务的点击联调将在合入并执行 `package:dev` + `upgrade-dev` 后核验。
