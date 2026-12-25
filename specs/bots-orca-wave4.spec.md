# Orca Wave 4: 群提及解析加固、代理对安全截断、记忆防误拦截、编排防呆告警与实时工作栏

- Issue：[#1198](https://github.com/omnimux-ai/omnimux-client/issues/1198)
- 目标：面向 `plugins/plugins/omnimux-bots` 吸收 `stablyai/orca`（`v1.4.309..v1.4.322+`，固定审阅基线 `3a46e1de0`，覆盖 2026-12-12 至 2026-12-25）中经源码核实的五类高价值改进（W4-1 至 W4-5），同时保持 DSH `0.3.0-rc.5` 契约、`omnimux` Hub 边界、29 项工具清单不变、`DESIGN.md` v3.0 语义 Token 约束、Apache-2.0 §4(b) 许可声明与二进制媒体零新增红线。
- 关联契约：[DESIGN.md](../DESIGN.md)、[plugin-agent-tools-inventory.md](../plugins/docs/contracts/plugin-agent-tools-inventory.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 交互演示：[bots-orca-wave4-demo.html](../ui-demo/bots-orca-wave4-demo.html)

## 假设

1. 将 `src/vendor/mentions.js` 的单条 `LITERAL` 正则替换为线性扫描器 `collectLiteralSpans(value)`，分别处理多反引号/波浪线行首围栏代码块、多反引号行内代码、空行后四空格或制表符缩进代码块以及裸 Web URL，可在不破坏 CJK 紧邻 `@Name` 匹配与 `referenceSpans` 语义的前提下消除代码块与链接内 `@` 误唤醒。
2. 在 `src/host/delivery.js` 提供 `sliceSafe` / `sliceTailSafe` 并让 `headOf` 与预览/审批截断复用同一实现，同时在 `readResultReceipt` / `answerText` 保留对既有 `.toWellFormed()` 旧摘要的兼容校验，并给 `readRoomHistory` 增加 `ROOM_PAGE_MAX_BYTES`（1 MiB、至少保留 1 行）页预算，可避免 Emoji 半截乱码与超大群历史单页载荷溢出。
3. 在 `src/vendor/memory-entries.js` 的 `readdMatch` 中引入 `numbersConflict` 数字冲突检查并对齐 `src/vendor/secret-mask.js` 的常见凭据正则，在保持既有防回添护栏与零新增依赖的前提下，可减少参数值变更（如重试次数 `3 -> 5`、端口 `3000 -> 8080`）时的误拦截并补齐 GitLab/npm/Stripe/云厂商/URL 内嵌密码检测。
4. 在既有 29 项工具签名不变的前提下，通过 `omnimux_bot_task_send` 未答反问告警、`omnimux_bot_start_task` 同名活跃任务提醒、`omnimux_bot_task_list` / `omnimux_bot_list` 待答问题展示、`cancelCause === 'user'` 防自动重启文案、完成回报模型/思考强度溯源以及 `inspectActiveWorkSignals` 去除 `limit: 50` 截断，可显著降低编排误判与遗漏。
5. 在客户端新增 `matchesBotSearch`（支持无空格 CJK/拉丁混排与 NFD/NFC 归一化并覆盖 `bot.role`）以及在 `TaskActionDock` Worker Dock 浮层投影实时调用工具名与模型/思考强度，并在 `styles.css` 仅消费白名单 `--dsw-*` Token 且无中点分隔符，可在亮/暗双主题及 `390px` 窄屏下提升检索与运行态可观察性。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux-bots test`、`corepack pnpm --dir plugins --filter omnimux test` 或新增的 `wave4-orca.test.js` / `wave4-ui.e2e.test.js` 任一失败（含未分类 skip），则功能或兼容假设不成立。
2. 若 `verify:tools`、`test:agent-tools`、`verify:licenses`、`test:licenses`、`verify:decision-research`、`lint:i18n`、`verify:dsw-tokens`、`verify:stages`、`guard:popover`、`test:ui`、`check:package-files`、`check:boundaries`、`verify:product-baseline`、`verify:silent-catch:diff`、`verify:no-cycles`、`verify-tracked-media.mjs` 或 `verify-fix-regression-test.mjs` 任一失败，则规范、许可或边界假设不成立。
3. 若 `ui-demo/bots-orca-wave4-demo.html` 在亮/暗双主题、`1440x900` 与 `390x844` 视口实测中出现横向溢出、不透明浮层破损、对比度不足、中点分隔符或交互失效，则 UI 假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：本次仅改造 `plugins/plugins/omnimux-bots`（`src/vendor/mentions.js`、`src/vendor/memory-entries.js`、`src/host/`、`src/client/`、`package.json` 测试排除项与 `README.md`）并新增 `specs/bots-orca-wave4.spec.md` 与 `ui-demo/bots-orca-wave4-demo.html`；不改动 `app/`、`app/deepseek-harness`、Hub 私有域、SQLite Schema 或工具注册表数量（保持 29 项工具不变），不引入新运行时依赖或二进制媒体。

### 对标 1：stablyai/orca

- 来源：stablyai/orca（MIT 开源项目）
- 固定版本：3a46e1de0（审查范围 v1.4.309..v1.4.322+，2026-12-12 至 2026-12-25）
- 证据引用：https://github.com/stablyai/orca/pull/81201 ; https://github.com/stablyai/orca/pull/78687 ; https://github.com/stablyai/orca/pull/78710 ; https://github.com/stablyai/orca/pull/75486 ; https://github.com/stablyai/orca/pull/79259 ; https://github.com/stablyai/orca/pull/65563 ; https://github.com/stablyai/orca/pull/64510 ; https://github.com/stablyai/orca/pull/78102 ; https://github.com/stablyai/orca/pull/81974 ; https://github.com/stablyai/orca/pull/21455 ; https://github.com/stablyai/orca/pull/81407 ; https://github.com/stablyai/orca/pull/80386 ; https://github.com/stablyai/orca/pull/79938 ; https://github.com/stablyai/orca/pull/66130 ; https://github.com/stablyai/orca/pull/77964 ; https://github.com/stablyai/orca/pull/78097 ; https://github.com/stablyai/orca/pull/80368
- 证据等级：source-read
- 许可证核验：MIT 许可（仅借鉴缺陷边界与工程机制，未复制任何 Orca 源码或视觉资产；改动 `src/vendor/` 既有 Apache-2.0 文件保留原许可并在文件头补充 §4(b) 变更说明）。
- 借鉴点：群 `@` 提及的多反引号围栏/行内波浪线/双反引号/缩进代码块/裸 URL 隔离；UTF-16 代理对安全截断与群历史 1 MiB 页预算；记忆防回添的数字冲突免误伤与常见密钥模式对齐；未答反问追发告警、同名活跃任务提醒、待答问题汇总、用户停止勿自动重启语义、完成回报模型溯源与活跃工作去 50 条截断；无空格 CJK/NFD 侧栏搜索及 Worker Dock 实时工具与模型展示。
- 不采用及原因：已核实本仓具备的功能（模型/思考强度/权限同步到群会话、重启清理孤儿 `approval` 等待、损坏 SQLite 隔离、分组菜单新建 Bot）不重复实现；跨仓外站 IM 连接器、多窗口拖拽、团队级 `agents.fullAccess` 强制覆写（#78808）及新增批量关会话 Agent 工具（#73447）超出当前插件边界或涉及新增工具/契约决策，暂缓不纳入 Wave 4。
- 反面样本或已知限制：Orca 的 `blankIndentedMentions` 与 `markdown-indented-code-cursor` 耦合其自身消息附件引用与引用回复语法，且 Worker Dock 依赖其桌面主进程 `worker-dock-activity` 与独立终端面板键 `paneKey`；直接照搬会破坏本仓 `dsh-ui-kit` / DSH `0.3.0-rc.5` 槽位与精简模块化边界。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：3154cb642
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/3154cb642/plugins/plugins/omnimux-bots/src/vendor/mentions.js ; https://github.com/omnimux-ai/omnimux-client/blob/3154cb642/plugins/plugins/omnimux-bots/src/vendor/memory-entries.js ; https://github.com/omnimux-ai/omnimux-client/blob/3154cb642/plugins/plugins/omnimux-bots/src/host/delivery.js ; https://github.com/omnimux-ai/omnimux-client/blob/3154cb642/plugins/plugins/omnimux-bots/src/host/bot-tasks-tools.js ; https://github.com/omnimux-ai/omnimux-client/blob/3154cb642/plugins/plugins/omnimux-bots/src/client/tree.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/3154cb642/plugins/plugins/omnimux-bots/src/client/TaskHeaderBar.jsx
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有代码，原位增量演进；`src/vendor/` 保留 Apache-2.0 许可）。
- 借鉴点：直接复用现有 `createTurnToolTracker().activeTool()`、`handoffs.needInputWorksFor()`、`secret-mask.js` 正则规范、以及 `TaskHeaderBar.jsx` 现有 Worker Dock 浮层与 `tree.jsx` 搜索框。
- 不采用及原因：保持 `mentions.js` 单条 `LITERAL` 正则、`headOf` 裸 `.slice()`、`inspectActiveWorkSignals` 的 `limit: 50` 截断、以及 `tree.jsx` 仅做 `.toLowerCase().includes()` 会持续暴露误唤醒、乱码与检索漏命中问题。
- 反面样本或已知限制：既有测试对 `No background tasks.` 文本与旧 SQLite `.toWellFormed()` 摘要存在精确匹配依赖，须在增量改造中严格保持向后兼容。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，不吸收 Orca Wave 4） | 零代码变更与测试成本 | 保留代码块/URL `@` 误唤醒、Emoji 半截乱码、群页无字节上限、数值更新被记忆防回添误拦、追发未提示未答反问及无实时工具展示问题 | 粘贴含 `@everyone` 的四反引号示例或 URL 时触发全员群唤醒；超过 50 条活跃工作时遗漏等待信号 | 放弃 |
| 方案 B（推荐方案：Wave 4 选择性吸收 W4-1..W4-5） | 以最小范围补齐 5 类源码实证缺口，不改 Schema 与 29 项工具清单，保持 DSH `0.3.0-rc.5` 与 Hub 边界 | 跨 vendor/host/client 多文件协同，需跑全量单测、静态门禁、HTML 演示及双主题窄屏检查 | 若修改报告头格式或提及扫描边界破坏既有测试，需同步核对并保留向后兼容 | 采用 |
| 方案 C（全量引入 Orca 团队权限开关 `agents.fullAccess` 与新批量关会话工具） | 功能覆盖面更宽 | 牵动权限策略跨包契约、工具注册表变更（29 -> 30）与前端多页设置，超出本轮聚焦范围 | 与现有 `omnimux` 权限预设/隐私体系重叠，增加回归面与审批成本 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若 `omnimux-bots` 或 `omnimux` 测试失败、工具契约清单或 `verify:licenses` 报错、`verify:dsw-tokens` / `lint:i18n` / `guard:popover` / `test:ui` 检出违规、或演示页面在双主题/390px 下存在客观缺陷，则阻断合入并修复。
- 最小实验：先在 `ui-demo/bots-orca-wave4-demo.html` 完成亮/暗双主题及 `1440x900` / `390x844` 实测，随后实现 W4-1..W4-5 并运行 `build:all`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`omnimux-bots` / `omnimux` 全量单测及全套门禁。
- 原创与许可证声明：本规格、HTML 演示、`src/client/sidebar-search.js`、`src/host/`、`src/client/` 及全部测试均为本仓原创编写（AGPL-3.0）；`src/vendor/mentions.js` 与 `src/vendor/memory-entries.js` 保留上游 Apache-2.0 许可并追加 §4(b) 修改声明。

## 回归验证

### W4-1 群提及两阶段扫描与行内代码链接定界符隔离

- 输入范围：包含 4 反引号围栏、行首与行内 `~~~`、双反引号行内代码、空行后缩进代码块、CJK 紧邻 `@Name`、同起始行跨行代码段与裸 URL、以及定界符落在行内代码中的伪 Markdown 链接（如 `` `[a` @Alice `](https://example.org)` ``）的消息文本。
- 性质：处于代码围栏、行内代码、缩进代码块、合法 Markdown 链接或裸 URL 内的 `@` 不得唤醒 Bot；行内代码包裹链接定界符时不得误屏蔽代码外的真实 `@Name`。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/wave4-orca.test.js`
- 撤回后失败：临时将 `src/vendor/mentions.js` 中 `if (!delimHitsCode) {` 改为 `if (true) {`，执行 `node --test --test-name-pattern "W4-1:" plugins/plugins/omnimux-bots/src/host/wave4-orca.test.js` 退出码 1，`AssertionError`: `actual: []`, `expected: [ '@Alice' ]`。
- 恢复后通过：恢复 `if (!delimHitsCode) {` 后重跑同一命令退出码 0；全量 `omnimux-bots` 单测 827/827 通过（含 `m3-vendor.test.js` 与 `m4-vendor.test.js` SHA-256 校验）。

### W4-2 UTF-16 代理对安全截断与旧摘要兼容

- 输入范围：在截断边界恰好跨越多字节 Emoji 代理对（如 `'ab😀cd'` 按 3 码元截断、`cleanPreviewText` 边界 77、待答问题摘录边界 117、以及旧版 `.slice(0, 2000).toWellFormed()` 生成的摘要回执）的字符串与群历史分页（含 `seq` 锚点跳转）。
- 性质：`sliceSafe`、`sliceTailSafe`、`headOf`、`cleanPreviewText` 输出须保持良构（不含孤立代理码元）；`readResultReceipt` 同时兼容新安全截断与旧 `.toWellFormed()` 摘要；`boundRoomPageRows` 在 `seq` 跳转下必须保留目标锚点行。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/wave4-orca.test.js`
- 撤回后失败：临时将 `src/host/delivery.js` 中代理对守卫改为 `if (false) {`，执行 `node --test --test-name-pattern "W4-2: sliceSafe" plugins/plugins/omnimux-bots/src/host/wave4-orca.test.js` 退出码 1，`AssertionError`: `actual: 'ab\ud83d'`, `expected: 'ab'`。
- 恢复后通过：恢复代理对守卫后重跑退出码 0；全量 `omnimux-bots` 单测 827/827 通过。

### W4-3 记忆防回添数值冲突免误伤与凭据模式对齐

- 输入范围：词集合高度重合但包含双向冲突数字的新旧事实（如重试次数 `3 -> 5`、端口 `3000 -> 8080`）、仅单侧附带数字的重复事实（如末尾追加 `PR #420`），以及 GitLab/npm/Stripe/云厂商/URL 内嵌密码字符串。
- 性质：双向数值冲突的更新不得被 `readdMatch` 误判为回添；单侧数字增删与完全相同文本仍须拦截；`looksLikeKey` 对齐 `secret-mask.js` 常见凭据模式且不误拦普通 HTTPS 文档链接。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/wave4-orca.test.js`
- 撤回后失败：临时注释 `src/vendor/memory-entries.js` 中 `numbersConflict` 早返回分支，执行 `node --test --test-name-pattern "W4-3:" plugins/plugins/omnimux-bots/src/host/wave4-orca.test.js` 退出码 1，`AssertionError`: `actual: true`, `expected: false`。
- 恢复后通过：恢复 `numbersConflict` 判断后重跑退出码 0；`m4-vendor.test.js` 与 `m3-vendor.test.js` 共 26/26 通过。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/host/handoffs.test.js` :: `nested report uses the full persisted result when the report directory cannot be created`
  - 原断言：`assert.ok(receipt.bodyPreview.endsWith('\ufffd'))`（依赖旧版 `headOf` 使用裸 `.slice()` 切碎 Emoji 高低代理并在 SQLite UTF-8 落盘时变为替换字符 `\ufffd`）。
  - 变更理由：W4-2 将 `headOf` 委托给代理对安全的 `sliceSafe`，不再制造孤立代理或 `\ufffd` 乱码；同时旧数据库已落盘 `.toWellFormed()` 摘要的兼容读取由 `wave4-orca.test.js` 中 `W4-2: readResultReceipt stays compatible with both surrogate-safe and legacy toWellFormed summaries` 单独覆盖。
  - 新期望证据：断言 `receipt.bodyPreview === receipt.bodyPreview.toWellFormed()` 且 `!receipt.bodyPreview.endsWith('\ufffd')`，在 `omnimux-bots` 全量单测（827/827）通过。
- `plugins/plugins/omnimux-bots/src/host/scheduler-modules.test.js` :: `scheduler.js preserves exact 5-export surface, helper identity, and 25-key service API`
  - 原断言：精确锁定 `createScheduler()` 返回对象的 25 个键名集合，用例标题写为 `25-key service API`。
  - 变更理由：W4-5 为 Worker Dock 实时工具名投影新增只读查询键 `activeToolOfSession`（未修改或删除既有 25 个键），须将白名单与标题同步更新为 26 键。
  - 新期望证据：白名单加入 `'activeToolOfSession'` 并保持 `assert.deepEqual` 精确相等校验，在 `omnimux-bots` 全量单测（827/827）通过。
