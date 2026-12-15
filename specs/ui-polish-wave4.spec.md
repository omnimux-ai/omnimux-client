# 规格：Wave 4 业务与扩展插件界面精简、SaaS 术语统一及零中点门禁收口 (Issue #1015)

## 背景与目标

基于 Wave 4 跨插件界面与文案审查，本波次收口其余六款插件（`omnimux-analytics`、`omnimux-social`、`omnimux-bots`、`omnimux-browser`、`omnimux-influencer`、`omnimux-tiktok-selection`）并在 `plugins/scripts/i18n-lint.mjs` 启用全仓零中点分隔符（U+00B7）与营销套话 CI 门禁，重点解决：

1. **界面冗余元素与装饰符号清理**：
   - 清理重复角标、冗余状态胶囊、内部同步或缓存状态条、占位字符（`IMG`、`!`、`✕`）、紫色发光装饰圆、贴纸角标、非交互多卡片叠层与冗长副标题，使用矢量 SVG 图标、语义高亮文本与折叠明细替代。
   - 清除全部用户可见中点分隔符（U+00B7，仅保留浏览器网页 DOM 抓取逻辑 `.split('\u00b7')` 及外国译名正字法间隔号如 `韦斯·安德森`）。
   - 收口 `omnimux-social` 发布台与分析弹窗冗余控件、`omnimux-bots` 检查器与记忆面板角标墙及本地 CLI 重复卡片、`omnimux-influencer` 探索页五图扇形英雄区与能力标签墙、`omnimux-tiktok-selection` 顶部页签角标、库内统计条与视频评价胶囊墙。
2. **SaaS 术语统一与完整中英双语化**：
   - 将 `omnimux-analytics`、`omnimux-bots`、`omnimux-browser`（含浏览器扩展多语言字典与欢迎页）、`omnimux-influencer`、`omnimux-tiktok-selection` 统一至现代 SaaS 命名与 Sentence case 英文规范。
   - 提取 `omnimux-tiktok-selection` `DiscoveryPanel` 硬编码中文字符串至双语字典（实现 404 项键完整对称与英文零 CJK 泄漏），并将三闸原因码、数据源、频率、风险等级与扩展错误状态完整本地化。
3. **可读性、语义 Token 与 CI 防退化门禁**：
   - 遵循 `dsh-ui-kit` 与 `--dsw-alias-*` 语义 Token 约束，消除内联硬编码 Hex 色值（保留 `.omx-stage-sticky` 既有规范兜底声明），压平多级嵌套卡片边框并统一可读字号不低于 12px。
   - 扩展 `plugins/scripts/i18n-lint.mjs` 与 `i18n-lint.test.mjs`，将浏览器扩展多语言文件与 `extension/src/panel/strings.ts` 纳入检查，禁止界面文案与 `dsh.manifest.json` 出现 U+00B7（全行 `//` 注释与正字法专名豁免）及扩展「一键」营销词。

### 明确范围（In Scope）
- `plugins/plugins/omnimux-analytics/{locale,src/client}/**`
- `plugins/plugins/omnimux-social/src/client/**`
- `plugins/plugins/omnimux-bots/src/client/**`
- `plugins/plugins/omnimux-browser/{locale,src,extension,tests}/**`
- `plugins/plugins/omnimux-influencer/{locale,dsh.manifest.json,src}/**`
- `plugins/plugins/omnimux-tiktok-selection/src/client/**`
- `plugins/scripts/i18n-lint.mjs`、`plugins/scripts/i18n-lint.test.mjs`

### 明确例外（Waived / Out of Scope）
- `omnimux-browser` 中用于解析外部网页 DOM 文本的 `.split('\u00b7')` 抓取器保留不变。
- `plugins/scripts/verify-stage-scroll-contract.mjs` 要求 `.omx-stage-sticky` 保留 `background: var(--dsw-alias-bg-base, #111215);` 兜底声明。
- `omnimux-tiktok-selection` 受既有契约守护的 `TikTok 选品（内测版）` / `TikTok Selection (Beta)` 入口名与顶层 6 页签标签、`全部` 类目首项，以及 `omnimux-social` 跨插件间距/筛选契约保持不变。
- `omnimux-bots` 受桌面 Golden E2E 守护的 DOM 与文案选择器保持不变：`.omx-room-strip` 常驻渲染、记忆整理详情 `[[topic]]` 标记、隐私边界 `Main Bot` 中文提示（`privacyFirstBotBlocked`、`privacyMainBlocked`）、本地 CLI 表单标签（`Profile 名称`、`新建 Profile`、`添加自定义 CLI`、`Add Custom CLI`）及群聊抽屉页签（`成员与设置`、`群任务板`）。

## 既有先例与设计对齐
- `plugins/packages/dsh-ui-kit` 与 `plugins/scripts/dsw-token-allowlist.json` 为组件原语与语义 Token 真源。
- `plugins/scripts/i18n-lint.mjs`、`verify-stage-scroll-contract.mjs` 及 `omnimux`/`omnimux-products` 跨插件契约测试守护全仓文案与布局基线。

## 假设
- 清理六款插件的冗余角标、营销腔、硬编码中文与视觉噪声并上线零中点 CI 门禁后，核心业务操作、状态切换、多语言渲染及错误提示仍保持清晰可用。

## 证伪方式
- 执行 `pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check`、六款插件测试与类型检查、`lint:i18n`、`test:ui`、`verify:dsw-tokens`、`verify:stages`、`verify:stage-scroll`、`verify:stage-inset`、`verify:slots`、`check:boundaries`、`verify:silent-catch`、跨插件契约测试及 diff 门禁（`verify-test-standard-declarations`、`verify-fix-regression-test`、`auto-qa-gate --diff`）；任一项失败即证伪本波次改动。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/ios-device-flow.e2e.test.js` :: `completes device registration, dual-account lease conflict & switch, login confirm, media push publish, safe detach delete, and renders UI even with sidecar stopped`
- `plugins/plugins/omnimux-social/src/client/ios-device-ui.test.js` :: `defaults AddAccountModal to browser mode, switches to local device with disabled cloud placeholder, and warns on shared platform`
- `plugins/plugins/omnimux-social/src/client/publish-media-cover.test.js` :: `updates aspect presets/dimensions in CoverCropModal and applies canvas crop`
- `plugins/plugins/omnimux-social/src/client/publish-media-cover.test.js` :: `renders 136x176 video twin card with Play preview modal, auto-closes when removed, and simplifies default cover metadata`
- `plugins/plugins/omnimux-social/src/client/publish-media-cover.test.js` :: `auto-extracts first frame, aborts stale extraction on media removal, retries on failure, and rejects non-image cover`
- `plugins/plugins/omnimux-social/src/client/publish-workbench.test.js` :: `constrains modes, visibilities, and title limits dynamically across XHS, YouTube, and X`
- `plugins/plugins/omnimux-social/src/client/publish-workbench.test.js` :: `enforces Bilibili mode-specific visibility/title constraints, filters cross-mode media, caps video to 1 file, and blocks over-limit titles`
- `plugins/plugins/omnimux-bots/src/client/model-options.test.js` :: `buildModelOptions filters uninstalled local CLIs, retains current bound model, groups options cleanly, and provides searchText`
- `plugins/plugins/omnimux-browser/extension/tests/attach-media-real-image.spec.ts` :: `collapses several failures into one summary instead of one line per item`
- `plugins/plugins/omnimux-browser/extension/tests/capture-retry-fallback.spec.ts` :: `未知原因有默认文案，且不等于成功文案`
- `plugins/plugins/omnimux-browser/extension/tests/composer-paperclip-send.spec.ts` :: `App.tsx 中输入框已应用曲别针图标与对齐文案`
- `plugins/plugins/omnimux-browser/extension/tests/form-draft-card.spec.ts` :: `renders single draft without tabs and allows editing and filling current edited value`
- `plugins/plugins/omnimux-browser/extension/tests/form-draft-card.spec.ts` :: `renders tabs for multi-variant draft and keeps independent edits across tabs`
- `plugins/plugins/omnimux-browser/extension/tests/instance-discovery.spec.ts` :: `状态文案与字典逐字一致（zh / en）`
- `plugins/plugins/omnimux-browser/extension/tests/message-images-user-chips.spec.ts` :: `AC-11: an assistant message keeps the #1806 gallery untouched`
- `plugins/plugins/omnimux-browser/extension/tests/message-media-gallery.spec.ts` :: `AC-11 a video attachment renders a controlled stage video and a silent muted thumb with a play icon`
- `plugins/plugins/omnimux-browser/extension/tests/message-media-gallery.spec.ts` :: `a path-sourced item fetches bytes over omnimux.producedMedia and stages a playable video`
- `plugins/plugins/omnimux-browser/extension/tests/panel-feature-switches.spec.ts` :: `titles both cards and labels both switches in the user's language`
- `plugins/plugins/omnimux-browser/extension/tests/panel-feature-switches.spec.ts` :: `renders a floating-ball card bound to the floating-ball switch`
- `plugins/plugins/omnimux-browser/extension/tests/panel-feature-switches.spec.ts` :: `renders an image-toolbar card bound to the hover-capsule switch`
- `plugins/plugins/omnimux-browser/extension/tests/panel-settings-save-feedback.spec.ts` :: `shows a blocked relay draft next to the button instead of only in the relay section`
- `plugins/plugins/omnimux-browser/extension/tests/panel-settings-switches-ui.spec.ts` :: `shows a floating-ball card and an image-toolbar card, both switched on`
- `plugins/plugins/omnimux-browser/extension/tests/save-inspiration-rpc.spec.ts` :: `preserves user feedback on success and failure without throwing uncaught rejections`
- `plugins/plugins/omnimux-browser/extension/tests/save-target-routing.spec.ts` :: `保存中两处共用进行中文案`
- `plugins/plugins/omnimux-browser/extension/tests/save-target-routing.spec.ts` :: `账号成功态说明已加入账号监控`
- `plugins/plugins/omnimux-browser/extension/tests/save-target-routing.spec.ts` :: `灵感库成功态维持作品语义`
- `plugins/plugins/omnimux-browser/extension/tests/save-target-routing.spec.ts` :: `灵感库沿用现有成功文案`
- `plugins/plugins/omnimux-browser/extension/tests/save-target-routing.spec.ts` :: `面板按 pageScene.url 去抖分类并驱动两处按钮文案`
- `plugins/plugins/omnimux-browser/extension/tests/session-header-search-ui-polish.spec.ts` :: `updates default session menu title from "新建项目" to "新会话" / "New Chat"`
- `plugins/plugins/omnimux-browser/extension/tests/twitter-copilot-interactive.spec.ts` :: `renders clean concise labels for twitter status without emojis`
- `plugins/plugins/omnimux-browser/extension/tests/twitter-copilot-interactive.spec.ts` :: `renders clean label without emoji and triggers fill`
- `plugins/plugins/omnimux-influencer/src/client/stage-contract.test.js` :: `renders 3 right-hand tabs including 模型配置 next to 历史记录 and persists role model selection`
- `plugins/plugins/omnimux-influencer/src/client/stage-contract.test.js` :: `subscribes cleanly with 2-arg window.__omnimuxHubEvents.subscribe(type, cb) and renders logged_in=false badge`
- `plugins/plugins/omnimux-influencer/src/client/stage-contract.test.js` :: `enforces 1:1 cloud parity contracts: CSS non-shrinking & contrast tokens, builder default/tier toast, motion banners/style modal/enums, explore drawers, and localized capabilities`
- `plugins/plugins/omnimux-influencer/src/client/stage-contract.test.js` :: `drives dynamic reference image/video limits, picker accept attrs, recreate intersections, and non-destructive over-limit blocking from Hub contracts`
- `plugins/plugins/omnimux-influencer/src/client/stage-contract.test.js` :: `formats Asset-Library-aligned history titles, relative times, and progress percentages without middle dots`
- `plugins/plugins/omnimux-influencer/src/client/stage-contract.test.js` :: `renders HistoryPanel using shared 16:10 tray MediaCard with menu, quick actions, and isolated clicks`
- `plugins/plugins/omnimux-influencer/src/client/stage-contract.test.js` :: `property #644 presents saved video tasks without a prompt by localized video kind and task suffix`
- `plugins/plugins/omnimux-tiktok-selection/src/client/ux-overhaul-tiktok-selection.test.js` :: `keeps strict zh/en locale alignment, 6 exact tabs, and zero CJK in English panels`
