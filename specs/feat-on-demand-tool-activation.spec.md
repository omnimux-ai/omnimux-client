# P1 omni-agent 按需领域工具激活与上下文预算控制

关联追踪：#1077（接续 P0 #1079）

## 背景与范围

在完成 P0（#1079：`composer-list.js` `maxTokens` 分档封顶、预设 `compaction-basic` `headroomTokens` / `maxTokens` 收紧至 `24576`、Top 超大工具 Schema 瘦身）后，`omni-agent` 默认会话启动时仍会通过宿主 `ctx.tools` 把全部 15 个垂直领域（商品、资产、灵感、画布工作流、视频剪辑、媒体生成、TikTok 选品、公开社媒数据、本地社媒运维、云端发布账号、数据分析、内嵌浏览器、无头社媒浏览器、虚拟网红、技能/插件市场）的约两百个工具 Schema 一次性写入每轮模型请求前缀。即使当轮只做纯文本对话或仅使用其中一两个领域，静态工具前缀依然占据高额固定 token，持续挤占可用历史窗口并抬高长任务触发压缩的频率。

本次 P1 范围严格限定在插件层（`plugins/plugins/omnimux`、`plugins/plugins/omnimux-market`、工具契约清单与预算基线），不修改只读的 `app/deepseek-harness/` 子模块与 `app/vendor/`，也不改变以下三条平行边界的现有工具可见性与权限语义：

1. DSH 原生 Creator Mode（`cordis`）：保持完整宿主工具全集可见，不注入 `omnimux:tool-domains` 系统提示节。
2. 市场雇佣专家（`omnimux-market`）：由既有 `expert-tool-scope-plugin` 与 10 位专家 `toolDomains` 白名单静态收敛，调用 `omnimux_activate_tools` 时以 `passthrough` 返回而不绕过专家边界。
3. 多 Bot 协同会话（`omnimux-bots`）：`bots` 域（`omnimux_bot_*`）保持不被本协调器托管，继续由 `omnimux-bots` 的 `tools.include` 门控控制。

## 假设

1. 将 OmniMux 托管宿主工具沿 `omnimux-market` 的 18 域单一语义划分保留 `workbench`、`viewer`、`bots` 为 `omni-agent` 常驻领域，对其余 15 个垂直领域在 `agent/created` 阶段通过 `agent.ctx.get('tools').restrict({ deny })` 隐藏（同时保留共享 Hub 核心工具、`omnimux_activate_tools`、Agent 自作用域内置工具与第三方扩展 / MCP 工具不受影响），配合 `omnimux:tool-domains`（`1852` 字符）与紧凑型元工具 `omnimux_activate_tools`，可在保持工作流首轮可发现性的同时把 `omni-agent` 首轮可见宿主工具量减少一半以上。
2. 通过四条正交触发通道（工作台活动视图与虚拟引用初始注入及 `mailbox.onViewportUpdate` 增量监听、已加载或斜杠触发的 Skill 名称映射、模型显式调用 `omnimux_activate_tools`、会话恢复 `requestHeader().tools` 与 `parentSession` 实时父子域继承）按会话单调叠加激活集合，可在不重新引入首轮上下文膨胀的前提下保证真实创作、剪辑、发布、调研、选品、多轮恢复及子代理委派路径畅通。
3. 各 `omni-agent` 会话维护独立作用域 `agent.ctx` 限制句柄、仅在 `session/event` 发生 `agent-preset/selected` 时重算挂载或拆卸、并在 `tools/change` 使用重入保护与去重签名守卫，可在多会话并发与宿主延迟插件加载下避免串话与递归通知风暴。

## 证伪方式

1. 在 `omni-agent` 真实 DSH 运行时（`Cordis` + `ToolsService` + `NativeToolRegistry` + `ToolStep` + `SystemPrompt`）挂载全仓已声明插件工具后，Turn 1 仍暴露懒加载域工具，或工具数 / 序列化 Schema+目录字符数降幅未达 50%，或误伤 `workbench_*`、`display_file`、`omnimux_bot_*`、共享 Hub 工具、Agent 内置工具及第三方 MCP 工具。
2. 工作台打开 `omnimux-workflow:canvas` / `omnimux-clip:studio`、用户输入 `@inspiration/...` / `@asset/...` / `@product/...` 虚拟引用、加载/斜杠调用内置 Skill、调用 `omnimux_activate_tools`、通过 `requestHeader().tools` 恢复会话或由已激活父会话派发子代理时，目标领域未能在下一步 `ToolStep.capture` 中变为可执行，或导致非工作台 RPC 期间额外产生 `hubEvents` SSE 流量。
3. `cordis` 或市场雇佣专家（`ecom-visual-studio` 等）在系统提示词中收到 `omnimux:tool-domains`，或调用 `omnimux_activate_tools` 绕过了 `expert-tool-scope` 域限制，或并发 `omni-agent` 会话相互解锁工具。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不分叉修改只读 DSH 内核与 `agent-preset` 子模块、且不改动 `cordis` / `omnimux-market` / `omnimux-bots` 既有语义的前提下，确定 `omni-agent` 按需领域激活的运行时机制、作用域隔离方式、系统提示与工具契约变更及触发面边界。

### 对标 1：deepseek-ai/deepseek-harness

- 来源：deepseek-ai/deepseek-harness
- 固定版本：0.3.0-alpha.1 (741a7ae1a55f760398cf93ae3fd9dbd97cb07e90)
- 证据引用：app/deepseek-harness/packages/core/tools/src/index.ts:273-296,305-320、app/deepseek-harness/packages/core/tools/src/events.ts:44-50、app/deepseek-harness/packages/core/agent/src/dispatch.ts:174-176、app/deepseek-harness/packages/core/agent-loop/src/agent.ts:295-296,674-688、app/deepseek-harness/packages/core/system-prompt/src/index.ts:786-835、app/deepseek-harness/packages/document/tool-document/src/index.ts:158-186、app/deepseek-harness/packages/preset/agent-preset-registry/src/index.ts:340-360,404-416
- 证据等级：source-read
- 许可证核验：MIT（仅阅读仓内只读子模块源码核对官方作用域工具限制与动态通知契约，未复制或修改上游源码）
- 借鉴点：直接复用 DSH `tool-document` 确立的四路事件模式（`tools/result`、`session/event`、`agent/created` 配合 `requestHeader().tools` 恢复）与 `agent.ctx.get('tools').restrict({ deny })` 作用域过滤，并通过 `ctx.get('agentPresets').composedPreset(agent.ctx)` 区分 `omni-agent` 与其他预设；实测还确认了在未声明 `inject: ['tools']` 的 `dsh-scope` 子上下文上必须通过 `ctx.get('tools')` 取得已追踪服务句柄以避免 Cordis 4.2 `without inject` 异常，且 `agent-preset/selected` 事件位于 `session/event` 而非顶层事件。
- 不采用及原因：不采用 DSH `AgentToolRegistry`（`tools.set(agent, names)`）从空集白名单逐个向单个 Agent 反向注入全局插件工具的做法，因为 OmniMux 拥有两百余个由 10+ 独立宿主插件注册的工具，反向搬运注册归属会破坏 `plugins/` 各插件边界并触发重复工具名冲突；不在本仓修改 DSH `agent-loop` 的提示缓存前缀或自定义按需发现协议。
- 反面样本或已知限制：`Agent` 单步执行期间新解锁的工具在同一 `ToolStep` 中不可直接调用，必须在 `omnimux_activate_tools` 返回结果后于下一步 `ToolStep.capture` 与 `request/header`（自动追加 `tool-addition` 开发者消息）中生效；在域未发生新激活的连续对话步骤中，请求头与工具声明保持稳定。

### 对标 2：omnimux-ai/omnimux-client (omnimux-market / omnimux Workbench)

- 来源：omnimux-ai/omnimux-client
- 固定版本：e8a7fab4221321f0519a51a269ea8d33516e6a5c
- 证据引用：plugins/plugins/omnimux-market/src/expert-tool-domains.ts:23-69、plugins/plugins/omnimux-market/src/expert-tool-scope-plugin.ts:23-35,97-183、plugins/plugins/omnimux/src/workbench/reference-navigation.js:18-46、plugins/plugins/omnimux/src/workbench/contract.js:18-27,142-150
- 证据等级：source-read
- 许可证核验：MIT / Apache-2.0（本仓既有模块源码复核与跨插件契约对齐，全部 P1 代码为原创实现）
- 借鉴点：在 `omnimux/src/tools/domains.js` 与 `omnimux-market/src/expert-tool-domains.ts` 之间保持 18 域分类与规则 1:1 对齐，并复用 `extractVirtualReferences` 与 `isCanvasClipActive` 作为自动域触发信号，确保客户端所有托管宿主工具均在单一域口径下治理。
- 不采用及原因：不把 `omnimux-market` 作为全局必需运行时依赖，也不把 `omni-agent` 领域激活放进 `expert-tool-scope-plugin`（否则当市场插件未挂载或加载顺序不同步时会使主会话按需加载失效），而是让核心 `omnimux` 挂载协调器并通过测试自动校验两边分类 1:1 一致。
- 反面样本或已知限制：`omnimux-market/src/tests/expert-tool-scope.test.ts` 对全部插件 manifest 做未托管工具防漏检校验；新增 `omnimux_activate_tools` 须显式列入共享 Hub 未托管元工具集合，且 `mailbox.updateViewport` 必须使用纯内存观察者而非 `hubEvents.emit` SSE，以避免向渲染进程高频广播视图状态。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基线：维持全量静态注入，仅依赖 P0 压缩阈值与 Schema 瘦身） | 无新增运行时状态机与系统提示节，行为最可预测 | 每轮仍向模型暴露全部 15 个闲置领域约两百个工具，无法根除多轮工具定义造成的上下文税 | 纯文案润色、单领域调研或单域剪辑任务仍每轮支付全量工具定义空间并提前触发压缩 | 放弃 |
| 方案 B（改写 DSH 内核或把全部业务插件工具改用 AgentToolRegistry 私域注册） | 可在框架层统一延迟 Schema 注入 | 违反只读子模块边界并改写十余个独立宿主插件注册架构，影响范围与合并冲突风险过大 | 上游 DSH 升级会直接冲突；独立宿主插件在不同运行态组合下的兼容面显著变脆 | 放弃 |
| 方案 C（选定方案：在 omnimux 宿主层挂载按需领域激活协调器 + agent.ctx.get('tools').restrict({ deny }) + 四路自动触发 + omnimux_activate_tools） | 不改 DSH 内核，不改动业务工具内部实现，Turn 1 仅保留核心/工作台/视图/Bots 与第三方工具（实测由 235 个降至 40 个、总字符由 100395 降至 18618）并可按需无感解锁 | 引入单调按需解锁一步延迟（首次显式激活下一轮生效）；多域连续解锁会递增触发 `request/header` 工具变更通知 | 若后续新增业务工具未归入域规则或未在预算测试白名单登记，将被视作核心常驻工具或触发跨插件防漏检测试失败 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在真实 DSH `ToolsService` + `ToolStep` + `SystemPrompt` 下，Turn 1 仍无法将 `omni-agent` 宿主工具与字符体积削减 50% 以上、任一四通道触发源未能按预期解锁下一轮 `ToolStep`、非 `omni-agent` 预设被误限制或绕过限制、或全量插件门禁与预算契约校验未通过，则推翻并重做触发或作用域机制。
- 最小实验：运行 `plugins/plugins/omnimux/src/tools/activation.test.js`、`plugins/plugins/omnimux/src/workbench/mailbox.test.js`、`plugins/plugins/omnimux-market/src/tests/omni-agent-tool-activation.test.ts` 与 `expert-tool-scope.test.ts`、`test:agent-tools --budget`、`presets:verify`、`verify:tools` 及 `build:all`。
- 原创与许可证声明：本 PR 全部新增源码、测试与文档均为本仓原创编写，未复制任何第三方或上游代码文本。

## 旧标准变更

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers media, text, identity, attachments, and catalog seams in a stable order`
  - 原断言：校验 `nonOfficial` 已注册工具清单恰好包含 11 个既有 Hub 非官方通道工具，末位为 `omnimux_models_list`。
  - 变更理由：P1 在 `apply` 中无条件挂载按需领域激活协调器并向 `ctx.tools` 注册全局元工具 `omnimux_activate_tools`（不受 `gate.enabled` 影响），因此默认装配顺序末尾稳定新增 `omnimux_activate_tools`。
  - 新期望证据：校验 `nonOfficial` 工具清单按顺序扩展为 12 项，包含 `'omnimux_activate_tools'`，`node --test plugins/plugins/omnimux/src/host/apply.test.js` 全量通过。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 56 tools and every provided seam by default`
  - 原断言：校验默认装配下 `names.length === 56`。
  - 变更理由：P1 新增 `omnimux_activate_tools` 元工具后，`omnimux` 默认宿主插件实装工具总数由 `56` 增至 `57`（同步写入 `dsh.manifest.json`、`plugins.registry.json` 与 `plugin-agent-tools-inventory.md`）。
  - 新期望证据：断言 `names.length === 57` 且 `names.includes('omnimux_activate_tools')`，并由 `verify:tools`（231 个工具 `0` 错误）与 `apply.test.js` 共同验证。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `disables all gated capabilities when gate.enabled is false`
  - 原断言：当 `gate.enabled` 为 `false` 时，本地免门禁基础工具数为 `5` 个（`workbench_*`、`omnimux_presets_search`、`omnimux_creative_templates_search`、`omnimux_creative_template_get`）。
  - 变更理由：`omnimux_activate_tools` 属于本地零网络工具激活元工具，在 `gate.enabled: false` 时仍必须保留在底座中，以便禁用外部门禁能力后工作台与本地领域工具仍可按需解锁。
  - 新期望证据：断言 `names.length === 6`，`apply.test.js` 与 `test:agent-tools` 离线烟测均通过。
