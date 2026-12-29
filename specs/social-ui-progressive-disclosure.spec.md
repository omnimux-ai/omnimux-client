# 社媒运营插件低频功能渐进式收拢规格

- **关联工单**：Closes #1448
- **所属包**：`plugins/plugins/omnimux-social`
- **决策级别**：`L1`

## 变更概要

按用户确认的交互演示方案，在不删减任何功能、确认守卫或可访问性契约的前提下，对三个主页面执行渐进式收拢：

1. **风控详情（`RiskGuardTab`）**：隐藏为 0 的统计指标与正常账号多余的「通过」徽标、空纯净度行和闲置恢复探针行；账号风控卡片移至筛选栏下方，底部固定最多 1 个主操作按钮（「去验证」或「对齐时区语言」），次级操作（「锁定/解锁出口 IP」「恢复探测」「人工解封」）收进每卡更多菜单；「风控预设」与闲置「浏览器养号与多日排程」折叠至底部并显示摘要（存在进行中任务时自动展开）。
2. **新建发布（`PublishComposer`）**：将视频自定义封面、可见范围、发布方式、后台无头执行与定时错峰参数收拢进单一「更多发布设置」折叠面板，摘要实时显示非默认项标签，并在出现非默认配置、不兼容提示、封面上传或首帧提取失败时自动展开。
3. **账号矩阵（`AccountsMatrixTab`）**：将低频工具栏按钮「矩阵预检」收进右侧「更多账号操作」菜单。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/anti-risk-ui.test.js` :: `bundles RiskGuardTab and RuntimeEnvTab with new anti-risk controls and zero middle dots`
  - 原断言：校验打包产物包含卡片内联按钮属性 `data-lock-exit-ip-btn` 与 `data-unlock-exit-ip-btn`。
  - 必须改的理由：按用户确认的渐进式收拢设计，「锁定出口 IP」与「解锁出口 IP」已从卡片底部平铺按钮迁入每卡更多菜单（`data-risk-card-menu`），因此组件源码不再输出这两个内联按钮属性，功能入口与确认弹窗保持不变。
  - 新期望证据：断言打包产物包含 `data-risk-card-menu`、`data-risk-presets`、`data-risk-warmup-card`、`data-risk-go-verify-btn`、`data-align-locale-btn`，并继续严格校验中英文词条键集合一致与零中点字符。

- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `converges header chrome, StatBar strips, card pills, disclosures, and modals across all 5 workspaces`
  - 原断言：在风控详情子页中仅断言存在任意一个 `details.omnimux-social-disclosure`，未约束「风控预设」与闲置「浏览器养号与多日排程」折叠默认态、零值指标隐藏与健康卡片精简；未校验账号工具栏菜单与发布高级设置折叠态。
  - 必须改的理由：原断言在 `ui-simplify.test.js` 的风控/发布/账号流程检查位置增加了新的收拢契约校验，并将风控卡片里的「恢复探测」「人工解封」点击路径改为先打开 `data-risk-card-menu` 再点击对应菜单项。
  - 新期望证据：新增断言验证风控预设与闲置养号折叠默认关闭（`open === false`）、为 0 的告警/高危/锁 IP 指标隐藏、健康风控卡隐藏「通过」徽标与恢复探针行、账号页「矩阵预检」位于 `data-accounts-more-menu` 菜单中、新建发布 `data-publish-advanced` 默认关闭并在切换到「存平台草稿」后自动展开更新摘要标签。
