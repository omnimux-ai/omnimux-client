# 修复 CLI 订阅与 ACP 对话模型缺失推理等级设置并补齐回归门禁

关联工单：#853

## 背景与根因

在 OmniMux 主对话模型选择器中选择本地 CLI 订阅或 ACP 对话助手提供的模型时，弹层不显示「推理等级」（`ModelSelect` 隐藏推理行）。排查确认根因如下：

1. **CLI 订阅模型探测丢弃推理档位元数据（Codex / Claude / Kimi）**
   - PR #676 与 PR #822 引入本机 CLI 实时模型目录覆盖后，[local.js](plugins/plugins/omnimux/src/agents/local.js) 的 `codexVisibleModels()` 与 [cli-subscription-models.js](plugins/plugins/omnimux/src/agents/cli-subscription-models.js) 的 `claudeModels()` / `probeKimiCliModels()` 仅保留 `{ id, name }` 写入 `llm-pi-ai` 的 `providers.<id>.models`，丢弃了上游返回的支持推理档位（Codex `supported_reasoning_levels`、Claude `supportedEffortLevels`、Kimi `supportEfforts`）、上下文窗口与输入模态。
   - `@deepseek-ai/dsh-llm-pi-ai` 的 `resolveModelReasoning()` 仅在配置条目显式声明 `reasoningEfforts` 或模型 ID 命中 `@earendil-works/pi-ai` 内置静态目录时才启用 `model.reasoning = true`。对于未收录在内置静态目录中的新模型（如 `gpt-6.3-astra`、`claude-opus-6-future`、`k4-future`）直接退化为 `reasoning: false`；而对于已收录模型（如 0.3.0-alpha.1 中的 `gpt-6.2-astra`、`claude-haiku-4-5`），缺少显式 `reasoningEfforts`（或显式关闭时的 `false`）时也会误用内置静态默认档位（例如多出不支持的 `minimal` 或误开推理），导致 `modelController.catalog()` 与实际 CLI 能力不一致或隐藏推理等级行。
   - 此外 Codex 真实接口包含超出 `dsh-llm-pi-ai` 合法集合（`off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`）的 `ultra` 档位；直接透传未知键或空集合会触发 `llm-pi-ai` schema/catalog 拒绝，必须过滤映射（`none` 映射为 `off: 'none'`，其余合法档位一一映射）。
2. **`AcpCliAdapter` 未解析且拒绝 `reasoningEffort`**
   - [acp-cli.js](plugins/plugins/omnimux/src/agents/acp-cli.js) 负责 `antigravity-cli`、`grok-cli`、`cursor-cli` 与 `qwen-cli` 对话路线。`selectableModels()` 与 `modelInfo()` 从未读取 ACP `session/new` 返回的 `thought_level` / `reasoning_effort` / `_meta.reasoningEfforts`（也不区分 Antigravity 拆档模型与不含 `thought_level` 的裸编排模型），且 `textPrompt()` 无条件拒绝 `options.reasoningEffort`。
3. **缺少针对真实 `dsh-llm-pi-ai` 目录解析的回归门禁**
   - 既有单测（`model-source.test.js`、`cli-subscription-models.test.js`、`acp-cli.test.js`）仅断言 `{ id, name }` 与纯文本对话，未校验证明未收录新模型通过真实 `@deepseek-ai/dsh-llm-pi-ai` `Config` / `PiAiAdapter` 与 `@deepseek-ai/dsh-api-settings-controller` `ModelController.prototype.catalog`（`buildModelCatalog()`）后确实暴露 `reasoning.efforts`。

## 方案与兄弟路径排查

- **不修改只读子模块 `app/deepseek-harness/`**，全部产品修复落在 `plugins/plugins/omnimux/src/agents/`，并同时补齐 `omnimux` 单测门禁与 `app/scripts/cli-reasoning-compat.test.mjs`（接入 `test:next-compat`）。
- **新增共享标准化模块 `plugins/plugins/omnimux/src/agents/reasoning-efforts.js`**：
  - `normalizePiAiReasoningEfforts()`：规范化数组或对象形态的推理档位，映射 `none` -> `off: 'none'`，过滤 `DSH_THINKING_LEVELS` 之外的未知档位（如 Codex `ultra`），按升序输出，并在缺少非 `off` 档位时返回 `undefined`。
  - `normalizePiAiInputModalities()` 与 `positiveInt()`：保留合法 `text`/`image` 模态和正整数 `contextWindow`。
  - `normalizeAcpReasoning()`：校验、去重并按 `DSH_THINKING_LEVELS` 升序排列 ACP 推理档位与可选 `defaultEffort`。
- **更新订阅探测与同步（`local.js`、`cli-subscription-models.js`、`llm-route-sync.js`、`http.js`）**：
  - Codex / Claude / Kimi 探测在输入包含相应字段时附带 `reasoningEfforts`（当上游显式声明 `supportsEffort: false` 或显式给出空/`none`-only 档位集合时写为 `reasoningEfforts: false` 以覆盖内置静态目录的默认 `reasoning: true`；字段完全缺失时保持 `{ id, name }` 兼容既有最小夹具）、`contextWindow`、`input`；`http.js` 通过 `readPiAiProviderProfile(..., { layer: 'stored' })` 比对 `user` 写入层（回退 `base`）原始模型数组，既能让显式重扫将旧档案升级为含推理档位的新条目，又避免被 `dsh-settings` + `dsh-llm-pi-ai` 物化默认值（如 `input: []`、`compat`）触发无限重复写入。
- **完善 ACP 适配器（`acp-cli.js`）**：
  - 按每模型精准解析推理档位（`_meta.reasoningEfforts` 兼容 `availableModels` 与 `configOptions` 模型项、`availableModels` 拆档后缀 `${id}-${effort}` 对应 `thought_level`、全局 `thought_level`/`reasoning_effort`），不向无后缀编排模型误挂全局档位。
  - `#modelEnumeration` 缓存完整模型条目以保证 `resolveModel()` 与 `listModels()` 返回一致的 `reasoning` 元数据。
  - `textPrompt()` 放行合法 `reasoningEffort`；`promptAcp()` 在 `selectModel()` 之后执行 `selectReasoningEffort()`，对模型切换后 `configOptions` 与模型 `_meta` 不支持的档位抛出 `UNSUPPORTED_REASONING_EFFORT` 并保持 `safeModes` 不变。
- **兄弟路径核查**：
  - **OmniMux Cloud（`providers.omnimux`）**：PR #764 已从 `/api/pricing` 同步 `executionProfile.reasoningEfforts` 并加测 `reasoning-patch.test.js`，本改动不回退其逻辑。
  - **`omnimux-bots`（`local-*` 路线）**：PR #774 已隔离在 `omnimux-bots/src/host/local-agents/`，自身已有 `codex.js` 与 `acp.js` 解析，与主对话 `omnimux` 互不干扰。
  - **`text/execute.js`（后台工具）**：通过 `resolveDeclaredReasoning` 读取 `profile.models[].reasoningEfforts`，本次补齐 Codex/Claude/Kimi 的 `reasoningEfforts` 后，`minimal` 降档策略同样自然生效且受 `selectAdapterEffort()` 守卫。

## 验收标准

- **AC-1**：Codex（`debug models` 与 `fetchCodexAccountModels`）、Claude Code（`supportsEffort` + `supportedEffortLevels`）与 Kimi CLI（`supportEfforts` + `maxContextSize` + `capabilities`）发现模型时保留合规 `reasoningEfforts`（过滤 `ultra` 等未声明键、映射 `none` -> `off: 'none'`）并写入 `llm-pi-ai`，`GET /omnimux/agents?refresh=1` 可刷新升级旧缓存行。
- **AC-2**：`AcpCliAdapter` 针对 Antigravity 拆档/无推理编排模型、Grok `_meta.reasoningEfforts` 及通用 `thought_level` 正确输出 `reasoning.efforts`（在 `listModels()` 与 `resolveModel()` 一致），在 `stream()` 切换模型后下发 `session/set_config_option` 设置推理档位并守卫 `safeModes`，不支持的档位在发送 prompt 前拒绝并报 `UNSUPPORTED_REASONING_EFFORT`。
- **AC-3**：挂接真实 `@deepseek-ai/dsh-llm-pi-ai`（`Config` + `PiAiAdapter`）、`@deepseek-ai/dsh-llm`（`LlmRuntime`）与 `@deepseek-ai/dsh-api-settings-controller`（`ModelController.prototype.catalog` / `buildModelCatalog`）验证未收录于内置静态目录的未来模型（如 `gpt-6.2-astra`、`gpt-6.3-astra`、`k4-future`、`claude-opus-6-future`）以及 ACP 模型均可产出非空 `model.reasoning.efforts` 且通过 schema 校验。
- **AC-4**：双层回归门禁（`omnimux` 套件内的 `cli-reasoning-contract.test.js` 与 `app` `test:next-compat` 内的 `cli-reasoning-compat.test.mjs`）均稳定通过。

## 回归验证

### CLI 订阅探测与 ACP 推理等级契约

- 输入范围：Codex（`debug models` 与 `fetchCodexAccountModels` 回退，含 `none`/`low`/`medium`/`high`/`xhigh`/`max`/`ultra` 档位、`context_window` 与 `input_modalities`）、Claude Code（`supportsEffort` 为 `true`/`false` 与 `supportedEffortLevels`）、Kimi CLI（`supportEfforts`、`maxContextSize`、`image_in`）、`GET /omnimux/agents?refresh=1` 旧档案模型数组升级，以及挂载于 `@deepseek-ai/dsh-llm` `LlmRuntime` 的 ACP 协议三类形态（Antigravity 拆档 + 无推理编排模型、Grok `_meta.reasoningEfforts` 降序与 `supportsReasoningEffort: false`、通用 `thought_level`）含 `safeModes` 回退与不支持档位拒绝场景。
- 性质：订阅探测保留并归一化合规 `reasoningEfforts`（过滤 `ultra`、将 `none` 映射为 `off: 'none'`）且重扫可幂等升级旧档案；ACP 对各模型精确解析 `reasoning.efforts` 与 `defaultEffort`（不在裸编排模型上误挂全局档位），发送 `session/prompt` 前按先 `model` 后 `thought_level`/`reasoning_effort` 顺序生效，拒绝不支持档位报 `UNSUPPORTED_REASONING_EFFORT` 并守卫 `safeModes`。
- 属性用例：`plugins/plugins/omnimux/src/agents/cli-reasoning-contract.test.js`
- 撤回后失败：临时撤回 `local.js`、`cli-subscription-models.js`、`acp-cli.js`、`llm-route-sync.js` 与 `http.js` 至 `origin/main` 后执行 `node --test --test-timeout=8000 plugins/plugins/omnimux/src/agents/cli-reasoning-contract.test.js` 退出码 `1`（7/7 全部失败）：Codex `debug models` 与 `fetchCodexAccountModels` 均仅返回 `{ id, name }` 丢弃 `reasoningEfforts`/`contextWindow`/`input`；Claude 与 Kimi 均丢弃或未写 `reasoningEfforts`；`GET /omnimux/agents?refresh=1` 在 `descriptor.value` 物化默认值下发生重复写入（`piAiWriteCount === 2 !== 1`）；ACP `resolveModelInfo('antigravity-cli', 'gemini-4-neon')` 返回 `reasoning: undefined`；ACP `stream()` 传入 `reasoningEffort: 'xhigh'` 在 `textPrompt()` 抛出 `LlmError`（`UNSUPPORTED_OPTION`）。
- 恢复后通过：恢复五文件后复跑 `node --test --test-timeout=8000 plugins/plugins/omnimux/src/agents/cli-reasoning-contract.test.js` 退出码 `0`，7/7 全部通过（耗时 329.3ms）。

### 真实 dsh-llm-pi-ai 与 settings-controller 目录兼容门禁

- 输入范围：通过 Codex/Claude/Kimi 真实探测函数生成的未收录于 `@earendil-works/pi-ai` 内置静态目录的新模型（`gpt-6.3-astra`、`claude-opus-6-future`、`k4-future`、`kimi-plain-unseen`）与已收录模型（`gpt-6.2-astra`、`claude-haiku-4-5` 并覆盖 `supportsEffort: false` 关闭内置默认推理），以及 Antigravity/Grok `AcpCliAdapter` 实例与真实 `piAi.Config` 物化下的 `GET /omnimux/agents?refresh=1` 重扫，注入真实 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`（`Config` + `apply`）与 `@deepseek-ai/dsh-api-settings-controller`（`ModelController.prototype.catalog`）。
- 性质：所有真实声明推理能力的 CLI 与 ACP 模型均在 `catalog()` 中产出非空有序 `reasoning.efforts`（`ultra` 已被清洗、`none` 映射为 `off`），`supportsEffort: false`（含内置 `claude-haiku-4-5`）与无推理模型及编排模型均省略 `reasoning`，`GET /omnimux/agents?refresh=1` 在真实 `piAi.Config` 物化 `input: []`/`compat` 下保持幂等（二次重扫零写入），且 `ctx.llm.resolveCallConfig()` 接受合法档位并拒绝 `'ultra'` 或无推理模型上的显式档位（`UNSUPPORTED_REASONING_EFFORT`）。
- 属性用例：`app/scripts/cli-reasoning-compat.test.mjs`
- 撤回后失败：临时撤回上述五文件至 `origin/main` 后在 `app/` 执行 `node --test scripts/cli-reasoning-compat.test.mjs` 退出码 `1`（4 项中 3 项失败）：`gpt-6.2-astra` 因丢弃 CLI `reasoningEfforts` 退化为静态默认回退列表 `['minimal', 'low', 'medium', 'high', 'xhigh', 'max']`（与实际 CLI 声明 `['low', 'medium', 'high', 'xhigh', 'max']` 失真），`antigravity-cli` 上 `gemini-4-neon` 产出 `reasoning === undefined`，且 `GET /omnimux/agents?refresh=1` 在第二次重扫重复写入（`piAiWriteCount === 2 !== 1`）。
- 恢复后通过：恢复五文件后在 `app/` 复跑 `node --test scripts/cli-reasoning-compat.test.mjs` 退出码 `0`，4/4 全部通过（0 skipped，耗时 310.6ms）。
