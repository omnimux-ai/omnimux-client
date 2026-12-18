# Fix: 将 `omni-agent` 与专家市场动态预设的 `compactionRetries` 设为 `0`

## 背景与范围

`@deepseek-ai/dsh-compaction-basic` 的 `compactionRetries` 默认值为 `1`。当会话历史总压力持续超过阈值、而可压前缀仅剩队首单条旧摘要时，同一次 `agent/pre-step` 会在首轮压缩将旧摘要仅缩减数个 token 后立刻按 `attempt = 1` 同步再压一遍，造成同一步内重复调用摘要模型并刷出冗余记录。

本次为 L1 配置止血改动（不改公共接口、持久化 Schema 或上游 DSH 源码）：
- 在 `plugins/scripts/build-agent-presets.mjs` 的 `compaction-basic` 节点显式配置 `compactionRetries: 0`，并重新生成 `plugins/presets/omni-agent/agent.cordis.yml` 与 `plugins/plugins/omnimux/presets/omni-agent.patch.yml`；
- 同步更新兄弟路径 `plugins/plugins/omnimux-market/src/expert-runtime.ts` 中 `buildMarketExpertPluginRows` 的 `compaction-basic` 配置为 `{ compactionRetries: 0 }` 并重新构建产物。

## 假设

在 `omni-agent` 生成源 `plugins/scripts/build-agent-presets.mjs` 与专家市场动态预设构造器 `plugins/plugins/omnimux-market/src/expert-runtime.ts` 中为 `@deepseek-ai/dsh-compaction-basic` 显式配置 `compactionRetries: 0` 后，两套默认预设及所有动态装配的专家预设在单次 `agent/pre-step` 内最多执行 1 轮摘要压缩，不再触发同一步内第二次同步重压；同时预设结构、幂等性与工作区构建门禁保持全部通过。

## 证伪方式

检查生成产物 `plugins/presets/omni-agent/agent.cordis.yml`、`plugins/plugins/omnimux/presets/omni-agent.patch.yml` 与动态预设构造函数 `buildMarketExpertPresetDefinition()` 的返回结果，确认 `compaction` 隔离组内的 `compaction-basic` 行均携带 `config.compactionRetries === 0`；在隔离工作树执行 `plugins/scripts/verify-agent-presets.test.mjs`、`omnimux-market` 单元测试及全仓 `build:all` + `workspace-check.mjs --check`，若任一预设产物缺失该配置、生成器失去幂等性或工作区锁校验失败，即证伪当前方案。

## 回归验证

### omni-agent 预设关闭同步二次压缩重试

- 输入范围：默认代理预设生成器 `plugins/scripts/build-agent-presets.mjs` 以及其生成的双形态产物 `plugins/presets/omni-agent/agent.cordis.yml` 与 `plugins/plugins/omnimux/presets/omni-agent.patch.yml`。
- 性质：生成器与两份已分发预设的 `compaction` 隔离组中，`compaction-basic` 节点必须保留 `@deepseek-ai/dsh-compaction-basic` 包名且显式配置 `compactionRetries: 0`。
- 属性用例：`plugins/scripts/verify-agent-presets.test.mjs`
- 撤回后失败：在隔离工作树撤回 `plugins/scripts/build-agent-presets.mjs` 的 `compactionRetries: 0` 并重新生成预设后运行 `node --test plugins/scripts/verify-agent-presets.test.mjs`，第 13 条用例断言失败（`AssertionError [ERR_ASSERTION]: generator must configure compactionRetries: 0 on compaction-basic`，12 pass / 1 fail，退出码 1）。
- 恢复后通过：恢复配置并重新运行 `node plugins/scripts/build-agent-presets.mjs` 与同一命令 `node --test plugins/scripts/verify-agent-presets.test.mjs`，13/13 用例全部通过，退出码为 0。

### 专家市场动态预设同步关闭同步二次压缩重试

- 输入范围：通过 `buildMarketExpertPresetDefinition` 构造的默认专家预设以及携带自定义 `skills`、`toolDomains` 与 `resolvesSpecifier` 参数的受限专家预设。
- 性质：所有动态装配的专家预设在 `compaction` 隔离组中的 `compaction-basic` 行均显式设置 `config.compactionRetries === 0`，与 `omni-agent` 预设保持一致。
- 属性用例：`plugins/plugins/omnimux-market/src/tests/expert-tool-scope.test.ts`
- 撤回后失败：撤回 `plugins/plugins/omnimux-market/src/expert-runtime.ts` 的 `config: { compactionRetries: 0 }` 并执行构建后运行 `node --test plugins/plugins/omnimux-market/lib/tests/expert-tool-scope.test.js`，第 8 条用例断言失败（`AssertionError [ERR_ASSERTION]: default-expert must set compactionRetries: 0`，`undefined !== 0`，7 pass / 1 fail，退出码 1）。
- 恢复后通过：恢复代码并构建 `omnimux-market` 后重跑同一命令 `node --test plugins/plugins/omnimux-market/lib/tests/expert-tool-scope.test.js`，8/8 用例全部通过，退出码为 0。
