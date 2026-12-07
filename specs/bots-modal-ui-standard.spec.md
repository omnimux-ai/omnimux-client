# OmniMux Bots 弹窗与团队记忆 UI 标准化（Issue #728）

## 目标与根因

解决桌面端 `omnimux-bots` 弹窗（以「团队设置 → 团队记忆」为典型）存在的宽度塌缩、冗余页脚、作用域混淆及嵌套卡片堆叠问题：

1. **`dsh-ui-kit` `ModalDialog` 优先级与无头模式留白问题**：宿主 `@deepseek-ai/dsh-client-ui-primitives` `Modal.module.css` 以单类 `.dialog` 声明 `width: min(380px, 100%); padding: 0 0 24px; gap: 20px;`，在桌面端样式加载顺序下覆盖 `dsh-ui-kit` `Dialog.module.css`（导致 `md` / `lg` 弹窗一律塌缩到 `380px`，且传 `titleIcon` 的无头弹窗叠加冗余底部留白）；同时 `SearchField.module.css` `.stretch` 未清除 `max-width: 260px`。
2. **「团队设置」`TeamSettingsDialog` 与 `MemoryPanel` 信息架构与作用域缺陷**：非表单设置的 `TeamSettingsDialog` 底部渲染刺眼白色 `primary` 「关闭」按钮；「团队记忆」页签未隔离团队作用域，导致特定 Bot 的个人 `own` 记忆顶占首位并默认写入个人作用域；工具栏、输入区、卡片存在多重嵌套边框（card-ception）及双 `primary` 主按钮竞争。
3. **同族弹窗视觉不一致**：`BotFormModal` 与 `GroupFormModal` 在 380px 下被迫退化为单列并造成色板/头像孤儿换行；`SectionFormModal` 与 `CreateDialog` 按钮留在表单体内而非弹窗标准页脚；`TaskReportModal` 的「关闭」误用 `primary` 强调态。

## 改动范围

- `plugins/packages/dsh-ui-kit`：
  - `src/dialog/Dialog.module.css` 与 `Dialog.tsx`：升级 `.dialog.dialog` / `.dialog.sm` / `.dialog.lg` / `.dialog.headlessDialog` 双类选择器权重，清除无头 `titleIcon` 弹窗冗余留白并保持既有 `.iconFooter` / `.description` 契约；
  - `src/search/SearchField.module.css`：`.stretch` 增加 `max-width: none`；
  - `src/ux-overhaul.test.js` 与 `src/search/SearchField.test.js`：新增回归测试。
- `plugins/plugins/omnimux-bots`：
  - `src/client/locales.js`：补充 `memEmptyTeamDesc` 中英双语空状态说明；
  - `src/client/TeamSettingsDialog.jsx`：升级 `size="lg"`（`.omx-team-settings-dialog`，`680px`）与固定顶部页签区 `.omx-team-settings-tabs`，移除底部冗余 `primary` 「关闭」按钮及「隐私保护」重复说明与分隔线，向 `MemoryPanel` 传递 `teamOnly`；
  - `src/client/MemoryPanel.jsx`：支持 `teamOnly` 作用域严格过滤（条目、自动摘要判定、写入/整理提交、变更记录、团队空态提示，隐藏写入范围选择器），拍扁嵌套卡片为细线分区列表，三列限制网格排版，提问发送按钮降级为 `outline`；
  - `src/client/commands.jsx`：`BotFormModal` / `GroupFormModal` 升级为 `560px`（`.omx-bot-form-dialog`）与 `outline` 取消按钮；`SectionFormModal` / `CreateDialog` 统一迁入弹窗 `footer` 插槽；`TaskReportModal`「关闭」降级为 `outline`；
  - `src/client/styles.css`：对齐高权重尺寸规则（纯 `--dsw-*` 语义 Token、零 `!important`、零裸色）与 `480px` 窄屏响应式布局；
  - `src/client/bot-team-ui.e2e.test.js`：新增弹窗标准与 `teamOnly` 隔离回归测试。
- `ui-demo/bots-modal-ui-standard-demo.html`：亮暗双主题、1440px/390px 改造前后高保真 HTML 对比演示。

## 验证计划

- `corepack pnpm --dir plugins --filter dsh-ui-kit check`
- `corepack pnpm --dir plugins --filter omnimux-bots test`、`omnimux-assets test`、`omnimux-market test`、`omnimux-workflow test`
- `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check` 及 `plugins` 全部静态校验门禁（Token / Slot / Tool / Boundary / PluginLoad / Stage / License / CopyLint / Spec 变更声明检查）
- `cd app && corepack yarn typecheck && corepack yarn workspace dsh-desktop-next build && corepack yarn workspace dsh-desktop-next test && corepack yarn workspace dsh-desktop-next verify:frontend`
- 桌面 Golden E2E（`04`–`09` 中文 + `09` 英文）及无污染 Clean-HEAD arm64 `dist:mac-smoke` 打包端到端与实机截图验收。

## 旧标准变更

- `app/dsh-desktop-next/e2e/support/bots-m5-flow.ts` :: *
  - 原断言：测试末尾通过文本选择器 `button` (`关闭` / `Close`) 点击 `TeamSettingsDialog` 底部主按钮关闭弹窗，且未校验 `TeamSettingsDialog` 桌面实机渲染宽度。
  - 必须改的理由：`TeamSettingsDialog` 作为非表单设置弹窗，已按单主按钮与桌面设置弹窗标准移除底部冗余的亮白 `primary`「关闭」页脚按钮，统一通过右上角关闭图标（`aria-label="关闭"` / `aria-label="Close"`）或 `Esc` 关闭；同时需在 1440px 下断言其真实宽度 `>= 600` 以防止宿主 `.dialog` 覆盖回 380px 的问题复发。
  - 新期望证据：关闭操作改为点击 `teamDialog.locator('button[aria-label="关闭"], button[aria-label="Close"]').first()`，并在 1440x900 亮暗双主题巡检中显式断言 `desktopRect.width >= 600`，同时保留 `390x844` 窄屏无溢出与零 Toast 全部既有断言。
- `app/dsh-desktop-next/e2e/support/bots-m6-flow.ts` :: *
  - 原断言：M6 流程三处（初始检测、深链本地智能体标签页、重启清理后）均通过文本 `关闭` / `Close` 点击 `TeamSettingsDialog` 页脚按钮关闭弹窗，且未在 1440px 校验对话框真实宽度。
  - 必须改的理由：`TeamSettingsDialog` 已移除冗余页脚「关闭」按钮，且须守卫 1440px 实机宽度不受宿主 380px 规则覆盖。
  - 新期望证据：三处关闭全部更新为 `button[aria-label="关闭"], button[aria-label="Close"]`，并在 `m6-local-agents-{theme}-1440` 检查点显式断言 `desktopRect.width >= 600`，其余本地 CLI 检测、Profile/ACP 增删与 `390x844` 窄屏断言保持不变。

## 回归验证

### ModalDialog 双类名权重与无头模式间距覆盖宿主 Modal.module.css 失效
- 输入范围：`ModalDialog` 的 `sm` / `md` / `lg` 宽度变体，以及传入 `titleIcon` 触发无头模式（`headlessDialog`）并与宿主 `@deepseek-ai/dsh-client-ui-primitives` `Modal.module.css` 同载时的布局样式组合。
- 性质：`dsh-ui-kit` `Dialog.module.css` 与 `Dialog.tsx` 须通过双类名选择器（`.dialog.dialog`、`.dialog.sm`、`.dialog.lg`、`.dialog.headlessDialog`）在 CSS 层级上稳定高于宿主 `.dialog`（480px / 380px / 640px 宽度及清除宿主 `padding` / `gap`），避免被宿主 380px 默认宽度覆盖。
- 属性用例：`plugins/packages/dsh-ui-kit/src/ux-overhaul.test.js`
- 撤回后失败：临时将 `Dialog.module.css` 还原至 `origin/main` 后执行 `node --test plugins/packages/dsh-ui-kit/src/ux-overhaul.test.js plugins/packages/dsh-ui-kit/src/search/SearchField.test.js`，15 项用例中 `ux-overhaul.test.js:210:3` 抛出 `AssertionError [ERR_ASSERTION]`（未匹配 `/\.dialog\.dialog\s*\{[^}]*width:\s*min\(480px,\s*100%\)/s`）。
- 恢复后通过：恢复 `Dialog.module.css` 后执行 `corepack pnpm --dir plugins --filter dsh-ui-kit check`，`tsc --noEmit`、3 份 tsdown 构建及全部 142 项测试（32 个测试套件）0 失败通过。

### SearchField 伸展模式被根选择器 max-width 260px 截断
- 输入范围：开启 `stretch` 属性的 `SearchField` 组件放在宽弹窗工具栏（如 `680px` 团队设置对话框）时的样式规则组合。
- 性质：`.stretch` 修饰类必须在父容器宽于 260px 时解除 `.root` 默认 `max-width: 260px` 上限（设置 `max-width: none;` 并配合 `flex: 1 1 200px`），使搜索框完整填满工具栏可用空间。
- 属性用例：`plugins/packages/dsh-ui-kit/src/search/SearchField.test.js`
- 撤回后失败：临时将 `SearchField.module.css` 还原至 `origin/main` 后执行 `node --test plugins/packages/dsh-ui-kit/src/ux-overhaul.test.js plugins/packages/dsh-ui-kit/src/search/SearchField.test.js`，`SearchField.test.js:41:12` 抛出 `ERR_ASSERTION`（`.stretch` 规则未匹配 `max-width: none;`）。
- 恢复后通过：恢复补丁并执行 `corepack pnpm --dir plugins --filter dsh-ui-kit check`，`SearchField.test.js` 及全量 142 项单测通过；HTML 演示 1440px 实测 `SearchField` 宽度展开至 552px。

### TeamSettingsDialog 团队记忆范围、多余页脚与兄弟表单弹窗结构未标准化
- 输入范围：`TeamSettingsDialog`（`privacy` / `local_agents` / `team_memory` 三标签）、`MemoryPanel`（`teamOnly` 锁定模式与全量模式）以及 `BotFormModal` / `GroupFormModal` / `SectionFormModal` / `CreateDialog` / `TaskReportModal`。
- 性质：`TeamSettingsDialog` 固定采用 `lg` 宽度（`680px`）与顶部置顶下划线标签页、移除冗余「关闭」主按钮与说明分割线、并将「团队记忆」标签锁定在 `team` 范围；兄弟确认弹窗统一挂载 `ModalDialog` `footer` 与 `outline` 取消按钮。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`
- 撤回后失败：临时将 `TeamSettingsDialog.jsx`、`MemoryPanel.jsx` 与 `commands.jsx` 还原至 `origin/main` 后执行 `node --test --test-name-pattern="Modal UI standard" plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`，1 项用例失败（`bot-team-ui.e2e.test.js:4255:10` 抛出 `AssertionError [ERR_ASSERTION]: assert.ok(tsDialog)`）。
- 恢复后通过：恢复全部实现后重新运行 `Modal UI standard (#728)` 用例（1 项通过、0 失败）及 `corepack pnpm --dir plugins --filter omnimux-bots build && test`，320 项测试全部 0 失败通过。

