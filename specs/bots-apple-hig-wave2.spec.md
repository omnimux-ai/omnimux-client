# Wave 2: `omnimux-bots` 混合 Apple Inspector 模式与群委派时间线

- 目标：在 Wave 1（PR `#1168`，合入 `7be4c3260`）完成 `DESIGN.md` v3.0 材质/曲率/热区/焦点/IME 底座与侧栏直操后，作为 3 波改造的第 2 波独立 PR，落地混合 Apple Inspector 模式：统一 `BotInspector` / `GroupDrawer` 行内编辑与自动保存、跨引擎切换行内确认、带说明与危险分隔线的 `PermissionPicker`、`GroupDrawer` 原生 `extraDirs` 选择器 + 群委派时间线 + 二次确认取消任务、`LocalAgentsPanel` 渐进式折叠添加表单，并顺带收敛 Wave 1 第二轮独立评审留存的 3 条非阻断 Minor。
- 关联契约：[DESIGN.md](../DESIGN.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)、[ui-design-guidelines.md](../plugins/docs/contracts/ui-design-guidelines.md)
- 交互演示：[bots-apple-hig-wave2-demo.html](../ui-demo/bots-apple-hig-wave2-demo.html)

## 假设

1. 复用现有 Host 已实现的 `updateBot`、`updateGroup`（部分字段 PATCH）、`applyGroupTask`、`worksView` 与 `recentStoppedWorksFromDb`（补充 `roomId` / `visibility` / `privacyScoped` / `title` / `createdAt` / `endedAt` 只读投影），无需改动数据库 Schema 或工具清单（29/236 工具不变），即可实现混合 Apple Inspector、群委派时间线与实时自动保存。
2. 将日常字段（名称、角色、工作目录、附加目录、权限、回复模式、管理员、分组、公告）收敛为行内编辑与实时自动保存，而对高影响边界操作（Model API ↔ Local CLI 跨引擎切换）使用行内确认卡、对破坏性操作（删除 Bot/群/自定义 CLI）保留默认聚焦「取消」的 `ConfirmModal`、对群任务取消引入 4 秒自动复位的二次确认按钮，可在减少模态框跳转的同时避免误操作。
3. 新建原创 AGPL-3.0 `PermissionPicker.jsx` 消费 `dsh-ui-kit` `<Button>` 与 `createPortalSafe`，按安全预设在前、分隔线后危险预设（`danger-full-access` / `never`）在后的顺序展示每档权限说明与图标，并统一接入 `BotInspector`、`GroupDrawer`、`BotFormModal` 与 `GroupFormModal`。
4. 群委派时间线严格过滤 `visibility === 'private'` 与 `privacyScoped === true` 记录，防止私密委派元数据泄露至群聊抽屉。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --filter omnimux-bots test`、`guard:popover`、`verify:dsw-tokens`、`lint:i18n`、`test:ui`、`bundle-lock.mjs --check`、`workspace-check.mjs --check` 或 `verify-test-standard-declarations.mjs` 任一失败，则实现假设不成立。
2. 若 `ui-demo/bots-apple-hig-wave2-demo.html` 在 `copy-lint.mjs` 或 `ego-browser` 实测（`1440x900` 与 `390x844`、亮/暗双主题）出现 `FAIL`、横向溢出、中点分隔符、裸色或不可点击/遮挡控件，则视觉与交互假设不成立。
3. 若 Host `updateGroup` 或 `updateBot` 拒收部分字段 PATCH（例如仅更新 `{ reply_mode }` 或 `{ extra_dirs }` 或 `{ name }`），须回查 Host 处理器并修正客户端载荷。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：本波改造 `plugins/plugins/omnimux-bots/src/client/`（新增 `PermissionPicker.jsx`、`apple-hig-wave2.e2e.test.js`，更新 `inspector.jsx`、`GroupDrawer.jsx`、`GroupChatView.jsx`、`LocalAgentsPanel.jsx`、`commands.jsx`、`store.js`、`locales.js`、`styles.css`，并收敛 `SidebarContextMenu.jsx`、`TaskHeaderBar.jsx`、`tree.jsx`、`MemoryPanel.jsx` 的 3 条 Wave 1 Minor）、`plugins/plugins/omnimux-bots/src/host/handoffs-work.js`（仅只读投影 `roomId`/`visibility`/`privacyScoped`/`title`/`createdAt`/`endedAt`）、`plugins/plugins/omnimux-bots/package.json`（新增测试文件 `files` 排除项）、本规格与离线演示；不修改 `app/`、`app/deepseek-harness`、DB Schema、工具清单或新增 npm 依赖。

### 对标 1：upstream `Fei-Craft/DS-Bot`（`e818174f1` / `v0.4.15`）

- 来源：ds-bot（Apache-2.0 参考项目，本波实现为本仓原创 AGPL-3.0 编写）
- 固定版本：e818174f1
- 证据引用：https://github.com/Fei-Craft/DS-Bot/blob/e818174f1/ds-bot/src/client/permission-picker.js ; https://github.com/Fei-Craft/DS-Bot/blob/e818174f1/ds-bot/src/client/bot-settings.js ; https://github.com/Fei-Craft/DS-Bot/blob/e818174f1/ds-bot/src/client/group-settings.js ; https://github.com/Fei-Craft/DS-Bot/blob/e818174f1/ds-bot/src/client/group-delegations.js
- 证据等级：source-read
- 许可证核验：仅借鉴交互范式，不复制源码；新文件 `PermissionPicker.jsx` 与 `apple-hig-wave2.e2e.test.js` 为本仓原创 AGPL-3.0。
- 借鉴点：带图标/说明/危险分隔线的 `PermissionPicker`、同引擎即时生效而跨引擎切换内联确认的 `RunModeCard`、群设置实时自动保存、群详情中按活跃/最近完成折叠展示的 `GroupDelegations` 只读时间线。
- 不采用及原因：不搬移 `ds-bot` 独立桌面窗格样式与原生 HTML 控件；保留本仓 `dsh-ui-kit` 原语、`--dsw-*` 白名单 Token、`BotFormModal` 全量头像编辑器入口与 `ConfirmModal` 删除确认。
- 反面样本或已知限制：上游群待办不含用户输入表单，本仓保留现有群待办输入与群任务备注功能，不做能力回退。

### 对标 2：omnimux-client 现有 `DESIGN.md` v3.0 与 `omnimux-bots` Wave 1 基线（`7be4c3260`）

- 来源：omnimux-ai/omnimux-client
- 固定版本：7be4c3260
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/7be4c3260/DESIGN.md ; https://github.com/omnimux-ai/omnimux-client/blob/7be4c3260/plugins/plugins/omnimux-bots/src/client/inspector.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/7be4c3260/plugins/plugins/omnimux-bots/src/client/GroupDrawer.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/7be4c3260/plugins/plugins/omnimux-bots/src/client/LocalAgentsPanel.jsx
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有代码）。
- 借鉴点：延续 `--dsw-alias-card-fill`、`var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))`、`corner-shape: round`、`--omnimux-accent-ring`、`dsh-ui-kit/native-file-picker` 与 `ConfirmModal`。
- 不采用及原因：淘汰 `GroupDrawer` 底部易忘点击的「保存」按钮与 `LocalAgentsPanel` 默认常开的冗长创建表单，淘汰无说明无危险分组的纯下拉权限选择器，淘汰跨引擎直接切换无提示行为。
- 反面样本或已知限制：部分既有 UI 测试断言依赖 `GroupDrawer`「保存」按钮、`BotInspector` 权限菜单文本或 `LocalAgentsPanel` 默认可见输入框，升级后须在 `## 旧标准变更` 逐条声明并同步更新测试。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 基于现状最小改动（维持模态框 `BotFormModal` + `GroupDrawer` 手动保存 + 常开添加表单） | 零改动成本 | 日常改名/职责/目录需反复进出弹窗，跨引擎无确认易误切并轮换会话，权限档位缺乏风险说明 | 高频维护团队角色与目录时心智切换与误触成本高 | 放弃 |
| Wave 2 混合 Apple Inspector 模式（行内自动保存 + 跨引擎行内确认 + 危险确认保留 + 折叠表单） | 对齐 macOS Inspector 习惯并保留本仓安全边界与头像全量弹窗 | 需更新 4 条旧基线测试并在 Host 补充 6 个既有列的只读投影 | 若未做好 IME/blur/切群/隐私过滤，将导致重复 PATCH、草稿串群或隐私委派外泄 | 采用 |
| 全部操作零确认直接落盘（含跨引擎切换、取消任务、删除资源） | 点击步数最少 | 误触切换本地 CLI 或删除群聊代价不可逆 | 触碰项目安全边界与用户锁定策略 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若 `copy-lint.mjs`、`ego-browser` 双主题/窄屏演示验证、`build:all`、`omnimux-bots test`、`guard:popover`、`verify:dsw-tokens`、`lint:i18n`、`test:ui`、`verify-test-standard-declarations.mjs`、`bundle-lock.mjs --check` 或 `workspace-check.mjs --check` 任一失败，则阻断合入并修复。
- 最小实验：先在 `ui-demo/bots-apple-hig-wave2-demo.html` 实测并检视亮/暗/窄屏截图，再落地代码并跑 `build:all`、`omnimux-bots` 全量单测与全套静态/契约/锁文件门禁。
- 原创与许可证声明：Wave 2 新增的 `PermissionPicker.jsx`、`apple-hig-wave2.e2e.test.js`、规格与演示均为本仓原创编写（AGPL-3.0）。

## 回归验证

- `corepack pnpm --dir plugins run build:all`：15/15 插件构建通过（总耗时 4.74s）。
- `corepack pnpm --dir plugins --filter omnimux-bots test`：**818/818 通过**（0 fail，0 cancelled，0 skipped，20.13s），含新建 `src/client/apple-hig-wave2.e2e.test.js`（6/6，含真实 `parseInput` 与全部 6 处 `Escape` 零写入回归）与更新的 4 条基线 UI 用例。
- 静态与契约门禁全绿：`bundle-lock.mjs --check`、`workspace-check.mjs --check`、`check:package-files`、`check:boundaries`、`verify:product-baseline`、`verify:silent-catch:diff`（0 新增确证静默吞错，0 警告）、`verify:no-cycles`、`verify:tools`、`test:agent-tools`（236 工具条目一致，未改工具清单）、`verify:licenses`（15 包 0 警告）、`lint:i18n`、`verify:dsw-tokens`、`verify:stages`、`guard:popover`、`test:ui`（0 违规拦截，2 条无关存量插件 UI08 建议）。
- 离线演示：`copy-lint.mjs --kind workspace` 为 `0 FAIL, 0 WARN, 0 WAIVED`；`ego-browser` 独立 TaskSpace 完成亮/暗 `1440x900` 与窄屏 `390x844` 渲染检查（无横向溢出、无中点分隔符），截图存放在仓外本地证据目录，未入 Git。
- 尚未验证项：桌面 Dev 真实窗口人工交互与真实模型/网关端到端调用（合入后按规则执行隔离 Dev 同步与冒烟检查）。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `BotFormModal Edit mode and BotInspector Settings clear permission via Follow default (permission: null)`
  - 变更原因：Wave 2 以带图标、说明与危险分隔线的 `PermissionPicker` 替代纯文本下拉框，菜单项正文包含说明行，断言改按 `.omx-perm-item-name` 精确匹配 `Ask`。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M6 LocalAgentsPanel, plugins.detail.section subject guard, TeamSettingsDialog tabs, and private local CLI disclosure`
  - 变更原因：Wave 2 对 `LocalAgentsPanel` 的 Profile 与自定义 ACP CLI 添加表单采用渐进式默认折叠，用例先点击「新建 Profile」/「添加自定义 CLI」展开按钮再填写并提交。
- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `GroupChatView, MentionInput, approvals/pauses, live streaming, and all 4 GroupDrawer tabs execute full M3 lifecycle`
  - 变更原因：Wave 2 移除 `GroupDrawer` 底部「保存」按钮并改为实时自动保存 PATCH，同时将「取消任务」升级为 4 秒自动复位的二次确认按钮（首击进入 armed 态，再击「确认取消」发送请求）。
- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `GroupDrawer and GroupFormModal normalize room.permission "default" to permissionDefault label and GroupChatView CSS constrains 390px narrow layout`
  - 变更原因：Wave 2 移除 `GroupDrawer` 底部「保存」按钮，改由 `PermissionPicker` 选中「跟随默认权限」（`data-value=""`）验证实时 PATCH `{ permission: null }`。
