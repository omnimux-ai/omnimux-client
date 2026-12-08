# feat(omnimux-social): 账号卡片多选与复制悬停显隐及状态文案简化 (#797)

## 变更概要

1. 在 `AccountCard.jsx` 与 `styles.js` 中，将卡片头部左侧平台图标与多选复选框收口至共用 `16×16` 前导锚点 `.omnimux-social-acc-lead`：静息态隐藏复选框并与下方 `16×16` 元数据图标左缘对齐，在卡片悬停、焦点移入、已选中、多选模式（`data-selecting="true"`）及触摸端下显示，消除切换时的标题水平位移。
2. 将 `.omnimux-social-acc-copy` 默认态改为 `opacity: 0; pointer-events: none;`，仅在卡片悬停、焦点移入与触摸端下显示。
3. 移除账号卡片底部「详情」幽灵文字按钮，保留点击卡片主体（非修饰键）直接打开 `AccountInspectorDrawer` 的主路径，并将 `.omnimux-social-acc-handle` 改用 `dsh-ui-kit` `<Button variant="ghost" size="xs" staticScale>` 保持键盘可达与截断。
4. 在 `locales.js` 中将登录状态文案由「会话在线」「会话过期」（英文 `Logged In`）简化为「在线」「已过期」（英文 `Online` / `Expired`）。

## 旧标准变更

由于卡片底部「详情」文字按钮已在设计要求下正式移除并收敛为点击卡片打开详情抽屉，下列 3 条既有 E2E/简化用例中原先查找并点击卡片内 `zh.inspectAction`（「详情」）按钮的定位逻辑必须同步改为断言卡片无「详情」按钮并直接点击账号卡片打开抽屉：

- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `renders real SocialStage DOM: SearchField live filters & clears, FilterBar uses 全部, keyboard card selection opens drawer, and tab switch works`
  - 原断言：`const inspectBtn = [...firstCard.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.inspectAction)` 且断言该按钮存在。
  - 变更理由：卡片底栏不再渲染 `zh.inspectAction`（「详情」）文字按钮，该按钮已由卡片主体点击及溢出菜单详情项替代。
  - 新期望证据：断言 `firstCard` 不存在 `zh.inspectAction` 按钮、保留键盘可达的 `button.omnimux-social-acc-handle`，且点击 `firstCard` 后直接打开含 `zh.inspectorTitle` 的 `[role="dialog"]` 详情抽屉。

- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `guards offline startup, filtered empty reset, drawer dirty close, runtime proxy port validation, and publish draft Edit/discard flow`
  - 原断言：通过查找并点击 `[data-account-id="acc_ok"]` 内文为 `zh.inspectAction` 的按钮打开抽屉并测脏关闭确认守卫。
  - 变更理由：卡片上「详情」文字按钮已按需求移除，直接点击卡片打开抽屉为当前唯一卡片内直达路径。
  - 新期望证据：断言 `[data-account-id="acc_ok"]` 内不存在 `zh.inspectAction` 按钮，直接点击该卡片打开详情抽屉并完整通过脏关闭确认弹窗测试。

- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `renders AccountInspectorDrawer consistency check badges without ReferenceError and closes portaled overlays when SocialStage becomes hidden`
  - 原断言：通过查找并点击 `[data-account-id="acc_chk"]` 内文为 `zh.inspectAction` 的按钮打开抽屉检查一致性检查行渲染。
  - 变更理由：卡片上「详情」文字按钮已按需求移除，直接点击卡片打开抽屉为真实用户路径。
  - 新期望证据：直接点击 `[data-account-id="acc_chk"]` 打开 `AccountInspectorDrawer`，继续断言 `Timezone offset mismatch check` 与一致性徽章渲染无误并在隐藏阶段时自动关闭。
