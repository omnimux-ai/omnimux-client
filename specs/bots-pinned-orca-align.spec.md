# Bots 侧边栏置顶与分组交互全量对齐 Orca

关联工单：#1554

## 假设

1. 将置顶升级为客户端统一键列表（`bot:`、`group:`、`section:`）并在侧边栏顶部渲染可折叠「置顶」区（零常驻着色底色、12px 视觉间距、全列表单次出现不重复，且 `bot.pinned` 仅做一次性无损迁移并后台镜像），可以让用户自由置顶 Bot、群聊和分组并在全部排序模式下稳定生效。
2. 将分组从单行标题栏升级为与 Bot 行等高对齐的 54px 两行分组卡片（38px 柔和色底文件夹图标块 + 行尾悬停折展与 `...` 按钮 + `{count} 个 Bot` / `{count} 项` 总数 + 展开成员统一左缩进 12px），移除常驻「未分组」标签和整块滚动区拖拽虚线框，仅在拖拽分组内成员时于底部浮现临时「移出分组」托盘（并支持拖到 `Bots` 标题栏移出），能消除视觉噪音并明确层级关系。
3. 对齐 Orca 的拖拽排序边界、右键菜单与快捷键及筛选免疫（跨分组移动保持当前排序，仅同容器内位置拖拽或将分组插进游离项间才切为手动排序并弹出撤销轻提示，撤销恢复原排序模式与手动顺序；置顶区与未置顶区隔离；单独置顶的空闲 Bot 在「隐藏空闲 Bot」下保持可见，空筛选分组保留提示卡片；聚焦置顶行支持 `Alt/Option + ↑/↓` 调序并恢复焦点；新增分组「添加 Bot 或群聊」成员管理弹窗与「移至分组 -> 新建分组」原子创建移入），能完整对齐标杆行为且不新增后端持久化 Schema 或工具契约变更。

## 证伪方式

1. 在 `sidebar-pins.test.js` 与 `sidebar-pinned-orca-align.e2e.test.js` 中验证：Bot、群聊、分组三类置顶、单次去重、置顶折叠与计数及警告角标、首次可见置顶自动展开、存量 `bot.pinned === true` 一次性迁移且取消置顶后不回弹、`Alt/Option + ↑/↓` 调序与焦点恢复、以及无障碍播报。
2. 在 `sidebar-pinned-orca-align.e2e.test.js` 与 `sidebar-1to1-align.e2e.test.js` 的真实 Chromium 探针中验证（覆盖 `dark260`、`light260`、`dark220`、`light390`）：零横向溢出、置顶行与分组卡片静默态背景 `alpha === 0`、分组图标块与 Bot 头像左边缘对齐（差值 ≤ 1.5px）、组成员缩进 `12px`、对比度达标（≥ 4.5）、L2 浮层无 `backdrop-filter` 且 `alpha >= 0.94`、无常驻「未分组」标签、无「其他置顶：」跳转行、悬停操作按钮不半遮挡待确认角标。
3. 在 `sidebar-pins.test.js`、`sidebar-order.test.js`、`sidebar-p0-orca-align.e2e.test.js` 与 `apple-hig-wave1.e2e.test.js` 中验证：跨分组拖入或移出保持当前排序不切手动、同容器位置拖拽或将未置顶分组拖入游离项之间切手动并支持撤销恢复原排序与筛选态、拖拽分组内成员才浮现底部临时「移出分组」托盘、置顶区与未置顶区隔离（允许未置顶项拖入置顶分组但禁止并排）、`hideIdleBots` 保留单独置顶空闲 Bot、筛选空分组保留卡片提示而全表空筛选显示清除按钮。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：全量替换 `omnimux-bots` 侧边栏置顶、分组卡片、拖拽排序切换边界、右键及 `...` 菜单顺序、快捷键与 `hideIdleBots` 筛选免疫交互；严格保留本仓 `DESIGN.md`（v3.0）语义 Token、`dsh-ui-kit` 控件以及现有宿主 `saveSection` / `setFlags` / `reorderSections` 接口，不修改后端持久化 Schema 或 Agent 工具契约。

### 对标 1：Orca Bots 侧边栏置顶与分组交互

- 来源：stablyai/orca
- 固定版本：67a3bee8d8ed01ce724480f8801286e66831a921
- 证据引用：`src/renderer/src/components/bots/sidebar/ordering/bot-pins.ts`、`src/renderer/src/components/bots/folders/BotFolderRow.tsx`、`src/renderer/src/components/bots/folders/BotFolderMenu.tsx`、`src/renderer/src/components/bots/folders/BotFolderProvider.tsx`、`src/renderer/src/components/bots/folders/bot-sidebar-folders.ts`、`src/renderer/src/components/bots/folders/bot-folder-drop-plan.ts`、`src/renderer/src/components/bots/folders/bot-folder-reorder-drop.ts`、`src/renderer/src/components/bots/folders/use-bot-folder-drag.ts`、`src/renderer/src/components/bots/sidebar/rows/BotSidebarVirtualRows.tsx`、`src/renderer/src/components/bots/sidebar/rows/BotRowContextMenu.tsx`、`src/renderer/src/components/bots/sidebar/use-bot-sidebar-list.ts`、`src/renderer/src/components/bots/sidebar/SidebarBotsSectionContent.tsx`，以及提交 `7397ffb8c034f4b452e52bd4b6960ef9d51d4851`
- 证据等级：source-read
- 借鉴点：顶部可折叠「置顶」区统一承载 Bot、群聊和分组（12px 间距分隔、单次去重、首次置顶自动展开、静默零底色）；54px 两行分组卡片与 12px 成员左缩进（无永久「未分组」标签）；拖拽分组内成员时底部浮现临时「移出分组」托盘；跨分组归档保持当前排序而仅同容器位置重排切手动；Bot/群聊/分组菜单顺序对齐与 `Alt/Option + ↑/↓` 调序恢复焦点；`hideIdleBots` 豁免单独置顶 Bot 并保留筛选空分组卡片；按最新提交 `7397ffb8c` 不在展开分组内保留「其他置顶：」跳转行。
- 不采用及原因：不引入多窗口弹出、远程共享宿主、未读静音、Bot 暂停恢复、多选批量拖拽与自定义上传文件夹图片，因本仓后端暂无对应能力或不在本轮范围内；分组第二行计数沿用本仓侧边栏统一术语 `{count} 个 Bot` / `{count} 项`。
- 反面样本或已知限制：Orca 旧版本曾在展开分组顶部展示「其他置顶：」跳转行，但因增加视觉噪音与重复信息在提交 `7397ffb8c` 被上游移除，本方案对齐最新主线不保留该行；同时 `bot-pins` 本地键与宿主 `bot.pinned` 双写期间，首次迁移以 `localStorage` 不存在为唯一触发条件，避免用户取消置顶后被快照旧值覆盖。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 保留分组单行标题、置顶底色、「未分组」标签与旧拖拽逻辑，仅加置顶头 | 与用户明确要求的 Orca 交互冲突严重，折中缝合导致心智模型分裂 | 跨分组移动仍误切手动排序，群聊和分组仍不可置顶，空闲置顶 Bot 仍被隐藏 | 放弃 |
| 方案 B（推荐方案） | 按 Orca `67a3bee8d8ed` 整套替换 8 项冲突 UI 与交互，复用本仓 `--dsw-*` Token、`dsh-ui-kit` 和现有后端接口 | 需同步更新 6 个既有测试文件的旧断言并补齐端到端回归与 Chromium 探针 | 极端 220px 宽度下 12px 缩进会压缩名称宽度，通过 `min-width: 0`、省略号与悬停隐藏时间/角标保障无溢出无遮挡 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在 `220px` 极窄侧栏或 `390px` 窄屏出现横向溢出或文字重叠，或置顶分组展开/折叠时出现成员重复渲染或丢失，或跨分组拖拽仍误触发手动排序切换，则判定对应实现不符合契约并立即修复。
- 最小实验：阶段一已完成高保真可交互 HTML 原型与 `ego-browser` 暗/浅双主题、`220px`、`260px`、`390px` 全流程实看验收并获用户确认；阶段二在隔离工作树跑通 `build:all`、新增单测与 E2E、受影响既有测试以及 `verify:dsw-tokens` / `guard:popover` / `verify-anti-slop` / `prepush:check`。
- 原创与许可证声明：全部源码、样式与矢量图标为本仓原创实现，仅借鉴公开交互模型与信息层级，未复制第三方代码、文案或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/sidebar-order.test.js` :: `arrangeSidebarEntries handles smart, manual, recent, name sort and idle-bot filter without hiding groups or selected bot`
- `plugins/plugins/omnimux-bots/src/client/apple-hig-wave1.e2e.test.js` :: `Wave 1: sidebar right-click context menu on Bot/Group/Section, cascading submenu, inline colors, and ConfirmModal safety`
- `plugins/plugins/omnimux-bots/src/client/apple-hig-wave1.e2e.test.js` :: `Wave 1: drag-and-drop moves bots/groups/sections, Alt+Arrow reorders sections, and collapsed section shows avatar pile + status priority`
- `plugins/plugins/omnimux-bots/src/client/sidebar-1to1-align.e2e.test.js` :: `real Chromium: 1:1 sidebar layout aligns names, header, timestamps, light AA contrast, and opaque L2 popovers`
- `plugins/plugins/omnimux-bots/src/client/sidebar-p0-orca-align.e2e.test.js` :: `P0 Orca alignment: collapse-all, options menu keyboard navigation & focus stability, task-only filter keeps sections, filter-empty, and cross-section drag undo`
- `plugins/plugins/omnimux-bots/src/client/sidebar-p0-orca-align.e2e.test.js` :: `P0 Orca alignment: idle-only filter-empty card restores rows and in-flight cross-section drop Undo waits for move settlement`
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `Wave 2: sidebar prioritizes waitingApproval over running/failed, surfaces 2-line preview & collapsed rail badge, groups rooms by sectionId, preserves Soul draft across refreshes, and exposes Team memory tab`
- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `BotTree renders Bots and Groups side-by-side, creates Group via modal, and switches aria-current`

说明与新证据：

1. `orderUnifiedSidebarEntries` 移除旧的桶内置顶提前逻辑，统一交由顶部 `arrangePinnedSidebarRows` 在所有排序模式下处理，对应 `sidebar-order.test.js` 的 `arrangeSidebarEntries` 用例同步补充 `pinnedKeys` 在 `hideIdleBots` 下的豁免与 `section:`/`folder:` 键断言，更多置顶编排覆盖见 `sidebar-pins.test.js`。
2. `apple-hig-wave1.e2e.test.js` 中分组菜单词条对齐 Orca（`上移`/`下移` 替代 `上移分组`/`下移分组`），折叠分组移除旧 `.omx-bot-section-pile` 头像堆并改为 54px 两行分组卡片 + 待确认角标，拖出分组从整块滚动区改为底部临时 `[data-bot-no-folder="true"]` 托盘，新覆盖见 `sidebar-pinned-orca-align.e2e.test.js`。
3. `sidebar-1to1-align.e2e.test.js` 的 Chromium 探针新增置顶行静默背景 `alpha === 0` 与分组图标块左对齐校验，旧 `.omx-bot-section-dot` 探测更新为新分组卡片 `.omx-bot-folder-icon-tile[data-color="blue"]`（色点仍在右键子菜单保留并由 `bot-team-ui.e2e.test.js` 覆盖）。
4. `sidebar-p0-orca-align.e2e.test.js` 中「非手动排序下拖拽切手动并撤销」用例改为同容器位置拖拽（对齐 Orca 规则：跨分组拖入保持当前排序，同容器拖拽才切手动），并将第二个用例重命名为 `P0 Orca alignment: idle-only filter-empty card restores rows and Orca cross-folder vs folder-among-loose sort boundaries`，验证跨分组拖入保持当前排序不弹手动切换提示、以及将未置顶分组拖到游离项旁切手动并支持撤销恢复。
5. `bot-team-ui.e2e.test.js` 中 `Wave 2` 用例原先断言群聊嵌套在 `.omx-bot-section-block` DOM 节点内部；对齐 Orca 扁平兄弟行结构后，`.omx-bot-section-block` 仅承载 54px 分组卡片本身，展开后的成员行位于紧随其后的 `.omx-bot-folder-member[data-bot-parent-folder="<secId>"]` 容器中，测试查询同步更新为按 `data-bot-parent-folder` 校验同组归属。
6. `group-chat-ui.e2e.test.js` 中同款嵌套断言同步改为按 `[data-bot-parent-folder="<secId>"] [data-row-kind="group"]` 查询分组内群聊，并将首个未分组项选择器从 `.omx-bots-scroll > [data-row-kind]` 收窄为 `.omx-bots-scroll > [data-row-kind="bot"], .omx-bots-scroll > [data-row-kind="group"]`（因 `.omx-bot-section-block` 现带 `data-row-kind="section"`）。

## 回归验证

### 只读窗口读取损坏置顶记录不写备份

- 输入范围：`localStorage` 中 `omnimux:bots:sidebar-pins` 为损坏 JSON 或非字符串数组元素，分别以 `readOnly: true` 与默认读写模式调用 `readSidebarPins`。
- 性质：只读模式下读取损坏记录必须返回空默认值且不得写入 `.invalid` 备份键。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-pins.test.js`
- 撤回后失败：撤回 `if (!options.readOnly)` 守卫后运行 `node --test plugins/plugins/omnimux-bots/src/client/sidebar-pins.test.js`，退出码 1，`AssertionError: readOnly read must not write .invalid backup`。
- 恢复后通过：恢复守卫后运行同一命令，退出码 0，全部通过。

### 成员管理弹窗按打开时基线计算增量

- 输入范围：打开 `SectionMembersModal` 后外部快照将另一成员 `b-mix` 移入当前分组 `sec-bots`，用户仅勾选 `b-run` 并取消 `b-b2` 后保存。
- 性质：提交的 `saveSection` 载荷仅包含用户操作的增量 `add`/`remove`，不得静默移除外部并发加入的 `b-mix`。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`
- 撤回后失败：将 `baselineIds` 改为随实时快照重算后运行 `node --test plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`，退出码 1，实发 `remove: ['b-b2', 'b-mix']`。
- 恢复后通过：恢复打开时快照基线后运行同一命令，退出码 0，实发 `{ action: 'saveSection', id: 'sec-bots', add: ['b-run'], remove: ['b-b2'] }`。
