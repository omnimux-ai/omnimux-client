# Refactor Spec: 清理 Hub Apps 货架不可达前端死代码 (Refs #875, ADR-003)

## 问题背景与重构边界

1. `plugins/plugins/omnimux/src/client/index.js` 早前已注释停用 Hub 应用货架入口（`mountSidebarEntry`、`mountAppTabs` 与 `AppsStage` `shell.overlay`），导致 `AppsEntry.jsx`、`AppsStage.jsx`、`PluginsSection.jsx`、`plugin-helpers.jsx`、`app-actions.js`、`app-tabs.js`、`apps-store.js`、`open-app-flow.js`、`open-app.js` 与 `sidebar-entry.js` 这 10 个前端源码文件构成与 `client/index.js` 完全断链的封闭不可达死区。
2. 依据 ADR-003 决策边界：本批次删除上述 10 个不可达前端文件及其专属的 3 份单测（`app-actions.test.js`、`app-tabs.test.js`、`apps-store.test.js`），并同步移除 `index.js` 死注释、`hub-ui-kit.test.js` 对已删文件的 2 条专属断言、`dsh.manifest.json` 与 `plugins.registry.json` 中的死槽位条目、`dev-doctor.sh` 保活检查点及 `client-window-seams.md` 过期消费者说明。
3. **保留范围**：`plugins/plugins/omnimux/src/apps/` 后端模块、`api-apps.js` / `api.js` / `api.test.js`、`DshPluginsSection.jsx`（活跃设置/插件管理器面板）以及覆盖在线 `conversation-box.js` / `conversation-collapse.js` 的 `apps-stage-box.test.js` 均完整保留并继续通过测试。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/app-actions.test.js` :: `accepts installed and update, rejects the rest`
- `plugins/plugins/omnimux/src/client/app-actions.test.js` :: `appears only for installed and update cards`
- `plugins/plugins/omnimux/src/client/app-actions.test.js` :: `canOpen`
- `plugins/plugins/omnimux/src/client/app-actions.test.js` :: `maps each state to its single primary action`
- `plugins/plugins/omnimux/src/client/app-actions.test.js` :: `needsIdentity`
- `plugins/plugins/omnimux/src/client/app-actions.test.js` :: `only fires for the identity capability`
- `plugins/plugins/omnimux/src/client/app-actions.test.js` :: `overflow menu slot`
- `plugins/plugins/omnimux/src/client/app-actions.test.js` :: `primary action slot`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `TABS_CHANGED_EVENT`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `defaults bad rows and drops rows without an id`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `degrades to direct openApp when __omnimuxAuth is absent or not a function`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `falls back to id when title is empty and passes kind: explicit`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `gates openApp through window.__omnimuxAuth.ensureLogin when available with kind: explicit`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `inserts before null when the entry is last`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `inserts the container right after the apps entry`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `is a no-op when the container already follows the entry`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `maps view rows to render models`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `placeTabsContainer`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `refuses entries without a parent`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `safeOpenApp (Auth Guard)`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `safely no-ops when id is empty or null`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `tabRowModel`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `treats missing or malformed views as empty`
- `plugins/plugins/omnimux/src/client/app-tabs.test.js` :: `uses the contract literal`
- `plugins/plugins/omnimux/src/client/apps-store.test.js` :: `apps store`
- `plugins/plugins/omnimux/src/client/apps-store.test.js` :: `toggles, claims the stage, and notifies subscribers`
- `plugins/plugins/omnimux/src/client/hub-ui-kit.test.js` :: `positions AppsStage with --stage-* and kit PageHeader`
- `plugins/plugins/omnimux/src/client/hub-ui-kit.test.js` :: `keeps the Apps page stage inside the viewport and scrollable`

原断言与变更说明：上述 3 份已删单测文件中的 26 条用例与 `hub-ui-kit.test.js` 中的 2 条 `AppsStage.jsx` 专属用例，均仅测已停用并从 `client/index.js` 断链删除的 Hub 应用货架前端组件（`AppsStage.jsx`、`PluginsSection.jsx`、`plugin-helpers.jsx`、`app-actions.js`、`app-tabs.js`、`apps-store.js`）；这些能力已由独立垂直插件与 `DshPluginsSection.jsx` 承接，且运行期入口已不再引用该货架 UI。保留在线 `apps-stage-box.test.js`、`api.test.js`、`src/apps/*.test.js` 与 `hub-ui-kit.test.js` 其余全部断言未改并通过。
