# 分组卡片悬停文字渐隐遮罩修复（#1637）

## 问题描述

分组卡片（`.omx-bot-section-head`）在悬停、聚焦（`:focus-within`）或打开更多菜单（`[data-menu-open='true']`）时，右侧叠放的展开/收起与更多按钮（`.omx-bot-row-end-controls`，含两枚 `24px` 图标按钮及 `2px` 间距、距右边缘 `6px`，相对文字容器 `.omx-bot-row-body` 右缘共覆盖 `0..45px`）会遮挡较长的分组名称和副标题。同文件内 Bot 行已配备文字渐隐遮罩，而分组卡片缺失该规则，且触控端 `@media (hover: none) and (pointer: coarse)` 下 `[data-menu-open='true'] .omx-bot-urgent-badge` 未同步恢复可见。

## 改动范围

- `plugins/plugins/omnimux-bots/src/client/styles.css`：
  - 为 `.omx-bot-section-head:hover > .omx-bot-folder-toggle .omx-bot-row-body`、`.omx-bot-section-head:focus-within > .omx-bot-folder-toggle .omx-bot-row-body` 与 `.omx-bot-section-head[data-menu-open='true'] > .omx-bot-folder-toggle .omx-bot-row-body` 增加 `mask-image: linear-gradient(to left, transparent 48px, black 68px)` 及 `-webkit-mask-image` 前缀版本；行内重命名渲染 `.omx-bot-inline-rename-wrap`，自然排除在外。
  - 在 `@media (hover: none) and (pointer: coarse)` 中将上述三态文字遮罩重置为 `none`，并补齐 `.omx-bot-section-head[data-menu-open='true'] .omx-bot-urgent-badge` 的 `opacity: 1; pointer-events: auto;` 恢复规则。
- `plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`：新增回归测试覆盖静态规则、触控端重置、真实 Chromium 下的静止/聚焦/菜单打开三态、行内重命名排除与 `48px` 避让几何校验。

## 回归验证

### 分组卡片悬停文字渐隐遮罩修复

- 输入范围：`plugins/plugins/omnimux-bots/src/client/styles.css` 中分组卡片悬停/聚焦/菜单打开三态遮罩规则与 `@media (hover: none) and (pointer: coarse)` 触控端重置规则；测试渲染长标题（`内容创作与社媒投放全链路协作组`）分组卡片的静止态、菜单打开态（`260px` 与 `220px` 宽）、真实聚焦态（`:focus-within`）以及行内重命名聚焦态（`.omx-bot-inline-rename-wrap`）。
- 性质：Chromium 探针校验静止态 `maskImage === 'none'` 且操作按钮隐藏（`opacity === '0'`），聚焦与菜单打开态（`260px` / `220px`）按钮可见（`opacity === '1'`）并计算为 `linear-gradient(to left, rgba(0, 0, 0, 0) 48px, rgb(0, 0, 0) 68px)`，`.omx-bot-row-body` 右缘到按钮左缘距离满足 `0 < clearanceNeeded <= 48px`（隔离真机实测 `45px`），行内重命名聚焦时保持 `maskImage === 'none'`；静态 CSS 校验覆盖 `:hover` 三态规则及该侧栏 `@media (hover: none) and (pointer: coarse)` 平衡块内遮罩清零与 `[data-menu-open='true'] .omx-bot-urgent-badge` 恢复。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`
- 撤回后失败：临时撤回 `plugins/plugins/omnimux-bots/src/client/styles.css` 至基准提交 `dfee0db00bb3` 后执行 `node --test --test-name-pattern "Folder card hover" plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`，返回退出码 1（首条断言拦截：`AssertionError [ERR_ASSERTION]: folder card hover, focus-within, and menu-open must apply 48px..68px right-edge fade mask`）。
- 恢复后通过：恢复改动后执行同一命令返回退出码 0（1/1 pass），完整文件 `sidebar-pinned-orca-align.e2e.test.js` 7/7 pass，`omnimux-bots` 全量测试 1026/1026 pass（0 fail, 0 skip）；`verify:dsw-tokens`、`guard:popover`、`test:ui` 均为 0 阻断项。

兄弟路径排查：`BotRow` 已有 `30px..50px` 渐隐遮罩（仅覆盖单枚按钮）；`BotFolderCard` 右侧含两枚 `24px` 按钮共需 `45px` 净空，使用 `48px..68px` 渐隐并排除行内重命名容器 `.omx-bot-inline-rename-wrap`；隔离真机实测确认暗色悬停、暗色菜单打开（鼠标移开）与浅色悬停三态均正常生效且 `clearanceNeeded: 45px <= 48px`。

## 免调研声明

本次改动为单组件（`BotFolderCard`）CSS 文字渐隐遮罩补漏，直接沿用同文件内 Bot 行的 `mask-image` 模式，仅使用命名颜色关键字 `transparent` 与 `black`，不引入新依赖、新协议或公共契约变更，因此豁免开源对标调研。
