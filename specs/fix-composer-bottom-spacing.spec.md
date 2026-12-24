# 对齐输入框底部间距与左右侧留白（Issue #1185）

- **关联 Issue**：`omnimux-ai/omnimux-client#1185`
- **影响范围**：`plugins/plugins/omnimux`

## 背景与根因

用户反馈分栏活跃会话输入框底部留白明显大于左右两侧。排查上游只读子模块 `app/deepseek-harness/packages/client/ui-conversation/src/client/skeleton/InputBar.module.css` 与本仓样式后确认三层原因：

1. 上游 `InputBar` 的 `.root` 默认声明 `padding: 0 var(--dsh-composer-side-clearance) 4px;`（`.hero` 为 `padding: 0 var(--dsh-composer-side-clearance);`，即底部为 `0`）。
2. 上游 `<div className={css.dock} data-composer-dock>` 声明了 `padding-top: 4px;`，且在 `.root:not(.hero) > .dock` 中强制预留 `min-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px));`。OmniMux 在 `plugins/plugins/omnimux/src/client/styles.js`（`HUB_CSS`）隐藏了其中的 `StatsPills` 与 `ContextMeter`，但未收起 `[data-composer-dock]` 自身，导致该空容器继续占据 `26px`（`22px + 4px`），叠加 `.root` 的 `4px` 后实际底部留白达 **`30px` CSS**（2x Retina 截图实测 `60px` 物理像素），显著大于左右 `--dsh-composer-side-clearance`（分栏紧凑态 `12px`、全屏 `16px`、嵌入态 `8px`）。
3. 在分栏紧凑态 / 右栏开启 / 窄屏 Hero 态下，`.hero`、`[data-composer-seat]` 与 `[class*="composerHero"]` 的 `padding-bottom` 均为 `0`，输入框卡片直接贴底；而在无引导页的全屏 Hero 态下，`composer-compact.js` 对 `[data-phase='hero'] [class*="composerHero"]` 额外写了 `padding-bottom: 8px`，与统一的底部留白规则叠加会产生双重间距。

## 真实运行时 DOM 与方案

运行时 DOM 层次为：

`[data-phase]`（会话根，含可选 `[data-omnimux-starter-host]` / `[data-omnimux-dock-open]`）→ `[data-composer-seat]` → `[class*="composerStack"]`（Hero 时含 `[class*="composerHero"]`）→ `InputBar` `.root`（`div:has(> [data-composer-card])`）→ `[data-composer-card]` + `<div class="...dock" data-composer-dock>`。

仅在 `plugins/plugins/omnimux/src/client/composer-compact.js`（`COMPOSER_COMPACT_CSS`）做叠加修正，不修改只读上游子模块 `app/deepseek-harness`，也不改动 `HUB_CSS` 中既有 `ContextMeter` / `StatsLine` 防御隐藏规则：

1. 收起已被 OmniMux 隐藏内容后留空的 `[data-composer-seat] [data-composer-dock]`（`display: none !important`），消除 `26px` 空白占位。
2. 对 `[data-composer-seat] div:has(> [data-composer-card])` 统一设置 `padding-bottom: var(--dsh-composer-side-clearance, 16px) !important`，使活跃会话、无引导页 Hero 与嵌入态底部留白分别对齐左右 `12px` / `16px` / `8px`。
3. 宽屏欢迎页（`[data-omnimux-starter-host]` 展示下方引导卡片）以及吸底停靠态（`[data-omnimux-dock-open]`）的输入框不贴底，保留 `padding-bottom: 0 !important`。
4. 在分栏紧凑态、右栏开启非全屏态与 `short`/`icon` 密度下（且非 `[data-omnimux-dock-open]`），对 `[data-omnimux-starter-host]:not([data-omnimux-dock-open]) [data-composer-seat] div:has(> [data-composer-card])` 恢复 `padding-bottom: var(--dsh-composer-side-clearance, 16px) !important`（选择器成对覆盖 `.dshDesktopFrame` 与 `[class*="frame"]`，并沿用 `data-omnimux-rightbar-open="true"` 作用域）。
5. 将 `[data-phase='hero'] [class*="composerHero"]` 的 `padding-bottom: 8px;` 改为 `padding-bottom: 0;`，避免无引导页 Hero 叠加双重底部间距。

### 兄弟路径排查

- `plugins/plugins/omnimux-bots/src/client/styles.css`：`.omx-room-composer` 不含 `[data-composer-dock]`，自身底部间距已为 `12px`，无同类空占位问题，无需改动。
- `plugins/packages/client-shared/src/session-guide/styles.js`：保留 `[data-composer-seat]` 与 `[class*="composerHero"]` 的 `padding-bottom: 0 !important` 契约，避免破坏 `split-native-geometry.e2e.test.js`。
- `[data-omnimux-starter-host][data-omnimux-dock-open]`：吸底悬浮态使用 `position: fixed` 与 `--omnimux-dock-bottom`，本次显式豁免 `InputBar` `.root` 的底部内边距，避免影响底座垫高计算。

## 假设

1. 将 `[data-composer-seat] [data-composer-dock]` 设为 `display: none !important` 并由 `InputBar` `.root`（`div:has(> [data-composer-card])`）承载 `padding-bottom: var(--dsh-composer-side-clearance, 16px) !important` 后，活跃会话与分栏 Hero 的底部间距会精确等于左右侧留白（分栏 `12px`、全屏 `16px`、嵌入 `8px`）。
2. 在 `[data-phase='hero'] [class*="composerHero"]` 清零 `padding-bottom: 8px` 后，无引导页全屏 Hero 的底部留白恰好为 `16px`，不会出现 `24px` 双重间距。
3. 宽屏欢迎页 `[data-omnimux-starter-host]` 与吸底态 `[data-omnimux-dock-open]` 的 `InputBar` `.root` 保持 `padding-bottom: 0`，不会在引导卡片上方增加额外留白，也不会干扰 `composer-side-margin-qa` 与 `split-native-geometry` 契约。

## 证伪方式

1. 在无头 Chromium 端到端测试 `plugins/plugins/omnimux/src/client/composer-bottom-spacing.e2e.test.js` 中，加载真实 `COMPOSER_COMPACT_CSS`、`HUB_CSS` 与 `GUIDE_CSS` 并还原上游 `ConversationRoot` + `InputBar` CSS 与 `content-box` 盒模型，逐项核验 8 种场景（活跃分栏深浅双主题、活跃全屏宽/窄屏、活跃嵌入态、分栏引导 Hero、全屏引导 Hero、全屏无引导 Hero、吸底停靠态、`content-box` 重置容器）的计算间距。任一场景的 `bottomGap` 偏离预期超过 `1px` 或 `[data-composer-dock]` 未收起即证伪当前方案。
2. 在同一测试文件上执行双向证伪：临时撤回 `plugins/plugins/omnimux/src/client/composer-compact.js` 到 `origin/main` 后重跑必须出现业务断言失败（证明用例捕获原始 `30px` 留白缺陷），恢复修复后重跑全部通过。

## 回归验证

### 输入框底部空 dock 残留与留白未对齐

- 输入范围：活跃分栏（深/浅双主题，`520px` 列宽）、活跃全屏（`1440px` 宽屏与 `390px` 窄屏）、活跃嵌入态（`420px`）、分栏引导页 Hero（`360px`）、宽屏引导页 Hero（`1440px`）、无引导页全屏 Hero（`1440px`）、吸底停靠态（`[data-omnimux-dock-open]`，`short` 密度）以及显式 `content-box` 重置容器（分栏与 `390px` 窄屏），均加载真实 `COMPOSER_COMPACT_CSS`、`HUB_CSS`、`GUIDE_CSS` 并还原上游 `ConversationRoot` 与 `InputBar` 布局样式。
- 性质：`[data-composer-seat] [data-composer-dock]` 必须收起（`display: none` 且高度为 `0`）；活跃分栏 `bottomGap` 约 `12px` 且与左右侧一致；活跃全屏宽/窄屏 `bottomGap` 约 `16px`（窄屏左/右/底均约 `16px`）；活跃嵌入态 `InputBar` 根容器左/右/底内边距均为 `8px` 且 `bottomGap` 约 `8px`（左右对称）；分栏引导页 Hero 左/右/底均约 `16px`；宽屏引导页 Hero 与吸底停靠态 `InputBar` 根容器 `paddingBottom` 保持 `0px`；无引导页全屏 Hero 的 `composerHero` `paddingBottom` 为 `0px` 且 `bottomGap` 约 `16px`；显式 `content-box` 重置容器下同样成立。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-bottom-spacing.e2e.test.js`
- 撤回后失败：临时撤回 `plugins/plugins/omnimux/src/client/composer-compact.js` 修复后运行 `node --test plugins/plugins/omnimux/src/client/composer-bottom-spacing.e2e.test.js`，退出码 `1`，`0` 通过 `1` 失败，业务断言报 `split-compact dark: dock must be collapsed ('flex' !== 'none')`。
- 恢复后通过：恢复修改后运行同一命令退出码 `0`，`1/1` 用例全部通过。
