# Orca Wave 5: 多语言搜索精度、Markdown 预览清洗、静默标记保护、记忆撤销释放、协作问答加固与侧栏打磨

- Issue：[#1277](https://github.com/omnimux-ai/omnimux-client/issues/1277)
- 目标：面向 `plugins/plugins/omnimux-bots` 吸收 `stablyai/orca` 自 Wave 4 基线（`3a46e1de0`）至 `4bb7a267d`（2026-12-25 至 2026-12-27）期间经源码核实的六组高价值改进（W5-1 至 W5-6），同时保持 29 项工具清单不变、数据库 Schema 不变、`DESIGN.md` v3.0 语义 Token 约束、原创 AGPL-3.0-only 实现与二进制媒体零新增红线。
- 关联契约：[DESIGN.md](../DESIGN.md)、[plugin-agent-tools-inventory.md](../plugins/docs/contracts/plugin-agent-tools-inventory.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 交互演示：[bots-orca-wave5-demo.html](../ui-demo/bots-orca-wave5-demo.html)

## 假设

1. 将 `src/client/sidebar-search.js` 的 `foldSearchText` 从全量剥离 `\p{M}` 改为仅剥离可选附加音标/鼻音符（`OPTIONAL_MARKS`），并在小写化与希腊尾 sigma 折叠后执行 `normalize('NFC')`，可保留印地语/尼泊尔语/泰语等语义元音符号同时兼容拉丁重音与土耳其语 `İ` / `i\u0307`。
2. 抽取零 Node 依赖的共享模块 `src/preview-text.js`（`sliceSafeText` 与 `markdownPreviewText`）并接入 `cleanPreviewText` 与 `formatGroupSubtitle`，同时将宿主侧剩余自由文本 `.slice(0, N)` 替换为 `sliceSafe`，可清除表格、围栏代码语言标签、HTML 注释与引用/列表标记，保留 `__init__.py` 下划线命名与行内代码文本，并消除多字节 Emoji 半截乱码。
3. 在 `src/host/groups-helpers.js` 的 `parseBotText` 中对非代码行尾部独立 `[PASS]` 标记做受控剥离（保护围栏代码、缩进代码、引用内代码与行内代码），同时在 `src/host/prompt.js` 中补齐共享 `git stash` 提醒、群成员当前活跃同伴名单及后台任务完整文件路径说明，可降低静默误判与协作信息缺失。
4. 在 `src/host/memory-store.js` 的 `readdGuarded` 中按统一时间线联合判定 `journal.jsonl` 与 `retired.jsonl`（纳入 `tidy-undo`、`restored` 及用户手动 `add`/`replace`），可确保用户撤销整理或恢复记忆后，旧删除记录不再继续误拦同一事实。
5. 在 `src/host/handoffs-work.js` 拒绝空白 `answerWork` 答复并用 `fenceQuotedText` 附带原问题，在 `tasksView`/`worksView` 透传既有 `liveTurnEntry().since` 为 `turnStartedAt`，并在 `omnimux_bot_list`/`omnimux_bot_task_list` 区分执行后台作业的状态，可提升协作问答可靠性与运行态真实性。
6. 在客户端侧栏补齐 Bot/群聊/分组（展开与折叠）尾部数字待处理徽标（`>=12px`）、未着色分组内悬停背景改用 `--dsw-alias-interactive-bg-hover`、长模型徽标悬停 `title`、审批长说明有界滚动以及 `AttentionInbox` 筛选器跨重挂载保持，可在亮/暗双主题与 `390px` 窄屏下提升可读性与操作连贯性。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux-bots test`、`corepack pnpm --dir plugins --filter omnimux test` 或新增 `wave5-orca.test.js` / `wave5-ui.e2e.test.js` 任一失败（含未分类 skip），则功能或兼容假设不成立。
2. 若 `node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check` 或 `corepack pnpm prepush:check --strict-research`（含 `verify:tools`、`test:agent-tools`、`verify:licenses`、`verify:decision-research`、`lint:i18n`、`verify:dsw-tokens`、`verify:stages`、`guard:popover`、`test:ui`、`check:package-files`、`check:boundaries`、`verify:product-baseline`、`verify:silent-catch:diff`、`verify:no-cycles`、`verify-tracked-media.mjs` 与 `verify-fix-regression-test.mjs`）任一失败，则规范、许可或边界假设不成立。
3. 若 `ui-demo/bots-orca-wave5-demo.html` 在亮/暗双主题、`1440x900` 与 `390x844` 视口出现横向溢出、中点分隔符、字号低于 `12px`、悬停融底或交互失效，则 UI 假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：本次仅改造 `plugins/plugins/omnimux-bots`（新增 `src/preview-text.js`、`src/host/wave5-orca.test.js`、`src/client/wave5-ui.e2e.test.js`，调整相关 `src/host/`、`src/client/`、`package.json` 与 `README.md`）、`specs/bots-orca-wave5.spec.md`、`ui-demo/bots-orca-wave5-demo.html` 及 `bundle.lock.json`；不改动 `app/`、`app/deepseek-harness`、Hub 私有域、SQLite Schema 或 29 项工具清单，不引入新依赖或二进制媒体。

### 对标 1：stablyai/orca

- 来源：stablyai/orca（MIT 开源项目）
- 固定版本：4bb7a267d（审查范围 `3a46e1de0..4bb7a267d`，2026-12-25 至 2026-12-27）
- 证据引用：https://github.com/stablyai/orca/pull/82678 ; https://github.com/stablyai/orca/pull/85144 ; https://github.com/stablyai/orca/pull/82662 ; https://github.com/stablyai/orca/pull/82499 ; https://github.com/stablyai/orca/pull/84011 ; https://github.com/stablyai/orca/pull/85495 ; https://github.com/stablyai/orca/pull/84126 ; https://github.com/stablyai/orca/pull/82970 ; https://github.com/stablyai/orca/pull/82587 ; https://github.com/stablyai/orca/pull/82286 ; https://github.com/stablyai/orca/pull/85018 ; https://github.com/stablyai/orca/pull/84950 ; https://github.com/stablyai/orca/pull/84919 ; https://github.com/stablyai/orca/pull/84894 ; https://github.com/stablyai/orca/pull/84649 ; https://github.com/stablyai/orca/pull/86399 ; https://github.com/stablyai/orca/pull/86400 ; https://github.com/stablyai/orca/pull/82634 ; https://github.com/stablyai/orca/pull/82785 ; https://github.com/stablyai/orca/pull/82908 ; https://github.com/stablyai/orca/pull/84535 ; https://github.com/stablyai/orca/pull/79930 ; https://github.com/stablyai/orca/pull/84658 ; https://github.com/stablyai/orca/pull/85611 ; https://github.com/stablyai/orca/pull/81922 ; https://github.com/stablyai/orca/pull/53208 ; https://github.com/stablyai/orca/pull/86294 ; https://github.com/stablyai/orca/pull/84659 ; https://github.com/stablyai/orca/pull/86217
- 证据等级：source-read
- 许可证核验：MIT 许可（仅借鉴缺陷边界与工程机制，未复制任何 Orca 源码、样式或视觉资产；全部新增与修改文件均为本仓原创 AGPL-3.0-only 实现）。
- 借鉴点：可选变音符折叠以保留印度语系与泰语元音；纯文本预览清理表格/代码围栏标签/HTML 注释/引用标记并保留下划线命名；尾部静默标记与代码边界隔离；群成员列表与后台任务完整路径提示及共享 `git stash` 提醒；记忆撤销解除防回添；答复反问附带原问题并拒收空白答复；回合开始计时与后台作业运行态区分；侧栏待处理数字徽标、未着色分组悬停对比、长模型名提示、长审批说明有界滚动与收件箱筛选保持。
- 不采用及原因：排除外部 IM 连接器、移动端、远端配对与 WSL 专属改动，排除 `micromark` 依赖补丁、旧版 `YYYY-MM-DD：` 线协议兼容、被动回合末记忆差异归因与邮件优先级 Schema 迁移；且已核实本仓具备 `onApprovalRejected` 驳回原因投递与群代理同步能力，故不重复实现。
- 反面样本或已知限制：Orca 的完整 `bot-quiet-result` 扫描与 `WorkerDock` 终端心跳强耦合其桌面进程、Tailwind/Radix 与 `NO_REPLY` 语义；直接照搬会破坏本仓 `[PASS]` 契约、26 键调度器表面与 `DESIGN.md` v3.0 语义 Token 体系。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：6798d2959
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/6798d2959/plugins/plugins/omnimux-bots/src/client/sidebar-search.js ; https://github.com/omnimux-ai/omnimux-client/blob/6798d2959/plugins/plugins/omnimux-bots/src/host/index-snapshot.js ; https://github.com/omnimux-ai/omnimux-client/blob/6798d2959/plugins/plugins/omnimux-bots/src/host/groups-helpers.js ; https://github.com/omnimux-ai/omnimux-client/blob/6798d2959/plugins/plugins/omnimux-bots/src/host/memory-store.js ; https://github.com/omnimux-ai/omnimux-client/blob/6798d2959/plugins/plugins/omnimux-bots/src/host/handoffs-work.js ; https://github.com/omnimux-ai/omnimux-client/blob/6798d2959/plugins/plugins/omnimux-bots/src/client/tree.jsx
- 证据等级：source-read
- 许可证核验：AGPL-3.0-only（本仓既有代码，原位增量演进）。
- 借鉴点：直接复用现有 `sliceSafe`、`fenceQuotedText`、`liveTurnEntry`、`runningJobs`、`--dsw-alias-interactive-bg-hover`、`--dsw-alias-state-warn-tertiary` 与 `sidebarPendingCount` 词条。
- 不采用及原因：维持现有 `\p{M}` 全量剥离、未清洗 Markdown 预览、`tidy-undo` 无法释放 `retired.jsonl`、空白答复可误关 `ask` 等待以及未着色分组悬停融底将持续带来可复现缺陷。
- 反面样本或已知限制：`scheduler-modules.test.js` 精确锁定 `createScheduler()` 的 26 键接口，`BotToolViews.test.js` 锁定 8 张工具卡，`plugin-agent-tools-inventory.md` 锁定 29 项工具；本轮严格复用既有 `liveTurnEntry` 与既有工具签名。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，不吸收 Orca Wave 5） | 零代码变更与测试成本 | 印地语/泰语搜索混淆不同词义，侧栏预览泄漏 Markdown/注释/表格符，代码内 `[PASS]` 易误判，撤销整理后仍被旧删除拦截，空白答复可关停等待 | 输入 `मेल` 误命中 `माल`；撤销 `tidy` 后 Bot 无法保存被恢复过的事实 | 放弃 |
| 方案 B（推荐方案：选择性吸收 W5-1..W5-6，零 Schema 与工具数变动） | 一次修齐 6 组源码实证缺口，复用既有 Token 和 26 键调度器表面 | 跨 `preview-text`/host/client 协同改动，需补齐单测、E2E 与撤回/恢复证伪 | 须避免影响既有 `sidebar-order.test.js`、`groups-modules.test.js` 与 `wave4-ui.e2e.test.js` | 采用 |
| 方案 C（全量引入上游邮件优先级 Schema、被动记忆归因与依赖补丁） | 贴近上游整体实现 | 牵动数据库 Schema 迁移、`package.json`/锁文件与跨包契约，回归面大 | 引入与当前 DSH `0.3.0-rc.5` 宿主队列机制冲突的双轨调度逻辑 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：任一既有或新增单测/E2E 失败、`verify:dsw-tokens` / `lint:i18n` / `guard:popover` / `test:ui` / `verify:tools` / `verify:licenses` 检出违规，或演示页在亮/暗双主题及 `390x844` 存在客观缺陷。
- 最小实验：先在 `ui-demo/bots-orca-wave5-demo.html` 完成亮/暗双主题及 `1440x900` / `390x844` 实测并目视截图，随后实施 W5-1..W5-6 并跑齐构建、测试、锁文件校验、撤回/恢复证伪与 `prepush:check --strict-research`。
- 原创与许可证声明：本规格、HTML 演示、`src/preview-text.js`、`src/host/wave5-orca.test.js`、`src/client/wave5-ui.e2e.test.js` 及全部修改代码均为本仓原创编写（AGPL-3.0-only）。

## 回归验证

| 缺陷组 | 输入范围与始终成立性质 | 回归测试文件与用例 | 撤回修复实测（业务断言失败） | 恢复修复实测（通过） |
| --- | --- | --- | --- | --- |
| W5-1 搜索音标折叠 | 输入含印地语/泰语语义元音、天城文鼻音符、拉丁重音、希腊尾 `ς` 及土耳其 `İ`；性质：语义元音不折叠，仅可选附加音标/鼻音符与尾 sigma 折叠且结果归一 NFC | `plugins/plugins/omnimux-bots/src/client/wave5-ui.e2e.test.js`（`W5-1: foldSearchText ...`） | 将 `OPTIONAL_MARKS` 退回 `/\p{M}/gu` 后运行 `node --test --test-name-pattern=W5-1: plugins/plugins/omnimux-bots/src/client/wave5-ui.e2e.test.js` → exit `1`（`AssertionError: actual: true, expected: false`） | 恢复后重跑同命令 → exit `0`（`pass 1`） |
| W5-2 预览清洗与截断安全 | 输入含 GFM 表格、围栏代码、单行三反引号、>120 字符多行 HTML 注释、加粗 `__Word__`、小写 dunder `__init__`/`__init__.py`/`__proto__`、引用列表与边界 Emoji；性质：清洗结构噪声、保留代码/dunder 且不劈断代理对 | `plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js`（`W5-2: markdownPreviewText ...` 与 `W5-2: host truncation helpers ...`） | 停用 `<!--` 注释过滤分支后运行 `node --test --test-name-pattern="W5-2: markdownPreviewText" plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js` → exit `1`（`AssertionError: actual: '<!-- internal ...'`） | 恢复后重跑同命令 → exit `0`（`pass 1`） |
| W5-3 `[PASS]` 代码边界保护 | 输入含围栏代码、引用内波浪线围栏、缩进代码、行内反引号与前文未闭合强调符；性质：仅剥离代码外独立尾部 `[PASS]` | `plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js`（`W5-3: parseBotText ...`） | 移除 `!inCode[end]` 判断后运行 `node --test --test-name-pattern="W5-3: parseBotText" plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js` → exit `1`（`AssertionError: actual text: '说明：'`，缩进代码内 `[PASS]` 被误删） | 恢复后重跑同命令 → exit `0`（`pass 1`） |
| W5-4 `tidy-undo` 释放防回添 | 输入经两批 `tidy` 淘汰同一事实后执行真实 `undoTidy` 截断 `retired.jsonl`；性质：即使 `retired.jsonl` 仅剩较早批次记录，写入日志的 `restoredLines` 仍释放旧批次拦截；未撤销删除与新近二次删除仍保持拦截 | `plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js`（`W5-4: real undoTidy ...` 与 `W5-4: readdGuarded releases ...`） | 停用 `tidy-undo` 读取 `restoredLines` 分支后运行 `node --test --test-name-pattern="W5-4: real undoTidy" plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js` → exit `1`（`AssertionError: actual: 'Ships small PRs', expected: undefined`） | 恢复后重跑同命令 → exit `0`（`pass 1`） |
| W5-5 空白答复拒绝与原问题引用 | 输入空白/仅换行答复及正常答复；性质：空白答复返回 `empty_answer` 且不关闭 `ask` 等待，正常答复附带安全引用的原问题 | `plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js`（`W5-5: answerWork ...`） | 移除 `!text` 守卫后运行 `node --test --test-name-pattern="W5-5: answerWork" plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js` → exit `1`（`AssertionError: actual: undefined`，未返回 `empty_answer`） | 恢复后重跑同命令 → exit `0`（`pass 1`） |
| W5-6 共享暂停任务分组徽标去重 | 输入同分组两个 Bot 共享一条 `pausedWork` 且 `botActivity` 均计 `pendingApprovalCount: 1`；性质：分组徽标按唯一事项去重显示 `1` 不重复计数 | `plugins/plugins/omnimux-bots/src/client/wave5-ui.e2e.test.js`（`W5-6: BotTree ...`） | 移除 `!botMatchedItem` 守卫后运行 `node --test --test-name-pattern="W5-6: BotTree" plugins/plugins/omnimux-bots/src/client/wave5-ui.e2e.test.js` → exit `1`（`AssertionError: actual: '3'`） | 恢复后重跑同命令 → exit `0`（`pass 1`） |
| W5-4 旧版 `retiredBefore` 非前缀冲突 | 输入旧版快照 `retiredBefore` 与当前 `retired.jsonl` 前缀不匹配；性质：抛 `conflict` 且不误放现有拦截记录 | `plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js`（`W5-4: real undoTidy ...`） | 将非前缀分支退回 `currentRetired` 后运行 `node --test --test-name-pattern="W5-4: real undoTidy" plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js` → exit `1`（`AssertionError: Missing expected rejection`） | 恢复后重跑同命令 → exit `0`（`pass 1`） |
| W5-3 不对称强调符保护 | 输入 `hello *open\n*[PASS]**` 与嵌套引用未闭合围栏 `> > ```\n[PASS]`；性质：尾标属于前文未闭合强调或嵌套围栏代码块时不剥离 | `plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js`（`W5-3: parseBotText ...`） | 停用 `closeDressing.length > openDressing.length` 判断后运行 `node --test --test-name-pattern="W5-3: parseBotText" plugins/plugins/omnimux-bots/src/host/wave5-orca.test.js` → exit `1`（`AssertionError: Expected values to be strictly deep-equal`） | 恢复后重跑同命令 → exit `0`（`pass 1`） |

覆盖边界与兄弟路径：
- `W5-2` 同步核查并替换宿主侧 `side-chat-failure-alert.js`、`group-tasks.js`、`bot-tasks-helpers.js`、`room-reports.js`、`scheduler-dispatch.js`、`index.js`、`tools.js`、`memory-panel.js`、`memory-store.js` 的同类截断路径，统一复用 `sliceSafe`；`W5-5` 同步覆盖 `worksView`、`tasksView`、`omnimux_bot_list` 与 `omnimux_bot_task_list` 的运行态展示。
- `W5-6` 的亮/暗双主题、`1440x900` 与 `390x844` 渲染结果已在 `ui-demo/bots-orca-wave5-demo.html` 实测核查，真实 Electron 宿主视觉验收仍待桌面 Dev 同步后确认。
