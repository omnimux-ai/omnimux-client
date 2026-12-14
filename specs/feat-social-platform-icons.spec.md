# feat(omnimux-social): 完善多平台账号图标标识 (#912)

## 背景与研究依据

1. **现状问题**（来自 `omnimux-social` 账号环境实机截图与源码排查）：
   - `AccountCard.jsx`、`AccountTable.jsx`、`AccountInspectorDrawer.jsx`、`RiskGuardTab.jsx` 与 `PublishRecordList.jsx` 使用 `platforms.js` 中手绘 `16x16` 单色细线占位图标，品牌辨识度不足：小红书（`xhs`）被画成圆角方框内加号、微信视频号（`wechat-channels`）被画成通用圆形播放键、TikTok 与抖音（`douyin`）均为单色细线音符导致视觉几乎无差异。
   - 账号卡片、账号表格与筛选下拉未呈现品牌徽标载体，且暗色卡片背景上若直接放置深色图标容易融入背景。
   - `PublishAccountPicker.jsx` 与 `PublishAccountSelectorDrawer.jsx` 虽已有品牌底色，但 `styles.js` 对 `wechat-channels` 与 `bilibili` 错误覆写了深色字色，且未对浅底/暗底表面提供统一边界与差异化徽标矢量。
2. **先例与规范依据**：
   - 本仓 `plugins/package.json` 已依赖 `simple-icons`（CC0-1.0），且 `app/deepseek-harness` 的 `SiteGlyph.tsx` 与 `dsh-ui-kit` 的 `model-brands.js` 均采用「单一纯 JS 品牌真源模块导出结构化矢量描述符 + 渲染端纯 SVG 节点（禁止 `dangerouslySetInnerHTML`）+ `NOTICE` 归属声明」模式。
   - `dsh-ui-kit/src/social-platforms.js` 已定义全量 10 个规范运营平台（`tiktok`、`x`、`youtube`、`instagram`、`facebook`、`douyin`、`xhs`、`kuaishou`、`wechat-channels`、`bilibili`）及品牌元数据 `PLATFORM_BRAND_META`。
   - 为一眼区分同源的 TikTok 与抖音，结合两款产品的官方品牌视觉差异：TikTok 徽标采用白底（`#FFFFFF`）配青/黑/玫红三色错位音符与细描边，抖音（`douyin`）采用暗底（`#161823`）配青/白/玫红三色错位音符与暗底描边。
3. **取舍与消费面**：
   - 将 10 平台 + `unknown` 的品牌徽标（`badge`）与单色线/面图标（`mono`）规范统一收口到 `plugins/packages/dsh-ui-kit/src/social-platform-icons.js` 并由 `dsh-ui-kit/social-platforms` 重新导出；保留 `PLATFORM_BRAND_META` 不变，以免破坏统计图表的既有色彩约定。
   - 同步升级 `omnimux-social` 全部账号与平台呈现入口：`AccountCard`、`AccountTable`、`AccountInspectorDrawer`、`RiskGuardTab`、`PublishRecordList`、`PublishAccountPicker`、`PublishAccountSelectorDrawer`、`AccountsMatrixTab`/`AddAccountModal`/`PublishHubTab`/`AnalyticsTab` 的平台 `DropdownSelect` 选项，以及 `AnalyticsTablesSection` 的平台分布表首列。

## 假设

如果我们在 `dsh-ui-kit/social-platforms` 中以 `SOCIAL_PLATFORM_ICONS` 与 `getPlatformIconSpec()` 作为唯一平台图标真源，为 10 个规范平台（TikTok 白底三色错位音符、抖音黑底三色错位音符、小红书官方品牌徽标、微信视频号倾斜双环交织丝带、YouTube 红底纯白三角、Instagram 渐变白相机、X 深底双杠、Facebook 蓝底纯白 `f`、快手橙红双卷轴摄像机、哔哩哔哩蓝底小电视）和 `unknown` 中性地球提供双变体矢量描述符，并在 `omnimux-social` 全视图通过统一的 `PlatformBadge` / `PlatformGlyph`（配合 `light` / `dark` / `brand` / `neutral` 表面对比度描边与 `--stage-social-plat-*` CSS 变量）渲染，那么所有界面都能在亮/暗双主题、16px–24px 多尺寸以及 TikTok 与抖音同屏对比下实现清晰、无反色、无融底且不污染既有文本/DOM 契约的平台识别。

## 证伪方式

下列任一可观测现象出现即证伪上述假设：
1. **单测或构建门禁失败**：运行 `corepack pnpm --dir plugins --filter dsh-ui-kit check`、`corepack pnpm --dir plugins --filter omnimux-social test`、`corepack pnpm --dir plugins run verify:dsw-tokens`、`corepack pnpm --dir plugins run test:ui`、`corepack pnpm --dir plugins run verify:stages`、`corepack pnpm --dir plugins run verify:licenses`、`node scripts/workspace-check.mjs --check` 时任一项失败（如裸色泄露进 `.tsx`、未定义 `--dsw-*` token、SVG `<title>` 污染表格文本、旧测试选择器断裂或 `NOTICE` 一致性校验不通过）。
2. **多平台矢量区分或回退失效**：自动化测试或浏览器检查发现 10 个平台中任意两个平台（尤其是 `tiktok` 与 `douyin`、`xhs` 与 `unknown`、`wechat-channels` 与 `youtube`）视觉参数/路径未区分，`xhs` 仍含加号、`wechat-channels` 仍含通用圆圈播放三角形，或未识别平台/原型链键（如 `threads`、`constructor`、`__proto__`）未安全回退至 `unknown` 中性地球且注入了非空 `--stage-social-plat-bg`。
3. **真实浏览器亮/暗主题与窄屏验收不通过**：在真实无头 Chromium 下检查 HTML 演示及构建后的 `SocialStage` 运行态时，任意平台徽标在亮色或暗色主题下出现融底、反色、裁切、发糊（尤其小红书 16–20px 与视频号双环曲线），或账号卡片 hover/focus 态的复选框切换、窄屏布局发生错位或溢出。

## 验收标准

1. `dsh-ui-kit/social-platforms` 导出 `SOCIAL_PLATFORM_ICONS` 与 `getPlatformIconSpec(platformId)`（含 TypeScript 类型声明），零 DOM/React 依赖；`dsh-ui-kit/NOTICE` 补全 `simple-icons`（CC0-1.0）及全部 10 平台商标归属。
2. `omnimux-social` 全部 9 处 UI 消费点统一采用新 `PlatformBadge` / `PlatformGlyph`，TikTok（白底三色音符）与抖音（黑底三色音符）清晰区分，小红书与微信视频号更换为高辨识度品牌标识，YouTube/Facebook 徽标为彩底纯白图形。
3. 覆盖 `dsh-ui-kit` 单元测试、`omnimux-social` 端到端测试、HTML 高保真前后对比演示，以及真实浏览器在亮/暗主题、多尺寸与窄屏下的截图验收证据。
