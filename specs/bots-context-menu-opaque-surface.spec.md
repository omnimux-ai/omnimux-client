# 右键菜单、级联子菜单与 L2 浮层不透明实底修复（#1603）

## 问题描述

在未设置 `html[data-platform='darwin']` 的环境（Web、Windows、Linux 及隔离浏览器验收）中，上游 DSH `design-platform.css` 将 `--dsw-specific-menu` 解析为 `--dsw-menu-surface-fill`（浅色 `rgba(252, 253, 254, 0.7)`、深色 `rgba(48, 49, 54, 0.64)`），并预期浮层叠加 `backdrop-filter: var(--dsw-menu-backdrop-filter)`；即使在 macOS 桌面壳中也仍为 `0.94` 半透明。

OmniMux `DESIGN.md` §4.2 与 `guard-no-transparent-popover.mjs` 严禁在 L2 菜单和浮层上使用 `backdrop-filter`。由于 `--dsw-specific-menu` 本身已有定义，`background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))` 永远不会落到不透明回退，导致右键菜单、级联子菜单及同插件内其余 L2 浮层直接透出底层文字与卡片。

## 改动范围

- `plugins/plugins/omnimux-bots/src/client/styles.css`：将全文件 20 处 `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))`（覆盖 `.omx-bot-options-menu`、`.omx-task-popover`、`.omx-bot-create-menu`、`.omx-mention-popover`、`.omx-mem-move-menu`、`.omx-attention-popover`、`.omx-waiting-popover`、`.omx-bot-hover-popover`、`.omx-bot-context-menu`、`.omx-bot-context-submenu`、`.omx-bot-ctx-swatch[aria-pressed='true']`、`.omx-bot-toast`、`.omx-perm-menu`、`.omx-room-members-popover`、`.omx-reply-picker-popover`、`.omx-bot-hero-avatar-badge`、`.omx-avatar-popover` 的背景与 `--omx-swatch-ring-gap`、`.omx-agent-brand-profile-dot`、`.omx-agent-picker-popover`、`.omx-project-popover`）统一切换为 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`。
- 更新以下 6 条锁定旧令牌 `--dsw-specific-menu` 的存量测试断言，对齐新的不透明层级令牌 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`。
- 在 `plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js` 新增基于真实非 `darwin` 半透明令牌（浅色 `0.7` / 深色 `0.64`）的 Chromium 几何与颜色探针回归测试。

## 旧标准变更

以下 6 条既有测试用例此前将 `--dsw-specific-menu` 钉为期望写法，因该令牌在非 `darwin` 宿主环境下实为 `0.64`/`0.7` 半透明且 L2 禁用 `backdrop-filter`，现统一收紧为 `100%` 不透明的 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`：

- `plugins/plugins/omnimux-bots/src/client/apple-hig-wave1.e2e.test.js` :: `Wave 1: styles.css and locales enforce DESIGN.md v3.0 material, corner-shape, hit areas, focus rings, and zero middots`
- `plugins/plugins/omnimux-bots/src/client/apple-hig-wave2.e2e.test.js` :: `Wave 2: styles.css and locales.js invariants (no bare colors, no transition: all, no middot, paired keys)`
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `TaskHeaderBar and TaskActionDock render nothing for project sessions, portal popover to body, handle sendTask/stopTask/report pagination, fg-handoff, paused/approvals, and readOnly`
- `plugins/plugins/omnimux-bots/src/client/bots-ui-chat-interaction.e2e.test.js` :: `PR 2: popovers, styles.css, SPDX, and paired locales stay compliant with DESIGN.md v3.0`
- `plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js` :: `M4 GroupDrawer MemoryPanel handles group add/history-undo, 390px narrow drawer, readOnly, and memory errors`
- `plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js` :: `SectionFormModal polish: headless icon chrome, autofocus, create/rename, en locale, 40px non-overlapping swatches, and no-color slash (#1584)`

## 回归验证

### 右键菜单、级联子菜单与 L2 浮层不透明实底修复

- 输入范围：`plugins/plugins/omnimux-bots/src/client/styles.css` 中全部 20 处原 `--dsw-specific-menu` 声明（覆盖右键主菜单、级联子菜单、侧边栏选项菜单、创建菜单、任务/提及/移动/待处理/等待/悬停浮层、Toast、权限菜单、群成员与回复选择器、头像角标及其描边回退、头像弹层背景及 `--omx-swatch-ring-gap`、品牌圆点、Agent 选择器、项目选择器及激活色块内环）；测试环境注入真实上游非 `darwin` 半透明 `--dsw-specific-menu`（浅色 `rgba(252, 253, 254, 0.7)`、深色 `rgba(48, 49, 54, 0.64)`）与 `--dsw-alias-bg-layer-2`（浅色 `rgb(255, 255, 255)`、深色 `rgb(44, 44, 46)`），覆盖亮暗双主题（注：`runStyleDomProbe` 固定 `1600px` 宽度渲染，颜色规则无视口媒体查询差异）。
- 性质：`styles.css` 不含任何 `--dsw-specific-menu` 与 `backdrop-filter` 引用；全部 18 类 L2 浮层表面在亮暗双主题下均解析为完全不透明的 `rgb(44, 44, 46)`（深色）与 `rgb(255, 255, 255)`（浅色），`alpha === 1` 且 `backdropFilter === 'none'`；右键菜单激活色块内环、头像弹层激活色块内环（`--omx-swatch-ring-gap`）与品牌圆点描边均匹配不透明图层底色且不带 `0.64`/`0.7` 透明度；菜单常规项文字对比度 `>= 10:1`（危险项红字对比度 `>= 4.0:1`，注明上游深色错误红字在 `rgb(44, 44, 46)` 上实测 `4.24:1`）。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`
- 撤回后失败：临时撤回 `plugins/plugins/omnimux-bots/src/client/styles.css` 至基准提交 `18b79d5bdec4` 后执行 `node --test --test-name-pattern "translucent non-darwin" plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`，返回退出码 1（首条断言拦截：`AssertionError [ERR_ASSERTION]: styles.css must not reference translucent --dsw-specific-menu`）。
- 恢复后通过：恢复改动后执行同一命令返回退出码 0（1/1 pass），完整文件 `sidebar-pinned-orca-align.e2e.test.js` 6/6 pass，`omnimux-bots` 全量测试 1024/1024 pass（0 fail, 0 skip）；`verify:dsw-tokens`、`guard:popover`、`test:ui` 均为 0 阻断项。

兄弟路径排查：`omnimux-bots/src/client/styles.css` 全文件 20 处 `--dsw-specific-menu` 已清零并统一为 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`，与同文件既有的 `.omx-worker-dock-popover`、`ModalDialog` 及 `Drawer` 保持一致；隔离真机实测确认暗色 `#303136a3` 与浅色 `#fcfdfeb3` 宿主半透明变量条件下，Bot 右键菜单、级联子菜单、分组菜单色板、创建菜单与选项菜单均保持 `alpha === 1` 且 `backdropFilter === 'none'`。

## 免调研声明

本次改动为单插件（`omnimux-bots`）浮层表面令牌缺陷修复，仅将受影响的 L2 浮层统一切换至仓库与同插件已广泛采用的宿主不透明层级令牌 `--dsw-alias-bg-layer-2`（回退 `--dsw-alias-bg-base`），与 `.omx-worker-dock-popover`、`ModalDialog` 及 `Drawer` 保持一致，不引入新依赖、新协议或跨模块架构变更，因此豁免开源对标调研。
