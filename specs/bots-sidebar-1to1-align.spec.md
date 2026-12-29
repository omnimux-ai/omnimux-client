# 左侧 Bots 侧边栏 1:1 对齐参考图与冷会话预览补全

- 关联工单：[#1276](https://github.com/omnimux-ai/omnimux-client/issues/1276)
- 关联契约：[DESIGN.md](../DESIGN.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)、[plugin-agent-tools-inventory.md](../plugins/docs/contracts/plugin-agent-tools-inventory.md)
- 交互演示：[bots-sidebar-1to1-align-demo.html](../ui-demo/bots-sidebar-1to1-align-demo.html)

## 假设

1. 将左侧 Bots 标题栏收敛为左侧低调的 `Bots`（展开时不显示折叠箭头与总数数字，仅在收起时提示展开箭头）与右侧按需展开的搜索按钮和新建更多菜单按钮（`新建 Bot`、`新建群聊`、`新建分组`、分隔线、`团队设置`），并移除行首 24px 折叠箭头占位、第一行内联 `主 Bot` 与角色短标、群人数数字以及空闲灰点，可在 `240px` 与 `220px` 窄侧栏下让长中文名称（如「社媒运营负责人」「社媒研究员」「内容创作专家」「视觉制作专家」「发布审核专家」）至少完整显示 5 个字符且无横向溢出。
2. 将 Bot 与群聊行统一为齐平的双行圆角卡片（`38px × 38px` 圆角方形头像底板包裹 `30px` 矢量头像，或两枚 `24px` 圆形叠放群头像底板包裹 `18px` 矢量头像，状态角标仅在非空闲时出现在头像右下角并带背景色切口环），展开 Bot 时在下方以无竖线缩进呈现圆角胶囊 `[🏠 主聊天   26天]` 子行并让出父卡片选中高亮（展开态静止时仍保留顶部右侧时间戳 `26天`，仅在悬停或键盘聚焦时切换为 `+` 与折叠控件），并补充延迟 `360ms` 触发的 L2 高不透明悬停详情浮卡，可在严格遵守 `DESIGN.md` v3.0 规范的前提下实现与参考图 1:1 的视觉秩序与信息密度。
3. 在宿主 `src/host/index-snapshot.js` 新增基于 `ctx.sessionController.events`（只读 `observeSession` 且不激活冷 Agent）的有界异步冷会话预览水合与 `session/event` 实时缓存（零主线程同步文件 I/O，支持并发上限 3、单次 5 秒超时、防抖通知与 `dispose` 清理，以及用户中断回合显示 `Interrupted by user`），可根治重启后冷启动 Bot 第二行消息预览空白的问题。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux-bots test`、`corepack pnpm --dir plugins --filter omnimux test` 或 `cd app && corepack yarn typecheck` 任一失败（含未分类 skip），则功能或集成假设不成立。
2. 若 `verify:dsw-tokens`、`guard:popover`、`lint:i18n`、`verify:stages`、`test:ui`、`verify:decision-research`、`verify-anti-slop.test.mjs`、`workspace-check.mjs --check` 或 `corepack pnpm prepush:check` 任一失败，则设计规范、文案命名或公开仓边界假设不成立。
3. 若真实 Chromium 几何探针或人工实看演示及成品截图在亮/暗双主题、`240px`/`220px`/`390px` 视口下出现横向溢出、长中文 Bot 名称不足 5 个字符、展开态 `主聊天` 与父卡片双高亮、展开静止时时间戳消失、悬停浮卡透底或带 `backdrop-filter`、字号低于 `12px` 或出现中点分隔符，则视觉与交互假设不成立。
4. 若冷会话预览水合触发主线程同步文件 I/O、激活冷 Agent、在 `close()` 后残留定时器或未完成读取，则宿主预览假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：本次仅改造 `plugins/plugins/omnimux-bots`（宿主 `src/host/index-snapshot.js`、`src/host/index.js`、`src/host/index-snapshot.test.js`，客户端新增 `src/client/bot-hover-card.js`、`src/client/BotHoverCard.jsx`、`src/client/sidebar-1to1-align.e2e.test.js`，调整 `src/client/tree.jsx`、`src/client/styles.css`、`src/client/locales/core.js` 及受影响 UI 测试）、`app/dsh-desktop-next/e2e/support/bots-m{1,5,6}-flow.ts` 选择器适配、本规格与离线演示 HTML；不修改 `app/deepseek-harness`、不新增运行时依赖、不改动 29 项工具清单与数据库 Schema、不提交任何二进制媒体资产。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：4bb7a267d9ad1c3addefee4960c11a87732daedc
- 证据引用：https://github.com/stablyai/orca/blob/4bb7a267d9ad1c3addefee4960c11a87732daedc/src/renderer/src/components/bots/sidebar/rows/BotSidebarRow.tsx ; https://github.com/stablyai/orca/blob/4bb7a267d9ad1c3addefee4960c11a87732daedc/src/renderer/src/components/bots/sidebar/rows/BotRowText.tsx ; https://github.com/stablyai/orca/blob/4bb7a267d9ad1c3addefee4960c11a87732daedc/src/renderer/src/components/bots/sidebar/rows/BotHoverDetails.tsx ; https://github.com/stablyai/orca/blob/4bb7a267d9ad1c3addefee4960c11a87732daedc/src/renderer/src/components/bots/sidebar/rows/BotSidebarEntry.tsx ; https://github.com/stablyai/orca/blob/4bb7a267d9ad1c3addefee4960c11a87732daedc/src/renderer/src/components/bots/sidebar/BotSidebarSearch.tsx ; https://github.com/stablyai/orca/blob/4bb7a267d9ad1c3addefee4960c11a87732daedc/src/renderer/src/components/bots/avatars/bot-avatar-status-badge.tsx ; https://github.com/stablyai/orca/blob/4bb7a267d9ad1c3addefee4960c11a87732daedc/src/renderer/src/components/bots/sidebar/rows/bot-row-card-grace.ts
- 证据等级：source-read
- 许可证核验：MIT；仅借鉴侧栏信息层级、展开子行与指针过渡走廊交互范式，未复制任何代码、文案或位图吉祥物资产；全部新增与修改文件均为本仓原创编写（AGPL-3.0）。
- 借鉴点：极简标题栏（左侧 `Bots`、右侧搜索与新建图标）、齐平的双行圆角卡片、圆角方形头像托盘与双圆形重叠群头像簇、右下角切口状态角标（空闲态不画圆点）、无竖线缩进的 `[🏠 主聊天]` 圆角胶囊子行与单一选中高亮归属、以及带凸包鼠标过渡走廊的延迟悬停详情浮卡。
- 不采用及原因：不采用毛玻璃 `backdrop-blur` 浮卡（违反 `DESIGN.md` 第 4.2 节 L2 高不透明契约与 `guard-no-transparent-popover.mjs`）；不采用悬停卡中时间与预览之间的中点分隔符（违反零中点契约）；不照搬 Orca 的多窗口主机标签行、虚拟列表或位图吉祥物；保留 OmniMux 原创矢量 `<BotAvatar>`、Wave 5 数字待处理徽标、右键菜单、分组拖拽与全部既有 Host RPC。
- 反面样本或已知限制：Orca 的悬停浮卡使用半透明模糊背板且多处依赖中点拼串，直接移植无法通过本仓防透底、双主题 AA 对比度与零中点门禁；同时其在展开行上常驻替换时间戳会导致静止阅读时间信息缺失，因此本实现仅在悬停或聚焦时切换右侧控件。

### 对标 2：omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：3c34d970d
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/3c34d970d/DESIGN.md ; https://github.com/omnimux-ai/omnimux-client/blob/3c34d970d/plugins/plugins/omnimux-bots/src/client/tree.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/3c34d970d/plugins/plugins/omnimux-bots/src/client/styles.css ; https://github.com/omnimux-ai/omnimux-client/blob/3c34d970d/plugins/plugins/omnimux-bots/src/host/index-snapshot.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓主仓基线，原位演进无外部非兼容依赖引入）。
- 借鉴点：复用 `--dsw-*` 白名单 Token、`--omnimux-accent-*` 聚焦环、`dsh-ui-kit` 基础原语、`createPortalSafe`、Wave 5 待处理数字徽标与 `readSessionHistoryPage` 只读历史读取契约。
- 不采用及原因：淘汰标题栏常驻 4 个操作按钮与总数数字、常显搜索框、行首 24px 折叠箭头占位、第一行内联 `主 Bot`/角色短标、每行末尾空闲灰点，以及仅读取内存 `ctx.sessions` 导致冷会话预览为空的旧实现。
- 反面样本或已知限制：既有 `bot-team-ui.e2e.test.js`、`group-chat-ui.e2e.test.js`、`wave3-ui.e2e.test.js`、`wave4-ui.e2e.test.js` 与桌面端 E2E 辅助脚本中若干断言绑定了旧标题栏按钮、行内徽标、常显搜索框与旧头像槽位尺寸，须在 `## 旧标准变更` 逐条声明后同步更新。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅微调字号与隐藏空闲灰点） | 改动面极小，不触动既有测试选择器 | 标题栏拥挤、常显搜索框、24px 箭头槽位、内联徽标挤占名称与冷会话预览空白等核心问题仍存在 | 在 `220px` 至 `240px` 侧栏宽度下长中文名称依旧被压成 1 个字省略 | 放弃 |
| 方案 B（推荐方案：1:1 对齐参考图视觉结构 + 只读异步冷会话预览水合 + L2 悬停详情浮卡） | 彻底释放长中文名称宽度，补齐冷会话预览、展开 `主聊天` 胶囊与悬停详情预览，同时严格满足 `DESIGN.md` v3.0 与全部门禁 | 需新增悬停卡模块与冷预览水合测试，并同步更新既有 UI 测试与桌面 E2E 辅助选择器 | 若冷预览水合未限制并发或未在 `close()` 中中止，可能带来后台读泄漏；若展开态长期隐藏时间戳，会偏离参考图静止态观感 | 采用 |
| 方案 C（引入第三方 Radix 浮层与位图头像照搬参考产品实现） | 外观接近参考图 | 破坏二进制媒体零新增红线，引入不必要的新依赖、毛玻璃透底与中点文案违规 | `verify-tracked-media.mjs`、`guard:popover`、`verify-lockfile-registry.mjs` 与 `verify:dsw-tokens` 门禁失败 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若演示 HTML 或真实 Chromium 截图与参考图在结构、对齐、截断、对比度上存在客观偏差，或 `build:all`、`omnimux-bots test`、`omnimux test`、`app yarn typecheck`、`workspace-check`、`verify:dsw-tokens`、`guard:popover`、`lint:i18n`、`verify:stages`、`test:ui`、`verify:decision-research`、`prepush:check` 任一失败，则阻断合入并修正。
- 最小实验：先在隔离浏览器渲染 `ui-demo/bots-sidebar-1to1-align-demo.html`（暗/亮双主题、`240px`/`220px`/`390px`、展开与悬停态）并与参考图逐项对比确认，再实施宿主冷预览水合与客户端改版，并完成撤回/恢复回归证伪。
- 原创与许可证声明：新增 `bot-hover-card.js`、`BotHoverCard.jsx`、`sidebar-1to1-align.e2e.test.js`、`index-snapshot.test.js`、本规格及演示 HTML 均为本仓原创编写（AGPL-3.0），未复制任何第三方代码或视觉资产。

## 回归验证

### 宿主冷会话预览异步水合与实时通知

- 输入范围：内存未加载的冷会话（包含正常回复、`turn/end` 中断/取消原因、空事件列表及挂起取消请求）以及在线会话 `session/event` 实时更新事件。
- 性质：仅经 `ctx.sessionController.events` 只读观察（不激活冷 Agent、零主线程同步文件 I/O），准确提取最近消息或 `Interrupted by user` 并通过防抖 `onActivityHydrated` 通知订阅方；空会话结果被缓存不重复查询；`dispose()` 中止在途读取并清理定时器。
- 兄弟路径排查：已核查 `readInMemoryActivity`、`buildBotActivity`、`recordSessionEvent` 及 `index.js` `close()` 清理链路。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/index-snapshot.test.js`
- 撤回后失败：临时移除 `enqueueColdHydration(sid)` 调用后运行 `node --test --test-name-pattern="cold session preview hydration" plugins/plugins/omnimux-bots/src/host/index-snapshot.test.js` → exit `1`（`AssertionError: actual: 0, expected: 1`）。
- 恢复后通过：恢复该调用后重跑同一命令 → exit `0`（全部通过）。

### 左侧栏展开态 `主聊天` 独占选中高亮与 1:1 几何约束

- 输入范围：展开/折叠态 Bot 行、选中切换、空/非空群聊、长中文名称（5 至 7 字）、亮/暗双主题、`240px`/`220px`/`390px` 视口及 L2 菜单/悬停浮卡。
- 性质：Bot 展开显示 `[🏠 主聊天   26天]` 时仅子行持有 `aria-current="page"` 且父卡片让出高亮，父卡片静止态仍保留右侧时间戳；长中文名称在 `240px`/`220px` 下可用宽度 `>= 72px` 且无省略截断或保留 `>= 72px` 可见宽度，同时无横向溢出；浅色副标题对比度 `>= 4.5:1`；L2 浮层无 `backdrop-filter` 且背景不透明度 `>= 0.94`。
- 兄弟路径排查：已核查群聊行、未选中 Bot 行、告警 Bot 行、`BotHoverCard`（`Escape`/滚动关闭）及 `app/dsh-desktop-next/e2e/support/bots-m{1,5,6}-flow.ts` 选择器路径。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-1to1-align.e2e.test.js`
- 撤回后失败：将 `BotRow` 父级 `selected={open ? undefined : selected}` 临时改回 `selected={selected}` 后运行 `node --test --test-name-pattern="BotTree 1:1 header" plugins/plugins/omnimux-bots/src/client/sidebar-1to1-align.e2e.test.js` → exit `1`（`AssertionError: actual: 'page', expected: null`）。
- 恢复后通过：恢复该属性后重跑同一命令 → exit `0`（全部通过）。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `empty state 1-click creates default Main Bot when workspace exists with no middle dot or success toast`
  - 原断言：直接查询侧栏内的 `.omx-bot-main-badge` 并断言文本为 `主 Bot`。
  - 变更理由：1:1 对齐参考图后移除侧栏第一行内联 `主 Bot` 胶囊以释放名称宽度，`主 Bot` 身份在行上通过 `data-main="true"` 语义属性保留，并在悬停详情浮卡与检查器中展示 `.omx-bot-main-badge`。
  - 新期望证据：断言 `.omx-bot-session[data-main="true"]` 存在且无中点字符，悬停浮卡 `.omx-bot-main-badge` 由 `sidebar-1to1-align.e2e.test.js` 校验。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 delete private Bot retains archive and TeamSettingsDialog enforces two-step confirmation without toast spam`
  - 原断言：直接点击标题栏 `button[aria-label="团队设置"]`。
  - 变更理由：标题栏右侧收敛为仅保留搜索与 `+` 两个图标，将「新建分组」与「团队设置」收入 `+` 下拉菜单。
  - 新期望证据：先点击 `button[aria-label="新建"]`，再点击 `.omx-bot-create-menu [role="menuitem"][aria-label="团队设置"]`。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 privacy locales (en + zh) contain zero middle dots and render cleanly in English`
  - 原断言：直接点击标题栏 `button[aria-label="Team settings"]`。
  - 变更理由：同上，「Team settings」已移入统一的 `+` 下拉菜单。
  - 新期望证据：先点击 `button[aria-label="Create"]`，再点击 `[role="menuitem"][aria-label="Team settings"]`。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 TeamSettingsDialog syncs live privateArchives updates while open, ignores stale fetch, and reconciles confirmArchive`
  - 原断言：直接点击标题栏 `button[aria-label="团队设置"]`。
  - 变更理由：同上，「团队设置」入口收敛至 `+` 菜单。
  - 新期望证据：先展开 `+` 菜单再点击 `[role="menuitem"][aria-label="团队设置"]`。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 TeamSettingsDialog synchronous inFlightRef blocks same-frame double click on confirm release`
  - 原断言：直接点击标题栏 `button[aria-label="团队设置"]`。
  - 变更理由：同上，「团队设置」入口收敛至 `+` 菜单。
  - 新期望证据：先展开 `+` 菜单再点击 `[role="menuitem"][aria-label="团队设置"]`。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotInspector and BotTree keep Overview createTask/editBot and mutating buttons disabled in readOnly window`
  - 原断言：断言只读窗口下标题栏 `button[aria-label="新建"]` 与 `button[aria-label="新建分组"]` 为禁用状态。
  - 变更理由：「团队设置」迁入 `+` 菜单后，只读窗口须仍可打开 `+` 菜单以只读查看团队设置，同时禁用菜单内的全部写操作项（新建 Bot、新建群聊、新建分组）。
  - 新期望证据：断言 `+` 触发器可打开菜单，菜单内 `新建 Bot`/`新建群聊`/`新建分组` 与行内 `新建任务` 均为 `disabled === true`，`团队设置` 可只读打开且「解除保护」禁用。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `Wave 2: sidebar prioritizes waitingApproval over running/failed, surfaces 2-line preview & collapsed rail badge, groups rooms by sectionId, preserves Soul draft across refreshes, and exposes Team memory tab`
  - 原断言：匹配长格式 `/分钟|刚刚/` 并直接点击标题栏 `button[aria-label="团队设置"]`。
  - 变更理由：行尾时间戳对齐参考图采用短格式（`5分`/`2时`/`26天`，完整 `26 分钟前` 保留于悬停浮卡），且「团队设置」收入 `+` 菜单。
  - 新期望证据：匹配 `/分|刚刚/` 并先打开 `+` 菜单再点击 `[role="menuitem"][aria-label="团队设置"]`。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `Modal UI standard (#728): TeamSettingsDialog omits footer Close and locks teamOnly MemoryPanel, and sibling modals unify widths and button hierarchy`
  - 原断言：直接点击标题栏 `button[aria-label="团队设置"]` 与 `button[aria-label="新建分组"]`。
  - 变更理由：两个入口均收敛至统一的 `+` 菜单。
  - 新期望证据：先打开 `+` 菜单再分别点击 `[role="menuitem"][aria-label="团队设置"]` 与 `[role="menuitem"][aria-label="新建分组"]`。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `BotTree renders 32px single Bot avatars, 20px dual-avatar group clusters, 32px single-member groups, and uniform row-body wrappers`
  - 原断言：断言 Bot 头像 `32px`、群叠放头像 `20px`、展开第一项为任务子行。
  - 变更理由：1:1 对齐参考图为 `38x38` 圆角方形底板内嵌 `30px` 矢量头像、`24px` 双圆形叠放底板内嵌 `18px` 精简头像，展开 Bot 第一项固定为 `data-sub-kind="home"`（`主聊天`），任务列于其后。
  - 新期望证据：校验 `.omx-bot-avatar-tile` 与 `30px`/`18px` 尺寸，展开后首项 `data-sub-kind="home"`、次项无 `data-row-kind` 与 `data-sub-kind`。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `real Chromium: sidebar 32px avatars and group clusters align with two-line height across light/dark themes and 240px/220px widths`
  - 原断言：断言 `twoLineBodyHeight` 在 `35..37`、`32px` 头像与 `20px` 群头像、`43..45px` 行高、`taskHeight <= 32` 及 `filter` 切口描边。
  - 变更理由：按参考图升级为 `20px+2px+18px` 两行文本、`38x38` 头像槽位（`30px` Bot / `24px` 群圆片）、`54px` 卡片行高、`36px` `主聊天` 胶囊子行以及自适应背景色的 `box-shadow` 切口环。
  - 新期望证据：实测更新区间断言全部通过，且亮/暗与 `240px`/`220px` 下无横向溢出。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `S7 DS Bot v0.4.15 UI polish: inline role tag, section tray, BotFormModal hierarchy, Model API rename, and localized error details`
  - 原断言：在 `.omx-bot-row-top` 内断言存在 `.omx-bot-main-badge` 与 `.omx-bot-role-tag` 且 `.omx-bot-row-sub` 为 `null`。
  - 变更理由：移除第一行内联 `主 Bot` 与角色短标以释放 Bot 名称宽度；无消息预览时角色短标回退至第二行 `.omx-bot-row-sub` 展示，悬停详情浮卡顶部继续呈现 `.omx-bot-main-badge` 与 `.omx-bot-role-tag`。
  - 新期望证据：断言第一行无 `.omx-bot-main-badge`/`.omx-bot-role-tag`，第二行展示角色短标，并保留 `data-main="true"` 与隐私徽标。

- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `BotTree renders Bots and Groups side-by-side, creates Group via modal, and switches aria-current`
  - 原断言：`assert.equal(ungroupedFirst?.querySelector('.omx-bot-role-tag')?.textContent, 'Lead')`。
  - 变更理由：角色短标已移出第一行以避免挤压名称。
  - 新期望证据：断言 `.omx-bot-row-top .omx-bot-role-tag` 为 `null`。

- `plugins/plugins/omnimux-bots/src/client/wave3-ui.e2e.test.js` :: `Wave 3 UI E2E: Worker Dock pill, 150ms hover, interrupt send mode, background task header, default perm name, waiting popover, and sidebar search/fold`
  - 原断言：直接查找常显的 `input[placeholder="搜索 Bot 或任务"]`。
  - 变更理由：搜索栏改为按需折叠至标题栏搜索图标按钮后。
  - 新期望证据：先点击 `[data-omx-search-toggle="true"]` 展开搜索框再执行全部既有搜索断言。

- `plugins/plugins/omnimux-bots/src/client/wave4-ui.e2e.test.js` :: `W4-5: BotTree filters unspaced CJK/Latin, role, and NFD bot names cleanly`
  - 原断言：直接查找常显的 `input[type="search"]`。
  - 变更理由：同上，搜索框默认收起。
  - 新期望证据：先点击 `[data-omx-search-toggle="true"]` 展开搜索框再执行多语言搜索断言。

- `app/dsh-desktop-next/e2e/support/bots-m1-flow.ts` :: `*`
  - 原断言：在侧栏内等待 `.omx-bot-main-badge` 可见，并直接点击静止态行内 `新建任务` 按钮。
  - 变更理由：主 Bot 行不再于第一行内联 `.omx-bot-main-badge`（改用 `data-main="true"`），且行尾 `+`（新建任务）控件改为悬停或键盘聚焦时显现。
  - 新期望证据：改为等待 `.omx-bots-tree .omx-bot-session[data-main="true"]`，点击 `新建任务` 前先对 `.omx-bot-line` 执行 `hover()`。

- `app/dsh-desktop-next/e2e/support/bots-m5-flow.ts` :: `*`
  - 原断言：仅检查父 Bot 行自身的 `aria-current="page"`，直接点击标题栏 `团队设置` 按钮，并在 `.omx-bots-tree` 下直接断言 `.omx-team-archives-badge`。
  - 变更理由：展开态下选中高亮独占于 `[data-sub-kind="home"]` 子行，「团队设置」及归档计数徽标已迁入 `+` 菜单（标题栏 `+` 按钮通过 `data-has-alert="true"` 提示）。
  - 新期望证据：`wasCurrent` 同时检查父行或子行 `button[data-sub-kind="home"][aria-current="page"]`，打开团队设置改为先点击 `+` 再点击菜单项 `团队设置`/`Team settings`，归档徽标改为核验 `.omx-bots-create-trigger[data-has-alert="true"]` 与 `.omx-bot-create-menu .omx-team-archives-badge`。

- `app/dsh-desktop-next/e2e/support/bots-m6-flow.ts` :: `*`
  - 原断言：仅检查父 Bot 行 `aria-current="page"` 并直接点击标题栏 `团队设置` 按钮。
  - 变更理由：同上，`主聊天` 子行承担展开态选中高亮且「团队设置」迁入 `+` 菜单。
  - 新期望证据：`wasCurrent` 兼容子行高亮，打开团队设置改为先点击 `+` 再点击菜单项 `团队设置`/`Team settings`。
