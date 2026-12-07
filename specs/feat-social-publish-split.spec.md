# feat(omnimux-social): split publish workspace with slide-over account drawer (#760)

## Scope

- Refactor the `omnimux-social` Publish Compose workspace into a two-column split layout (`PublishComposer.jsx`), replacing the inline account grid and `PublishPreviewCard.jsx` preview panel:
  - Left fixed-width (`272px`) selected accounts rail (`批量设置` global entry, account search, per-account cards with avatar, platform badge, status/validation dot, single-click switch to standalone edit, `已自定义` override badge, and hover/focus remove control), plus `+ 选择账号` to open the drawer.
  - Right composition form anchored by a conditional login-health alert banner (rendered only when at least one selected account has `expired` / `needs_login` / `suspended` state, offering `启动` for single-profile issues or `前往账号矩阵`) and a sticky bottom submission bar (`保存草稿` / `立即发布`).
- Add a right slide-over two-column account selector drawer (`PublishAccountSelectorDrawer.jsx`) triggered before entering compose (`新建发布`, clicking `撰写内容` with zero selected accounts, initial mount of empty-records compose with active accounts, or `+ 选择账号` in the rail):
  - Left column (`204px`) provides platform search and filter list with real brand icon backgrounds (`platforms.js`) and active counts (omitting `0`).
  - Right column provides visible `全选` checkbox with indeterminate state, `清空`, account search, and `PublishAccountPicker` selection cards, plus bottom bar (`已选择 N 个账号`, `取消`, `确认添加`).
- Introduce pure client draft state and submission grouping (`publish-draft-state.js`, `PublishHubTab.jsx`) supporting shared batch defaults, per-account overrides (`已自定义`), strict capability/title-limit validation across selected accounts, stale upload epoch guarding, visibility clamping across multi-platform intersections, and sequential grouped submission via `/publish/records` and `/publish/now` with partial-failure retention.

## Acceptance Criteria

1. Triggering `新建发布` or switching to `撰写内容` with zero selected accounts opens `[data-account-drawer="true"]` without leaving or wiping the underlying view until `确认添加` (`[data-drawer-confirm-accounts="true"]`) is confirmed; canceling preserves the previous state.
2. Inside the drawer, platform search, platform filtering, visible `全选` / indeterminate checkbox, `清空`, account search, and selection count sync accurately across platforms, using streamlined avatar + platform badge + nickname + login status cards.
3. Confirming selected accounts enters the split workspace rendering `.omnimux-social-pub-accounts-rail` on the left and `.omnimux-social-pub-form` on the right; clicking any rail account allows standalone overrides without corrupting batch defaults, and per-account constraint violations disable submit with inline account-level status errors.
4. Submitting multi-platform or individually customized accounts groups payloads by `(platform, payloadSignature)`, invokes `/publish/records` and `/publish/now` sequentially, and on mid-batch failure retains only unsent accounts cleanly.
5. Light theme, dark theme, and `390px` narrow viewports show zero horizontal overflow (`scrollWidth <= 390`) in built-bundle Chromium verification, with `omnimux-social` tests passing (`118/118`), `verify:dsw-tokens`, `guard:popover`, `doc-lint`, `verify-test-standard-declarations`, and `copy-lint` passing (`0` violations).

## 假设

1. 后端既有 `POST /publish/records` 与 `POST /publish/now` 为单平台请求契约，因此在前端按 `(platform, payloadSignature)` 顺序分组提交可在零后端协议改动的条件下同时满足同平台批量合并与多平台单账号独立设置。
2. 抽屉确认后才将所选账号写入编排态，取消抽屉可无损保留原列表视图与草稿数据；当多平台交集将批量可见性收敛为仅公开时，同步收窄 `batchDraft.visibility` 可保证显示状态与最终提交载荷一致。

## 证伪方式

- 在隔离工作树运行 `omnimux-social` 全量单测、UI 规则门禁（`test:ui` / `verify:dsw-tokens` / `guard:popover` / `copy-lint`）及真实构建产物 Chromium 多主题与 `390px` 视口验证；若出现 `UI01` 违规、抽屉取消误清列表、分组提交跨平台串包、详情抽屉媒体溢出或窄屏横向滚动（`scrollWidth > 390`）即证伪并修复。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/publish-account-picker.test.js` :: `renders avatar + platform badge, nickname, and uniform status while omitting profile container metadata`
  - 原断言：直接在发布页 DOM 宿主内查找 `.omnimux-social-pub-account-grid` 与 `[data-platform-pill]` 切换平台并核验账号卡片。
  - 变更理由：按 #760 将选号入口迁至进入编辑页前滑出的双栏右侧抽屉 `[data-account-drawer="true"]` 与左侧平台筛选 `[data-drawer-platform]`，确认后再渲染左栏 `.omnimux-social-pub-accounts-rail`。
  - 新期望证据：改为断言空记录进入时先弹出抽屉并保留原卡片头像、平台角标与状态校验，确认后左栏渲染选中账号；新增 `publish-split-layout.test.js` 覆盖抽屉取消/跨平台全选全流程。

- `plugins/plugins/omnimux-social/src/client/publish-workbench.test.js` :: `opens directly into 2-column compose workbench when publishRecords is empty without legacy raw path field`
  - 原断言：空发布记录进入时直接命中两栏预览列 `.omnimux-social-pub-preview-col` 与本地预览文案，且页面不存在任何 `[role="dialog"]`。
  - 变更理由：按 #760 设计，进入发布编排前须先滑出右侧选择账号抽屉（`[data-account-drawer="true"]`）选定账号，同时移除旧右侧 `PublishPreviewCard.jsx` 预览列改为左账号列表右表单结构。
  - 新期望证据：更新用例名称及断言为先验证滑出选号抽屉与左账号栏 `.omnimux-social-pub-accounts-rail`（并确认旧预览列移除），保留无原始路径输入框等表单契约校验。

- `plugins/plugins/omnimux-social/src/client/publish-workbench.test.js` :: `supports IME-guarded hashtag chips, real pill switch, live preview sync, and draft creation with mediaHashes`
  - 原断言：通过 `[data-platform-pill]` 切平台后断言 `.omnimux-social-pub-preview-col` 预览图及 `#中文候选` / 无头文案同步。
  - 变更理由：移除 `PublishPreviewCard.jsx` 实时预览卡改为左右编排后，`.omnimux-social-pub-preview-col` 与 `.omnimux-social-preview-img` 不再渲染，平台切换通过选号抽屉与左栏完成。
  - 新期望证据：在抽屉选中账号进入编排后验证媒体上传缩略图 `.omnimux-social-media-thumb-el`、标题/正文计数、IME 保护标签、无头开关与 `/publish/records` 真实提交载荷；独立编辑与批量分组提交由 `publish-split-layout.test.js` 补充覆盖。

- `plugins/plugins/omnimux-social/src/client/publish-workbench.test.js` :: `constrains modes, visibilities, and title limits dynamically across XHS, YouTube, and X`
  - 原断言：在页内点击 `[data-platform-pill="xhs" | "bilibili" | "youtube"]` 切换平台验证字数上限、可见性与媒体兼容裁剪。
  - 变更理由：原页内平台胶囊行已被左侧发布账号列表与右侧选择账号抽屉替代，能力约束按选中账号实时计算。
  - 新期望证据：通过辅助函数在抽屉内勾选对应平台单账号并选择模式，继续逐项断言 Bilibili 80 字限制、XHS 20 字限制阻断提交与 YouTube 切视频自动清理不兼容 PNG 媒体。

- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `converges header chrome, StatBar strips, card pills, disclosures, and modals across all 5 workspaces`
  - 原断言：在编辑子标签直接检查页内 `[data-platform-pill="tiktok"]` 计数隐藏逻辑及 `.omnimux-social-pub-preview-col` 预览卡底部收敛格式。
  - 变更理由：编辑子标签已重构为先触发右侧选号抽屉（左侧平台筛选继承 `0` 计数隐藏规则）与左账号栏右表单布局，旧预览卡随本次重构下线。
  - 新期望证据：断言空选切换触发 `[data-account-drawer="true"]`、抽屉 `[data-drawer-platform]` 展示真实计数并隐藏 `0`，确认后呈现 `.omnimux-social-pub-accounts-rail` 与 `.omnimux-social-pub-form` 且无 `.omnimux-social-kv-list` 冗余表。
