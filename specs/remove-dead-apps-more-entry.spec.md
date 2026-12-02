# 从左侧栏「更多」菜单移除已下线的「应用」死入口

## 背景

左侧边栏「更多」菜单清单真源 `EXPLORE_MENU_ITEMS`（`plugins/plugins/omnimux/src/client/sidebar-coordinator.js`）首项为「应用」（`id: 'apps'`、`pluginId: 'omnimux-apps'`、`entryId: 'omnimux-apps-entry'`、`tabId: 'omnimux:apps'`）：

- `plugins/plugins/omnimux/src/client/index.js` 已注释下线 `omnimux-apps-entry` 与 `AppsStage` 舞台挂载；
- 当前公开仓不包含 `omnimux-apps` 插件源码；
- 点击该入口仅向 `window` 派发 `CustomEvent('omnimux-app-open', { detail: { id: 'apps' } })` 并提前返回 `true`，全仓无有效接收端，用户点击没有任何 UI 反应；
- 现有 AI 应用已统一收拢在 `omnimux-workflow` 的「项目 → AI应用」标签页，官方插件开关与配置在「插件」面板。

## 目标

1. 从 `plugins/plugins/omnimux/src/client/sidebar-coordinator.js` 的 `EXPLORE_MENU_ITEMS` 中移除死入口「应用」（`id: 'apps'`），保留其余 6 项内置菜单入口与顺序：`图像生成`、`视频剪辑`、`发布`、`账号`、`移动设备`、`数据分析`。
2. 确保无论开发版或正式版、菜单打开或固定到左侧导航轨，均不再出现「应用」空壳入口；历史 `localStorage` 中残留的 `apps` 固定记录由 `resolvePinnedRailEntries` 自动过滤，不报错也不渲染死按钮。
3. 同步更新受影响的测试与浏览器校验脚本，并补充可双向证伪的回归测试。

## 非目标

- 不删除 `plugins/plugins/omnimux/src/client/` 下既有未挂载组件文件（`AppsStage.jsx`、`PluginsSection.jsx`、`sidebar-entry.js`、`apps-store.js`、`conversation-box.js`）或 `src/apps/`、`omnimux-market` 元数据（保持最小变更边界）。
- 不新增独立替代入口或变更「项目 → AI应用」逻辑。

## 研究依据

- `plugins/plugins/omnimux/src/client/sidebar-coordinator.js`：`EXPLORE_MENU_ITEMS`（第 206–274 行）与 `activateExploreItem()`（第 363–384 行）。
- `plugins/plugins/omnimux/src/client/index.js`：第 110–115 行及第 373–381 行注释说明应用货架与 `AppsStage` 已临时下线。
- `plugins/plugins/omnimux/src/client/nav-rail.js`：`resolvePinnedRailEntries()`（第 700–725 行）按 `resolveExploreMenuItems()` 映射过滤固定 ID，不在列表中的历史键会被安全忽略。
- `plugins/plugins/omnimux-workflow/src/client/projects/ProjectLibraryPage.jsx`：AI 应用统一收敛落点。
- `ui-demo/remove-dead-apps-more-entry-demo.html`：修改前后「更多」菜单与固定左侧轨交互对比演示（亮/暗主题、打开态菜单与窄屏视口）。

## 验收标准

- 开发版「更多」菜单内置白名单顺序为：`图像生成`、`视频剪辑`、`发布`、`账号`、`移动设备`、`数据分析`（共 6 项）。
- 正式版按 Alpha 过滤后为：`图像生成`、`视频剪辑`（共 2 项）。
- 菜单与固定导航轨均不渲染 `data-omnimux-more-item="apps"` 或「应用」条目，历史 `localStorage` 固定键值 `apps` 被静默过滤。
- 点击新首项「图像生成」正常调用 `window.__omnimuxWorkbench.open({ tabId: 'omnimux:media-viewer', title: '图像生成', ... })`。
- `omnimux` 单测、构建、`bundle.lock.json` 与工作区检查、浏览器注册校验及所有静态门禁全部通过。

## 假设

`omnimux-apps` 不在本仓发布，AI 应用已统一收拢在「项目 → AI应用」标签页，移除内置 `apps` 项后 `resolvePinnedRailEntries` 会静默过滤用户历史固定在 `localStorage` 中的 `apps` 键，不破坏现有导航、官方面板分隔线及插件自注册接缝。

## 证伪方式

回退 `plugins/plugins/omnimux/src/client/sidebar-coordinator.js` 中对 `EXPLORE_MENU_ITEMS` 移除 `apps` 项的改动并保留新增回归测试后，运行 `node --test plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js plugins/plugins/omnimux/src/client/explore-more-menu.test.js`，断言「更多」菜单与白名单不含 `apps`/「应用」且首项为「图像生成」必须真实失败；恢复改动后所有测试与浏览器脚本全绿。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `发布渠道过滤：开发版保留全部入口，正式版只过滤 Alpha 测试版`
  - 原断言：开发版期望标签数组为 `['应用', '图像生成', '视频剪辑', '发布', '账号', '移动设备', '数据分析']`，正式版为 `['应用', '图像生成', '视频剪辑']`。
  - 必须改的理由：本次按需求从 `EXPLORE_MENU_ITEMS` 移除无响应的死入口「应用」，内置清单由 7 项减为 6 项、正式版由 3 项减为 2 项。
  - 新期望证据：开发版断言 `['图像生成', '视频剪辑', '发布', '账号', '移动设备', '数据分析']`，正式版断言 `['图像生成', '视频剪辑']`，测试通过。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `正式版渠道：Alpha 行注册不创建元素、不进收敛集合，菜单只剩非 Alpha 项`
  - 原断言：正式版下 `resolveExploreMenuItems().map((item) => item.label)` 期望为 `['应用', '图像生成', '视频剪辑']`。
  - 必须改的理由：「应用」已从内置清单移除，正式版非 Alpha 内置入口只剩「图像生成」与「视频剪辑」。
  - 新期望证据：断言 `['图像生成', '视频剪辑']`，测试通过。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `运行时注册接缝：action 优先于 tabId，非法形状与 id 冲突不产生脏项`
  - 原断言：使用 `{ id: 'apps', label: '伪装应用', iconSvg: '<svg></svg>' }` 验证内置 `id` 冲突保护。
  - 必须改的理由：`apps` 已不再是内置保留 `id`，需改用仍在内置白名单中的 `image-generation` 验证内置 `id` 冲突拦截语义。
  - 新期望证据：注册 `{ id: 'image-generation', label: '伪装图像生成', iconSvg: '<svg></svg>' }` 被忽略，菜单数量与首项保持不变。
- `plugins/plugins/omnimux/src/client/explore-more-menu.test.js` :: `Alpha 内测项带行内标识，非 Alpha 项保持纯字符串文案（Issue #3823）`
  - 原断言：`plainLabels` 期望为 `['应用', '图像生成', '视频剪辑']`。
  - 必须改的理由：内置非 Alpha 项移除了「应用」，只剩「图像生成」与「视频剪辑」。
  - 新期望证据：`plainLabels` 严格等于 `['图像生成', '视频剪辑']`，测试通过。
- `plugins/plugins/omnimux/src/client/explore-more-menu.test.js` :: `点击内置 action 项（应用）：走 action 分支，不回落 tabId`
  - 原断言：通过点击首行内置「应用」项验证 `action` 分支优先且不回落 `tabId`。
  - 必须改的理由：内置「应用」已移除，原有 `action` 优先于 `tabId` 的菜单激活契约改由运行时注册的 `action` 探测项继续覆盖（配合保留 `sidebar-coordinator.test.js` 的 `action` 返回 `true`/`false` 单元测试）。
  - 新期望证据：点击带 `action: () => true` 的菜单项不触发 `__omnimuxWorkbench.open`；点击新首项「图像生成」直达 `omnimux:media-viewer`。
- `plugins/plugins/omnimux/src/client/explore-more-menu.test.js` :: `与内置 id 冲突的注册项不出现（内置文案不被冒充）`
  - 原断言：通过注册 `{ id: 'apps', label: '伪装应用', iconSvg: '<svg></svg>' }` 验证内置 `id` 冲突保护。
  - 必须改的理由：`apps` 已从内置清单移除，必须改用当前仍在内置清单首项的 `image-generation` 验证内置 `id` 冲突不可被冒充。
  - 新期望证据：注册 `{ id: 'image-generation', label: '伪装图像生成', iconSvg: '<svg></svg>' }` 后菜单行数不变、首项文案仍为 `TRUTH.at(0)?.label` 且不出现「伪装图像生成」。
- `plugins/plugins/omnimux/tests/e2e/retire-forms-social-harvest.e2e.test.js` :: `E2E: retired plugins have zero active UI/runtime entry while session-prefill stays operational`
  - 原断言：开发版期望标签数组含首项 `'应用'`（7 项），正式版为 `['应用', '图像生成', '视频剪辑']`。
  - 必须改的理由：内置清单移除了死入口「应用」，开发版/正式版断言须同步匹配真实 6 项/2 项内置清单。
  - 新期望证据：开发版断言 6 项标签、正式版断言 `['图像生成', '视频剪辑']`，E2E 测试全绿。
- `plugins/plugins/omnimux/src/client/nav-rail.e2e.test.js` :: `Chromium E2E：「更多」菜单固定按钮对齐/分隔线保留、左侧栏快捷图标一键激活与窄高不挤出底部按钮`
  - 原断言：取 `[data-omnimux-more-item="apps"]` 验证菜单首行官方面板后的分隔线与图钉对齐，并固定 `apps` 在内的 6 个按钮测试窄高滚动。
  - 必须改的理由：「应用」已移除，现在官方面板行之后的首个探索项是 `image-generation`，由它承载面板与产品入口之间的 `[role="separator"]`。
  - 新期望证据：检查 `[data-omnimux-more-item="image-generation"]` 的分隔线与图钉对齐几何，固定 `['panel:schedules', 'image-generation', 'clip', 'publish', 'accounts', 'analytics']` 验证 6 项固定及窄高滚动，同时断言 `[data-omnimux-more-item="apps"]` 为 `null`。
