# 规格：Wave 3 资源库与市场插件界面精简及 SaaS 术语统一 (Issue #1012)

## 背景与目标

基于 Wave 3 跨插件只读审计，本波次聚焦素材与市场生态四款插件（`omnimux-assets`、`omnimux-products`、`omnimux-inspiration`、`omnimux-market`），严守 `--dsw-alias-*` 语义 Token 单一真源并保留全部桌面 Golden E2E 与场景标签一致性契约，重点解决：

1. **界面冗余元素与装饰符号清理**：
   - 清理 `PageHeader` 冗余副标题、多处顶部冗余 `<Divider>`、表单多重复读提示、无功能的 `Coming` 占位卡、`MarketingInsightModal` 死刷新按钮，以及无 `onClick` 效果的自解释标签。
   - 清除界面可见中点分隔符（U+00B7，豁免外国译名间隔号如 `韦斯·安德森`）、国旗/功能 Emoji（`🇺🇸`、`📅`、`⚡🎯📖🔍🚀📑`、`✨`）、原始 Unicode 文本图标（`▾▸×→|`）与占位符结尾 ASCII `...`、`全部+维度` 首项冗余后缀，替换为矢量图标与标准文本。
2. **角标、贴纸与多级嵌套卡片收口**：
   - 删除缩略图封面角标与按钮复读角标（`omnimux-assets` 类型角标、`omnimux-products` 重复主封面徽标、`omnimux-inspiration` 轮播顶部重复胶囊与示例角标、`omnimux-market` 分组重复火苗/上新/`MIT` 与按钮复读角标）。
   - 将常规计数、版本标签、常规状态胶囊与内置标识降级为克制纯文本（保留 `omnimux-market` 中受 Golden E2E 守护的 `已内置` / `Built-in` 文本），压平多层嵌套边框卡片（`RecipeBatchModal`、`AssetVersionDrawer`、`ProductStrategyFields`、`SuiteDetailModal`）。
3. **跨插件 SaaS 术语统一与可读字号提升**：
   - 统一 `产品库`、`资产库`、`技能`、`加入对话`、`复制引用`、`复刻`、`内容拆解`，修正 `omnimux-market` 专家市场拟人职场词（`已入职`/`可聘用`/`已离职` -> `已启用`/`未安装`/`已停用`），将 `技能/专家` 改为 `技能专家`，重写 `omnimux-market` 截断英文简介、移除 `omnimux-inspiration` 内部工具 slug/Agent 路由提示词泄漏与过期 RSS 描述。
   - 将可读正文与辅助元信息 `< 12px` 字号统一提升至 `12px`，清理卡片渐变光晕及点阵噪点背景，消除瞬态提示引发的布局跳动。

### 明确范围（In Scope）
- `plugins/plugins/omnimux-assets/{src,tests,locale,dsh.manifest.json}/**`（不改动 227 份 `cloud-catalog/all/*.json`，在展示组件做安全清洗）
- `plugins/plugins/omnimux-products/{src,tests,locale,dsh.manifest.json}/**`
- `plugins/plugins/omnimux-inspiration/{src,tests,locale,dsh.manifest.json}/**`
- `plugins/plugins/omnimux-market/{src,tests,locale,catalog,dsh.manifest.json}/**`

### 明确例外（Waived / Out of Scope）
- 外国专有名词译名间隔号（如 `omnimux-inspiration/src/explore/catalog.js` 中的 `韦斯·安德森`）属于中文人名正字法，不在清理范围。
- 桌面 Golden E2E 及严格场景对齐契约选择器保持受保护：`omnimux-products`（`产品库` / `Products`、`暂无产品数据。` / `No products yet.`、`本地` / `Local`）、`omnimux-inspiration`（`灵感社区暂无数据` / `Inspiration community is empty`、`爆款趋势`/`灵感库`/`账号监控`）、`omnimux-market`（`插件专栏` / `Plugins`、`已内置` / `Built-in` 可见文本、6 项纯汉字场景词及 `爆款图文裂变` 标题）。

## 既有先例与设计对齐
- `plugins/packages/dsh-ui-kit` 与 `plugins/scripts/dsw-token-allowlist.json` 为组件原语与语义 Token 真源。
- `omnimux-market/src/client/skill-scenario.test.js` 与 `plugins/scripts/verify-stage-inset-contract.mjs` 守护跨文件场景词对齐及 `12px 20px 32px` 内距契约。

## 假设
- 通过清理冗余副标题、封面角标、Emoji 与工程黑话并将辅助信息降级为清晰纯文本，用户在四大插件中的浏览、筛选、创建、编辑、安装与加入对话路径保持完整且信息密度更合理。

## 证伪方式
- 运行全仓 `build:all`、`workspace-check`、`verify-app-local-plugins`、`test:ui`、`lint:i18n`、`verify:dsw-tokens`、`guard:popover`、`verify:stages`、`verify:stage-scroll`、`verify:stage-inset`、`check:boundaries`、`verify:silent-catch:diff`、`verify-test-standard-declarations`、`verify-fix-regression-test`、`auto-qa-gate --diff` 及四款插件全量单测、E2E 与类型检查；任一断言或门禁失败即证伪当前修改。

## 旧标准变更

- `plugins/plugins/omnimux-assets/src/client-layout.test.js` :: `conforms to 4-layer hierarchy in AssetsStage.jsx`
- `plugins/plugins/omnimux-assets/src/client/AssetBrowse.test.js` :: `drops the media badge for previewable cards and keeps it for the rest`
- `plugins/plugins/omnimux-assets/src/client/AssetBrowse.test.js` :: `ships the icon, the API call and the bilingual label`
- `plugins/plugins/omnimux-assets/src/client/AssetBrowse.test.js` :: `renders audio card icon/badge and allows clicking video thumbnail to open modal`
- `plugins/plugins/omnimux-assets/src/client/AssetGrid.test.js` :: `contains complete i18n locales for card actions in zh and en`
- `plugins/plugins/omnimux-assets/src/client/AssetGrid.test.js` :: `conforms to 16:10 equal-height horizontal tray grid and unified contain presentation`
- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal.test.js` :: `contains valid modal localization in zh and en`
- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal.test.js` :: `localizes the save action in zh and en`
- `plugins/plugins/omnimux-assets/src/client/AssetTextEditorModal.e2e.test.js` :: `AssetTextEditorModal E2E: edit, undo/redo, search, save, snapshots, diff/revert, 409 conflict & unsaved close`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `names the new 素材 category in both dictionaries`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `branches the card body on the row kind`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `shows the description on text and voice rows only`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `keeps the retired save keys dead and the card save keys live`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `opens the row preview from the card and from its body`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `mirrors the approved aria template onto title so hover shows 名称 · 试听/停止`
- `plugins/plugins/omnimux-assets/src/client/CloudCategoryRow.test.js` :: `CloudCategoryRow renders section header, scroll container, and scroll buttons`
- `plugins/plugins/omnimux-assets/src/client/GenerationsIntegration.test.js` :: `declares 4 first-level tabs including generations in AssetsFilterBar`
- `plugins/plugins/omnimux-assets/src/client/GenerationsIntegration.test.js` :: `contains valid i18n locales for generations in both zh and en`
- `plugins/plugins/omnimux-assets/src/client/GenerationsIntegration.test.js` :: `maps source badge texts accurately`
- `plugins/plugins/omnimux-assets/src/client/ProductsIntegration.test.js` :: `contains valid i18n locales for product integration in both zh and en`
- `plugins/plugins/omnimux-assets/src/client/ProductsIntegration.test.js` :: `switches action row buttons dynamically when sourceTab is product`
- `plugins/plugins/omnimux-assets/src/client/format.test.js` :: `formatTimeAgo: N分钟前（1~59分钟）`
- `plugins/plugins/omnimux-assets/src/client/format.test.js` :: `formatTimeAgo: N小时前（1~23小时）`
- `plugins/plugins/omnimux-assets/src/client/format.test.js` :: `formatTimeAgo: 天数与月年梯级（标准多少时间前）`
- `plugins/plugins/omnimux-assets/src/client/format.test.js` :: `formatTimeAgo: 支持 Date 实例与 ISO 字符串输入`
- `plugins/plugins/omnimux-assets/src/client/media-preview-modal.e2e.test.js` :: `streams audio/video with 206 Range, opens playable modal on video thumbnail click & audio click, resets on switch/error, and delivers media payloads`
- `plugins/plugins/omnimux-assets/src/client/ux-overhaul-assets.test.js` :: `keeps symmetric zh/en locales, unifies labels, drops fake import promise, and removes EN glitches`
- `plugins/plugins/omnimux-assets/src/client/ux-overhaul-assets.test.js` :: `removes fake import button, clears selection off local tab, and fixes batch ConfirmModal copy`
- `plugins/plugins/omnimux-assets/src/client/ux-overhaul-assets.test.js` :: `drops stale out-of-order GenerationsView responses, preserves grid on refresh error or malformed payload, and keeps directory extension in AddAssetDialog`
- `plugins/plugins/omnimux-assets/src/client/ux-overhaul-assets.test.js` :: `asset removal dialogs localize the exact selection and dispatch only the chosen action (#519 removal property)`
- `plugins/plugins/omnimux-assets/src/client/ux-overhaul-assets.test.js` :: `renders single-vs-batch removal ConfirmModal copy with linked asset name and verbatim $& characters in ProductTab and AssetsStage`
- `plugins/plugins/omnimux-assets/src/client/ProductsIntegration.test.js` :: `product cards omit the copy-cite actions row and keep only title and sub description`
- `plugins/plugins/omnimux-products/src/client/strategy-form-fields.test.js` :: `A6 / §4: the copy refinement list landed on both sides`
- `plugins/plugins/omnimux-products/src/client/url-import-bar.test.js` :: `ships the seven url-import keys in both dictionaries`
- `plugins/plugins/omnimux-products/src/client/url-import-bar.test.js` :: `reads the empty-page answer as its own message, not a generic failure`
- `plugins/plugins/omnimux-products/src/client/url-import-bar.test.js` :: `renders a visible selected state on the row that is the cover`
- `plugins/plugins/omnimux-inspiration/src/client/analysis-state.e2e.test.js` :: `analysis stays disabled across owner preview reopen, settles live and rejects stale reads`
- `plugins/plugins/omnimux-inspiration/src/client/card-to-chat.test.js` :: `sanitises the attachment file name`
- `plugins/plugins/omnimux-inspiration/src/client/card-to-chat.test.js` :: `mounts exactly one Markdown attachment on the current composer`
- `plugins/plugins/omnimux-inspiration/src/client/card-to-chat.test.js` :: `reports a duplicate instead of mounting the same card twice`
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `marks the source, names the collection and lists every member id in zh`
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `produces the English source label and read instruction`
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `names the file after the collection`
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `replaces characters that cannot survive a native file name`
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `trims long names and falls back to the id when the title is blank`
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `mounts exactly one Markdown file through the native intake without touching the draft`
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `does not upload a second copy of an already attached collection`
- `plugins/plugins/omnimux-inspiration/src/client/import-dialog-controls.test.js` :: `keeps zh/en keys aligned and updates submit / tags toggle copy`
- `plugins/plugins/omnimux-inspiration/src/client/import-landing-render.test.js` :: `imports content, follows it to a tab that shows it, and opens no preview`
- `plugins/plugins/omnimux-inspiration/src/client/inspiration-preview-data.test.js` :: `renders breakdown text without Markdown markers`
- `plugins/plugins/omnimux-inspiration/src/client/inspiration-sidebar-views.test.js` :: `switches between gallery and list views, opens docked polymorphic sidebar without middle dots, and expands to modal`
- `plugins/plugins/omnimux-inspiration/src/client/rival-first-fetch.e2e.test.js` :: `shows the E2 promise while collecting and the works appear without a manual refresh`
- `plugins/plugins/omnimux-inspiration/src/client/rival-first-fetch.e2e.test.js` :: `renders the stopped reason and re-queues on retry — the promise comes back`
- `plugins/plugins/omnimux-inspiration/src/client/rival-first-fetch.e2e.test.js` :: `consumes the server-shipped interval, not a hardcoded one`
- `plugins/plugins/omnimux-inspiration/src/client/rival-masonry.test.js` :: `velocity 结构化描述（vph/multiplier 无 text）→ 也判为可渲染胶囊（#3113 服务端事实形态）`
- `plugins/plugins/omnimux-inspiration/src/client/rival-masonry.test.js` :: `velocity 是对象但 text 为空 → 与无胶囊同高，不预留 36px`
- `plugins/plugins/omnimux-inspiration/src/client/rival-post-card.test.js` :: `结构化 average 档渲染「均速 {v}」，无趋势图标`
- `plugins/plugins/omnimux-inspiration/src/client/rivals-layout-render.test.js` :: `keeps the shell on screen on every tab, 对标账号 included`
- `plugins/plugins/omnimux-inspiration/src/client/rivals-layout-render.test.js` :: `does not remount the shell when leaving and returning to 对标账号`
- `plugins/plugins/omnimux-inspiration/src/client/rivals-layout-render.test.js` :: `opens the account platforms from the shell row and queries the account list with them`
- `plugins/plugins/omnimux-inspiration/src/explore/component.test.js` :: `popular starters render 4 cards and marketing insight modal flows draft into input`
- `plugins/plugins/omnimux-inspiration/src/explore/component.test.js` :: `marketing insight modal flows draft into input when mounted directly`
- `plugins/plugins/omnimux-inspiration/src/explore/skills/skills-tab.test.js` :: `featured-skills-data: resolveSkillTitle & resolveSkillSummary 双语自适应与回退`
- `plugins/plugins/omnimux-market/src/tests/plaza-tools.test.ts` :: `PLAZA_PROMPT_LINES require composer chips and persist attachment`
- `plugins/plugins/omnimux-market/src/tests/plaza-tools.test.ts` :: `plaza_search model render lists catalog id labels so chips are not invented`
- `plugins/plugins/omnimux-market/src/tests/suite-install.test.ts` :: `真实套件 suite-social-content-team：装 5 条规则 + 7 个 Agent`


- `plugins/plugins/omnimux-market/src/client/preset-skill-lookup.test.js` :: `15 款技能都在货架上，且分类、文案、封面齐备`
- `plugins/plugins/omnimux-market/src/client/ux-overhaul-market.test.js` :: `M-03b: SkillPlaza drives PluginsColumnTab from api(installedPlugins) and recovers via Retry button`
- `plugins/plugins/omnimux-market/src/client/workbench-seat.test.js` :: `plaza title is 技能/专家 / Skills & Experts`
- `plugins/plugins/omnimux-market/tests/e2e/expert-market-avatars.spec.js` :: `E2E 专家市场卡片头像渲染：10 位 SOP 电商专家均以确定性像素小人展示、无 Topview 残留且默认可聘用`
- `plugins/plugins/omnimux-market/tests/e2e/market-aurora-gradient-cards.spec.js` :: `E2E-2 样式契约：点阵层升级为 14px 精致微孔光栅覆盖`
- `plugins/plugins/omnimux-market/tests/e2e/market-cards-5-columns.spec.js` :: `E2E-3 卡片内部排版与极光流光算法适配：标题与胶囊尺寸和谐`
- `plugins/plugins/omnimux-market/tests/e2e/market-creatify-cards.spec.js` :: `css.js 确保网格布局为严格一行五个 (repeat(5, minmax(0, 1fr)))`
- `plugins/plugins/omnimux-market/tests/e2e/market-creatify-cards.spec.js` :: `技能卡片极简重构：彻底移除分类胶囊 (.omnimux-creatify-pill-cat) 与收藏星标 (.omnimux-creatify-star-btn)`
- `plugins/plugins/omnimux-market/tests/e2e/sealeap-external-skills.spec.js` :: `PlazaCardGrid 平台二级筛选与未安装/已安装外部卡片 CTA 表现正常`
- `plugins/plugins/omnimux-market/tests/e2e/sealeap-external-skills.spec.js` :: `Chromium 实测：外部卡片安装按钮 pointer-events 与层叠命中优先于平铺触发器，MIT 徽章不使用未定义 Token`
- `plugins/plugins/omnimux-market/tests/e2e/social-media-external-skills.spec.js` :: `全 6 场景二级筛选胶囊、官方置顶排序、真实许可徽章与外部环境前置提示正常渲染`
- `plugins/plugins/omnimux-market/tests/e2e/suite-marketplace.spec.js` :: `E2E 旅程二（平铺仓库）：详情只挂「技能」块，52 条中文条目逐条落地`
- `plugins/plugins/omnimux-market/tests/e2e/unify-agent-presets-market.spec.js` :: `E2E 旅程二：官方系统预置、已入职市场专家与用户自建 Agent 真源聚合，系统预置不渲染禁用按钮`
- `plugins/plugins/omnimux-products/src/client/all-plugins-stage-spacing.test.js` :: `omnimux-inspiration defines subtitle, ActionRow, and 0 20px 24px stage padding`
