# feat(omnimux-social): 账号矩阵多选与环境批量操作

## 目标

为社媒账号矩阵补充卡片与表格统一的勾选多选能力，选中后弹出底部非占位悬浮批量操作栏，支持对所选账号环境执行批量`启动`、条件`关闭窗口`、`检测网络`（含卡片内联延迟/异常回显）、`更多`（探测登录态、防关联检查、归档或恢复）与二次确认`删除`，并同步提供同源后端批量分发接口与 Agent 工具契约。

## 改动范围

1. **后端接口与工具契约**
   - [`dispatcher.js`](../plugins/plugins/omnimux-social/src/dispatcher.js)：`enrichAccounts` 暴露 `resolvedProxyId`、`proxyLatencyMs`、`proxyLastOk`、`proxyLastError`、`proxyCheckedAt`；`manageAccount` 新增 `check_network`（直连账号返回 `skipped`）与 `batch`（校验动作白名单与去重上限 100，按动作分派，其中 `check_network` 按唯一 `proxyId` 去重并发 4 测活，删除强制 `confirm: true`，单条异常隔离不中断整批）。
   - [`http-routes.js`](../plugins/plugins/omnimux-social/src/http-routes.js) 与 [`api.js`](../plugins/plugins/omnimux-social/src/client/api.js)：在通用 `:id` 匹配前注册 `POST /accounts/batch` 与 `POST /accounts/:id/check-network`。
   - [`index.js`](../plugins/plugins/omnimux-social/src/index.js) 与 [`plugin-agent-tools-inventory.md`](../plugins/docs/contracts/plugin-agent-tools-inventory.md)：更新 `social_accounts_manage` 的 `action`、`accountIds`、`batchAction` 参数契约与说明清单。
2. **多选交互与悬浮批量栏**
   - [`locales.js`](../plugins/plugins/omnimux-social/src/client/locales.js)：新增双语多选、批量栏与网络状态词条（零中点）。
   - [`AccountCard.jsx`](../plugins/plugins/omnimux-social/src/client/AccountCard.jsx) & [`AccountTable.jsx`](../plugins/plugins/omnimux-social/src/client/AccountTable.jsx)：卡片左上与表格`账号`列前置 `16×16` 复选框（保持表格 8 列不变），卡片代理行展示内联网络延迟/异常状态标签，卡片 `⋮` 菜单新增`检测网络`。
   - [`AccountsMatrixTab.jsx`](../plugins/plugins/omnimux-social/src/client/AccountsMatrixTab.jsx) & [`styles.js`](../plugins/plugins/omnimux-social/src/client/styles.js)：维护多选集合（`Shift+Click` 连选、`Esc` 清空、筛选裁剪防误删）与不透明底部悬浮批量栏、批量删除 `ConfirmModal`。
3. **测试**
   - [`account-batch-actions.test.js`](../plugins/plugins/omnimux-social/src/client/account-batch-actions.test.js)：覆盖 `POST /accounts/batch`、代理去重测活、`confirm: true` 守卫、`social_accounts_manage` 工具及 JSDOM 多选/连选/筛选裁剪/批量操作全路径。

## 验收标准

- 后端单测与工具契约验证通过：`check_network` 与 8 种 `batchAction` 均能独立隔离失败并保留 `batch_delete` 二次确认拦截；`verify:tools` 与 `test:agent-tools` 通过。
- 真实构建产物 Chromium 检验通过：多选蓝色选中态、悬浮底栏不挡卡片与不抖动、`检测网络` 后卡片内联显示 `ms` / 异常徽标、亮色`更多`菜单、批量删除确认弹窗及 `390px` 窄屏零横向溢出（`scrollW === 390`）。

## 假设

1. 表格视图将全选与行复选框合入既有`账号`列，可在保持 8 列语义稳定（不破坏既有列数测试）的同时提供完整多选与 Shift 连选能力。
2. 当筛选条件或数据刷新导致已勾选账号不再处于当前过滤列表时，自动从选中集剔除可杜绝隐藏记录被意外批量操作或误删。

## 证伪方式

- 在工作树执行全量单测、工具契约门禁与真实 Chromium 五场景 QA；若表格列数变更、筛选隐藏项仍被批量删除、批量测活未按代理去重或 `390px` 下批量栏引发横向滚动即证伪并修正。
