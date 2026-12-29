# Twitter / X 分享菜单新增「加入灵感库」规格

## 背景与目标

在 `omnimux-browser` 浏览器扩展中，针对 X / Twitter 帖子的分享菜单新增「加入灵感库」（英文 `Add to Inspiration`）选项，左侧使用官方 OmniMux 图标，位置固定在「添加到书签文件夹」上方。用户点击后自动将该条帖子（图文、多图、视频、纯文字、引用、投票、链接）保存到 OmniMux 本地灵感库（`omnimux-inspiration`），并在页面底部给出状态提示。

本改动同时兼容新版 XDS / Base UI 结构（无 `data-testid`，通过 `data-share-menu`、`data-engagement-action="share"`、`svg[data-icon="icon-bookmarks-plus"]` 等标识定位）与旧版 `data-testid` 结构。

## 用户旅程与期望反馈

1. **信息流图文或多图帖**：点击帖子右下角分享按钮，分享菜单在「添加到书签文件夹」上方显示 OmniMux 图标与「加入灵感库」。点击后菜单立即收起，扩展将帖子作者、正文、互动数据、永久链接及图片直链发送到本机 `POST /omnimux/inspiration/local/capture`，完成后提示「已加入灵感库」。
2. **视频帖**：分享菜单同样在「添加到书签文件夹」上方（视频帖「发布视频」之上）显示「加入灵感库」。后台 worker 通过 `cdn.syndication.twimg.com/tweet-result` 解析渐进式 MP4 地址并走 `/capture` 入库；若未解析出 MP4 则先尝试 `/import-url`（`auto_analyze: false`），上游提取失败再回退直存 `POST /omnimux/inspiration/local` 保留帖子正文与封面。
3. **纯文字、引用、投票或链接帖**：无直接可下载媒体时直存 `POST /omnimux/inspiration/local`，保留 `content_shape`、`author`、`stats`、`posted_at`、`quoted`、`poll`、`auto_analyze: false`，提示「已加入灵感库」。
4. **帖子详情页**：焦点帖子缺少自带时间戳外链时，依据页面 canonical `/status/<id>` 链接完成提取并入库。
5. **重复保存**：服务端返回 `200 { existing: true }` 或 `409 { is_duplicate: true }` 时，页面提示「已在灵感库中」，不误报失败。
6. **异常反馈**：未启动 OmniMux 桌面端时提示「未连接 OmniMux，请先启动桌面端」；配对凭据缺失或拒绝时提示「未完成配对，请先打开扩展侧边栏连接 OmniMux」；本机 `127.0.0.1` cookie 超限返回 431 时提示清理站点数据；超时提示响应超时。
7. **非分享菜单不干扰**：「更多」「账号菜单」「侧边栏更多」等菜单绝不注入「加入灵感库」。
8. **暗色与浅色主题一致**：图标使用 `currentColor`，悬停态使用 `var(--x-hover-subtle, rgba(127, 127, 127, 0.12))`，在暗黑、深蓝与浅色主题下均与原生菜单项对齐。

## 假设

1. X 当前线上网页端使用 Base UI / XDS 渲染帖子分享菜单，菜单根节点包含 `role="menu"` 与 `data-share-menu`，并通过 `aria-labelledby` 指向带 `data-engagement-action="share"` 的分享按钮；「添加到书签文件夹」菜单项包含 `svg[data-icon="icon-bookmarks-plus"]`。旧版页面仍使用 `data-testid="Dropdown"` 与 `data-testid="addBookmarkToFolder"`。
2. 新版 XDS 的 `<article>` 元素内不含 `data-testid` 属性，作者、时间戳、正文、引用卡片、互动按钮与媒体需通过 `id$="-author"`、`a[id$="-time"]`、`id$="-text"`、`div[dir="auto"].whitespace-pre-wrap`、`[data-slot="embedded-tweet-frame"]`、`[data-engagement-action]` 及 `pbs.twimg.com/media/` 等语义结构读取。
3. 本机 `omnimux-inspiration` 插件已在 `EXTENSION_BRIDGE_POST_PATHS` 放行 `POST /omnimux/inspiration/local`、`POST /omnimux/inspiration/local/import-url` 与 `POST /omnimux/inspiration/local/capture`，且扩展经 `loopbackFetch`（`credentials: 'omit'` + `X-OmniMux-Bridge-Token`）即可完成写入，无需修改 `omnimux-inspiration` 服务端契约。
4. 在 XDS 分享菜单 `.min-h-0.overflow-y-auto.p-1` 内以单行包装 `div` 的同构方式插入节点，不会引发 Base UI / React 协调异常，且可被菜单关闭流程正常卸载。

## 证伪方式

1. 若实测或 Chromium 端到端测试中出现以下任一结果，即证伪上述假设：
   - 点击分享按钮后「加入灵感库」未出现在「添加到书签文件夹」正上方，或被错误注入「更多」「账号菜单」等非分享菜单；
   - 点击「加入灵感库」时 React / Base UI 报错、菜单无法关闭，或未能定位到当前点击按钮所属的帖子（串帖）；
   - 新版 XDS 帖子提取丢失作者、正文、链接、图片或视频 MP4 地址，或缺失的互动计数被错误补 `0`；
   - 请求携带了浏览器的 `Cookie` 头，或缺失 `X-OmniMux-Bridge-Token` 导致真实回环服务拒绝；
   - 重复保存、未连接桌面端、未配对、431 超限等状态未给出对应中文或英文提示。
2. 可执行验证命令：
   - `cd plugins/plugins/omnimux-browser/extension && node scripts/build.mjs`
   - `cd plugins/plugins/omnimux-browser/extension && pnpm typecheck && pnpm test`
   - `node --test plugins/plugins/omnimux-browser/tests/zero-middot.test.ts`
   - `cd plugins/plugins/omnimux-browser && pnpm exec vitest run --config vitest.e2e.config.ts tests/e2e/x-share-menu-inspiration.e2e.spec.ts`
   - `corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover`

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：在 `omnimux-browser` 扩展内将 X/Twitter 帖子一键写入本地 `omnimux-inspiration` 灵感库，不改动 `omnimux-inspiration` 服务端协议与第三方站点原菜单行为，要求暗浅双主题视觉一致、多帖子信息流不串帖、视频尝试解析真实 MP4。

### 对标 1：仓内既有 X 帖子海报入口与灵感直传链路

- 来源：plugins/plugins/omnimux-browser/extension/src/content/twitter-poster/index.ts
- 固定版本：f2e0ab1d7
- 证据引用：plugins/plugins/omnimux-browser/extension/src/content/twitter-poster/index.ts:152-240、plugins/plugins/omnimux-browser/extension/src/content/tiktok-scene/menu.ts:130-190、plugins/plugins/omnimux-browser/extension/src/background/capture-save.ts:116-152
- 证据等级：source-read
- 借鉴点：复用 `extractTweetCapture` 作为单帖采集真源、复用 `BRAND_GHOST_PATH` 作为唯一官方图标路径、复用 `loopbackFetch` 与 `buildCaptureRequestBody` 走现有回环采集契约，并将纯逻辑抽离到可单测模块。
- 不采用及原因：不采用 `tiktok-scene` 的常驻悬浮球锚点方案，因为 X 帖子列表密度高且用户明确指定进入原生分享菜单的「添加到书签文件夹」上方；不采用直接从 content script 调用 `fetch('http://127.0.0.1:...')`，避免触发私有网络访问拦截与 `127.0.0.1` cookie 431 溢出。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅在旧版 `data-testid="Dropdown"` 插入菜单项并直接调用 `import-url` | 线上新版 XDS 菜单无 `data-testid`，功能完全不显示；纯文字或被反爬拦截的帖子无法完整入库 | 在线上 XDS 分享菜单中命中率为 0，无媒体帖或未配云端解析时保存失败 | 放弃 |
| 方案 B（推荐方案） | 同时兼容新版 XDS 与旧版分享菜单，升级单帖提取支持 XDS，后台按「媒体直传 `/capture`、视频未解析尝试 `/import-url`、其余回退直存 `/local`」分流并带完整提示 | 需新增分享菜单模块与后台保存协调模块，并维护 XDS 与旧版两组选择器 | 若未来 XDS 移除 `data-share-menu` 且改动菜单结构或文案，需同步更新选择器；此时回退到菜单列表末尾追加并保留显式失败提示 | 采用 |

### 证伪条件与最小验证

- 推翻条件：如果实机 Chromium 加载 `extension/dist` 后，在 XDS 菜单 DOM 内插入单行包装 `div` 导致 Base UI 抛错、菜单闪退或无法响应键盘/鼠标点击，则推翻原生节点插入方案，改用 Shadow DOM 锚定覆盖层方案。
- 最小实验：先交付 `ui-demo/twitter-share-menu-inspiration-demo.html` 在真实浏览器检查暗浅双主题布局与悬停态，再构建 `extension/dist` 并运行真实 Chrome 扩展端到端测试验证分享菜单注入、非分享菜单隔离、图文/视频/文字三类入库与重复/离线状态。
- 原创与许可证声明：全部新增代码与演示均为本仓原创实现，图标几何复用本仓既有的官方 `BRAND_GHOST_PATH`，未复制第三方代码或视觉资产。

## 回归验证

### 详情页回复隔离与评审修复回归

- 输入范围：X 详情页中主帖下方的带分享按钮回复节点、含 `pbs.twimg.com/card_img/` 预览图和孤立标点计数的链接帖、空挂载后异步填入菜单项的分享菜单、仅含复制链接的非分享菜单、缺少自身链接与作者块的引用卡片、非 `x.com` / `twitter.com` 域名链接，以及未解析出 MP4 的视频加图片混合帖。
- 性质：回复不被归属到主帖链接，链接预览缩略图与孤立标点不进入媒体和计数，空菜单不提前插入错位项，非分享菜单不误注入，引用帖不继承页面外层作者，非 X 域名被拒绝，混合帖未拿到 MP4 时先尝试 `/import-url`。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/twitter-share-inspiration.spec.ts`
- 撤回后失败：仅撤回 `extract.ts` 中 `isFocalDetailArticle` 校验后运行 `pnpm exec vitest run tests/twitter-share-inspiration.spec.ts`，用例在回复隔离断言处失败，返回 `{ url: "https://x.com/alice/status/2137494587354874351", content: "Reply body" }`，预期为 `null`（退出码 1）。
- 恢复后通过：恢复 `isFocalDetailArticle` 后执行同一命令，15/15 用例全部通过，退出码为 0。
