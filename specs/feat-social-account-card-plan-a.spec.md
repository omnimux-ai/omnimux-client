# feat(omnimux-social): 账号矩阵卡片精炼改版与分组菜单（方案 A）

## 问题与目标

当前 [`AccountCard.jsx`](../plugins/plugins/omnimux-social/src/client/AccountCard.jsx) 每张卡片重复展示文字标签（「指纹容器」「代理出口」），缺少容器标识一键复制、运行中窗口状态与关闭入口，也缺少高频账号/指纹操作入口（探测登录态、重新登录、指纹检测、重随指纹、归档、删除），导致频繁进出抽屉与运行环境页。

按方案 A 在不破坏账号主角心智与已有测试契约的前提下完成改版：
- 保留 `dsh-ui-kit` 与 `--dsw-alias-*` / `--dsw-specific-*` / `--dsw-radius-*` 语义 Token 体系（零裸 Hex/rgba，零 `transition: all`）。
- 高保真演示先行并通过亮/暗主题与 390px 窄屏真实浏览器检查。

## 实现范围

1. **后端与接口补齐**
   - [`dispatcher.js`](../plugins/plugins/omnimux-social/src/dispatcher.js)：`enrichAccounts` 补充返回 `profilePersona` 与 `proxyKind`。
   - [`http-routes.js`](../plugins/plugins/omnimux-social/src/http-routes.js) 与 [`api.js`](../plugins/plugins/omnimux-social/src/client/api.js)：新增 `POST /omnimux/social/accounts/:id/stop` 路由与前端 `stopAccountBrowser` 调用，映射 `stop_browser`。
2. **账号卡片与分组 `⋮` 溢出菜单**
   - [`icons.jsx`](../plugins/plugins/omnimux-social/src/client/icons.jsx) & [`locales.js`](../plugins/plugins/omnimux-social/src/client/locales.js)：新增线性单色图标与中英双语词条，全表同步且零中点符号。
   - [`AccountCard.jsx`](../plugins/plugins/omnimux-social/src/client/AccountCard.jsx)：改为图标引导紧凑元数据行（容器单行省略 + OS 标记 + `CopyButton` 一键复制、代理/直连 + 协议标记、非默认分组、非正常防关联警告；隐藏默认分组与通过角标）；底部保留 AI 授权开关与常驻 `打开窗口` 按钮，叠加官方 `<Menu>` 驱动的三段式分组 `⋮` 菜单（窗口与会话 / 详情与指纹 / 归档与危险删除）。
   - [`styles.js`](../plugins/plugins/omnimux-social/src/client/styles.js)：严格消费语义 Token 定义紧凑卡片样式与悬停焦点强化。
3. **矩阵页与抽屉联动**
   - [`AccountsMatrixTab.jsx`](../plugins/plugins/omnimux-social/src/client/AccountsMatrixTab.jsx) & [`AccountInspectorDrawer.jsx`](../plugins/plugins/omnimux-social/src/client/AccountInspectorDrawer.jsx)：打通卡片菜单全部分支（含删除二次确认弹窗 `ConfirmModal` 与抽屉内自动发起重登）；抽屉新增 `基础信息` 编辑区（展示名称、分组标签、备注保存）与运行中 `关闭窗口` 按钮。

## 验收标准

- `omnimux-social` 构建与单测（含新增 [`account-card-menu.test.js`](../plugins/plugins/omnimux-social/src/client/account-card-menu.test.js) 及存量 `ui-simplify.test.js`、`social-stage.e2e.test.js`）全部通过。
- 全仓 `build:all`、`verify:dsw-tokens`、`verify:stages`、`test:ui`、`verify-anti-slop`、`verify:product-baseline`、`verify:tools`、`test:agent-tools`、`qa:gate`、`workspace-check` 全绿。
- 真实浏览器渲染工作树产物覆盖亮/暗双主题、展开 `⋮` 菜单、抽屉与 `390px` 窄屏无溢出与无视觉遮挡。
