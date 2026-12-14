# 移除社媒运营工作台右上角刷新与关闭按钮

- 追踪 Issue：[#925](https://github.com/omnimux-ai/omnimux-client/issues/925)
- 覆盖范围：`plugins/plugins/omnimux-social/src/client/SocialStage.jsx`、`ui-simplify.test.js`、`account-batch-actions.test.js`、`runtime-bootstrap.e2e.test.js`、`social-stage.e2e.test.js`

## 假设

1. 社媒运营工作台已接入工作台顶部页签栏，页签关闭由工作台页签栏统一承担，数据拉取由 `useSocialData` 的生命周期与切页可见性监听及轮询自动刷新承担；从 `SocialStage.jsx` 的 `PageHeader` 移除 `onRefresh` 与 `onClose`（及 `refreshTitle`/`closeTitle`）后，界面将与其他一级工作台页（`AssetsStage`、`InspirationStage`、`ProjectLibraryPage`）保持一致且不影响账号与发布数据的自动重载。
2. 将 `ui-simplify.test.js`、`account-batch-actions.test.js` 与 `runtime-bootstrap.e2e.test.js` 中原先依赖顶栏刷新按钮触发的数据重载改为通过切出再切回 `visible` 触发，可以等价验证过期自定义分组过滤器的自动重置、代理变更后的网络缓存失效以及运行时状态刷新行为。

## 证伪方式

1. 挂载真实 `SocialStage` 组件运行 `omnimux-social` 全套单测与真实 DOM 渲染测试，验证 `header button[aria-label="刷新"]` 与 `header button[aria-label="关闭"]` 均不再渲染，且在隐藏/重现或切页恢复时 `useSocialData` 仍能拉取最新分组并重置失效筛选条件。
2. 运行全仓一级页舞台契约（`verify:stages`）、滚动契约（`verify:stage-scroll`）、页头内距契约（`verify:stage-inset`）与 UI 静态门禁（`test:ui`、`lint:i18n`），确认无任何契约或国际化回归。

## 旧标准变更

因移除社媒运营页右上角刷新按钮并改为通过页面可见性重载触发列表刷新，以下既有测试用例断言已按新产品交互同步更新：

- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `resets stale groupFilter when custom groups disappear on reload`
- `plugins/plugins/omnimux-social/src/client/account-batch-actions.test.js` :: `supports card & table multi-select, Shift range select, floating batch bar & inline network pills`
- `plugins/plugins/omnimux-social/src/client/runtime-bootstrap.e2e.test.js` :: `shows unavailable MCP as an error and restores the real empty count after refresh`
