# 将灵感社区「灵感库」Tab 及关联采集数据源名称统一改为「灵感采集」

## 背景与目标

按产品需求调整，将灵感社区内的「灵感库」一级 Tab 及所有面向用户的本地采集数据源展示名称（Tab、快捷菜单、选择器、来源标注、导入/保存/空态/错误提示、工具视图卡片、浏览器扩展采集入口与 Toast 等）统一改为 **「灵感采集」**（英文统一为 **`Inspiration Capture`**），与同排「爆款趋势」「账号监控」保持 4 字等长节律。

## 改动范围

| 包 / 位置 | 展示文案变更（中 / 英） |
| --- | --- |
| `plugins/plugins/omnimux-inspiration` | `tab.local`、导入回显、导入 Toast、合集返回/标题/文件名/来源、对标导入缺链报错、本地存储读写损坏报错 |
| `plugins/packages/client-shared` | `SHARED_PRIMARY_TABS` / `SHARED_I18N_SPEC` 中 `inspiration` 展示名、`loadInspiration` 失败提示 |
| `plugins/packages/dsh-ui-kit` | `SocialSearchToolView` 检索中/已检索文案与已保存 `aria-label` |
| `plugins/plugins/omnimux` | `add-from-inspiration` 命令描述/展示名/图标键/检索词（保留「灵感库」旧词便于搜索）、`inspirationPicker.*` 词条与 `DEFAULT_STRINGS` |
| `plugins/plugins/omnimux-browser` | 扩展面板保存按钮与 6 组回退 Toast、`MediaSnifferBar`、悬停胶囊、媒体触发标签、TikTok 菜单项、X 分享菜单项及 Toast |

### 明确不改的边界

- 稳定内部 ID、路由、工具名与服务名不变：`local`、`inspiration`、`omnimux-inspiration:library`、`INSPIRATION_TAB_ORDER_STORAGE_KEY`、`add-from-inspiration`、`/omnimux/inspiration/local`、`inspiration_*`、`inspirationLibrary`。
- 插件包整体元数据不变：`plugins/plugins/omnimux-inspiration/locale/{zh,en}.json` 与 `app/scripts/build-plugin-index.mjs` 描述整个灵感社区插件（涵盖爆款趋势、灵感采集、账号监控三栏）。
- 云端公共目录文案不变：`auth.gate.feature2`、`inspiration-http.js`、`inspiration-analytics-tools.js`、`import-handlers.js` 及仅拉取云端爆款的 `explore/catalog.js` `trending.*`。
- 无关 mock 数据与历史文档/演示页不变。

## 假设

将本地采集数据源的面向用户展示名称从「灵感库」统一改为「灵感采集」（英文 `Inspiration Capture`），同时保持所有内部 Tab ID、存储键、命令 ID、HTTP 路由与工具名不变，不会破坏既有标签排序持久化、本地采集落库、选择器加载、合集附件挂载或浏览器扩展保存分流链路；同排 4 字中文与英文文案在亮/暗双主题及窄屏下均保持清晰无截断。

## 证伪方式

若出现以下任一可观测结果，即证伪上述假设：
1. 灵感社区一级 Tab、共享 6 Tab、输入框加号菜单/选择器、工具视图卡片或浏览器扩展采集入口中仍出现属于该本地采集数据源的「灵感库」展示文案；
2. `lint:i18n` 报 `zh` / `en` 键不一致或存在非法中点分隔符；
3. 真实浏览器渲染中「灵感采集」/ `Inspiration Capture` 出现文字裁切、换行错位、横向溢出或切换 Tab 失效；
4. 受影响包的构建、单测、E2E 或 `prepush:check` 失败。

验证命令：
- `corepack pnpm --dir plugins run build:all`
- `corepack pnpm --dir plugins --filter @omnimux/client-shared test`
- `corepack pnpm --dir plugins --filter dsh-ui-kit test`
- `corepack pnpm --dir plugins --filter omnimux-inspiration test`
- `corepack pnpm --dir plugins --filter omnimux-assets test`
- `corepack pnpm --dir plugins --filter omnimux test`
- `corepack pnpm --dir plugins --filter omnimux-browser test`
- `corepack pnpm --dir plugins run lint:i18n`
- `corepack pnpm --dir plugins run verify:stages`
- `corepack pnpm --dir plugins run verify:dsw-tokens`
- `corepack pnpm --dir plugins run guard:popover`
- `corepack pnpm --dir plugins run test:ui`
- `corepack pnpm prepush:check`

## 旧标准变更

以下既有测试断言因产品需求将本地采集数据源显示名称从「灵感库」统一改为「灵感采集」（英文 `Inspiration Capture`）而同步更新期望字符串；内部 ID、路由与行为断言均保持等价未弱化：

- `plugins/packages/client-shared/test/asset-hub-tabs.test.mjs` :: `T01: 六大主库一级 Tab 白名单严格锁定（顺序与字段 100% 对齐 Spec 5.1）`
  - 原期望 `nameZh: '灵感库', nameEn: 'Inspiration'`，按产品改名更新为 `nameZh: '灵感采集', nameEn: 'Inspiration Capture'`。
- `plugins/plugins/omnimux-assets/src/asset-hub/asset-hub.test.js` :: `T02: 一级 Tab 白名单与二级 Filter 严格锁定（首项固定「全部」，彻底拔除 canvas）`
  - 原期望 `primaryTabs.inspiration === '灵感库'`，按产品改名更新为 `'灵感采集'`。
- `plugins/plugins/omnimux-browser/extension/tests/capture-media-relay.spec.ts` :: `页面字节读取失败时 toast 说明原因`
  - 原期望正则中的 `'已保存到灵感库'` / `'Saved to Inspiration Library'`，更新为 `'已保存到灵感采集'` / `'Saved to Inspiration Capture'`。
- `plugins/plugins/omnimux-browser/extension/tests/capture-retry-fallback.spec.ts` :: `四种回退原因都说清「已转云端解析」`
  - 原期望正则中的 `'已保存到灵感库'` / `'Saved to Inspiration Library'`，更新为 `'已保存到灵感采集'` / `'Saved to Inspiration Capture'`。
- `plugins/plugins/omnimux-browser/extension/tests/capture-retry-fallback.spec.ts` :: `未知原因有默认文案，且不等于成功文案`
  - 原期望 `'已保存到灵感库（内页采集失败，已转云端解析）'` 与 `'已保存到灵感库'`，更新为 `'已保存到灵感采集（内页采集失败，已转云端解析）'` 与 `'已保存到灵感采集'`。
- `plugins/plugins/omnimux-browser/extension/tests/save-inspiration-rpc.spec.ts` :: `preserves user feedback on success and failure without throwing uncaught rejections`
  - 原期望 `'Saved to Inspiration Library'` / `'已保存到灵感库'`，更新为 `'Saved to Inspiration Capture'` / `'已保存到灵感采集'`。
- `plugins/plugins/omnimux-browser/extension/tests/save-target-routing.spec.ts` :: `失败态回到动作文案，绝不显示成功态`
  - 原期望 `'保存到灵感库'` / `'Save to Inspiration Library'`，更新为 `'保存到灵感采集'` / `'Save to Inspiration Capture'`。
- `plugins/plugins/omnimux-browser/extension/tests/save-target-routing.spec.ts` :: `灵感库 idle 保持原动作文案`
  - 用例名与期望更新为 `'灵感采集 idle 保持原动作文案'` 及 `'保存到灵感采集'` / `'Save to Inspiration Capture'`。
- `plugins/plugins/omnimux-browser/extension/tests/save-target-routing.spec.ts` :: `灵感库成功态维持作品语义`
  - 用例名与期望更新为 `'灵感采集成功态维持作品语义'` 及 `'已保存到灵感采集'` / `'Saved to Inspiration Capture'`。
- `plugins/plugins/omnimux-browser/extension/tests/save-target-routing.spec.ts` :: `灵感库沿用现有成功文案`
  - 用例名与期望更新为 `'灵感采集沿用现有成功文案'` 及 `'已保存到灵感采集'` / `'Saved to Inspiration Capture'`。
- `plugins/plugins/omnimux-browser/extension/tests/save-target-routing.spec.ts` :: `面板按 pageScene.url 去抖分类并驱动两处按钮文案`
  - 原文案检查 `'Saved to Inspiration Library'`，更新为 `'Saved to Inspiration Capture'`。
- `plugins/plugins/omnimux-browser/extension/tests/tiktok-menu-copy.spec.ts` :: `中文三项：下载视频 / 下载音频 / 收藏到灵感库`
  - 用例名与期望更新为 `'收藏到灵感采集'`。
- `plugins/plugins/omnimux-browser/extension/tests/tiktok-menu-copy.spec.ts` :: `英文三项：Download video / Download audio / Save to library`
  - 用例名与期望更新为 `'Save to Inspiration Capture'`。
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `marks the source, names the collection and lists every member id in zh`
  - 原期望 `'灵感库合集'` / `'OmniMux 灵感库（本地合集）'`，更新为 `'灵感采集合集'` / `'OmniMux 灵感采集（本地合集）'`。
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `mounts exactly one Markdown file through the native intake without touching the draft`
  - 原期望文件名与标题 `'灵感库合集'`，更新为 `'灵感采集合集'`。
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `names the file after the collection`
  - 原期望文件名后缀 `'灵感库合集.md'`，更新为 `'灵感采集合集.md'`。
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `produces the English source label and read instruction`
  - 原期望 `'Inspiration collection:'` / `'OmniMux Inspiration Library (Local Collection)'`，更新为 `'Inspiration Capture collection:'` / `'OmniMux Inspiration Capture (Local Collection)'`。
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `replaces characters that cannot survive a native file name`
  - 原期望文件名后缀 `'灵感库合集.md'`，更新为 `'灵感采集合集.md'`。
- `plugins/plugins/omnimux-inspiration/src/client/collection-to-chat.test.js` :: `trims long names and falls back to the id when the title is blank`
  - 原期望 `'灵感库合集-'` 与 `'-灵感库合集.md'`，更新为 `'灵感采集合集-'` 与 `'-灵感采集合集.md'`。
- `plugins/plugins/omnimux-inspiration/src/client/inspiration-community-tabs.e2e.test.js` :: `灵感社区打开时默认停在爆款趋势，栏目只有三项`
  - 原期望 `['爆款趋势', '灵感库', '账号监控']`，更新为 `['爆款趋势', '灵感采集', '账号监控']` 并补充英文 `Inspiration Capture` 断言。
- `plugins/plugins/omnimux-inspiration/src/client/social-toolview.test.js` :: `renders enriched inspiration_search and inspiration_rival_posts cards accurately`
  - 原正则 `/已检索灵感库/`，更新为 `/已检索灵感采集/`。
- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `resolveCommandDisplayName localizes command names on the left`
  - 原期望中文显示名 `'从灵感库选择'`，更新为 `'从灵感采集选择'`。
- `plugins/plugins/omnimux/src/client/composer-commands-simplification.e2e.test.js` :: `指令菜单仅严格保留加号四项，全量过滤原生底层指令`
  - 原期望 `'从灵感库选择'` 与 `'从灵感库选择 / Choose from inspiration library'`，更新为 `'从灵感采集选择'` 与 `'从灵感采集选择 / Choose from Inspiration Capture'`。
- `plugins/plugins/omnimux/src/client/social-toolview/index.test.js` :: `renders running, ready cards, empty, error, and passthrough states accurately`
  - 原正则 `/已检索灵感库/`，更新为 `/已检索灵感采集/`。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers attachment entry commands only when the optional commands service is injected`
  - 原期望 `add-from-inspiration` 描述 `'从灵感库选择 / Choose from inspiration library'`，更新为 `'从灵感采集选择 / Choose from Inspiration Capture'`。
- `plugins/plugins/omnimux/tests/e2e/composer-plus-inspiration-picker.e2e.test.mjs` :: `AC-1 加号菜单仅四项且中文文案对齐图 2`
  - 原期望 `/name: '从灵感库选择'/`，更新为 `/name: '从灵感采集选择'/`。
