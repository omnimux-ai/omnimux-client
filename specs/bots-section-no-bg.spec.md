# 移除左侧 Bots 分组容器静止态底色与内缩边距

- 关联契约：[DESIGN.md](../DESIGN.md)
- 交互演示：[bots-section-no-bg-demo.html](../ui-demo/bots-section-no-bg-demo.html)

## 假设

将 `.omx-bot-section-block` 的静止态背景改为 `transparent` 并移除左右内缩 `padding: 3px` 及着色变体的 `background: color-mix(...)`（同时将分组头悬停态统一复用中性 `--dsw-alias-interactive-bg-hover`），可在保留分组标题左侧彩色圆点（`.omx-bot-section-dot`）与拖拽落点高亮（`[data-drop-position]`）的前提下，消除整块分组底色框并让分组内 Bot 与 `Bots` 标题保持齐平左对齐。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux-bots test`、`verify:dsw-tokens`、`guard:popover`、`test:ui` 或 `corepack pnpm prepush:check` 任一失败（含未分类 skip），则假设不成立。
2. 若真实 Chromium 探针在亮/暗双主题、`240px`/`220px`/`358px` 宽度下检测到着色或无色分组的静止背景非透明、存在左右内缩边距、彩色圆点丢失或头像与 `Bots` 标题左齐偏差超过 `1.5px`，则假设不成立。

## 回归验证

### 分组容器静止态透明背景与齐平左对齐

- 输入范围：着色分组（`color: 'blue'`）、无色分组、展开态与折叠态分组、暗/亮双主题及 `240px`/`220px`/`358px` 侧栏宽度。
- 性质：`.omx-bot-section-block` 在静止态无额外底色（计算 `backgroundColor` alpha 为 `0`）且左右内边距为 `0px`，分组内 Bot 头像与 `Bots` 标题保持左对齐；着色分组的 `.omx-bot-section-dot` 继续保留可见彩色填充，分组头悬停复用中性 `--dsw-alias-interactive-bg-hover`，拖拽态 `[data-drop-position]` 高亮规则不受影响。
- 兄弟路径排查：已核查着色分组、无色分组、折叠态分组（`[data-collapsed='true']`）、分组头悬停规则以及拖拽态 `[data-drop-position='before'|'after'|'inside']` 规则。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-1to1-align.e2e.test.js`
- 撤回后失败：（1）将 `.omx-bot-section-block` 临时恢复为 `padding: 3px; background: var(--dsw-alias-bg-module-platform);` 后运行 `node --test --test-name-pattern="real Chromium" plugins/plugins/omnimux-bots/src/client/sidebar-1to1-align.e2e.test.js` → exit `1`（`AssertionError: dark240: avatar/header left delta 4`）；（2）仅恢复 `.omx-bot-section-block[data-color] { background: color-mix(in srgb, var(--omnimux-bots-tint, var(--dsw-alias-bg-module-platform)) 10%, transparent); }` 后运行同一命令 → exit `1`（`AssertionError: dark240: colored section must have transparent resting background (got "color(srgb 0.159416 0.477731 0.897054 / 0.1)")`）。
- 恢复后通过：移除上述回退规则后重跑同一命令 → exit `0`（全部通过）。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `styles.css uses allowlisted dsw tokens, zero middle dots, zero bare hex/rgba, and zero backdrop-filter`
  - 原断言：`assert.match(css, /\.omx-bot-section-block\[data-color\]\s*\{/)`。
  - 变更理由：按产品要求移除分组容器静止态底色框与着色背景规则，仅保留 `.omx-bot-section-dot` 彩色圆点与拖拽反馈。
  - 新期望证据：断言 `.omx-bot-section-block` 使用 `background: transparent` 且不再存在任何 `.omx-bot-section-block[data-color...]` 选择器规则。
