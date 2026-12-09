# 左侧边栏 Bots 与群聊统一列表及可拖拽双分栏（Issue #810）

## 目标与设计

将左侧边栏一级分组彻底收敛为「Bots」与「项目」，消除独立「群聊」子标题与分割线，并用方案 A 的双分栏弹性布局最大化面板空间利用率：

1. **Bots 与群聊统一混排（`plugins/plugins/omnimux-bots/src/client/sidebar-order.js`、`tree.jsx`、`styles.css`、`locales.js`）**：
   - 移除 `section.omx-groups-tree`、`omx-groups-nested` 及「暂无群聊」占位行，将群聊与 Bot 统一放进单个 `Bots` 列表容器 `.omx-bots-scroll`。
   - 每个自定义分组（`sortedSections`）与未分组桶内严格按 `主 Bot -> 群聊 -> 其余 Bot` 顺序排列；`Bots` 标题栏与自定义分组徽章计数为区间内 Bot 与群聊总数。
   - 群聊行使用原创双头像叠放簇 `.omx-group-avatar-cluster`（两枚 12px 无背景 Bot 轮廓，与 Bot 行 18px 头像列左轴对齐），延续双行布局（成员数徽章、紧凑相对时间、运行/待确认状态圆点与两行副标题），并标注 `data-row-kind="group"` 与 `data-room-id`。
   - 标题栏 `+` 收敛为单一菜单触发器，挂载不透明 Portal 菜单（`新建 Bot` / `新建群聊`），少于 2 个非隐私 Bot 时禁用「新建群聊」并保留原因提示；支持 `Escape`、点击外部失焦关闭及方向键切换；`Bots` 根节点暴露 `data-omnimux-bots-collapsed`。
   - `.omx-bots-scroll` 在自身可滚动时拦截 `wheel` 冒泡，防止宿主 `scroll-handoff` 误劫持滚轮事件。
2. **方案 A 双分栏与收起贴底（`plugins/plugins/omnimux/src/client/bot-workspace/sidebar-split.js`、`index.js`、`projects-collapse.js`）**：
   - `BotWorkspaceRegion` 在宽栏且 Bot 树可用时输出 `.omx-sidebar-split`，包含 Bots 窗格、可拖拽水平分隔把手（`role="separator"`，`minHeight = 88px`，项目最小列表高度 `120px`，双击重置为 `40%` 上限，`ArrowUp`/`ArrowDown` 按 `8px` 步进调整，`localStorage` 持久化）以及项目窗格；窄栏（rail）与降级态保持裸 `<Fragment>`。
   - 全部 4 种折叠组合保持稳定：`Bots` 展开且「项目」展开时默认内容自适应最高 `40%` 并在 `.omx-bots-scroll` 内独立滚动；「项目」收起时固定 `margin-top: auto` 贴底且在「Bots」展开时将「Bots」拉伸填满剩余高度，在「Bots」同样收起时「项目」标题条依然贴底。

## 改动范围

- `plugins/plugins/omnimux-bots/src/client/sidebar-order.js`、`tree.jsx`、`styles.css`、`locales.js`、`sidebar-order.test.js`、`bot-team-ui.e2e.test.js`、`group-chat-ui.e2e.test.js`、`plugins/plugins/omnimux-bots/package.json`
- `plugins/plugins/omnimux/src/client/bot-workspace/sidebar-split.js`、`sidebar-split.test.js`、`index.js`、`index.test.js`、`projects-collapse.js`
- `app/dsh-desktop-next/e2e/support/bots-m1-flow.ts`、`bots-m3-flow.ts`、`bots-m4-flow.ts`、`bots-m5-flow.ts`
- `ui-demo/sidebar-bots-unified-split-demo.html`

## 验证计划

- `corepack pnpm --dir plugins run build:all`
- `corepack pnpm --dir plugins --filter omnimux test` 与 `corepack pnpm --dir plugins --filter omnimux-bots test`
- `cd app && corepack yarn typecheck`
- `node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check`、`verify-dsw-tokens`、`guard-no-transparent-popover`、`scan-ui-gates`、`auto-qa-gate --diff`、`verify-test-standard-declarations`、`git diff --check`
- 独立 Chromium 实测 HTML 演示（亮/暗双主题、1440px 与 390px 视口、全部 4 种折叠状态、拖拽改高与重置、不透明 `+` 菜单）

## 假设

1. 宿主宽栏 `[data-sidebar-scrollport]` 在挂载 `.omx-sidebar-split` 时通过 `:has(.omx-sidebar-split)` 将第 4 网格行改为 `minmax(208px, 1fr)`（项目收起时为 `minmax(124px, 1fr)`）且不在分栏包装节点上声明 `container-type`，可保留宿主 `100cqh` 尺寸容器链并避免外层滚动状态锁定。
2. 群聊与 Bot 共用同一列表容器并合并标题栏 `+` 菜单后，既有桌面 E2E 辅助脚本改用 `+` 菜单项与 `data-row-kind="group"` 选择器即可覆盖完整用户操作路径。

## 证伪方式

1. 若实测中出现「项目」收起后未贴底、拖拽分栏把项目压出可视高度、或 `.omx-bots-scroll` 滚轮仍被外层劫持，或 `sidebar-split.test.js` 与 `projects-collapse.test.js` 静态检查失败，则假设 1 证伪。
2. 若 `omnimux-bots` 测试、`app` 类型检查或 E2E 辅助脚本选择器在列表混排或 `+` 菜单开关切换下失败，则假设 2 证伪。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/bot-workspace/index.test.js` :: `passes native scroll and action bindings through in both sidebar widths`
  - 原断言：`renderToStaticMarkup` 直接断言宽栏输出 `<aside>Bots</aside><main>项目section.sessions</main>`。
  - 必须改的理由：方案 A 需要在 `wide && botTreeAvailable` 时包裹 `.omx-sidebar-split`、`.omx-sidebar-bots-pane`、分隔把手与 `.omx-sidebar-projects-pane`，窄栏保持裸输出。
  - 新期望证据：宽栏断言包含 `.omx-sidebar-split`、`.omx-sidebar-bots-pane`、`role="separator"` 与 `.omx-sidebar-projects-pane` 且内部仍为 `<aside>Bots</aside>` 与 `<main>项目section.sessions</main>`，同时补测窄栏与 `botTreeAvailable=false` 维持裸输出。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotFormModal enforces dedicated workDir, extraDirs/main disable, and never-preset filtering`
  - 原断言：直接在 `.omx-bots-tree` 内查找 `button[aria-label="新建 Bot"]`。
  - 必须改的理由：标题栏 `+` 已统一收敛为创建菜单触发器，点击后在 Portal 菜单内选择「新建 Bot」。
  - 新期望证据：先点击 `button[aria-label="新建"]` 打开 `[role="menu"]`，再点击 `[role="menuitem"][aria-label="新建 Bot"]` 验证弹窗流程完整通过。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotInspector enforces privacy blockers, rotates sessionId via openSession, disables never permission, and isolates Tree/Group`
  - 原断言：直接在容器内点击 `button[aria-label="新建群聊"]`。
  - 必须改的理由：统一 `+` 菜单开启后通过 `document` 下的 `[role="menuitem"][aria-label="新建群聊"]` 触发。
  - 新期望证据：点击 `button[aria-label="新建"]` 后点击 `menuitem`「新建群聊」，继续验证群成员排除隐私 Bot。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotInspector and BotTree keep Overview createTask/editBot and mutating buttons disabled in readOnly window`
  - 原断言：直接检查 `button[aria-label="新建 Bot"]` 与 `button[aria-label="新建群聊"]` 在容器内是否禁用。
  - 必须改的理由：在 `readOnly` 窗口下，统一的 `button[aria-label="新建"]` 触发器本身即禁用且不会弹出创建菜单。
  - 新期望证据：断言 `button[aria-label="新建"]`、`button[aria-label="新建分组"]` 及所有行内 `button[aria-label="新建任务"]` 均 `disabled === true`。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `Wave 2: sidebar prioritizes waitingApproval over running/failed, surfaces 2-line preview & collapsed rail badge, groups rooms by sectionId, preserves Soul draft across refreshes, and exposes Team memory tab`
  - 原断言：查询 `.omx-groups-tree` 检查按 `sectionId` 分组的群聊。
  - 必须改的理由：已移除独立 `.omx-groups-tree`，群聊与 Bot 同处一个分区的统一列表中并按 `主 Bot -> 群聊 -> 其余 Bot` 排序。
  - 新期望证据：在所属 `.omx-bot-section-block` 内验证分组名、「发布协作群」群聊行及 `data-row-kind="group"` 顺序。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `Modal UI standard (#728): TeamSettingsDialog omits footer Close and locks teamOnly MemoryPanel, and sibling modals unify widths and button hierarchy`
  - 原断言：直接点击 `button[aria-label="新建 Bot"]` 与 `button[aria-label="新建群聊"]`。
  - 必须改的理由：两个弹窗改为从统一的 `button[aria-label="新建"]` 菜单入口打开。
  - 新期望证据：依次打开 `+` 菜单点击 `新建 Bot` 与 `新建群聊` 菜单项并验证全部弹窗样式与按钮层级标准。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `Sidebar nests Groups inside Bots, cascades Bots collapse, and hides Groups in empty onboarding (#742)`
  - 原断言：查询 `.omx-groups-tree` 与 `.omx-groups-subtoggle` 测试子区折叠与级联隐藏。
  - 必须改的理由：独立群聊子区及 `.omx-groups-subtoggle` 已按统一列表方案移除，群聊直接并入 `.omx-bots-scroll` 内。
  - 新期望证据：断言 `.omx-groups-tree` 全场为 `null`、混排顺序严格为 `主 Bot -> 群聊 -> 其余 Bot`、双头像簇渲染、折叠 `Bots` 同时设置 `data-omnimux-bots-collapsed="true"` 并隐藏全部 Bot 与群聊行。
- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `BotTree disables Create Group button when fewer than 2 non-private Bots exist`
  - 原断言：未打开菜单即直接查询容器内 `button[aria-label="新建群聊"]`。
  - 必须改的理由：「新建群聊」已收敛进 `+` 下拉菜单的 `[role="menuitem"]`。
  - 新期望证据：点击 `button[aria-label="新建"]` 打开菜单后，断言 `document.querySelector('[role="menuitem"][aria-label="新建群聊"]')?.disabled === true` 且带提示文案。
- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `BotTree renders Bots and Groups side-by-side, creates Group via modal, and switches aria-current`
  - 原断言：断言存在 1 个 `.omx-groups-tree.omx-groups-nested` 并直接点击容器内的 `button[aria-label="新建群聊"]`。
  - 必须改的理由：`.omx-groups-tree` 已取消，群聊直接以 `[data-row-kind="group"]` 形式混排于 `.omx-bots-tree` 内，新建通过 `+` 菜单入口触发。
  - 新期望证据：断言 `.omx-groups-tree` 数量为 0、混排顺序符合 `主 Bot -> 群聊 -> 其余 Bot`、激活群聊保持唯一 `aria-current="page"` 且能通过 `+` 菜单完成建群。
- `app/dsh-desktop-next/e2e/support/bots-m1-flow.ts` :: `*`
  - 原断言：直接点击 `.omx-bots-tree button[aria-label="新建 Bot"]`。
  - 必须改的理由：标题栏新建入口已收敛为 `+` 菜单。
  - 新期望证据：通过打开 `+` 菜单并点击「新建 Bot」菜单项触发建 Bot 对话框。
- `app/dsh-desktop-next/e2e/support/bots-m3-flow.ts` :: `*`
  - 原断言：依赖 `section.omx-groups-tree`、`.omx-groups-subtoggle` 与直露的 `新建群聊` 按钮。
  - 必须改的理由：群聊已并入统一 `.omx-bots-tree` 列表且通过 `+` 菜单新建，无独立群聊分组节点。
  - 新期望证据：改用 `.omx-bots-tree .omx-bot-session[data-row-kind="group"]` 定位群聊行、验证 `Bots` 折叠联动隐藏群聊行，并通过 `+` 菜单新建临时群聊。
- `app/dsh-desktop-next/e2e/support/bots-m4-flow.ts` :: `*`
  - 原断言：`clickGroupRow` 查询 `section.omx-groups-tree`。
  - 必须改的理由：独立群聊子区已移除。
  - 新期望证据：改为定位 `.omx-bots-tree .omx-bot-session[data-row-kind="group"]`。
- `app/dsh-desktop-next/e2e/support/bots-m5-flow.ts` :: `*`
  - 原断言：直接点击 `.omx-bots-tree button[aria-label="新建 Bot"]` 与 `section.omx-groups-tree button[aria-label="新建群聊"]`。
  - 必须改的理由：新建 Bot 与新建群聊统一从 `+` 菜单进入。
  - 新期望证据：改为打开 `+` 菜单后点击对应 `[role="menuitem"]`。

## 回归验证

### 导航轨启用时侧边栏 Bots 上方出现空白塌陷

- 输入范围：固定左侧导航轨开关 `[true, false]`、视口高度 `[960, 760, 560]`、Bot 条目数 `[2, 7, 16]`、`Bots` 与「项目」全部 4 种折叠组合以及分栏高度模式 `[自动上限, 160px 自定义]` 共 144 组状态，叠加无 `.omx-sidebar-split` 的降级兄弟路径。
- 性质：启用固定导航轨且挂载 `.omx-sidebar-split` 时，`scrollport` 维持 4 行显式网格（`0px max-content 0px minmax(208px, 1fr)` / 项目收起时 `minmax(124px, 1fr)`），隐藏后的官方导航区不产生隐式 `auto` 行拉伸，`.omx-sidebar-split` 与 `Bots` 始终贴齐 `scrollport` 顶部且铺满剩余高度，收起后的「项目」在所有组合下贴底；未启用固定导航轨与无分栏降级路径亦保持原有间距与顶齐约束。
- 属性用例：`plugins/plugins/omnimux/src/client/sidebar-split-layout.e2e.test.js`
- 撤回后失败：固定相同真实 Chromium 用例与 144 组状态矩阵，撤回 `nav-rail.js` 与 `projects-collapse.js` 核心网格规则修复后运行 `node --test plugins/plugins/omnimux/src/client/sidebar-split-layout.e2e.test.js`，业务断言在 `navRail=true h=960 bots=2 botsCol=false projCol=false custom=null` 失败，`splitTop`（`451`）大幅偏离 `scrollTop`（`98`），产生 `353px` 顶部空白塌陷，退出码 `1`。
- 恢复后通过：恢复 `nav-rail.js` 与 `projects-collapse.js` 修复后运行同一命令，全部 144 组布局组合与无分栏兄弟路径断言通过，退出码 `0`。
