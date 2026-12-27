# Sync Upstream `ds-bot` Batch 2 Updates (`v0.4.16-alpha` / `2b91327be`) into `omnimux-bots`

- 目标：将上游开源项目 `Fei-Craft/DS-Bot` `dev` 分支（核查至提交 `2b91327be`）第二批可在当前 DSH `0.3.0-rc.5` 契约下安全落地的降本与体验改进同步至 `plugins/plugins/omnimux-bots`，覆盖独立 `auxiliaryModel` 配置与路由及 `outputCap` 上限联动（`#4525`、`#4756`）、`tools/post-execute` 无损工具结果归一化与提示词去重（`#4521`）、私聊 `omnimux_bot_delegate` 必填 `deliver_to`（`#4639`），以及自定义目录与群聊空白新段输入框解锁（`#4491`、`#4626`）。
- 范围约束：保持 29 项工具总数与 `dsh.manifest.json` 不变；保持 `TeamSettingsDialog.jsx` 既有 3 页签不变；保持 `plugins/plugins/omnimux/` 零改动；保持 `memory.install(rt)` 30 键、`parts.install(rt)` 29 键、`createGroupsService` 33 键、`createScheduler` 26 键公共导出面不变；不引入裸 Hex/rgba、未定义 `--dsw-*` Token、`transition: all`、中点分隔符、Host 同步文件 I/O、新运行时依赖或进仓二进制媒体。
- 排除项与暂缓项：
  - 不引入本仓不存在的上游子系统（`learning.js`、`deep-view`/`show_view`、`create_session`/`dispatchedSessions`、`cold-cache-compactor`/`skill-catalog-diff`）。
  - 暂缓接入 `#4522` 与 `#4696` 的外发 `llm/stream` 工具 Schema 精简与稳定性分桶排序钩子：核验 DSH `0.3.0-rc.5` 源码确认 `llm/stream` 入参已冻结并绑定 `markAgentLoopRequest` 与 `PreparedDispatch` 代际，`next()` 无参且 `SystemPrompt.assemble()` 将工具声明保持为提供方自有，同时带 `toolHistory` 的路由会由 `projectToolUpdates` 忽略外层 `tools` 改写；在 `llm/stream` 内浅拷贝重发会剥离身份/冻结态、触发前置监听（日志计次与 checkpoint flush）双次执行，并在 `toolHistory` 路由下静默失效，因此本批不接入该钩子，待 DSH 提供官方前置扩展点后跟进。

## 假设

1. 将后台轻量任务（`memory-review`、`memory-tidy` 与 `parts-compaction` 压缩管家）路由至用户显式选择的云端 `auxiliaryModel`，在跨供应商调用时严格复用 `crossProviderText`、`onCrossProvider` 与 `forbidCrossProvider` 语义（避免向第三方辅助模型发送 `role`、`instructions`、`AGENTS.md` 或错误标记 `profileAudited`），并在异常/不可解析时回退至 Bot 或会话模型，可在不破坏隐私隔离与 30 键导出契约的前提下降低主模型调用成本。
2. 在 DSH 真实支持的 `tools/post-execute` 钩子上执行无损结果归一化（保留 RFC 8259 数字/转义/重复键，跳过非 Bot、本地 CLI、精确文本白名单、非 shell 错误与 `value` 决策），可在不改变原始结果语义的前提下缩减工具返回上下文。
3. 私聊调用 `omnimux_bot_delegate` 显式要求 `deliver_to`（`"me"` 或 `"user"`），群聊继续省略并强制回传群内，可消除 Bot 误将直答用户的委托当作回传任务的歧义；同步更新 `plugin-agent-tools-inventory.md` 与 `app/dsh-desktop-next/e2e/support/` 既有调用夹具即可保持工具契约一致。
4. 在 `conversation-presentation.js` 增加 `sessions.retainInfo` 迟绑定、`cold -> loading -> open` 沉降监听与 `uiSession.adapter.current` 订阅，可解锁自定义目录与群聊空白新段的原生输入框，并在卸载时清空全部订阅。

## 证伪方式

1. 若 `compactPrettyJson` 属性测试在破坏 `stripJsonWhitespace` 字符串保护分支后未能给出反例，或恢复后未通过，则回归证明无效。
2. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --filter omnimux-bots test`、`cd app && corepack yarn typecheck` 或任一令牌/i18n/浮层/许可/工具/边界/静默吞错门禁失败，则本批实现或兼容性假设不成立。
3. 若 `plugins/plugins/omnimux-bots/package.json` 遗漏任何新增 `src/**/*.test.js` 排除项，或出现本机路径、中点分隔符、私有仓名称或未忽略媒体文件，则发布与公开仓红线未达成。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：将上游 `Fei-Craft/DS-Bot` 至 `2b91327be` 的第二批安全可落地部分适配进 `plugins/plugins/omnimux-bots`，并同步更新 `plugins/docs/contracts/plugin-agent-tools-inventory.md` 中 `omnimux_bot_delegate` 描述与 `app/dsh-desktop-next/e2e/support/{bots-m2-flow,bots-m5-flow}.ts` 中既有私聊调用夹具；不修改 `plugins/plugins/omnimux/`、29 项工具总数、`dsh.manifest.json` 或 `TeamSettingsDialog.jsx` 3 页签。

### 对标 1：upstream ds-bot（v0.4.16-alpha dev / 2b91327be）

- 来源：Fei-Craft/DS-Bot（Apache-2.0 开源参考仓）
- 固定版本：2b91327be
- 证据引用：https://github.com/Fei-Craft/DS-Bot/blob/2b91327be/ds-bot/src/host/memory.js ; https://github.com/Fei-Craft/DS-Bot/blob/2b91327be/ds-bot/src/host/tool-result-normalize.js ; https://github.com/Fei-Craft/DS-Bot/blob/2b91327be/ds-bot/src/client/conversation-presentation.js
- 证据等级：source-read
- 许可证核验：Apache-2.0（本批新增的 `tool-result-normalize.js` 与测试文件均为本仓原创编写，沿用仓库 AGPL-3.0 许可；不修改 `src/vendor/` 已校验文件 SHA-256）。
- 借鉴点：吸收 `auxiliaryModel` 独立配置/验证/路由与隐私 fail-closed（含跨供应商脱敏 `crossProviderText` 与 `onCrossProvider`）、`outputCap` 联动上限、`tools/post-execute` 无损结果归一化（保留 RFC 8259 数字/转义/重复键）、私聊强制 `deliver_to` 及空白新段 `retainInfo` 迟绑定与沉降监听。
- 不采用及原因：排除本仓不存在的 `learning.js`、`deep-view`/`show_view`、`create_session`/`dispatchedSessions` 与 `cold-cache-compactor`/`skill-catalog-diff` 子系统；暂缓 `#4522`/`#4696` 外发 `llm/stream` 重发改写，原因见顶部暂缓项；不扩充 `TeamSettingsDialog.jsx` 页签，将辅助模型下拉直接放入 `MemoryPanel` 的设置页签。
- 反面样本或已知限制：上游将 `llm/stream` 当作可浅拷贝重发的拦截点，与当前 DSH `0.3.0-rc.5` 的冻结请求、代际绑定与 `toolHistory` 契约不兼容；本批仅保留官方完全支持的 `tools/post-execute` 归一化钩子。

### 对标 2：omnimux-client 第一批合入基线（435740f7b / 1ec6fee27）

- 来源：omnimux-ai/omnimux-client
- 固定版本：1ec6fee276366b4ed4565d0bedcdab5220cfea1a
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/435740f7b5b9a9321ab069fd0b01ecf2bfadb537/plugins/plugins/omnimux-bots/src/host/memory.js ; https://github.com/omnimux-ai/omnimux-client/blob/1ec6fee276366b4ed4565d0bedcdab5220cfea1a/plugins/plugins/omnimux-bots/src/host/handoffs-tools.js ; https://github.com/omnimux-ai/omnimux-client/blob/1ec6fee276366b4ed4565d0bedcdab5220cfea1a/plugins/plugins/omnimux-bots/src/client/conversation-presentation.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（与仓库根目录及 `plugins/plugins/omnimux-bots/LICENSE` 一致）。
- 借鉴点：复用既有 `memory`、`parts-compaction`、`context-runtime`、`handoffs-tools`、`model-options` 与 `MemoryPanel` 模块边界，仅扩展增量参数与一个独立纯逻辑模块；沿用 `dsh-ui-kit` `DropdownSelect` 与 `--dsw-*` 语义 Token。
- 不采用及原因：不在 `validateMemoryPrefsPatch` 中无条件注入 `auxiliaryModel: undefined`，不在 `MemoryPanel` 局部响应中用 `undefined` 覆盖已保存 `auxiliaryModel`，不把 `parts-compaction` 的 `purpose` 改为未声明的 `'steward'`（保持 `'compaction'`），不在 `handoffs-tools.js` 保留未声明的 `reply_to` 回退；群隐私检查同时拦截归档私密成员与仍处于活跃私密状态的历史成员。
- 反面样本或已知限制：既有 `index-modules.test.js`、`memory-modules.test.js` 与 `prepare-payload.spec.ts` 严格校验补丁返回键、30 键 API 表面和 `package.json` `"files"` 测试排除列表。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 维持第一批基线，不合入第二批 | 无工具参数与设置页变更 | 后台任务继续消耗主模型，重复工具日志膨胀上下文，私聊委派易混淆回传对象，自定义目录空白新段可能无法输入 | 大工具输出或自定义目录新建群聊段时直接暴露成本与体验问题 | 放弃 |
| 第二批安全切片适配（推荐方案：保留 29 工具与 3 页签，暂缓 `llm/stream` 改写） | 补齐辅助模型降本与脱敏隐私边界、无损结果归一化、提示词去重、私聊必填 `deliver_to` 与空白段解锁，且零破坏 DSH 运行时契约 | 外发工具 Schema 精简与分桶排序需待后续官方前置扩展点 | 若未拦截跨供应商 `role`/`instructions` 或遗漏历史私密成员，会造成信息外泄或误标审计完成 | 采用 |
| 在 `llm/stream` 内浅拷贝并重调 `llm.stream` | 尝试即时生效工具精简与排序 | 剥离 `markAgentLoopRequest` 与冻结态，丢弃 `PreparedDispatch`，双次执行日志与 checkpoint 回调，且在 `toolHistory` 路由静默失效 | 已被独立评审证伪 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若 `compactPrettyJson` 属性反证失败，或 `build:all`、`omnimux-bots` 全量单测、`app` `typecheck`、静态门禁、`bundle-lock`、`prepush:check --strict-research` 或独立评审任一失败，则阻断合入。
- 最小实验：先在仓外 HTML 演示中完成亮/暗双主题、`390px` 窄屏与下拉选择实看，再在隔离工作树执行 `build:all`、插件全量单测、`app` `typecheck`、令牌/i18n/浮层/阶段/许可/工具/边界/静默吞错检查、属性反证、`bundle-lock` 与 PR 独立评审。
- 原创与许可证声明：本批新增 `src/host/tool-result-normalize.js`、测试文件、文档与修改均为本仓原创编写（AGPL-3.0）。

## 回归验证

### 无损 JSON 空白剥离属性验证（PR `#4521`）

- 输入范围：通过 `fast-check` 生成随机嵌套 JSON 对象数组（含内部多空格、换行、引号、转义、反斜杠），并覆盖超过 53 位精度整数、尾随小数零、Unicode 转义与重复键示例。
- 性质：`compactPrettyJson` 仅剥离 RFC 8259 字符串字面量外的空白字符，保留字面量内部空白与全部精确数值/转义/重复键，且 `JSON.parse(compact)` 与 `JSON.parse(raw)` 深度相等。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/ds-bot-v0416-batch2-sync.test.js`
- 撤回后失败：在子进程中临时破坏 `plugins/plugins/omnimux-bots/src/host/tool-result-normalize.js` 中 `stripJsonWhitespace` 的 `if (inString)` 保护分支（改为 `if (false)`）后运行 `node --test --test-name-pattern="compactPrettyJson" plugins/plugins/omnimux-bots/src/host/ds-bot-v0416-batch2-sync.test.js`，输出 `Error: Property failed after 1 tests`、`seed: 507597227`、`path: "0:0:0:0:0:0:0:0:0:0:0:0:0:0:0:0:0:0"`、`Counterexample: [[{"id":1,"label":"","note":"a  b\nc","flag":false},{"id":1,"label":"","note":"a  b\nc","flag":false},{"id":1,"label":"","note":"a  b\nc","flag":false},{"id":1,"label":"","note":"a  b\nc","flag":false}]]`、`actual: 'keepspaces'` vs `expected: 'keep   spaces'`（退出码 1）。
- 恢复后通过：恢复 `tool-result-normalize.js`（核对前后 SHA-256 均为 `7640fc98feedf8c6dd9af083826f1574dbad6ea26d785d7b8546d6608815f6f8`）后重跑同一命令，输出 `tests 1, pass 1, fail 0`（耗时 `7.68225ms`）；全文件 `ds-bot-v0416-batch2-sync.test.js` 全部通过。

### 记忆配置补丁、跨供应商脱敏、隐私 fail-closed 与 30 键契约（PR `#4525`）

- 输入范围：未携带 `auxiliaryModel` 的既有补丁、有效/空白/`null` `auxiliaryModel`、本地 CLI/`local-*`/非法格式引用、跨供应商 `memory-tidy`（普通与 `profileAuditPending: true`）、同供应商辅助模型、私密 Bot、混杂私密成员群、归档私密成员群、活跃私密历史成员群及未知归属会话，以及完整 `memory.install(rt)` API 表面。
- 性质：未传入 `auxiliaryModel` 时不泄漏 `undefined` 键；跨供应商辅助模型接收剔除 `role`/`instructions` 后的脱敏提示且不标记 `profileHash`/`profileAudited`，在 `forbidCrossProvider` 下跳过跨供应商辅助模型并回退至 Bot 模型；同供应商辅助模型保留完整上下文；活跃私密历史成员与归档私密成员在 `memory-tidy` 与 `parts-compaction` 中均 fail-closed；`askSteward` 发送 `purpose: 'compaction'`；`memory.install(rt)` 严格保持 30 键导出。
- 原回归：`plugins/plugins/omnimux-bots/src/host/index-modules.test.js` 与 `plugins/plugins/omnimux-bots/src/host/memory-modules.test.js`
- 覆盖边界：覆盖离线配置校验、导出契约与受控 LLM 桩路由/脱敏/回退/隐私 fail-closed；未对真实外部模型网关执行线上记忆整理或压缩管家请求。

### 空白新段输入框解锁与迟绑定生命周期（PR `#4491`、`#4626`）

- 输入范围：已挂载 Bot 会话、群聊空白新段、`sessions.retainInfo` 迟绑定、`cold -> loading -> open` 沉降（区分空白与非空白）、`uiSession.adapter.current` 变化、真实 `@deepseek-ai/cordis` `ctx.inject` 作用域显式读取（防止 `{ ...scope }` 丢失非可枚举 Proxy 注入服务）与 `dispose()` 卸载。
- 性质：仅在会话匹配团队归属且挂载或空白就绪时激活 `omnimux-bot-conversation`；`client/index.js` 必须显式传递 `uiConversation`、`sessions`、`sidebarRight` 与 `uiSession`；非空白未挂载成员会话沉降不误激活；卸载后全部监听归零。
- 原回归：`plugins/plugins/omnimux-bots/src/client/conversation-presentation.test.js`（真实 Cordis `Context` 作用域显式读取回归位于新增测试 `plugins/plugins/omnimux-bots/src/client/ds-bot-batch2-ui.test.js`）
- 覆盖边界：以离线可观测夹具与真实 Cordis `Context` 验证迟绑定、注入转发与沉降状态机；桌面端端到端结果由 CI `Desktop Golden E2E` 核验。

### 辅助模型选项过滤与 `MemoryPanel` 设置交互（PR `#4525`）

- 输入范围：混合云端模型、需密钥/不可用模型、已安装本地 CLI、标记 `isLocal: true` 的自定义路由与陈旧云端/本地当前值。
- 性质：`buildAuxiliaryModelOptions` 排除全部本地 CLI 选项与陈旧本地引用、保留陈旧非本地引用且零中点；`MemoryPanel` 在设置页签加载目录、提交 `{ auxiliaryModel }`、以 `null` 清空，且在局部配置响应省略 `auxiliaryModel` 时保留当前值。
- 原回归：`plugins/plugins/omnimux-bots/src/client/model-options.test.js`
- 覆盖边界：组件交互由 `esbuild` + `JSDOM` 离线测试验证，视觉样式与窄屏布局由仓外 HTML 演示在浏览器中实看（亮/暗双主题及 `390px`）；未在真实桌面客户端里打开设置页签执行联调点击。

### 私聊委派强制 `deliver_to` 与群聊省略语义（PR `#4639`）

- 输入范围：Bot 私聊下缺少/非法/合法（`"me"`、`"user"`）`deliver_to` 的 `omnimux_bot_delegate` 调用，以及群聊下省略 `deliver_to` 的委托调用。
- 性质：私聊缺少或非法 `deliver_to` 被拒绝（不接受未声明的 `reply_to` 回退），`"user"` 跳过父工单关联并直答目标对话，群聊允许省略并固定 `toUser: false` 且不在 `requestIdentity` 中写入 `deliver_to` / `when`。
- 原回归：`plugins/plugins/omnimux-bots/src/host/groups.test.js` 与 `plugins/plugins/omnimux-bots/src/host/handoffs.test.js`
- 覆盖边界：离线工具注册与调度夹具已覆盖 DM 与群聊路径；跨真实模型对话时是否稳定遵守新提示词仍待真实网关调用观察。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/host/handoffs.test.js` :: `handoffs enforce request_id idempotency, conflict, echo follow_up_to guard, and private refusal`
  - 原断言：私聊上下文调用 `omnimux_bot_delegate` 未传 `deliver_to`，默认按回传当前对话处理。
  - 变更理由：同步 PR `#4639` 后，Bot 私聊下 `omnimux_bot_delegate` 必须显式指定 `deliver_to: "me"` 或 `"user"`，因此需补齐 `deliver_to: 'me'` 以继续测试私密拒绝、幂等重放、冲突检测与回声守卫。
  - 新期望证据：补齐 `deliver_to: 'me'` 后既有断言全部保持不变，`omnimux-bots` 全量单测通过（0 失败）。

- `plugins/plugins/omnimux-bots/src/host/handoffs.test.js` :: `D1 silent note prepended before waking reply still enforces follow_up_to echo guard and returnAddress preserves task/room context`
  - 原断言：私聊上下文调用 `omnimux_bot_delegate` 未传 `deliver_to`，默认按回传当前对话处理。
  - 变更理由：同步 PR `#4639` 后，Bot 私聊下 `omnimux_bot_delegate` 必须显式指定 `deliver_to: "me"` 或 `"user"`，因此需补齐 `deliver_to: 'me'` 以继续验证回声守卫与 `returnAddress` 保留逻辑。
  - 新期望证据：补齐 `deliver_to: 'me'` 后既有断言全部保持不变，`omnimux-bots` 全量单测通过（0 失败）。

- `plugins/plugins/omnimux-bots/src/host/handoffs.test.js`（15 处私聊调用）、`plugins/plugins/omnimux-bots/src/host/bot-tasks.test.js`（12 处私聊调用）、`plugins/plugins/omnimux-bots/src/host/privacy.test.js`（3 处私聊调用）、`plugins/plugins/omnimux-bots/src/host/index.test.js`（3 处私聊调用）、`plugins/plugins/omnimux-bots/src/host/wave3-orca.test.js`（1 处私聊调用）
  - 原断言：在 Bot 私聊上下文调用 `omnimux_bot_delegate` 时未传 `deliver_to`，默认按回传当前对话处理。
  - 变更理由：同步 PR `#4639` 后，Bot 私聊下 `omnimux_bot_delegate` 必须显式指定 `deliver_to: "me"` 或 `"user"`；群聊调用（`groups.test.js`）保持省略。
  - 新期望证据：上述私聊调用补齐 `deliver_to: 'me'` 后，`omnimux-bots` 既有 863 项单测全部通过（0 失败）。

- `app/dsh-desktop-next/e2e/support/bots-m2-flow.ts`（4 处私聊调用）与 `app/dsh-desktop-next/e2e/support/bots-m5-flow.ts`（2 处私聊调用）
  - 原调用：桌面端 E2E 夹具在私聊委派中未传 `deliver_to`。
  - 变更理由：与 `omnimux_bot_delegate` 新契约对齐；群聊夹具 `bots-m3-flow.ts` 保持省略。
  - 新期望证据：由 `cd app && corepack yarn typecheck` 验证类型无误。
