# 修复 OmniMux 云端异构模型触发 UNSUPPORTED_REASONING_EFFORT

关联工单：#701

## 背景与根因

登录 OmniMux Cloud 并同步对话模型列表后，在会话中选择 `seed-evolving`（或未显式指定思考等级时使用默认项的 `gemini-3.8-flash` 等模型）发送消息，运行失败并报错：

`UNSUPPORTED_REASONING_EFFORT: pi-ai provider "omnimux" model "seed-evolving" does not support reasoning effort "max"`

排查确认根因如下：

1. **路由级 `reasoning: max` 与现役异构云端模型交集为空**
   - `plugins/plugins/omnimux/cordis.patch.yml` 在 `llm-pi-ai.config.providers.omnimux` 上声明了全局路由默认 `reasoning: max`，且 `gemini-3.8-flash` 声明了网关并不提供的 `max: max`。
   - 内置快照与网关 `/api/pricing` 中现役流式文本模型公布的 `reasoning_efforts` 差异极大，全集交集为空：
     - `seed-evolving` 未声明 `reasoning_efforts`（`dsh-llm-pi-ai` 判定为非推理模型 `model.reasoning = false`，仅接受 `off`）；
     - `gemini-3.8-flash`、`gemini-4-carbon`、`gemini-4-argon` 仅公布 `low` / `medium` / `high`；
     - `gemini-4-neon`、`gemini-4-hydrogen` 公布 `low` / `medium` / `high` / `xhigh`；
     - `deepseek-flash` 公布 `low` / `high` / `max`。
   - 当会话未显式下发 `reasoningEffort` 时，`dsh-llm-pi-ai` `streamWithSnapshot` 会回落到 `profile.reasoning`（`max`）并在校验 `getSupportedThinkingLevels(model)` 时抛出 `UNSUPPORTED_REASONING_EFFORT`。
2. **升级用户的配置持久化陷阱**
   - `ConfigEditor.edit` 会将当前生效配置写入用户 profile 的 `cordis.patch.yml`。此前已经完成过云端同步的存量用户 profile 中已固化 `providers.omnimux.reasoning: max`（以及可能已保存的 `agent-default-model.reasoningEffort: max`），仅修改插件内置 `cordis.patch.yml` 无法让存量用户自愈。

## 方案与兄弟路径排查

- 不修改上游只读子模块 `app/deepseek-harness/`，不修改 UI 文案和 `omnimux` 设置卡片的 `defaultTextReasoning`。
- **移除不兼容的路由默认与越权映射**：在 `plugins/plugins/omnimux/cordis.patch.yml` 移除 `providers.omnimux.reasoning: max`，并将 `gemini-3.8-flash` 的 `reasoningEfforts` 与网关合同对齐为 `low` / `medium` / `high`。
- **清洗与兼容性判定**：在 `plugins/plugins/omnimux/src/catalog/composer-list.js` 增加 `sanitizeReasoningEfforts`、`modelSupportsReasoningEffort`、`modelSupportsRequestReasoningEffort` 与 `isRouteReasoningCompatible`，过滤非法/空 `reasoningEfforts` 映射，并在网关合同省略 `reasoning_efforts` 时清除旧 `shipped` 行遗留的 `reasoningEfforts`。
- **存量 Profile 自愈**：在 `plugins/plugins/omnimux/src/catalog/composer-sync.js` 与 `plugins/plugins/omnimux/src/auth/cloud-chat-sync.js` 同步期间检测当前 `providers.omnimux.reasoning` 是否被全部目标模型支持；不兼容时（即使 `models` 列表本身未变化）通过 `settings.mutate` `unset` 或 `configEditor.edit` 清除之（当仅 `base` 层存在不兼容 `reasoning` 且缺少 `configEditor` 时避免调用 `settings.mutate` `unset` 以防 `base` 回写死循环），并在 `apply.js` 传入 `agentDefaultModel` 以 `modelSupportsRequestReasoningEffort` 清除指向 `omnimux` 不支持档位（含非推理模型残留 `'off'`）的陈旧默认选择。
- **兄弟路径核查**：
  - `plugins/plugins/omnimux/src/text/execute.js`（`omnimux_text_complete` / headless）：通过 `resolveDeclaredReasoning` + `selectAdapterEffort` 只在 `reasoning === 'minimal'` 时取配置与适配器交集；`inherit` 模式不传 `reasoningEffort`，不受本缺陷影响。
  - `plugins/scripts/verify-models.mjs`：原强校验 `reasoning === 'max'` 与每行 `max`，已更新为校验路由级不设 `reasoning` 且每行 `reasoningEfforts` 与内置网关快照合同一致。

## 验收标准

- **AC-1**：`plugins/plugins/omnimux/cordis.patch.yml` 不再声明 `providers.omnimux.reasoning`，且 `gemini-3.8-flash` 的 `reasoningEfforts` 与网关快照合同一致（不含 `max`）。
- **AC-2**：`composeComposerModels` 清洗无效/空 `reasoningEfforts`，并在网关未声明 `reasoning_efforts` 时清除旧条目残留的 `reasoningEfforts`。
- **AC-3**：对真实 `@deepseek-ai/dsh-llm-pi-ai` `LlmPiAi` 挂载，在含 `seed-evolving`、`gemini-3.8-flash`、`gemini-4-neon`、`deepseek-flash` 的异构目录上，`seed-evolving` 隐藏思考等级且默认流式请求成功；`gemini-3.8-flash`、`gemini-4-neon`、`deepseek-flash` 各自提供正确的思考等级集合、默认请求成功且仅合法档位透传 `reasoning_effort`。
- **AC-4**：升级用户的 profile 若已持久化不兼容的 `providers.omnimux.reasoning: max` 或 `agentDefaultModel.reasoningEffort: max`，经 `composer-sync` / `cloud-chat-sync` 后可自动清除而不影响 `apiKeyEnv` 及 `openai-codex` 等同级路由。

## 回归验证

### 移除路由级 reasoning: max 并对齐模型推理档位合同

- 输入范围：`plugins/plugins/omnimux/cordis.patch.yml` 中 `llm-pi-ai.config.providers.omnimux` 的路由声明、`CHAT_MODEL_IDS` 及内置 `pricing.json` 网关快照与 `buildModelCatalog` 合成列表。
- 性质：`providers.omnimux` 不声明路由级 `reasoning`，每个路由模型的 `reasoningEfforts` 与内置网关快照一致，且 `isRouteReasoningCompatible` 对包含 `seed-evolving` 的合成对话列表成立。
- 属性用例：`plugins/plugins/omnimux/src/text/reasoning-patch.test.js`
- 撤回后失败：在隔离工作树暂时恢复 `cordis.patch.yml` 中的 `reasoning: max` 与 `gemini-3.8-flash` `max: max` 后运行 `node --test plugins/plugins/omnimux/src/text/reasoning-patch.test.js`，前 3 条新增断言用例全部失败：`true !== false`（路由仍含 `reasoning`）、`actual: { low: 'low', medium: 'medium', high: 'high', max: 'max' }` 不匹配网关 `{ high: 'high', low: 'low', medium: 'medium' }`、`false !== true`（`isRouteReasoningCompatible` 失败）；`pnpm --dir plugins run verify:models` 亦退出码 1（`reasoning contract mismatch (gemini-3.8-flash); unexpected route reasoning (max)`）。
- 恢复后通过：恢复 `cordis.patch.yml` 修复后以同一命令重跑 `node --test plugins/plugins/omnimux/src/text/reasoning-patch.test.js`（4/4 通过，退出码 0）及 `pnpm --dir plugins run verify:models`（通过，退出码 0）。

### 清洗网关 reasoningEfforts 并清理旧行残留档位

- 输入范围：来自网关契约或本地配置的 `reasoningEfforts` 映射（缺失、`null`、空对象 `{}`、仅含 `off: null`、空字符串、未知键及合法组合）、以及 `shippedModels` 与 `hubText` 组合输入（覆盖 `seed-evolving`、`gemini-3.8-flash`、`gemini-4-neon`、`deepseek-flash`）。
- 性质：`sanitizeReasoningEfforts` 剔除无效条目与空映射；`composeComposerModels` 在 `source: 'gateway'` 合同省略 `reasoningEfforts` 时清除 `shipped` 行旧 `reasoningEfforts`；`modelSupportsReasoningEffort` 对 `reasoningEfforts: null` 安全返回仅 `'off'` 而不抛 `TypeError`；`modelSupportsRequestReasoningEffort` 对无推理能力的模型拒绝显式 `'off'`；`isRouteReasoningCompatible` 仅当列表全员支持该档位时返回 `true`。
- 属性用例：`plugins/plugins/omnimux/src/catalog/composer-list.test.js`
- 撤回后失败：暂时撤回 `composer-list.js` 中 `sanitizeReasoningEfforts` 的过滤逻辑、`!rawEfforts` 空值守卫、`modelSupportsRequestReasoningEffort` 的无能力拒绝与 `composeComposerModels` 的旧 `reasoningEfforts` 清除分支后运行 `node --test plugins/plugins/omnimux/src/catalog/composer-list.test.js`，`actual: {} !== expected: undefined`、`actual: true !== expected: false`（`seed-evolving` 保留旧 `reasoningEfforts` 及 `modelSupportsRequestReasoningEffort(seedEvolving, 'off')` 误返回 `true`）及 `TypeError: Cannot convert undefined or null to object`（`reasoningEfforts: null`）失败。
- 恢复后通过：恢复 `composer-list.js` 修复后以同一命令重跑 `node --test plugins/plugins/omnimux/src/catalog/composer-list.test.js`，20/20 用例全部通过，退出码为 0。

### 升级 Profile 不兼容推理档位自愈（providers.omnimux.reasoning 与 agentDefaultModel）

- 输入范围：已持久化 `providers.omnimux.reasoning: 'max'`（覆盖 `settings.mutate` 路径、`configEditor.edit` 路径、`base` 冲突无 `configEditor` 防循环保护及 `cloud-chat-sync` `apiKeyEnv` 写入路径，含 `models` 列表已匹配及变更两类状态）与 `agentDefaultModel`（指向 `omnimux` 不支持档位、非推理模型残留 `'off'`、支持档位及第三方 CLI provider）。
- 性质：`composer-sync` 与 `cloud-chat-sync` 主动清除不兼容的路由级 `reasoning` 与指向 `omnimux` 不支持档位的 `agentDefaultModel.reasoningEffort`（`base` 不兼容且无 `configEditor` 时拒绝重复 `mutate` 防循环），保留合法档位、第三方 CLI 路由及 `OMNIMUX_CLOUD_API_KEY`。
- 属性用例：`plugins/plugins/omnimux/src/catalog/composer-sync.test.js`
- 撤回后失败：在隔离工作树暂时撤回 `composer-sync.js` 中的 `clearReasoning` / `reconcileAgentDefaultReasoning` 与 `cloud-chat-sync.js` 中的 `hasIncompatibleReasoning` 清除分支并在隔离 `DSH_HOME` 下运行 `node --test plugins/plugins/omnimux/src/catalog/composer-sync.test.js plugins/plugins/omnimux/src/auth/cloud-chat-sync.test.js plugins/plugins/omnimux/src/host/apply.test.js`，40 用例中 4 条失败：`composer-sync.test.js` 报 `false !== true` 与 `[] !== [{ provider: 'omnimux', model: 'seed-evolving' }]`、`cloud-chat-sync.test.js` 报 `true !== false`（残留 `reasoning`）、`apply.test.js` 报 `true !== false`（启动同步后仍残留 `reasoning`）。
- 恢复后通过：恢复上述三处自愈逻辑后以同一命令和隔离环境重跑，`composer-sync.test.js`、`cloud-chat-sync.test.js` 与 `apply.test.js` 40/40 用例全部通过，退出码为 0。

## 旧标准变更

因 OmniMux Cloud 现役流式文本模型推理档位交集为空（`seed-evolving` 无推理档位，`gemini-3.8-flash` 网关合同仅提供 `low`/`medium`/`high`），原强制要求路由级 `reasoning: max` 与每行 `reasoningEfforts.max` 的旧断言会直接导致 `UNSUPPORTED_REASONING_EFFORT`（#701），必须替换为「禁止路由级 `reasoning` 且每行 `reasoningEfforts` 对齐内置网关快照合同」的新契约：

- `plugins/plugins/omnimux/src/text/reasoning-patch.test.js` :: `sets the omnimux route default to max`
- `plugins/plugins/omnimux/src/text/reasoning-patch.test.js` :: `declares reasoningEfforts.max on every chat-directory model`
- `plugins/plugins/omnimux/src/text/reasoning-patch.test.js` :: `maps every declared UI max to a legal wire value after the single-model alignment`

原断言分别强制 `cordis.patch.yml` 声明 `reasoning: max`、强制所有 `CHAT_MODEL_IDS` 声明 `reasoningEfforts.max` 及 `gemini-3.8-flash` 声明 `max: max`。新期望以 `plugins/plugins/omnimux/src/catalog/cloud/bundled/pricing.json` 网关快照为唯一真源（`gemini-3.8-flash` 仅声明 `low`/`medium`/`high`，路由级省略 `reasoning`），并已通过真实 `@deepseek-ai/dsh-llm-pi-ai` 异构模型验证。
