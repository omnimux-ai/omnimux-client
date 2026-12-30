# 跨插件 L2 浮层不透底治理、门禁收紧与设计规范同步（#1671）

## 问题描述

上游 `design-platform.css`（固定提交 `a27af8b2726e`）在缺少 `html[data-platform='darwin']` 时将 `--dsw-specific-menu` 与 `--dsw-menu-surface-fill` 解析为半透明 `rgba(252, 253, 254, 0.7)`（浅色）与 `rgba(48, 49, 54, 0.64)`（暗色），即使在 `darwin` 平台也仅为 `0.94`；而 OmniMux 门禁禁止 L2 浮层使用 `backdrop-filter`。继 #1603/#1616 修复 `omnimux-bots` 后，审计发现 `omnimux-viewer`、`omnimux-clip`、`omnimux-social` 与 `omnimux-workflow` 仍存在直接裸用上述半透明菜单令牌（以及 `.omnimux-folder-menu` 残留过期 `exempt-popover-blur` 与 `backdrop-filter: blur(16px)`）的情况，且 `guard-no-transparent-popover.mjs` 尚未拦截裸用半透明菜单令牌与扫描 `omnimux-viewer/src/media-viewer/`，`DESIGN.md` 与 `UI05` 修复指引仍推荐裸用 `--dsw-specific-menu`。

## 假设

若将 4 个兄弟插件 L2 浮层中裸用的 `--dsw-specific-menu` 与 `--dsw-menu-surface-fill` 统一替换为 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`（保留已用 `rgb(from ... r g b / 1)` 强制不透明的规则与自定义属性覆写），并同步收紧 `guard-no-transparent-popover.mjs` 新增 `POPOVER_NO_TRANSLUCENT_MENU_TOKEN` 与扩大扫描范围，则在无 `darwin` 标记与亮暗双主题下所有 L2 浮层均保持 `alpha = 1` 不透底，且未来同类回退会被硬门禁直接拦截。

## 证伪方式

在 `plugins/tests/e2e/guard-no-transparent-popover.test.mjs` 中注入裸用与简写/混色包装的 `--dsw-specific-menu` 与 `--dsw-menu-surface-fill` 样本验证门禁以 `POPOVER_NO_TRANSLUCENT_MENU_TOKEN` 致命拦截，同时验证 L1 玻璃使用半透明令牌触发 `L1_GLASS_INSUFFICIENT_BACKDROP` 与 `scanPopoverOpacity` 扫描 `omnimux-viewer/src/media-viewer/`；将任一已修兄弟插件样式撤回后确认门禁测试或插件测试失败；并验证全仓 2600+ 源码零误报（`rgb(from ... / 1)` 与 `--dsw-menu-surface-fill: var(...)` 覆写仍通过）。

## 改动范围

- `plugins/plugins/omnimux-viewer/src/media-viewer/fullscreen-preview-styles.js`：8 处 `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))`（含合入 `origin/main` `#1659` 新增的 `.omx-fp-audio-card`）替换为 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`；同步更新 `fullscreen-image-preview.test.js` 与 `fullscreen-image-preview.e2e.test.js`。
- `plugins/plugins/omnimux-clip/src/client/`：`live/editor-seat.css`、`theme/dsw-map.css`（2 处）、`theme/apple-hig.css` 替换为 `--dsw-alias-bg-layer-2`；同步更新 `apple-hig-clip.test.js`。保留 4 处已包裹 `rgb(from ... r g b / 1) !important` 的规则。
- `plugins/plugins/omnimux-social/src/client/styles.js`：5 处裸 `var(--dsw-menu-surface-fill...)` 替换为 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`；在 `ui-audit-p0.test.js` 新增断言。
- `plugins/plugins/omnimux-workflow/`：`src/client/styles.js` 第 700 行替换为 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`；`src/client/projects/folderStyles.js` 移除 `.omnimux-folder-menu` 的过期 `exempt-popover-blur`、`--dsw-alias-bg-elevated` 与 `backdrop-filter: blur(16px)` 并改为不透明 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`；同步更新 `src/client/projects/ProjectFolderCard.menu.test.mjs`、`tests/e2e/folderCard-moreMenu-design-polish.e2e.test.mjs` 与 `tests/e2e/pageCard-moreMenu-design-polish.e2e.test.mjs`。保留已使用 `rgb(from ... r g b / 1)` 的 `promptTokenEditor.css` 与 `components.css`。
- `plugins/scripts/guard-no-transparent-popover.mjs` 与 `plugins/tests/e2e/guard-no-transparent-popover.test.mjs`：导出 `TRANSLUCENT_MENU_TOKENS`、新增致命规则 `POPOVER_NO_TRANSLUCENT_MENU_TOKEN`（放行 `rgb(from ... r g b / 1)` 与自定义属性覆写），并将 `omnimux-viewer/src/media-viewer/` 纳入全仓扫描。
- `plugins/scripts/guard-ui-rules.mjs`、`plugins/scripts/guard-ui-design.test.mjs`、`DESIGN.md`：更新 `UI05` 修复指引与 `DESIGN.md` v3.0 中 L2 不透明背板真源说明。

## 回归验证

### 跨插件 L2 浮层不透底与防透底门禁

- 输入范围：4 个兄弟插件（`omnimux-viewer`、`omnimux-clip`、`omnimux-social`、`omnimux-workflow`）L2 浮层样式、`guard-no-transparent-popover.mjs` 全仓扫描与故障注入样本，以及 `UI05` 报错指引与 `omnimux-viewer` 全屏预览真实浏览器 E2E（注入 `rgba(252,253,254,0.7)` / `rgba(48,49,54,0.64)`）。
- 性质：L2 浮层最终有效底色不得直接裸用 `--dsw-specific-menu` 或 `--dsw-menu-surface-fill`（`rgb(from ... r g b / 1)` 与自定义属性覆写合法）；所有受检浮层 `backdrop-filter` 为 `none` 且计算背景 `alpha === 1`。
- 属性用例：`plugins/tests/e2e/guard-no-transparent-popover.test.mjs`
- 撤回后失败：撤回 `fullscreen-preview-styles.js`、`dsw-map.css`、`omnimux-social/src/client/styles.js` 与 `folderStyles.js` 后执行 `node --test --test-name-pattern "硬门禁 1" plugins/tests/e2e/guard-no-transparent-popover.test.mjs` 返回退出码 1（拦截 6 处 `POPOVER_NO_TRANSLUCENT_MENU_TOKEN` 违规：`.openreel-studio-switcher-menu`、`.omnimux-social-activity-popover`、`.omnimux-social-expiry-popover`、`.omx-fp-zoom-menu`、`.omx-fp-pin-menu`、`.omx-fp-comment-popover`）；执行 `node --test --test-name-pattern "opaque menu" plugins/plugins/omnimux-viewer/src/media-viewer/fullscreen-image-preview.test.js` 返回退出码 1（`doesNotMatch /--dsw-specific-menu|--dsw-menu-surface-fill/`）。
- 恢复后通过：合入 `origin/main`（`#1659`）并修复 `.omx-fp-audio-card` 与两处 `omnimux-workflow` 旧菜单断言后，`guard:popover` 扫描 2678 个源文件 0 阻断；`guard-no-transparent-popover.test.mjs` 33/33 pass（含简写/混色/相对色缺省 alpha 绕过拦截、L1 半透明底拦截与 `omnimux-viewer/src/media-viewer/` 目录扫描）；5 文件定向回归（含 `ProjectFolderCard.menu.test.mjs`、`folderCard-moreMenu-design-polish.e2e.test.mjs`、`pageCard-moreMenu-design-polish.e2e.test.mjs`、`fullscreen-image-preview.test.js`、`guard-no-transparent-popover.test.mjs`）48/48 pass（0 fail, 0 skip）；`omnimux-viewer` 默认脚本 392/394 pass（0 fail, 2 skipped；注：`fullscreen-image-preview.e2e.test.js` 未纳入 `run-tests.mjs`，单独运行时在基线既有的 `fullscreen-host.js` 导出名漂移 `mountFullscreenPreviewHost` 处编译失败，本 PR 不越界修复）；`omnimux-clip` 全量 664/664 pass（0 fail, 0 skip）；`omnimux-social` 全量 460/460 pass（0 fail, 0 skip）；`verify:dsw-tokens`（19 包 0 未定义）、`test:ui`（734 文件 0 违规，仅存量 2 条 `omnimux-influencer` `UI08` 告警）、`build:all`（15/15 插件成功，变更前基线已验；增量仅修改 1 处 CSS 与 2 处测试）。

兄弟路径排查：全仓 15 个业务插件已逐一检索 `--dsw-specific-menu` 与 `--dsw-menu-surface-fill`；`omnimux-bots` 已在 PR #1616 修复；`omnimux-inspiration`、`omnimux/nav-rail.js`、`omnimux/sidebar-panel-chrome.js` 均为自定义属性覆写为实底令牌（合法）；`omnimux-clip` 3 个文件共 4 处与 `omnimux-workflow` 2 处已采用 `rgb(from ... r g b / 1)` 强制不透明（合法）；其余插件未引用这两个半透明菜单令牌。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：统一全仓跨插件 L2 浮层不透明背景令牌用法并纳入既有静态防透底门禁，不修改只读上游 `app/deepseek-harness`，不破坏 L1 光学磨砂白名单。

### 对标 1：上游 DSH 主题样式表与本仓 PR #1616 既有修复模式

- 来源：`app/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css` 与仓内 PR `#1616`
- 固定版本：`a27af8b2726e`（上游子模块 pin）与 `dfee0db00bb3`（PR `#1616` 合入提交）
- 证据引用：`app/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css:319-321,473-490`；`plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js:834-900`
- 证据等级：source-read
- 借鉴点：上游 `--dsw-specific-menu` / `--dsw-menu-surface-fill` 依赖平台条件与外部模糊背板，而 OmniMux L2 禁止 `backdrop-filter`，因此沿用 PR `#1616` 的 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))` 实底方案，并在静态门禁中同时放行 `omnimux-workflow` 已使用的 `rgb(from ... r g b / 1)` 强制不透明写法。
- 不采用及原因：不采用在插件全局覆写 `--dsw-specific-menu`（会违反 `DESIGN.md` §1.2 不劫持宿主对话主区令牌的红线），也不采用为所有 L2 菜单重新开启 `backdrop-filter`（违反 L2 防透底硬约束且在透明窗口下仍可能透出杂色）。
- 反面样本或已知限制：上游 `--dsw-specific-menu` 在非 `darwin` 平台回落到 `0.64`/`0.7` alpha，在 `darwin` 上也为 `0.94`，仅依赖视觉目测难以在 macOS 下及时发现跨平台透底回归。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅改文案或保留豁免） | 改动行数最少 | 4 个兄弟插件在无 `darwin` 标记下仍透底，未来新代码仍会误抄旧令牌 | Linux/Web 或无 `data-platform="darwin"` 窗口打开菜单时透出底层高对比内容 | 放弃 |
| 方案 B（替换 4 插件裸用令牌 + 门禁拦截 + 更新 `DESIGN.md`） | 一次根治跨插件透底风险并把规则下沉为确定性 CI 阻断 | 需同步更新 7 处既有测试断言并补充 `## 旧标准变更` | 若未来新增使用自定义 `--foo-bg` 间接引用 `--dsw-specific-menu`，需在 `extractColorAlpha` 追踪（已覆盖本地自定义属性 `resolveWorstLocalAlpha`） | 采用 |

### 证伪条件与最小验证

- 推翻条件：全仓 `guard:popover` 扫描在放行 `rgb(from ... / 1)` 与自定义属性覆写后仍误报合法样式，或任一插件真实浏览器 E2E 测得修改后背景 `alpha < 1`。
- 最小实验：对 `plugins/tests/e2e/guard-no-transparent-popover.test.mjs` 执行故障注入与全仓 2600+ 文件扫描，并在撤回兄弟插件样式后确认门禁与单测确定性变红。
- 原创与许可证声明：全部规则、样式替换与测试均为本仓原创修改，未复制第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-viewer/src/media-viewer/fullscreen-image-preview.test.js` :: `uses top-level fixed z-index, no-drag region, opaque menu, and no backdrop-filter on menus`
  - 原断言：断言 `.omx-fp-zoom-menu` 使用 `var(--dsw-specific-menu`。
  - 变更原因：上游 `--dsw-specific-menu` 在非 `darwin` 下为 `0.7`/`0.64` 半透明、`darwin` 下为 `0.94`，#1671 将 L2 菜单统一改为 100% 不透明 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))` 并禁裸用半透明令牌。
  - 新期望证据：断言改为匹配 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))` 并禁止 `--dsw-specific-menu` / `--dsw-menu-surface-fill`。
- `plugins/plugins/omnimux-viewer/src/media-viewer/fullscreen-image-preview.e2e.test.js` :: `E2E: 全屏顶层预览命中、标注合成、打点评论与就地编辑闭环 (Issue #1131)`
  - 原断言：fallback 主题将 `--dsw-specific-menu` 设为不透明 `rgb(...)`，且仅断言 `.omx-fp-zoom-menu` 的 `backdropFilter === 'none'`。
  - 变更原因：为真实复现非 `darwin` 半透明令牌场景并验证实底兜底生效，将 fallback 主题改为 `rgba(252,253,254,0.7)` / `rgba(48,49,54,0.64)`，同时扩展断言验证 `.omx-fp-zoom-menu`、`.omx-fp-doc-pill`、`.omx-fp-tool-pill` 均为不透明背景且无 `backdrop-filter`。
  - 新期望证据：静态断言与源码审阅已对齐（该文件未纳入 `omnimux-viewer/scripts/run-tests.mjs`，单独运行因基线提交 `#1336` 将 `mountFullscreenPreviewHost` 更名为 `mountLazyFullscreenPreviewHost` 而在打包阶段失败，本次未越界改动该宿主入口，待后续独立工单修复）。
- `plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js` :: `dsw-map.css upgrades light-mode surfaces to card-fill and module-platform without hardcoded hex leaks`
  - 原断言：断言 `--bg-elev: var(--dsw-specific-menu,`。
  - 变更原因：#1671 将 `--bg-elev` 改为 `var(--dsw-alias-bg-layer-2, var(--bg-1))` 消除半透明来源。
  - 新期望证据：断言改为匹配 `--bg-elev: var(--dsw-alias-bg-layer-2,` 且新增断言确认 `dsw-map.css`、`apple-hig.css`、`editor-seat.css` 零裸用半透明菜单令牌。
- `plugins/plugins/omnimux-workflow/src/client/projects/ProjectFolderCard.menu.test.mjs` :: `more-menu panel geometry follows the design tokens and cannot collapse to content width`
  - 原断言：断言 `.omnimux-folder-menu` 匹配 `var(--dsw-alias-bg-overlay)` 与 `backdrop-filter: blur(16px)`。
  - 变更原因：#1671 移除 `.omnimux-folder-menu` 的 `backdrop-filter: blur(16px)` 与旧底色，改为不透明 L2 实底 `background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`。
  - 新期望证据：断言验证新实底规则并禁止 `backdrop-filter`、`--dsw-specific-menu` 与 `--dsw-alias-bg-elevated`。
- `plugins/plugins/omnimux-workflow/tests/e2e/folderCard-moreMenu-design-polish.e2e.test.mjs` :: `E2E: 项目卡片操作菜单全链路遵循 design.md 设计规范契约`
  - 原断言：断言 `.omnimux-folder-menu` 使用 `background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-overlay))` 与 `backdrop-filter: blur(16px)`。
  - 变更原因：#1671 移除 `.omnimux-folder-menu` 过期的 `exempt-popover-blur`、`backdrop-filter: blur(16px)` 与未定义变量 `--dsw-alias-bg-elevated`，改为不透明 L2 实底 `background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`。
  - 新期望证据：断言验证新实底规则并禁止 `backdrop-filter`、`--dsw-specific-menu` 与 `--dsw-alias-bg-elevated`。
- `plugins/plugins/omnimux-workflow/tests/e2e/pageCard-moreMenu-design-polish.e2e.test.mjs` :: `E2E: 创作页卡片操作菜单全链路遵循 design.md 设计规范契约`
  - 原断言：断言 `.omnimux-folder-menu` 定义 `--dsw-alias-bg-elevated: var(--dsw-specific-menu, var(--dsw-alias-bg-base))`。
  - 变更原因：#1671 移除 `.omnimux-folder-menu` 过期的 `exempt-popover-blur`、`backdrop-filter: blur(16px)` 与未定义变量 `--dsw-alias-bg-elevated`，改为 L2 实底 `background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`。
  - 新期望证据：断言验证新实底规则并禁止 `backdrop-filter`、`--dsw-specific-menu` 与 `--dsw-alias-bg-elevated`。
- `plugins/scripts/guard-ui-design.test.mjs` :: `UI05: 拦截 sidebar-coordinator.js 中使用 backdrop-filter`
  - 原断言：仅校验 `UI05` 报错指引包含 `--dsw-specific-menu`。
  - 变更原因：#1671 将 `UI05` 修复指引更新为优先推荐不透明 `--dsw-alias-bg-layer-2`（配 `--dsw-alias-bg-base` 回退）并明确警示禁止裸用 `--dsw-specific-menu` / `--dsw-menu-surface-fill`。
  - 新期望证据：断言同时校验 `--dsw-alias-bg-layer-2` 与 `--dsw-specific-menu` 警示均存在且不含 `--dsw-alias-bg-elevated`。
