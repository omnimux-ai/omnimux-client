# 双面工具对齐与按需领域防膨胀治理

关联工单：#1652

## 目标与范围

将「插件非纯界面业务功能必须双面同源交付、按需领域加载并控制上下文预算」沉淀为项目级硬规范与自动门禁，防止后续新增或修改插件业务能力/HTTP 写路由时漏配 Agent 工具或导致首轮上下文膨胀。

- 规则沉淀：更新仓根 `AGENTS.md`、`plugins/AGENTS.md`、`.agents/skills/tool-contract-testing/SKILL.md` 与 `plugins/docs/contracts/plugin-agent-tools-inventory.md`。
- 路由对齐台账：新增 `plugins/docs/contracts/plugin-route-tool-parity.json`（schema version 1），记录各插件 HTTP 写/动作路由到 `tool`、`ui-only` 或 `legacy-ratchet` 的映射。
- 门禁升级：在 `plugins/scripts/verify-plugin-agent-tools.mjs` 实装 Dimension B（HTTP 写/动作路由 ↔ 工具或显式 `ui-only` 豁免校验）与按需领域白名单覆盖校验（防止垂直插件工具漏配 `domains.js`），并同步更新单测 `plugins/scripts/verify-plugin-agent-tools.test.mjs`。

不修改官方只读子模块 `app/deepseek-harness/`，不在本 PR 修改任何业务插件源码（`omnimux-products` 的 3 条存量 `legacy-ratchet` 将在紧随其后的独立 PR 中清零）。

## 验收标准

1. `AGENTS.md`、`plugins/AGENTS.md` 与 `LESSONS.md` 均通过 `verify-agents-md.test.mjs` 预算与链接校验。
2. `verify:tools` 全量扫描零错误，识别当前静态扫描器覆盖范围内的 108 条声明式 HTTP 写/动作路由并逐项校验台账一致性；`--base`/`--head` 差异模式拒绝任何未映射路由、新增 `legacy-ratchet`、删除/损坏台账或 `domains.js`、以及未归入受管域的新垂直工具。
3. 除已知 6 个共享 Hub 核心工具外，所有插件在 `dsh.manifest.json` / 源码中注册的工具均被 `domains.js` 托管。
4. `test:gates`、`test:gate-mutations`、`verify:decision-research` 与 `prepush:check` 全部通过。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在保持存量未审计插件可平稳过渡的前提下，确定 `verify-plugin-agent-tools.mjs` 的 HTTP 写/动作路由双面交付门禁与垂直插件按需领域覆盖校验契约。

### 对标 1：deepseek-ai/deepseek-harness

- 来源：deepseek-ai/deepseek-harness
- 固定版本：a27af8b2726eccfcbdbffc1c79b5100248bb81bc
- 证据引用：app/deepseek-harness/packages/core/tools/README.md、app/deepseek-harness/packages/mcp/mcp-client/src/tool-loading.ts、app/deepseek-harness/docs/core-guidelines/prompt.md
- 证据等级：source-read
- 许可证核验：MIT（仅阅读仓内只读子模块文档与源码核对作用域限制、按需加载与提示词 P.1 准则，未复制或修改上游源码）
- 借鉴点：复用 DSH 原生作用域裁剪（`tools.restrict`）与按需工具加载思路控制每轮固定上下文税；单工具 usage 内置在 tool description 中，随工具裁剪同步隐去。
- 不采用及原因：不把业务宿主插件工具改写为外部 MCP `toolLoading: on-demand`，因为本仓业务插件已通过 `omnimux` 的 15 域按需激活协调器实现会话级单调解锁且保留完整强类型本地调用链。
- 反面样本或已知限制：DSH `tools.restrict` 仅隐藏注册名与 Schema，若业务工具未归入域规则白名单，仍会泄漏进首轮请求前缀。

### 对标 2：omnimux-ai/omnimux-client

- 来源：omnimux-ai/omnimux-client
- 固定版本：4bbf2344ea3a4df0346d0470bfdda7da2b03b89e
- 证据引用：plugins/plugins/omnimux/src/tools/activation.js、plugins/plugins/omnimux/src/tools/domains.js、plugins/scripts/agent-tools-suite/budget.mjs、plugins/scripts/verify-plugin-agent-tools.mjs
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有模块复核与门禁增强，全部新增代码为原创实现）
- 借鉴点：复用现有 `stripCommentsPreserveStrings` 与 `collectStringConstants` 静态扫描工具以及 `compareDocTrees` 差异对比模式，在零新增第三方依赖下实现 Dimension B 路由与工具对齐及按需域覆盖检查，并沿用 `budget.mjs` 棘轮思想避免一次性阻断无关存量插件。
- 不采用及原因：不采用运行时动态拉起所有插件 HTTP server 做路由探测，因为静态门禁须在无凭据、无外部依赖的 `prepush:check` 与 CI 中毫秒级确定性执行。
- 反面样本或已知限制：静态正则仅覆盖声明式 `method === ... && parsed.kind/pathname/path === ...` 分支；未来若插件引入新的动态路由表分发形态，须扩展扫描器并在单测补用例。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（现状/基线：仅靠规范文档提醒，不改静态门禁） | 改动最小，零误报 | 历史已证实会持续漏配（如 `omnimux-products` 链接解析与导入重试长期只有 HTTP 接口无工具） | 新增 HTTP 写接口忘记同步工具时 `verify:tools` 仍全绿放行 | 放弃 |
| 方案 B（一次性阻断全仓 108 条存量路由） | 立刻无历史包袱 | 需在单 PR 内审计并改造 7 个插件，爆炸半径过大且阻碍规范先落盘 | 大量无关业务改动混入治理 PR 难以评审与回滚 | 放弃 |
| 方案 C（选定方案：声明式路由对齐台账 + 存量 `legacy-ratchet` + 差异模式禁止新增棘轮与漏域工具） | 当 PR 即刻锁定新增双面漏配与未归域工具，存量按单插件逐批清零 | 需维护 `plugin-route-tool-parity.json` 台账与轻量静态扫描正则 | 动态拼接路由字符串可能未被正则捕获，需配合单测与人工评审兜底 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若静态路由扫描产生大量误匹配（如将通用写守卫 `if (method === 'POST' || method === 'PUT')` 误报为业务路由），或漏报 `omnimux-products` 既有 8 条写路由，或差异模式未拦截新增 `legacy-ratchet` / 未映射路由 / 逃逸按需域的工具，则退回修正扫描器与判定逻辑。
- 最小实验：运行 `node --test plugins/scripts/verify-plugin-agent-tools.test.mjs plugins/scripts/verify-agents-md.test.mjs`、`corepack pnpm --dir plugins run verify:tools`、`corepack pnpm --dir plugins run test:gates` 与 `corepack pnpm prepush:check`。
- 原创与许可证声明：本 PR 全部新增文档、台账、门禁代码与测试均为本仓原创编写，未复制任何第三方或上游代码文本。
