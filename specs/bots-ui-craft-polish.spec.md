# Bots UI Visual Hierarchy & Interaction Craft Polish (Wave 1 + Wave 2)

> Issue: #722

## 目标与范围

对齐桌面客户端 Bots 工作区（`omnimux-bots`）、共享选单组件（`dsh-ui-kit`）及模型目录桥接（`omnimux`）两波 UI 视觉层次、信息架构与交互体验重构，遵循系统现有 `--dsw-*` 语义 Token、极简剪影头像、M5 隐私隔离边界及「Show, Don't Tell」反馈契约。

## 关键改动

### 1. 共享组件与宿主底层能力
- **`dsh-ui-kit` `DropdownSelect`**：支持 `group` 分组、`meta` 右侧元数据、`searchText`、`searchable`（复用底层 `Menu` 搜索框与 `emptyMessage`）、`maxVisibleRows` 与 `minWidthFromAnchor`。
- **模型目录与活动摘要桥接**：
  - `omnimux-bots` 本地 CLI 适配器暴露 `isRouteInstalled(provider)` 并在 `toModelInfo` 附加 `localInstalled`。
  - `omnimux` `bot-llm-bridge` 在 `listSelectableModels()` 为本地 CLI 模型挂载真实安装态 `localInstalled`，不静态臆造就绪状态。
  - `omnimux-bots` host `buildBotActivity()` 从内存事件/任务增量构建最近活跃预览与待处理数并随快照下发，零额外磁盘 I/O。

### 2. Wave 1：P0 视觉、布局与文案修复
- 模型下拉过滤未安装本地 CLI（仅保留已绑定的失效模型供排障回显），并按「云端模型 / 本地 CLI / 已存配置」分组与搜索。
- 修正 Inspector/抽屉/表单窄栏网格 `minmax(0, 1fr)` 与输入框 `box-sizing: border-box` 溢出问题；统一 `Tabs size="sm"`；区分 `[data-color='tangerine']` 色板并补强暗黑模式下深色调色板边框对比度。
- `TaskHeaderBar` 迁入会话头 `conversation.session.header.utilities`；清理界面中点分隔符与翻译腔（「可用本地 CLI」/「PATH 中未找到本地 CLI」）。
- 群聊 `[PASS]`/`[Stopped]` 控制信号收敛为安静的内联事件行 `.omx-room-event`，零回声提示收进 `mark.omx-room-mention[data-zero-echo="true"]` 悬停提示，取消独立冗余徽标。

### 3. Wave 2：信息架构减噪与对话内结构化工具卡
- **左侧 Bot 树**：严格执行 `waitingApproval > running > failed > idle` 状态优先级；双行会话行消费 `botActivity` 预览、紧凑相对时间与紧急计数；行尾 `+` 与分区操作默认悬浮显隐并保留键盘焦点与 DOM；收起态轨道展示紧急指示点；按 `room.sectionId` 分组显示团队。
- **团队记忆共享入口**：`TeamSettingsDialog` 新增「记忆」分页托管 `MemoryPanel`。
- **表单与检查器收敛**：
  - `BotFormModal` 收纳高级配置（`effort` / `agentPreset` / `permission` / `extraDirs` / `section` / `brief`）至默认折叠的 `.omx-bot-advanced-panel`；接通 `dsh-ui-kit/native-file-picker` 原生目录选择。
  - Inspector Soul 面板支持行内读写并在后台快照刷新期间保护未保存草稿 `soulDraft`；模型/隐私乐观态跨刷新保留；移除设置分页重复危险操作按钮，收归顶部标题栏单一编辑/删除入口。
- **对话内工具卡片**：新增 `BotToolViews.jsx` 并注册至 `tool.call.toolview` keyed slot，结构化渲染团队创建卡、群聊调度与关键工具调用。

## 验证计划

- `corepack pnpm --dir plugins --filter dsh-ui-kit test`、`corepack pnpm --dir plugins --filter omnimux test`、`corepack pnpm --dir plugins/plugins/omnimux-bots test`
- `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check` 及 `plugins` 全部静态校验脚本（Token / Slot / Tool / Boundary / PluginLoad / Stage / License / CopyLint）
- `cd app && corepack yarn typecheck && corepack yarn workspace dsh-desktop-next build && corepack yarn workspace dsh-desktop-next test && corepack yarn workspace dsh-desktop-next verify:frontend`
- 桌面 Golden E2E（`04`–`09` 中文 + `09` 英文）及 arm64 `dist:mac-smoke` 打包端到端验收

## 旧标准变更

- `plugins/plugins/omnimux/src/host/bot-llm-bridge.test.js` :: `bridge + real DSH LlmRuntime lists and resolves registered local-* routes`
  - 原断言：`listSelectableModels` 返回条目仅校验 `ref`、`isLocalCli` 与 `selectable` 三个字段，mock adapter 未提供 `isRouteInstalled`。
  - 必须改的理由：Wave 1 修复本地 CLI 选单隐藏未安装终端的前提要求区分已安装与未安装本地 CLI，在 `adapter.isRouteInstalled(provider)` 与 `bot-llm-bridge.js` `listSelectableModels()` 上挂载真实安装态布尔字段 `localInstalled`。
  - 新期望证据：mock adapter 实现 `isRouteInstalled` 并在用例中同时覆盖已安装（`local-codex-cli`，`localInstalled: true`）与未安装（`local-claude-code`，`localInstalled: false`）两类路由字段透传与解析。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `custom creation modal loads catalogs, disables broken/unselectable options, handles >24KB payload via /actions, and toggles collapsible sections`
  - 原断言：默认在基础表单直接渲染 `effort` / `permission` 等高级控件并可直接读取/填写；设置分页包含重复编辑/删除按钮。
  - 必须改的理由：Wave 2 信息架构改造将 `effort` / `agentPreset` / `permission` / `extraDirs` / `section` / `brief` 收入 `.omx-bot-advanced-panel[hidden]` 折叠面板以降低基础创建弹窗认知噪音，并在 Inspector 收敛为顶部单入口编辑/删除。
  - 新期望证据：测试显式点击 `.omx-bot-advanced-toggle` 展开高级分区后再校验高级字段与分段折叠，并校验设置分页不再渲染重复操作按钮而顶部图标操作保留。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `DSH bindInjectSources strips hooks: TaskHeaderBar, TaskActionDock, and BotInspector execute all M2 HTTP actions via botsClient`
  - 原断言：假定任务头注入 `conversation.session.header.actions` 且设置页渲染编辑/删除危险按钮。
  - 必须改的理由：Wave 1 将 `TaskHeaderBar` 移至 `conversation.session.header.utilities` 避免挤压主操作区，Wave 2 移除设置页重复编辑/删除按钮。
  - 新期望证据：断言 `TaskHeaderBar` 注册于 `conversation.session.header.utilities` 且 Inspector 头部操作与全部 M2 HTTP 动作保持完整可用。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotFormModal enforces dedicated workDir, extraDirs/main disable, and never-preset filtering`
  - 原断言：打开弹窗后直接查找并填写高级区内的 `extraDirs` 与 `permission`。
  - 必须改的理由：Wave 2 将 `extraDirs` 与 `permission` 归入 `.omx-bot-advanced-panel` 折叠区。
  - 新期望证据：打开弹窗后先点击 `.omx-bot-advanced-toggle` 展开高级配置，再对专属目录、私有/主 Bot 互斥禁用及 never 预设过滤执行完整原断言。
- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `GroupChatView, MentionInput, approvals/pauses, live streaming, and all 4 GroupDrawer tabs execute full M3 lifecycle`
  - 原断言：断言群聊 `[PASS]` 独立状态徽标文本或卡片及 `.omx-room-zero-echo` 徽标元素。
  - 必须改的理由：Wave 1 将 `[PASS]` / `[Stopped]` 收敛为紧凑内联事件行 `.omx-room-event[data-room-event="pass"|"stopped"]`，并将零回声提示收进 `mark.omx-room-mention[data-zero-echo="true"]` 悬停属性。
  - 新期望证据：断言 `.omx-room-event[data-room-event="pass"]` 与 `mark.omx-room-mention[data-zero-echo="true"]` 语义属性与可读提示存在且全部 M3 审批/暂停/流式/抽屉交互完整通过。
- `app/dsh-desktop-next/e2e/support/bots-m1-flow.ts` :: `*`
  - 原断言：桌面端 E2E 直接定位创建弹窗内高级区字段并假定默认展开，且直接对 `[role="menu"]` 元素读取浮层背景色与相邻 `[data-menu-backing]`。
  - 必须改的理由：Wave 2 收纳高级字段至 `.omx-bot-advanced-panel` 折叠面板并收敛顶部交互布局；同时 Wave 1 为模型 `DropdownSelect` 启用带搜索框的 `Menu` 后，底层 UI 库将外层背板标为 `MenuSurface[data-menu-popup]` 而把 `role="menu"` 移至内层滚动区 `.searchRows`。
  - 新期望证据：桌面 E2E 先点击 `.omx-bot-advanced-toggle` 展开高级配置，并在浮层采样时定位外层 `menu.closest('[data-menu-popup], [data-menu-material]') ?? menu` 核对不透明背景与几何边界，完整通过 M1 建队与双主题/窄屏验证。
- `app/dsh-desktop-next/e2e/support/bots-m3-flow.ts` :: `*`
  - 原断言：桌面端 E2E 匹配旧版 `[PASS]` 卡片/徽标与 `.omx-room-zero-echo` 选择器。
  - 必须改的理由：Wave 1 将 `[PASS]` 与零回声交互分别收敛为 `.omx-room-event[data-room-event="pass"]` 与 `mark.omx-room-mention[data-zero-echo="true"]`。
  - 新期望证据：桌面 E2E 校验新语义 DOM 与真实群聊接力传递、零回声隔离与流式回合全部通过。
- `app/dsh-desktop-next/e2e/support/bots-m5-flow.ts` :: `*`
  - 原断言：桌面端 E2E 直接定位未折叠的 `extraDirInput` 与 `permission` 控件。
  - 必须改的理由：Wave 2 将 `extraDirs` 与 `permission` 归入 `.omx-bot-advanced-panel` 折叠区。
  - 新期望证据：桌面 E2E 先展开 `.omx-bot-advanced-toggle`，再验证 M5 隐私边界、专属工作目录与主 Bot 切换保护。
