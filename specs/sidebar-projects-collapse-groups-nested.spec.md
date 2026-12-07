# 左侧边栏收敛：项目可折叠与群聊归入 Bots（Issue #742）

## 目标与设计

将左侧边栏一级结构收敛为仅保留「Bots」与「项目」两个同级可折叠分区：

1. **「项目」可折叠标题（`plugins/plugins/omnimux/src/client/projects-collapse.js`）**：
   - 借助宿主 `[data-sidebar-workspace-header]` 与 `[data-sidebar-list-area]` 进行无侵入增强：在 header 末尾追加合成按钮（CSS `order: -1` 居左展示），保持 React 既有子节点顺序稳定，切换宽栏/窄栏（rail）与搜索展开状态时不触碰 React DOM 协调位置。
   - 对齐 `Bots` 标题栏样式（13px 半粗体、`--dsw-alias-label-secondary` 语义 Token、29px 最小行高、chevron 旋转动效），悬浮提示为「折叠 项目 / 展开 项目」（英文 `Collapse Projects / Expand Projects`）。
   - 使用 `localStorage` 持久化折叠状态，展开工作区搜索或点击添加工作区按钮时自动展开「项目」。
2. **「群聊」收敛进 Bots 分组（`plugins/plugins/omnimux-bots/src/client/tree.jsx`）**：
   - 将 `section.omx-groups-tree`（`omx-groups-nested`）移入 `Bots` 折叠主体容器内作为次级分组，并在仅有空态引导（无 Bot 且无群聊）时隐藏群聊次级区；顶级 `Bots` 标题栏同步补充「折叠 Bots / 展开 Bots」悬浮提示。
   - 折叠 `Bots` 时整块收起所有 Bot 与内置 `群聊`；展开 `Bots` 后 `群聊` 仍可独立折叠与新建群聊。

## 改动范围

- `plugins/plugins/omnimux/src/client/projects-collapse.js`、`chrome.js`、`projects-collapse.test.js`
- `plugins/plugins/omnimux-bots/src/client/tree.jsx`、`styles.css`、`group-chat-ui.e2e.test.js`、`bot-team-ui.e2e.test.js`
- `app/dsh-desktop-next/e2e/support/bots-m3-flow.ts`
- `ui-demo/sidebar-projects-collapse-demo.html`

## 验证计划

- `omnimux` 与 `omnimux-bots` 构建与全量测试、`plugins` 全量构建 / `bundle-lock` / `workspace-check` / 静态门禁；
- 桌面 `app` `typecheck`、`build`、`test`、`verify:frontend`；
- Desktop Golden E2E `04`–`09`（中文）与 `09`（英文），以及 Clean-HEAD arm64 `dist:mac-smoke` + 实包 M1–M6 验收（含实机截图核验）。

## 假设

1. 宿主 `@deepseek-ai/dsh-client-ui-workspace` 在宽栏与窄栏（rail）切换及搜索框展开时按位置协调 `[data-sidebar-workspace-header]` 既有 React 子节点；在容器末尾追加合成折叠按钮并通过 CSS `order: -1` 居左展示，不会破坏 React 的 `insertBefore` / `removeChild` 协调链路。
2. 将 `section.omx-groups-tree` 收敛进 `.omx-bots-tree` 的 `#contentId` 容器内仅改变视觉与 DOM 层级归属，不改变群聊 Store、成员选择、创建/编辑弹窗及既有 Bot 团队协作交互。

## 证伪方式

1. 若 `projects-collapse.test.js` 在模拟宽栏 <-> rail 反复切换及搜索展开后出现 React 节点顺序错乱、按钮重复挂载或折叠后 `[data-sidebar-list-area]` 未隐藏，或实包 E2E `bots-m3-flow.ts` 触发异常，则假设 1 证伪。
2. 若 `group-chat-ui.e2e.test.js`、`bot-team-ui.e2e.test.js` 或 Desktop Golden E2E `04`–`09` 中出现折叠 `Bots` 未联动隐藏 `群聊`、弹窗随面板收起被卸载、或群聊激活行误伤 Bot 列表状态断言，则假设 2 证伪。

## 旧标准变更

- `app/dsh-desktop-next/e2e/support/bots-m3-flow.ts` :: `*`
  - 原断言：第 645 行 `document.querySelectorAll('.omx-bots-tree .omx-bot-session[aria-current="page"]')` 默认 `.omx-groups-tree` 位于 `.omx-bots-tree` 之外，认为选中群聊时 `.omx-bots-tree` 下不应出现任何 `aria-current="page"` 行。
  - 必须改的理由：`群聊` 已按一级结构收敛需求移入 `.omx-bots-tree` 内部，选中群聊行时 `.omx-groups-tree .omx-bot-session[aria-current="page"]` 同时位于 `.omx-bots-tree` 子树中。
  - 新期望证据：`activeBots` 查询显式过滤 `!el.closest('.omx-groups-tree')` 以验证非群聊 Bot 行已清除 `aria-current="page"`，同时新增断言 `botsTree.contains(groupsTree) === true`，并实测点击 `Bots` 折叠联动隐藏 `群聊`、点击「项目」折叠隐藏工作区列表、以及折叠状态下点搜索自动展开「项目」。
