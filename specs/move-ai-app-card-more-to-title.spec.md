# 将 AI 应用卡片「更多操作」按钮迁移至标题行右侧

- Issue: #803
- 分支：`feat/move-ai-app-card-more-to-title`
- 基线：`origin/main`

## 背景与目标

1. 目前「创作画布 → AI应用」卡片 [AIAppCard.jsx](plugins/plugins/omnimux-workflow/src/client/projects/AIAppCard.jsx) 通过 `MediaCard` 的 `actions` 槽将 `···`（「更多操作」）按钮渲染在封面右下角浮层（`.dshUk-MediaCard-actionsOverlay`），会遮挡封面底部画面内容。
2. 共有设计系统组件 [MediaCard.tsx](plugins/packages/dsh-ui-kit/src/card/MediaCard.tsx) 已内置标题行右侧动作槽位 `titleActions`（与 `HistoryPanel.jsx` 等卡片同源，`.dshUk-MediaCard-titleRow` 高度 `24px` 且已集成点击与键盘嵌套事件隔离 `isNestedAction`）。
3. 本次改动将 `AIAppCard` 的「更多操作」入口从封面 `actions` 浮层迁移到标题行右侧 `titleActions` 槽位，保持默认静息隐藏、悬停/聚焦/菜单展开时显现、触发器位于封面下方标题行且绝不遮挡封面、长标题稳定省略不抖动。

## 研究依据与设计取舍

- **共享组件库真源**：`plugins/packages/dsh-ui-kit/src/card/MediaCard.tsx` 与 `MediaCard.module.css` 已稳定导出并实现 `titleActions` 槽位（`.titleRow` 采用 `display: flex; align-items: center; gap: 4px; min-height: 24px`，`.title` 为 `flex: 1 1 auto; min-width: 0`，`.titleActions` 为 `flex: none`），直接消费可复用既有布局与 `isNestedAction` 事件防穿透逻辑，无需改动 `dsh-ui-kit`。
- **同仓先例对齐**：`plugins/plugins/omnimux-influencer/src/client/components/HistoryPanel.jsx` 与 `styles.js`（`.inf-history-more-btn`）采用 `titleActions` + `Menu (portal, dense, align="end")` + `IconButton size="xs"`（`24×24`）；`ProjectFolderCard.jsx` 与 `folderStyles.js` 采用 `data-menu-open="true"` 维持 Portal/浮层菜单开启态下触发按钮可见，并在 `@media (hover: none)` 下常显适配触屏。
- **Portal 菜单保活**：`Menu` 使用 `portal` 挂载在 `document.body`，鼠标移入菜单项或键盘焦点落入 `[role="menuitem"]` 时，卡片本身会失去 `:hover` 与 `:focus-within`。因此必须同时以卡片 `data-menu-open="true"` 与按钮 `[aria-expanded="true"]` 约束 `opacity: 1`，否则打开菜单瞬间按钮会隐身。
- **零布局跳动**：触发器以 `opacity: 0`（而非 `display: none` 或条件卸载）常驻 `24×24` 标题行右端，悬停前后 `.title` 宽度与省略号完全一致，且 `IconButton` 保持无背景幽灵态（`variant="ghost"` `size="xs"`）仅在自身悬停/展开时显底色。
- **高保真交互演示**：`ui-demo/move-ai-app-card-more-to-title-demo.html`（覆盖改动前后对照、深/浅双主题、窄屏 `420px`、静息/悬停/菜单展开三态及长标题截断）。

## 修改方案

1. **`plugins/plugins/omnimux-workflow/src/client/projects/AIAppCard.jsx`**：
   - 挂载时调用 `injectWorkflowStyles()` 确保卡片样式已注入。
   - 将 `MediaCard` 的 `actions={actions}` 改为 `titleActions={titleActions}`，移除封面右下角浮层；`isBuiltin` 卡片仍传 `undefined`。
   - 触发按钮改为 `<IconButton variant="ghost" size="xs" className="omnimux-workflow-app-card-more" ...>`（`24×24` 严格对齐 `.dshUk-MediaCard-titleRow` 基准高度）。
   - 在 `<MediaCard>` 根节点透传 `data-menu-open={menuOpen ? 'true' : undefined}`，维持 Portal 菜单开启期间触发按钮可见与可聚焦状态反馈。
2. **`plugins/plugins/omnimux-workflow/src/client/styles.js`**：
   - 在 `WORKFLOW_CSS` 新增 `.omnimux-workflow-app-card .omnimux-workflow-app-card-more` 样式，严格消费 `--dsw-alias-*` 与 `--omnimux-motion-*` Token（零硬编码颜色）：
     - 静息 `opacity: 0`；
     - `:hover`、`:focus-within`、`[data-menu-open="true"]`、`[aria-expanded="true"]` 与 `@media (hover: none)` 时 `opacity: 1`；
     - 按钮自身 `:hover` / `[aria-expanded="true"]` 使用 `var(--dsw-alias-interactive-bg-hover)` 与 `var(--dsw-alias-label-primary)`；`:active` 使用 `var(--dsw-alias-interactive-bg-active)`；
     - 同步纳入 `@media (prefers-reduced-motion: reduce)` 降噪列表。
3. **测试加固（只增不删弱化）**：
   - `AIAppCard.menu.test.mjs`：补齐 `titleActions` 位置断言（在 `.dshUk-MediaCard-titleRow > .dshUk-MediaCard-titleActions` 内，零 `.dshUk-MediaCard-actionsOverlay`）、`data-menu-open="true"` 开合状态切换、`Enter`/`Space` 不误触发卡片 `onOpen`，以及 `WORKFLOW_CSS` 注入与悬停/展开规则断言。
   - `tests/ai-app-library.e2e.test.mjs`：新增端到端旅程验证 `ProjectLibraryPage`「AI应用」标签页卡片的 `titleActions` 迁移、零封面遮挡 Overlay 与菜单展开持久化状态。

## 验收项

1. 「创作画布 → AI应用」卡片右上角/右下角封面区域无 `.dshUk-MediaCard-actionsOverlay` 遮挡物，封面底部完整清晰。
2. `···` 按钮（`.omnimux-workflow-app-card-more`）位于 `.dshUk-MediaCard-titleRow > .dshUk-MediaCard-titleActions`，纵向上与标题居中对齐（完全在封面底边下方），横向上位于标题右侧、卡片右侧内边距内。
3. 静息态按钮不可见（计算 `opacity: 0`）；卡片悬停、聚焦、菜单展开或触屏设备时显影（`opacity: 1`）；鼠标移到 Portal 菜单或窄屏 `420px`、深浅双主题下均保持清晰可见且无横向跳动或裁切。
4. 点击或键盘 `Enter`/`Space` 触发按钮仅开闭菜单，绝不误触发打开应用标签页；菜单两项（编辑、删除）功能完整。

## 假设

`omnimux-workflow` 中仅 `AIAppCard.jsx` 在项目库消费 `dsh-ui-kit` 的 `MediaCard`；`MediaCard` 已通过 `.titleRow` 与 `isNestedAction` 完整支持 `titleActions` 槽位布局及点击/键盘事件隔离，无需修改 `dsh-ui-kit` 对外契约即可在垂直插件层完成无缝迁移。

## 证伪方式

1. 保留新增的 `AIAppCard.menu.test.mjs` 与 `ai-app-library.e2e.test.mjs` 位置及封面零 Overlay 断言，若将 `AIAppCard.jsx` 的 `titleActions={titleActions}` 撤回为 `actions={titleActions}`，单测与 E2E 将立即因 `.dshUk-MediaCard-actionsOverlay` 重新出现且 `.dshUk-MediaCard-titleActions` 缺失触发器而失败；恢复修复后全量通过。
2. 保留 `data-menu-open="true"` 与 `@media (hover: none)` 规则断言，若从 `AIAppCard.jsx` 或 `styles.js` 移除对应属性或 CSS 选择器，测试将在 Portal 菜单展开态或样式规则校验处失败；恢复后通过。
