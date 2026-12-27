# Sync Upstream `ds-bot` Batch 1 Updates (`v0.4.16-alpha` / `2b91327be`) into `omnimux-bots`

- 目标：将上游开源项目 `Fei-Craft/DS-Bot` `dev` 分支 `v0.4.15` 之后（核查至提交 `2b91327be`）第一批高价值稳定性与兼容性修复合入 `plugins/plugins/omnimux-bots`，覆盖 SQLite 锁冲突弹性（`#4578`）、上下文压缩死区与输入加输出组合型 `400` 溢出学习（`#4656`）、新交接段防空转重切（`#4638`）、群聊跨轮调用隔离与空闲压缩取消（`#4517`、`#4579`、`c0bf8bdcb`）、本地 CLI 兼容加固（`#4428`、`#4652`、`#4482`、`#4625`、`#4426`、`#4696`、`#4693`）以及记忆增量更新与自动召回共享去重（`#4525` 去重切片）。
- 范围约束：严格保持现有 29 项工具清单与 `dsh.manifest.json` 不变，不修改 `plugins/docs/contracts/plugin-agent-tools-inventory.md`、`app/`、UI 布局、设置页、运行时 npm 依赖或二进制媒体。
- 排除项（留待后续批次或已不受影响）：`auxiliaryModel` 设置与独立辅助模型路由、无损工具结果归一化/提示去重/工具桶排序、强制 `deliver_to`、空白新段输入框解锁、大型 Alpha 实验特性（`#4531`、`#3705`、`#4489`、`#4493`）、独立桌面/移动/IM/语音/远程连接模块，以及本仓已不受影响的 `#4684`。

## 假设

1. 在不改动 29 项工具契约、宿主公共接口与 `app/` 的前提下，仅适配协调数据库重试（`src/vendor/coordination-db.js`）、调度器忙退避隔离（`src/host/scheduler-dispatch.js`）、窗口死区与组合溢出分类（`src/vendor/steward.js`、`src/host/overload.js`、`src/host/context-runtime.js`）、群回合隔离与审批清理、本地 CLI 会话隔离与回放去重、以及记忆增量去重键，可以消除已知并发锁失败、窗口死区循环、群聊串轮与重复召回问题。
2. `src/vendor/` 下的三份修改文件继续保持 Apache-2.0 §4(b) 修改声明与 `plugins/plugins/omnimux-bots/LICENSE` 中的 SHA-256 校验一致；新增纯逻辑模块 `src/host/overload.js` 与宿主/测试代码保持原创 AGPL-3.0 许可。
3. 调度器 `kickScheduler` 默认隔离临时 `SQLITE_BUSY` 并排队自动退避重试，同时对显式传入 `throwOnError: true` 的调用方保持抛错语义，且不改变 `createScheduler` 的 26 键公共导出面、`createGroupsService` 的 33 键公共导出面（既有单测标题沿用 `32-key`）和 `parts.install(rt)` 的 29 键公共导出面。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --filter omnimux-bots test`、`node scripts/workspace-check.mjs --check` 或任一契约/许可/静态边界门禁失败，则适配或契约兼容性假设不成立。
2. 若 `src/vendor/steward.js` 的 `linesFor` 属性测试在撤回核心修复后未能复现死区反例，或恢复后未能通过，则本次回归证明无效。
3. 若任何修改文件引入未声明的本机绝对路径、私钥凭据、中点分隔符、新增运行时依赖或新增二进制媒体，则公开仓与发布红线未达成。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：仅同步上游 `Fei-Craft/DS-Bot` 至 `2b91327be` 的第一批宿主、vendor 与测试可靠性修复至 `plugins/plugins/omnimux-bots`（保持 `scheduler` 26 键、`groups` 33 键、`parts` 29 键与 29 项工具清单不变）；不修改 `dsh.manifest.json`、`plugins/docs/contracts/plugin-agent-tools-inventory.md`、`app/`、客户端 UI 布局、运行时依赖或二进制媒体。

### 对标 1：upstream ds-bot（v0.4.16-alpha dev / 2b91327be）

- 来源：Fei-Craft/DS-Bot（Apache-2.0 开源参考仓）
- 固定版本：2b91327be
- 证据引用：https://github.com/Fei-Craft/DS-Bot/blob/2b91327be/ds-bot/src/host/coordination-db.js ; https://github.com/Fei-Craft/DS-Bot/blob/2b91327be/ds-bot/src/host/steward.js ; https://github.com/Fei-Craft/DS-Bot/blob/2b91327be/ds-bot/src/host/local-agents/mcp.js
- 证据等级：source-read
- 许可证核验：Apache-2.0（三份适配的 `src/vendor/` 文件均保留 Apache-2.0 许可与 `NOTICE`，在文件顶部补齐 2026-12-27 §4(b) 修改说明并在 `plugins/plugins/omnimux-bots/LICENSE` 同步最新 SHA-256；新增 `src/host/overload.js` 为本仓原创 AGPL-3.0 纯逻辑模块）。
- 借鉴点：吸收 `SQLITE_BUSY`/`SQLITE_LOCKED` 有界重试与回滚句柄失效保护、`linesFor` 预留死区修复（`MIN_USABLE_WINDOW = 1_024`）与 `inputCeiling` 上限裁剪、输入加输出组合型 `400` 溢出解析、新交接段防空转重切、群聊跨轮 `exchangeId` 调用隔离与首次认领续期、历史分段审批清理、Antigravity 1.5.30+ 统一 Keychain 与带指纹会话级 MCP 别名、`LoopbackMcp.exposedToolNames()` 只读缓存、CodeBuddy 单进程单目录单会话、Codex `item/completed` 去重与 `approvalsReviewer: 'user'`、扫描失败保留版本，以及记忆增量 `shownKeys` 去重。
- 不采用及原因：排除 `auxiliaryModel` 配置与 UI 面板（留待第二批）、排除大型 Alpha 功能（`#4531`、`#3705`、`#4489`、`#4493`）、排除独立桌面/移动/IM/语音/远程模块（由 `omnimux` 宿主与 Hub 托管），且不照搬上游同步文件系统扫描（改用 `node:fs/promises` 异步 `executableFingerprint`）。
- 反面样本或已知限制：上游部分模块面向单机独立桌面进程，直接整文件覆盖会破坏本仓模块化导出契约、引入 Host 主线程同步文件 I/O 或泄露上游品牌前缀（`dsbot` / `DS Bot`），因此全部按本仓 `omnimux_bots` 命名与异步边界逐项适配。

### 对标 2：omnimux-client 现有 omnimux-bots 模块基线（6798d2959）

- 来源：omnimux-ai/omnimux-client
- 固定版本：6798d2959
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/6798d2959/plugins/plugins/omnimux-bots/src/host/scheduler.js ; https://github.com/omnimux-ai/omnimux-client/blob/6798d2959/plugins/plugins/omnimux-bots/src/host/parts.js ; https://github.com/omnimux-ai/omnimux-client/blob/6798d2959/plugins/plugins/omnimux-bots/src/host/groups.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（与仓库根目录及 `plugins/plugins/omnimux-bots/LICENSE` 一致，无外部非兼容许可引入）。
- 借鉴点：保持 `createScheduler` 26 键、`createGroupsService` 33 键、`parts.install(rt)` 29 键、`omnimux_bots` MCP 命名空间、`privacy*.js` 隔离与零中点（` / `）文案约定，避免扩大公共接口变更面。
- 不采用及原因：不维持旧版 `linesFor` 预留钳制公式、不保留无重试的事务提交与无 `exchangeId` 隔离的群聊父工单解析，否则仍会出现死区反复压缩、临时锁冲突失败及跨轮工单串挂。
- 反面样本或已知限制：本仓既有 `scheduler-modules.test.js`、`groups-modules.test.js` 与 `parts-modules.test.js` 严格锁定导出键集合，任何内部辅助函数（如 `kickSchedulerSafe`）均须保持模块内私有而不污染返回对象。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 基于现状最小改动（维持 v0.4.15 基线，不同步 Batch 1） | 零代码与锁文件改动 | 持续暴露于临时 SQLite 锁报错、大预留死区、组合型 `400` 溢出不学习、群聊跨轮串挂、Antigravity 新登录失败及记忆重复召回问题 | 并发读写或 Antigravity 1.5.30+ 环境下直接出现失败与重复上下文 | 放弃 |
| 第一批选择性适配（推荐方案：保持 29 工具与既有导出契约，仅合入稳定性/上下文/群聊/CLI/去重） | 消除上述 5 类核心故障面，不触及 UI、`app/` 与工具清单，许可与异步 I/O 边界完整受控 | 跨 35 个既有文件与 3 个新增文件协同，需重算 `bundle.lock.json` 并补全回归证据 | 若未保持导出键数或遗漏 `LICENSE` SHA-256 同步，会被对应单测和许可门禁拦截 | 采用 |
| 一次性合入上游全部 Alpha 改动（含 Batch 2 与 UI/设置页） | 一次追平上游 `dev` 最新提交 | 耦合设置页、工具契约与未稳定 Alpha 功能，需要前端演示评审、工具清单扩充与更广回归面 | 超出用户确认的第一批范围，引入不必要的新配置与回归风险 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若 `build:all`、`workspace-check.mjs --check`、`omnimux-bots` 全量单测、`verify:licenses`、`verify:tools`、`check:boundaries`、`verify:silent-catch:diff`、`verify:decision-research` 或 `verify-fix-regression-test.mjs` 任一失败，或 `steward.js` 属性反例无法复现，则阻断合入。
- 最小实验：在隔离工作树执行 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check`、`corepack pnpm --filter omnimux-bots test`、`verify:licenses`、`test:licenses`、`verify:tools`、`test:agent-tools`、`check:boundaries`、`verify:silent-catch:diff`、`verify:decision-research`、`verify-fix-regression-test.mjs` 与 `corepack pnpm prepush:check`。
- 原创与许可证声明：`src/host/overload.js`、宿主适配实现、测试与规格文档均为本仓原创编写（AGPL-3.0）；`src/vendor/coordination-db.js`、`src/vendor/steward.js` 与 `src/vendor/local-agents/mcp.js` 保留 Apache-2.0 许可并附 §4(b) 修改声明及更新后的 SHA-256。

## 回归验证

### `linesFor` 预留死区修复与 `inputCeiling` 上限裁剪（PR `#4656`）

- 输入范围：通过 `fast-check` 生成窗口大小 `[2048, 2000000]`、输出预留 `[0, window]` 以及可选 `inputCeiling`（覆盖剩余窗口 `< 1024`、`>= 1024` 与更紧 `inputCeiling` 的组合）；同时在同一新测试文件内验证组合型 `400` 溢出分类、默认与显式 `maxTokens` 正交学习、新交接段跳过空转重切（`#4638`）、群聊跨轮 `exchangeId` 隔离、首次有效认领续期及移除成员/删群/删 Bot 审批清理（`#4517`、`#4579`、`c0bf8bdcb`）。
- 性质：当 `room === 0` 或 `window - room >= 1024` 时，`usable` 完整扣除 `room`；仅当剩余空间低于 `MIN_USABLE_WINDOW`（`1024`）时回退至 `Math.floor(window / 2)`；若传入 `inputCeiling`，最终阈值受 `inputCeiling` 收紧约束。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/ds-bot-v0416-sync.test.js`
- 撤回后失败：在临时撤回 `src/vendor/steward.js` 中 `linesFor` 核心修复行（改回 `let usable = Math.max(declared - room, Math.floor(declared / 2))`）后运行 `node --test --test-name-pattern="PR #4656 property" plugins/plugins/omnimux-bots/src/host/ds-bot-v0416-sync.test.js`，输出 `Error: Property failed after 3 tests`、`seed: 888415371`、`Counterexample: [4096,2049,undefined]`、`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 2048 !== 2047`（退出码 1）。
- 恢复后通过：恢复 `src/vendor/steward.js`（核对 SHA-256 `e99d8c0723c0f61f78556aaf73871816f1edc614d49a1d8e7030bff556960593`）后运行同一命令，输出 `tests 1, pass 1, fail 0`（耗时 `2.376584ms`）；全文件 `ds-bot-v0416-sync.test.js` 5 项测试全部通过。

### 协调数据库 SQLite 锁冲突分类、有界重试与异常回滚失效（PR `#4578`）

- 输入范围：Node 24 真实错误形态（`SQLITE_BUSY`、`SQLITE_LOCKED`、`ERR_SQLITE_ERROR` 配 `errcode` 5/6 及锁信息），排除租约丢失错误；通过 `openDatabase` 注入受控事务失败与回滚抛错。
- 性质：仅真实 SQLite 锁/忙错误被 `isSqliteBusyError` 归类；事务冲突在重试预算内退避并调用 `onWarn`/`logger`；回滚自身失败时触发句柄失效保护。
- 原回归：`plugins/plugins/omnimux-bots/src/vendor/coordination-db.test.js`
- 覆盖边界：使用受控 `openDatabase` 桩模拟瞬态锁竞争与异常回滚，真实多进程磁盘 WAL 并发竞争需在长时运行态补充观察。

### 调度器隔离临时 SQLite 锁冲突并自动退避重试（PR `#4578`）

- 输入范围：初始 `reconcileOrphanWaits` 抛临时 `SQLITE_BUSY` 时，分别以默认参数与 `throwOnError: true` 调用 `kickScheduler`。
- 性质：显式 `throwOnError: true` 继续拒绝并抛 `SQLITE_BUSY`（不泄漏至并发共享的其他调用方）；默认调用不抛错并自动排期退避重试，在数据库恢复后投递队列任务。
- 原回归：`plugins/plugins/omnimux-bots/src/host/scheduler.test.js`
- 覆盖边界：通过单测注入 `reconcileOrphanWaits` 临时故障验证共享执行隔离与退避投递；真实高负载下长时间锁等待依赖真实磁盘数据库时序。

### 回环 MCP `exposedToolNames()` 缓存与生命周期失效（PR `#4652`）

- 输入范围：回环 MCP 实例的初始未列出状态、`tools/list` 响应、并发 `bindingEpoch` 切换、`notifyToolsChanged`、`detach`/`rebind` 与 `close`。
- 性质：`exposedToolNames()` 返回冻结只读 `Set`，仅在 `bindingEpoch` 匹配且未关闭时更新，并在工具变更/解绑/重绑/关闭时立即失效。
- 原回归：`plugins/plugins/omnimux-bots/src/vendor/local-agents/m6-vendor.test.js`
- 覆盖边界：离线夹具验证生命周期与只读缓存契约，真实外部 CLI 进程并发调用需在接入真实本地 CLI 时进一步实测。

### 本地 CLI 兼容加固与版本缓存（PR `#4428`、`#4652`、`#4482`、`#4625`、`#4426`、`#4696`、`#4693`）

- 输入范围：Antigravity 1.5.30+ 统一 Keychain 条目与独立会话指纹 MCP 别名、默认拒绝的 `ownToolCall`（拒绝字面量 `omnimux_bots`、未绑定别名、变更类与未列出工具）、CodeBuddy `cwdPerProcess`/`sessionPerProcess`、Codex 256 项 `item/completed` 去重/`approvalsReviewer: 'user'`/断连后拒绝 `steer` 与 `compact`，以及扫描瞬态失败且可执行文件指纹未变时保留已确认版本。
- 性质：不同本地 CLI 引擎严格保持各自鉴权与会话隔离边界；可执行文件替换后立即失效旧版本缓存；断连后的 Codex 线程拒绝继续写入或压缩。
- 原回归：`plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`
- 覆盖边界：基于离线夹具与伪造 CLI 脚本（`fake-acp.mjs`、`fake-codex.mjs`）及桩 `runCommand` 验证；真实 Antigravity、CodeBuddy、Codex 本地二进制与 macOS Keychain 实机登录流未在本轮实测。

### 记忆增量更新与自动召回共享 `shownKeys` 去重（PR `#4525` 去重切片）

- 输入范围：同一 `epoch` 下经 `memoryAdd` 写入并触发 `MEMORY_UPDATE_SOURCE` 注入的条目、后续 `memoryEdit` 修改同条目内容，以及 `epoch` 递增与旧格式 `' / '` 兼容路径。
- 性质：同 `epoch` 且文本指纹未变化时自动召回抑制重复条目；条目被编辑或 `epoch` 递增后重新参与召回，全程保持零中点。
- 原回归：`plugins/plugins/omnimux-bots/src/host/memory.test.js`
- 覆盖边界：通过 `createBotRuntime` 与模拟 `emitPreStep` 验证宿主注入与去重键状态机，真实模型在长对话中的记忆引用效果未在真实网关调用中实测。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/host/scheduler.test.js` :: `scheduler can retry after the initial orphan wait scan throws a temporary SQLite error`
  - 原断言：默认 `kickScheduler({ workId: work.workId })` 在临时 `SQLITE_BUSY` 时直接 reject，随后手动再次调用 `kickScheduler` 触发投递。
  - 变更理由：同步 PR `#4578` 后，`kickScheduler` 默认隔离临时 `SQLITE_BUSY` 并排期自动退避重试，仅在显式传入 `throwOnError: true` 时向该调用方抛错。
  - 新期望证据：更新后用例先断言 `throwOnError: true` 抛 `SQLITE_BUSY`、再断言默认调用不抛错并自动重试投递 `h.prompts.length === 1`，已通过 `node --test` 与全量测试。

- `plugins/plugins/omnimux-bots/src/host/parts-modules.test.js` :: `parts.js preserves exact 8 exports, install(rt) 29-key API contract, and close() disposal`
  - 原断言：`api.close()` 后 `assert.equal(disposedCount, 6)`。
  - 变更理由：同步 PR `#4638` 与 `#4579` 后，`parts.js` 额外注册了 `agent/pre-step`（消耗新交接段标记）与 `agent/inbox/inserted`（新用户/群聊消息到来时取消空闲压缩）两个监听器，`close()` 释放数由 `6` 增至 `8`，公共 `install(rt)` 29 键导出契约保持不变。
  - 新期望证据：更新后用例断言 `disposedCount === 8` 并保持 29 键导出契约严格相等。
