# 长期隔离 Bots 本地 CLI 路线与主对话模型目录（#768）

## 问题根因与设计不变量

`omnimux-bots` 原先将 24 个内置 `local-*` CLI 引擎、自定义 ACP 与隔离 Profile 无条件注册到宿主全局 `ctx.llm`；其中未安装或未探测子模型的引擎在 `ctx.llm.listModels(provider)` 中仍返回 `[{ id: 'default', name: 'CLI default' }]`。DSH `buildModelCatalog(ctx)` 会把所有非空模型列表的 provider 暴露到主对话 Composer 与 `/model` 弹窗，导致主对话模型列表充斥大量不可选/未安装的 `CLI default` 条目，点击未安装条目直接报错 `LOCAL_AGENT_MISSING`。同时 `omnimux-bots` 的 `listSelectableModels()` 将 `localInstalled: false` 条目标记为 `selectable: true`，未持久化已探测子模型并在各下拉框重复显示 `CLI default`。

按方案 C 确立以下长期架构不变量：

1. **全局目录防火墙**：`BridgedLocalAgentAdapter.listModels()` 对全局 `ctx.llm` 固定返回 `[]`，使 `buildModelCatalog(ctx)` 永远只呈现主对话真实可用路线，同时保留 Hub 设置页内显式开启并鉴权的 CLI 聊天路线与 `resolveModel` / `prepareCall` / `stream` / `resolveCallConfig` 执行链路。
2. **Bots 专属可用选单与安装态约束**：`omnimuxBotLlmBridge.listSelectableModels()` 显式读取已注册 `localAdapters` 内部的 `localAdapter.listModels()` 供 Bots 选单消费；`selectable` 强制计算为 `!needsKey && localInstalled !== false`，默认隐藏未安装 CLI（仅在 `includeUnavailable: true` 时保留供已绑定失效 Bot 展示告警）。
3. **本地 CLI 会话独立绑定**：`runtime-config.js` 对 `local-*` 路线通过 `ctx.sessionController.resolveAgent(sessionId)` + `bridge.resolveCallConfig(selected)` + `agent.model.select(selected)` 直接绑定当前会话 Agent，不依赖全局 `ctx.llm.listModels()` 枚举，也不触碰 `agentDefaultModel` 或全局 `sessionController.selectModel()`；同时补齐 `groups.js` `applyBotModel(bot, { sessions: [sessionId] })` 参数与 `index.js` `configureSession` `resolveAgent` 判定。
4. **本地 CLI 子模型零启动持久化缓存**：`local-agents/index.js` 将按需探测结果持久化到 `state.localAgents.modelCache`（校验 `executable` 一致性与 24 小时 TTL），启动水合阶段零子进程派发；删除自定义引擎或 Profile 时同步清除缓存。
5. **Composer 胶囊与下拉框文案收敛**：`model-options.js` 两遍构建消除 `CLI default` 重复占位，单默认本地引擎主标题直接显示引擎名、副标题显示本地化默认态（多模型下默认值显示本地化默认态+引擎名）；在 `conversation.input.right` 注册 `BotComposerModelPill` 展示本地 CLI Bot 的引擎标签并点击跳转 Bot 详情，并通过 `[data-slot="conversation.input.right"]:has([data-omx-bot-local-model="true"]) ~ [data-slot="conversation.input.model"] > *` 隐藏 DSH 原生模型选择器子节点。

## 回归验证

### Case 1：全局目录隔离 `local-*` CLI 路线同时保留云端模型与 Bots 可用枚举

- 输入范围：通过真实 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-llm` `LlmRuntime`、`@deepseek-ai/dsh-api-session-controller` `SessionController.prototype.modelCatalog` 与 `createBotLlmBridge` 注册 `omnimux` 云端适配器及全部 24 个内置 `local-*` CLI 路线（2 路已安装含子模型，22 路未安装含 `local-claude-code` 预设）。
- 性质：全局 `ctx.llm.listModels(localRoute)` 与 `SessionController.modelCatalog` 返回的分组中零 `local-*` 路线（仅保留 `['omnimux']`），而 `bridge.listSelectableModels({ fresh: true })` 仅暴露已安装本地路线（2 路）与云端路线。
- 属性用例：`plugins/plugins/omnimux/src/host/bot-llm-bridge.test.js`
- 撤回后失败：撤回 `BridgedLocalAgentAdapter.listModels` 返回 `[]` 改回透传 `this._impl.listModels(provider)` 后，`node --test plugins/plugins/omnimux/src/host/bot-llm-bridge.test.js` 退出码 1（12 项中 2 项失败）：`global LLM catalog hides registered local-* CLI routes while keeping cloud routes and Bots selection intact` 断言 `actual: [ 'omnimux', 'local-opencode', 'local-cline', 'local-grok-cli', 'local-kimi-cli' ] !== expected: [ 'omnimux' ]`。
- 恢复后通过：恢复 `return Promise.resolve([])` 后重跑 `node --test plugins/plugins/omnimux/src/host/bot-llm-bridge.test.js`，12 项全部通过（`pass 12 / fail 0`）。

### Case 2：未安装本地 CLI 在 Bots 可选目录强制标记 `selectable: false`

- 输入范围：同时包含已安装（`localInstalled: true`）与未安装（`localInstalled: false`）本地 CLI 模型及默认路由的 `listSelectableModels({ fresh: true })` / `{ fresh: true, includeUnavailable: true }` 枚举集合。
- 性质：`localInstalled === false` 时 `selectable` 恒为 `false`，默认过滤模式下不返回给创建/设置可选列表；仅 `includeUnavailable: true` 返回供已绑定告警展示。
- 属性用例：`plugins/plugins/omnimux/src/host/bot-llm-bridge.test.js`
- 撤回后失败：将 `selectable = !needsKey && localInstalled !== false` 撤回为 `selectable = !needsKey` 后，`node --test plugins/plugins/omnimux/src/host/bot-llm-bridge.test.js` 退出码 1（12 项中 2 项失败）：`bridge + real DSH LlmRuntime lists and resolves registered local-* routes` 断言未安装路由错误出现 `{ ref: 'local-claude-code/sonnet', localInstalled: false, selectable: true }`。
- 恢复后通过：恢复 `localInstalled !== false` 约束后重跑 `node --test plugins/plugins/omnimux/src/host/bot-llm-bridge.test.js`，12 项全部通过（`pass 12 / fail 0`）。

### Case 3：`local-*` Bot 会话通过 live Agent 绑定模型且不污染 `agentDefaultModel`

- 输入范围：`provider` 为 `local-*` 路线的 Bot 会话与群聊成员配置，其中 `ctx.llm.listModels(provider)` 为空、`sessionController.resolveAgent` 返回带 `model.select` 的 Agent、全局 `sessionController.selectModel` 与 `agentDefaultModel.saveSelection` 禁止被调用。
- 性质：`runtimeConfig.selectSessionModel` 经 `bridge.resolveCallConfig` 校验后直接调用 `agent.model.select` 完成会话绑定，不依赖全局目录且零副作用写入 `agentDefaultModel`。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/runtime-config.test.js`
- 撤回后失败：屏蔽 `isLocal && typeof ctx.sessionController?.resolveAgent === 'function'` 直绑分支后，`node --test plugins/plugins/omnimux-bots/src/host/runtime-config.test.js` 退出码 1（6 项中 1 项失败）：`Error: session/model-unavailable: empty global listModels`。
- 恢复后通过：恢复本地路由 Agent 直绑分支后重跑 `node --test plugins/plugins/omnimux-bots/src/host/runtime-config.test.js`，6 项全部通过（`pass 6 / fail 0`）。

### Case 4：本地 CLI 子模型持久化缓存零启动水合与失效边界

- 输入范围：包含 `state.localAgents.modelCache` 的持久化快照，覆盖可执行文件路径匹配未过期、可执行文件路径变更及超过 24 小时 TTL 过期三类边界条件，`freshList` / `scan` 全程计次 `spawnChild`。
- 性质：路径与 TTL 有效时重启后零子进程水合完整子模型列表；可执行路径改变或 TTL 过期立即失效并回退默认项直到下次按需探测。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`
- 撤回后失败：移除 `resolveRouteMeta` 中 `readPersistedModelCache` 水合后，`node --test plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js` 退出码 1（10 项中 1 项失败）：`AssertionError [ERR_ASSERTION]: actual: false !== expected: true`。
- 恢复后通过：恢复 `readPersistedModelCache` 水合逻辑后重跑 `node --test plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`，10 项全部通过（`pass 10 / fail 0`）。

### Case 5：Bots 下拉选单消除重复 `CLI default` 占位并收敛文案

- 输入范围：单默认路由本地 CLI、多模型本地 CLI（含 `default` 与具体子模型）及已绑定缺失 CLI 路由组成的混合模型列表。
- 性质：单默认路由主标题直接展示引擎名（副标签为本地化默认配置），多模型路线将 `default` 收敛为本地化默认配置加引擎名，均不再原样透出 noisy `CLI default`。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/model-options.test.js`
- 撤回后失败：屏蔽 `isSingleLocalDefault` 标签收敛分支后，`node --test plugins/plugins/omnimux-bots/src/client/model-options.test.js` 退出码 1（2 项中 1 项失败）：`AssertionError: + 'CLI default' / - 'Grok Build'`。
- 恢复后通过：恢复两遍构建标签收敛逻辑后重跑 `node --test plugins/plugins/omnimux-bots/src/client/model-options.test.js`，2 项全部通过（`pass 2 / fail 0`）。

## 旧标准变更

- `plugins/plugins/omnimux/src/host/bot-llm-bridge.test.js` :: `bridge + real DSH LlmRuntime lists and resolves registered local-* routes`
  - 原断言：`bridge.listSelectableModels({ fresh: true })` 默认将未安装的 `local-claude-code/sonnet` 作为 `selectable: true` 返回在列表中，且未断言全局 `llm.listModels(localRoute)` 返回空数组。
  - 必须改的理由：方案 C 要求把未安装本地 CLI 标记为 `selectable: false` 并从全局 `ctx.llm.listModels()` 中隔离所有 Bots `local-*` 路线，从根本上停止污染 DSH 主对话 `buildModelCatalog` 模型列表，同时保持 `resolveModelInfo`、`resolveCallConfig` 与 `prepareCall` 执行能力完整。
  - 新期望证据：断言全局 `root.llm.listModels('local-codex-cli')` 与 `root.llm.listModels('local-claude-code')` 均返回 `[]`；默认 `bridge.listSelectableModels({ fresh: true })` 仅返回已安装的 `local-codex-cli/default`；传 `{ fresh: true, includeUnavailable: true }` 时同时返回已安装项（`selectable: true`）与未安装 `local-claude-code/sonnet`（`localInstalled: false, selectable: false`），并继续验证 `resolveModelInfo`、`resolveCallConfig` 与 `prepareCall`。
