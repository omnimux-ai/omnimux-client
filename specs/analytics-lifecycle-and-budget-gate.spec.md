# 收敛 omnimux-analytics 契约漂移并恢复 CI 工具上下文预算门禁规格

关联工单：#973

## 假设

1. 将 `plugins/plugins/omnimux/src/plugin-lifecycle.json` 中 `omnimux-analytics` 的 `toolPrefixes` 从 `["omnimux_analytics_"]` 扩展为 `["omnimux_analytics_", "analytics_"]`（保留 `stage: "alpha"`），可以在不破坏 `guard.js`、`plugin-lifecycle.mjs` 与 `app/scripts/plugin-tiers.mjs` 不变量的前提下，让 `guard.js` 的 `isAlphaTool()` 同时将中枢 8 个社媒分析工具与 `omnimux-analytics` 插件自身的 2 个工具判定为 Alpha（`omnimux-analytics` 自身工具的实际生产拦截仍通过 `omnimux/src/official/social-seams.js` 门控 `omnimuxAnalytics` 接缝及 `listedByDefault: false` 生效）。
2. 将 `plugins/plugins/omnimux-analytics/dsh.manifest.json` 的 `tier` 调整为 `tier-2-vertical` 并修正 `omnimux-market/src/builtin-plugins-catalog.js` 中的过期看板文案（保留 `tier: 'beta'` 与无界面遥测定位），可以消除四处契约与文案冲突且不影响 `builtin-plugins.test.ts` 的 Profile 清单契约。
3. 仅压缩 `omnimux-social` 中 `social_auto_plans` 与 `social_auto_runs` 的描述文案（保留全部参数名、类型、枚举、必填与 `confirm=true` / `dry_run` / `agent_usable=true` / `48000` 语义），可将两个超标工具定义压回 `2000` 字符以内，同时不破坏任何运行时校验或测试契约。
4. 在 `plugins/scripts/agent-tools-suite/loader.mjs` 跳过不含 `package.json` 的残留空目录后刷新 `budget-baseline.json`，并将 `node scripts/test-agent-tools.mjs --budget` 恢复到 `.github/workflows/quality-gate.yml`，可在不漏报真实插件加载失败的情况下重启 CI 工具体积棘轮。

## 证伪方式

1. `node plugins/scripts/test-agent-tools.mjs --budget`：若刷新基线后仍出现 `new-tool-over-budget`、`plugin-tool-growth`、`plugin-unmeasured` 或 `section-unmeasured`，或 `social_auto_plans` / `social_auto_runs` 序列化长度仍大于 `2000` 字符，则说明收敛方案不成立。
2. `node --test plugins/plugins/omnimux/src/gate/guard.test.js plugins/scripts/sync-release-policy.test.mjs`：若生产渠道未能同时阻断 `omnimux_analytics_*` 与 `analytics_query_metrics` / `analytics_get_summary`，或误拦其他已晋级 `beta` 插件工具，则说明生命周期门禁配置有误。
3. `corepack pnpm --dir plugins run registry:verify`、`node app/scripts/plugin-tiers.mjs --check` 与 `corepack pnpm --filter omnimux-market test`、`corepack pnpm --filter omnimux-social test`、`corepack pnpm --filter omnimux-analytics test`：若任何清单、档位、目录或工具行为测试失败，则说明元数据变更存在契约破坏。
4. `node --test plugins/scripts/verify-governance-registry.test.mjs` 与 `node plugins/scripts/verify-plugin-load.mjs`：若 CI 恢复 `--budget` 步骤破坏治理登记静态可达性或 Cordis 插件加载校验，则说明工作流接入需调整。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：在维持现有 `guard.js` 生产渠道拦截语义、`plugin-tiers.json` 单一真源和 `social_auto_*` 全参数安全契约不变的前提下，收敛 `omnimux-analytics` 契约漂移并将 `node scripts/test-agent-tools.mjs --budget` 棘轮门禁接回 `.github/workflows/quality-gate.yml`（全量新工具定义 <= 2000 字符、现有基线零失败）。

### 对标 1：ai/size-limit

- 来源：ai/size-limit
- 固定版本：v14.3.0（核查日期 2026-12-28）
- 证据引用：https://github.com/ai/size-limit （CI 预算门禁规范见 `plugins/scripts/agent-tools-suite/budget.mjs` 基准 commit `f42634b43`）
- 证据等级：official-doc
- 许可证核验：MIT 许可，仅参考按制品设预算上限并在 CI 失败阻断的棘轮机制，未引入其 npm 包或复制任何源码。
- 借鉴点：在 CI 流水线构建产物就绪后执行确定性预算检查，只允许受评审批准的基线更新，防止后续迭代静默膨胀。
- 不采用及原因：不直接用 JS 包体积工具度量 Agent 工具定义，因为本仓关注的是模型可见 JSON Schema 与提示词字符数，已有原创 `agent-tools-suite/budget.mjs` 精确覆盖易变段与重复工具检测。
- 反面样本或已知限制：单纯静态字节预算无法发现运行态动态加载失败导致的静默缩水，因此继续保留 `budget.mjs` 中的 `plugin-unmeasured` 与 `section-unmeasured` 防线。

### 对标 2：Model Context Protocol Tools Specification

- 来源：modelcontextprotocol/specification
- 固定版本：2026-07-28
- 证据引用：https://modelcontextprotocol.io/specification/2026-07-28/server/tools
- 证据等级：official-doc
- 许可证核验：Apache-2.0 / MIT 公开规范文档，仅依据其 JSON Schema 定义与精简描述原则收敛自有工具文案，未复制规范样例代码。
- 借鉴点：明确工具 `description` 与参数 `description` 直接占用模型上下文，应精简冗余措辞同时保持 `type`、`enum`、`required` 与安全边界明确。
- 不采用及原因：规范本身不对 `tools/list` 设硬性字节上限；本仓须在工程层自行维持 2000 字符单工具上限与 10% 插件增幅棘轮，避免多插件同时挂载时出现上下文挤压。
- 反面样本或已知限制：过度删减描述会削弱工具选择准确性或丢失确认守卫提示，因此本次精简严格保留全部参数、枚举与 `confirm=true` / `dry_run` / `agent_usable=true` / 错误码 `48000` 约束。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅修文案，继续在 CI 跳过 `--budget`） | 改动行数最少、不触碰工作流 | CI 仍无法阻止工具定义膨胀与基线继续腐化，#973 核心验收未达成 | 任意新 PR 添加超过 2000 字符的工具或引入易变提示词段均能无阻合入 | 放弃 |
| 方案 B（推荐方案：收敛 `omnimux-analytics` 全部漂移、精简 `social_auto_{plans,runs}` 描述、刷新基线并恢复 CI `--budget`） | 完整闭环契约漂移与上下文预算门禁，保留全部安全守卫与现有运行时行为 | 需同步更新 `guard.test.js`、`sync-release-policy.test.mjs`、`plugins.registry.json` 与 `budget-baseline.json` | 若未来新增插件构建产物未提前生成，`--budget` 会按 `plugin-unmeasured` 正确失败而非假绿 | 采用 |
| 方案 C（直接提高 `BUDGET_LIMITS.toolChars` 到 3000 放行超标工具） | 无需修改 `omnimux-social` 文案 | 放宽全局约束，使后续超长工具定义缺乏约束并增加每轮上下文税 | 所有插件均可在不精简描述的情况下堆积冗余说明 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若恢复 CI 步骤后，在已构建全部产物的工作树中 `node plugins/scripts/test-agent-tools.mjs --budget` 仍非零退出，或 `verify-governance-registry.test.mjs` 报错，或精简描述导致 `omnimux-social` 任一契约/端到端测试失败，则需推翻并调整当前方案。
- 最小实验：先改 `plugin-lifecycle.json`、`dsh.manifest.json`、`builtin-plugins-catalog.js`、`omnimux-social/src/index.js` 与 `loader.mjs`，刷新 `budget-baseline.json` 并接入 `quality-gate.yml`，再逐项运行预算、门禁与受影响插件单测。
- 原创与许可证声明：本任务全部改动为 OmniMux 原创实现，未复制第三方代码、图标或视觉资产。

## 旧标准变更

- `plugins/scripts/sync-release-policy.test.mjs` :: `uses the lifecycle registry as the exact Alpha plugin and tool-prefix source`
  - 原断言：`assert.deepEqual(alphaToolPrefixes, ['omnimux_analytics_'])`。
  - 变更理由：Issue #973 将 `plugins/plugins/omnimux/src/plugin-lifecycle.json` 中 `omnimux-analytics` 的 `toolPrefixes` 扩展为 `['omnimux_analytics_', 'analytics_']`，以同时覆盖中枢的 `omnimux_analytics_*` 工具前缀与 `omnimux-analytics` 插件自身的 `analytics_*` 工具前缀；同步断言从 1 个前缀改为精确匹配 2 个前缀，属于增强覆盖而非削弱。
  - 新期望证据：`assert.deepEqual(alphaToolPrefixes, ['omnimux_analytics_', 'analytics_'])`，且 `node --test plugins/scripts/sync-release-policy.test.mjs` 14/14 通过、`node --test plugins/plugins/omnimux/src/gate/guard.test.js` 6/6 通过。
