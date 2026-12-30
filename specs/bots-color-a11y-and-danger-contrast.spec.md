# Bot 配色辅助文案本地化与暗色删除项红字对比度提升（#1667）

## 问题描述

1. `BotAvatarPopover` 与 `BotInspector` 设置页的 19 色主题色选择器仅将原始英文色值键（如 `deepseek`、`charcoal`、`graphite`）直接传入 `aria-label`，且缺少 `title` 与当前选中色名称回显，未与 `SectionFormModal` 对齐。
2. 在暗色主题 L2 浮层（`--dsw-alias-bg-layer-2`，实值 `rgb(44, 44, 46)`）上，右键菜单删除项与权限菜单危险态直接消费上游 `--dsw-alias-state-error-primary`（`rgb(242, 90, 90)`），静止对比度约 `4.24:1`，悬停态更低（约 `3.53:1`）；浅色主题上游 `rgb(236, 19, 19)` 在白底上为 `4.4976:1`，悬停态约 `4.15:1`，均低于 WCAG AA 正文标准 `4.5:1`。

## 改动范围

- `plugins/plugins/omnimux-bots/src/client/locales/core.js`：保留既有 6 个颜色键，补齐其余 14 个 `DEFAULT_BOT_COLORS` 对应的中英文名称。
- `plugins/plugins/omnimux-bots/src/client/a11y-helpers.js`：导出 `BOT_COLOR_KEYS` 与 `resolveBotColorLabel(swatch, t)`（使用 `Object.hasOwn` 防止原型键误匹配），统一解析色块展示与无障碍标签。
- `plugins/plugins/omnimux-bots/src/client/BotAvatarPopover.jsx` 与 `plugins/plugins/omnimux-bots/src/client/inspector.jsx`：复用 `.omx-bot-section-color-head` 与 `.omx-bot-section-color-value` 展示当前选中色名称，并为全部 19 枚色块补充本地化 `aria-label` 与 `title`。
- `plugins/plugins/omnimux-bots/src/client/styles.css`：仅使用允许列表中的 `--dsw-*` 变量通过 `color-mix()` 提升 L2 菜单危险项（`.omx-bot-ctx-danger` 及悬停/聚焦态）与权限菜单危险态前景对比度（并为未选中的权限危险项悬停/聚焦补齐 `--dsw-alias-interactive-bg-hover-danger` 背景，以及限定 `.omx-perm-item[data-danger='true']:not([data-selected='true']) .omx-perm-item-name` 避免覆盖选中态 `--omnimux-accent-on-container`）：暗色使用 `72% --dsw-alias-state-error-primary + 28% --dsw-static-red-100`（`4.24:1` → `5.51:1` 静止、`3.53:1` → `4.58:1` 悬停），浅色使用 `85% --dsw-alias-state-error-primary + 15% --dsw-static-red-900`（`4.4976:1` → `5.33:1` 静止、`4.15:1` → `4.91:1` 悬停）。
- `plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`：将 `#1603` 探针危险项对比度门槛收紧至 `>= 4.5:1`（覆盖静止、悬停/聚焦与权限菜单危险前景，兼容 Chromium `color(srgb ...)` 返回值），并新增 19 色中英文标签、tooltip、读屏文案与选中回显回归测试。

## 回归验证

### 配色辅助文案本地化与暗色危险项红字对比度

- 输入范围：全部 19 个 `DEFAULT_BOT_COLORS` 色值在中英文 `BotAvatarPopover`（打开态并切换至 `cobalt`）与 `BotInspector`（设置页）下的渲染输出；以及右键菜单删除项、权限菜单危险分组标题与危险项在亮暗双主题、`--dsw-alias-bg-layer-2` 与 `--dsw-alias-interactive-bg-hover-danger` 叠加底色上的计算样式。
- 性质：`BOT_COLOR_KEYS` 完整覆盖 19 色且中英文标签各 19 项唯一（中文不含 ASCII 字母与中点），`aria-label`、`title` 与 `.omx-bot-section-color-value` 均输出本地化名称并随选择更新；亮暗双主题下菜单危险项静止、聚焦/悬停及权限菜单危险前景对比度均 `>= 4.5:1`。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`
- 撤回后失败：撤回 `plugins/plugins/omnimux-bots/src/client/styles.css` 至 `27144eafd` 后执行 `node --test --test-name-pattern "#1603" plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js` 返回退出码 1（`AssertionError [ERR_ASSERTION]: styles.css must define light hover/focus-visible rule for danger context menu item`）；撤回 `BotAvatarPopover.jsx` 与 `inspector.jsx` 至 `27144eafd` 后执行 `node --test --test-name-pattern "#1667" plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js` 返回退出码 1（`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: undefined !== '绿色'`）。
- 恢复后通过：恢复改动后执行 `node --test --test-name-pattern "#1603|#1667" plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`，返回退出码 0（2/2 pass）；定向 4 文件测试 26/26 pass；隔离完整应用实测 5/5 pass（暗色静止 `5.51:1`、悬停 `4.58:1`，浅色静止 `5.33:1`、悬停 `4.91:1`，19 色中文读屏与回显 `蓝色` → `钴蓝` 全部通过，0 报错）；`omnimux-bots` 全量单测 1039/1040 首次通过，`wave3-ui.e2e.test.js` 因并发争用超时，单独复跑 1/1 pass（1.1s）；`verify:dsw-tokens`（0 未定义）、`guard:popover`（2635 文件 0 阻断）、`test:ui`（734 文件 0 违规，仅存量 2 条 `omnimux-influencer` `UI08` 告警）。

兄弟路径排查：`SectionFormModal` 与 `SidebarContextMenu` 已在 #1584/#1586 完成 5 色分组色板本地化；本次补齐 `BotAvatarPopover` 与 `BotInspector` 全部 19 色，并同步覆盖 L2 右键菜单与权限菜单危险态前景。

## 免调研声明

本次改动仅涉及 `omnimux-bots` 单插件内既有配色文案补齐与 WCAG AA 对比度微调，完全沿用 `SectionFormModal`（PR #1586）既有布局与 `--dsw-*` 白名单 Token 混色方案，不引入新依赖、新协议或公共契约变更，因此豁免开源对标调研。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js` :: `L2 context menu, submenu, and sibling popovers stay 100% opaque under translucent non-darwin --dsw-specific-menu (#1603)`
  - 原断言：亮暗双主题下菜单危险项对比度门槛为 `>= 4.0:1`（未覆盖悬停/聚焦态与权限菜单危险前景，且 `parseColor` 仅解析 `rgb()`/`rgba()`）。
  - 变更原因：#1667 已通过白名单 `--dsw-*` 混色将暗色与浅色 L2 菜单危险项（静止与悬停/聚焦）及权限菜单危险态对比度统一提升至 WCAG AA `>= 4.5:1`；原 `>= 4.0:1` 断言已过宽，且 `color-mix()` 在 Chromium 计算色值中返回 `color(srgb ...)` 格式，需收紧门槛并扩展覆盖。
  - 新期望证据：真实 Chromium 探针（8/8 pass）与隔离完整应用实测（5/5 pass）均满足 `>= 4.5:1`（暗色静止 `5.51:1`、悬停 `4.58:1`，浅色静止 `5.33:1`、悬停 `4.91:1`，权限菜单危险标题/文本/图标均 `>= 4.5:1`）。
