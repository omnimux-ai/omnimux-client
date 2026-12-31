# Right-Sidebar More Tools Menu & Left-Rail Selector Isolation

Tracking Issue: [#1795](https://github.com/omnimux-ai/omnimux-client/issues/1795)

## 假设

1. 退役 `dsh-better-sidebar`（#1226）并切换至原生 `@deepseek-ai/dsh-client-ui-sidebar-right` 后，OmniMux 各插件仅调用 `registerNativeWorkbenchTab` 注册标签类型而未声明 `guide` 入口，且官方 `@deepseek-ai/dsh-client-ui-entry-customization` 在 `region === 'rightbar'` 下故意返回空列表（只保留「浏览更多插件」与「创建你的插件」）。因此在 Hub（`plugins/plugins/omnimux`）侧向 root 作用域 `sidebar.right.tab.guide.actions` 注册 `order: -10` 的菜单提供者，即可在不修改官方 DSH 包的前提下动态列出未固定引导卡片和所有扩展页签（并保持官方入口排在分隔线之后）。
2. `sidebar-panel-chrome.js` 的 `MORE_MENU_SELECTOR`（`[data-menu-material="translucent"][class*="moreMenu"]`）及兄弟选择器（`MORE_ANCHOR_SELECTOR`、`nav-rail-host.js` 中的 `findOfficialMoreTrigger` 与 `findAccountMenuElement`）同时命中右侧栏引导页 `GuideMoreMenu`（`_i2jkG_moreMenu` / `_i2jkG_moreAnchor`），导致固定左侧轨启用时把右侧栏「更多工具」菜单强行拉到左侧 `left: 60px`。利用 `GuideMoreMenu` 原生携带的 `data-match-anchor-width` 与 `data-anchor-align="end"` 以及行级标记 `data-omnimux-guide-more-item` 与右侧栏容器属性排除即可彻底隔离两侧菜单，同时为右侧栏菜单补齐不透明实体底与描边阴影。

## 证伪方式

1. **定位误伤证伪**：在 `html[data-omnimux-nav-rail-active="1"]` 环境下渲染左侧轨「更多」菜单与右侧栏「更多工具」菜单（携带 `data-match-anchor-width=""`、`data-anchor-align="end"` 及 `data-omnimux-guide-more-item`）。若 `MORE_MENU_SELECTOR` 仍命中右侧栏菜单、`positionPanelMenu` 返回非 0 或写入 `--omnimux-more-menu-shift` / `--omnimux-more-menu-shift-y` / `--omnimux-more-menu-top`、或 `findOfficialMoreTrigger` / `findAccountMenuElement` 误选右侧栏节点，则假设不成立。
2. **动态注册与替换证伪**：向模拟 `sidebarRightTabs` 注册 OmniMux 扩展页签、第三方扩展页签、资源型 viewer（含 `patterns`）、内置/回退页签（`priority: 'builtin' | 'fallback'`）及已声明 `guide` 卡片的页签。若「更多工具」菜单漏列扩展页签、重复列出已固定引导卡片、误列内置/资源页签、在正式渠道暴露 Alpha 插件、或点击后未按 `onDismiss()` → `openTab(kind, { replaceTab: guideTabId })` → `close(guideTabId)` 顺序原位替换引导页，则假设不成立。
3. **浏览器几何与双主题证伪**：在真实 `ego-browser` 中同时验证暗色、亮色（1280×800）与真实窄屏视口（680×720），并在无头 Chromium 自动探针 `guide-more-menu.e2e.test.js` 中验证暗色/亮色、真实 `[data-slot-item]` 包裹下的分隔线可见性、属性退化兜底与模拟 680px 窄屏钳制（固定 `1600×800` 探针视口）：若右侧栏「更多工具」菜单被拉到左侧轨旁、越出视口 12px 留白、出现半透明透底、分隔线在有后续官方项时被隐藏、或左侧轨「更多」菜单不再停靠在 `left: 60px`，则假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：在不改动官方 DSH 包且不把所有插件强铺到右侧栏起始页的前提下，在 Hub 插件内动态填充右侧栏「更多工具」下拉菜单并消除与左侧固定导航轨菜单的定位冲突。

### 对标 1：官方 DSH `ui-sidebar-right` + `ui-entry-customization`

- 来源：仓内子模块 `app/deepseek-harness/packages/client/ui-sidebar-right` 与 `app/deepseek-harness/packages/client/ui-entry-customization`
- 固定版本：`a27af8b272`
- 证据引用：`app/deepseek-harness/packages/client/ui-sidebar-right/src/client/tabs/guide/GuideBody.tsx:86-159`、`app/deepseek-harness/packages/client/ui-entry-customization/src/client/EntryMenuContent.tsx:78-96`、`app/deepseek-harness/packages/client/ui-entry-customization/src/client/index.ts:62-65`
- 证据等级：source-read
- 借鉴点：复用官方 `sidebar.right.tab.guide.actions` root list slot 扩展点与 `GuideBody` 打开语义（`openTab(kind, { replaceTab })` 后再 `close()` 避免已存在页签被揭示时残留引导页）；使用 `order: -10` 排在官方默认 `order: 0` 的「浏览更多插件 / 创建你的插件」之前。
- 不采用及原因：不修改或 patch 官方 `ui-entry-customization` 与 `ui-sidebar-right` 包，遵循本仓「官方 DSH 只读」硬约束，避免每次 RC 升级重做补丁。

### 对标 2：退役前的 `dsh-better-sidebar` 起始页设计

- 来源：本仓历史提交中的 `app/vendor/better-sidebar/dsh-better-sidebar-0.34.0-alpha.4.tgz`
- 固定版本：`e6fa9fe9e~1`
- 证据引用：`package/src/client/native/guide.tsx:240-325`、`package/src/client/native/index.ts:480-540`
- 证据等级：source-read
- 借鉴点：沿用「动态从 `sidebarRightTabs` 注册表派生可打开工具、无硬编码插件黑名单、保留官方发现/创建动作在分隔线下方」的单一真源思路。
- 不采用及原因：不接管整张 `sidebar.right.tab.guide` 链槽重绘双列网格，也不把十余个插件全部铺成起始页主卡片，以免破坏当前用户选定的「主视图保持简洁、其他插件收进『更多工具』下拉菜单」交互。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：给各插件逐一补写 `guide` 字段并修定位） | 无需新增 Hub 菜单组件，可直接复用官方 `GuideBody` 卡片渲染 | 十余个插件卡片直接铺满右侧栏起始页，与用户选定的「收进下拉菜单」冲突；且需要跨 9 个插件仓库同步改动，第三方插件仍不会出现 | 起始页主视图超过 4 张卡片后官方自动隐藏描述并拉长滚动列表 | 放弃 |
| 方案 B（推荐方案：Hub 注册 `sidebar.right.tab.guide.actions` 动态汇聚扩展页签并精准隔离左右两侧菜单选择器） | 单一插件落点覆盖全部已注册 OmniMux 与第三方扩展页签；保持起始页主视图简洁；同时修复左侧固定轨对右侧栏菜单及锚点的误伤 | 依赖官方 `GuideMoreMenu` 的 `data-match-anchor-width` / `data-anchor-align="end"` 属性及 `data-omnimux-guide-more-item` 标记区分左右菜单 | 若未来宿主移除上述两个 `data-*` 属性，需同步依赖内容级 `data-omnimux-guide-more-item` 标记与容器作用域排除（已在 JS 守卫中双保险） | 采用 |

### 证伪条件与最小验证

- 推翻条件：运行态浏览器中右侧栏「更多工具」菜单仍被拉到左侧固定轨、或出现重复条目/内置内部页签/Alpha 泄漏、或点击工具项无法替换当前引导页签。
- 最小实验：先通过 `sidebar-panel-chrome.test.js`、`nav-rail.test.js`、`guide-more-menu.test.js` 完成单测与撤回/恢复双向验证，再在无头 Chromium 中同时打开暗色、亮色（1280×800）与窄屏（680×720）验证菜单锚定位置、实体不透明底、工具项点击替换引导页及左侧轨「更多」菜单回归。
- 原创与许可证声明：全部改动为本仓原创实现，仅通过公开 Slot 与服务契约与官方 DSH 交互，未复制第三方代码或视觉资产。

## 回归验证

### 左侧 MORE_MENU_SELECTOR 误命中右侧栏引导页菜单

- 输入范围：固定左侧导航轨激活（`html[data-omnimux-nav-rail-active="1"]`）下，带 `data-match-anchor-width`、`data-anchor-align="end"` 或 `data-omnimux-guide-more-item` 的右侧栏引导页「更多工具」弹出菜单与右侧栏同名 `moreAnchor`。
- 性质：右侧栏「更多工具」菜单不命中 `MORE_MENU_SELECTOR`，`positionPanelMenu` 与 `installSidebarPanelChrome` 均返回 `0` 且不写入位移/顶距自定义属性；左侧菜单锚点定位忽略右侧栏 `moreAnchor`。
- 属性用例：`plugins/plugins/omnimux/src/client/sidebar-panel-chrome.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/sidebar-panel-chrome.test.js`，内存暂存撤回 `MORE_MENU_SELECTOR` 排除条件及 `isElement` 守卫后，用例「右侧栏引导页「更多工具」菜单不命中左侧 MORE_MENU_SELECTOR，且 positionPanelMenu / observer 均不干预」失败（`AssertionError: Expected values to be strictly equal: actual: true, expected: false`），退出码 `1`。
- 恢复后通过：恢复源码后同一命令全部通过（28/28），退出码 `0`。

### 兄弟路径误选右侧栏触发器与菜单

- 输入范围：DOM 中同时存在右侧栏 `[data-sidebar-right-guide] [class*="moreAnchor"] button[aria-haspopup="menu"]`、已打开的右侧栏「更多工具」菜单以及左侧栏「更多」触发器与账户菜单。
- 性质：`findOfficialMoreTrigger` 忽略右侧栏引导页内的触发器；`findAccountMenuElement` 忽略右侧栏「更多工具」菜单，仅返回真正的账户菜单。
- 属性用例：`plugins/plugins/omnimux/src/client/nav-rail.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/nav-rail.test.js`，内存暂存撤回 `nav-rail-host.js` 中的右侧栏容器排除条件后，仅用例「兄弟路径隔离：findOfficialMoreTrigger 与 findAccountMenuElement 忽略右侧栏引导页菜单与触发器」失败（`AssertionError: Expected values to be strictly equal: actual: null, expected: '更多'`），退出码 `1`。
- 恢复后通过：恢复源码后同一命令全部通过（38/38），退出码 `0`。

### 右侧栏「更多工具」原位替换并关闭冗余引导页

- 输入范围：从 `sidebar.right.tab.guide.actions` 注册的「更多工具」菜单点击已注册扩展页签时，当前激活页签分别为 `guide` 或普通工作台页签，以及 `sidebarRight` 未绑定兜底场景。
- 性质：点击扩展页签先调用 `onDismiss()`；当前页签为 `guide` 时按 `openTab(kind, { replaceTab: guideTabId })` → `close(guideTabId)` 顺序原位替换并清理残留引导页；非 `guide` 页签仅调用 `openTab(kind)` 不误关当前页。
- 属性用例：`plugins/plugins/omnimux/src/client/guide-more-menu.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/guide-more-menu.test.js`，内存暂存撤回 `openGuideToolItem` 中的 `sidebarRight.close(guideTabId)` 分支后，用例「点击扩展页签先关菜单再原位替换当前引导页并关闭冗余引导页；非引导页不调 close」失败（`actual: [ [ 'dismiss' ], [ 'openTab', 'omnimux-workflow:canvas', [Object] ] ]`，缺少 `['close', 'guide-1']`），退出码 `1`。
- 恢复后通过：恢复源码后同一命令全部通过（8/8），退出码 `0`。

### 真实 list slot 包裹下分隔线可见性

- 输入范围：对齐 DSH `scoped-slots.tsx:1524`，将 `GuideMoreMenuContent` 与官方 tail 注册项各自包裹在 `<div data-slot-item="" style="display: contents">` 中；对比存在后续非空 `[data-slot-item]` 与无后续兄弟两种场景。
- 性质：后续存在非空 `[data-slot-item]` 时分隔线 `getComputedStyle(divider).display !== 'none'`；无后续非空兄弟时自动隐藏为 `'none'`。
- 属性用例：`plugins/plugins/omnimux/src/client/guide-more-menu.e2e.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/guide-more-menu.e2e.test.js`，内存暂存恢复裸 `.omnimux-guide-more-divider:last-child` 选择器后，断言「真实 [data-slot-item] 后续存在官方项时分隔线必须可见」失败（`actual: 'none', expected: 'none'`），退出码 `1`。
- 恢复后通过：恢复源码后同一命令全部通过（1/1），退出码 `0`。

### 带冒号 namespaced kind 引导项解析与去重

- 输入范围：含冒号的 `kind`（如 `omnimux-workflow:canvas`、`omnimux-clip:studio`）生成的上游 `guideEntryId`（`omnimux-workflow:canvas:main`、`omnimux-clip:studio:main`），分别处于 `pinned: false` 与 `pinned: true`。
- 性质：`resolveGuideEntryKind` 优先匹配注册表中最长的 `def.kind` 前缀（未命中时回退 `lastIndexOf(':')`），保留完整 `kind` 以命中专属图标、去重且不重复出现在扩展页签列表。
- 属性用例：`plugins/plugins/omnimux/src/client/guide-more-menu.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/guide-more-menu.test.js`，内存暂存撤回为 `entry.id.indexOf(':')` 后，「正式渠道过滤 Alpha 插件，开发渠道保留并标记 Alpha」与「带冒号的 namespaced kind 在 guide 条目（pinned / unpinned）中准确解析且不重复列出」2 项断言失败，退出码 `1`。
- 恢复后通过：恢复源码后同一命令全部通过（9/9），退出码 `0`。

### 未固定引导项正式渠道 Alpha 门控

- 输入范围：`channel === 'production'` 下同时存在未固定的 Alpha 引导项（`omnimux-avatar:studio:main`）与非 Alpha 引导项（`omnimux-clip:studio:main`）。
- 性质：正式渠道必须同时对 `extension-tab` 与 `guide-unpinned` 两条分支过滤 Alpha 插件，仅保留非 Alpha 项。
- 属性用例：`plugins/plugins/omnimux/src/client/guide-more-menu.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/guide-more-menu.test.js`，内存暂存撤回 `guide-unpinned` 分支的 `if (channel === 'production' && alpha) continue` 后，「正式渠道过滤 Alpha 插件，开发渠道保留并标记 Alpha」失败（`actual: [ 'omnimux-avatar:studio', 'omnimux-clip:studio' ]`），退出码 `1`。
- 恢复后通过：恢复源码后同一命令全部通过（9/9），退出码 `0`。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/sidebar-panel-chrome.test.js` :: `「更多」菜单去透明：覆盖该实例的材质变量并禁用毛玻璃`
  - 原断言：`PANEL_CHROME_CSS.includes(\`${MORE_MENU_SELECTOR} {\`)`。
  - 变更理由：评审 P2-4 要求在左侧固定轨 CSS 规则末尾追加 `:not(:has([data-omnimux-guide-more-item]))` 作为宿主未来移除 `data-match-anchor-width` 与 `data-anchor-align="end"` 时的退化兜底，同时保持 `MORE_MENU_SELECTOR` 常量本身简洁以兼容 JSDOM 查询。
  - 新期望证据：断言 `PANEL_CHROME_CSS.includes(\`${MORE_MENU_SELECTOR}:not(:has([${GUIDE_MORE_ITEM_ATTR}])) {\`)` 与 `html[data-omnimux-nav-rail-active="1"] ${MORE_MENU_SELECTOR}:not(:has([${GUIDE_MORE_ITEM_ATTR}])) {`，并由 `guide-more-menu.e2e.test.js` 在真实 Chromium 中验证移除对齐/宽度属性后右侧栏菜单仍保持右侧锚定（`degradedLeft > 600`）。
