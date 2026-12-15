# Fix Spec: X 列表页视频下载解析失效修复

## 问题背景与根因

在 X（Twitter）列表页（`x.com/home`、个人主页时间线、媒体标签页与搜索结果）悬停视频并点击下载按钮时，浮层提示「该视频仅在页面内可播，无法直接下载」，而进入帖子详情页（`/<user>/status/<id>`）点击同一视频可以正常下载。

实地核查当前 X 前端 DOM 与公开 syndication 接口返回后，确认同一链路存在四处根因叠加：

1. **新时间线卡片不再带 `data-testid="tweet"`**：当前 X 列表页卡片渲染为 `<div role="article"><article class="flex flex-col gap-1" role="none">...`，不再包含旧版 `article[data-testid="tweet"]`。[video-source.ts](../plugins/plugins/omnimux-browser/extension/src/content/media-hover/video-source.ts) 中的 `xTweetIdOf()` 仅匹配 `article[data-testid="tweet"]`，命中失败后退回解析 `pageUrl` 中的 `/status/<id>`；因此列表页始终得到 `null`（直接跳过 `DSH_X_VIDEO_VARIANTS` 并落入 `video-unavailable`），而详情页因 URL 自带 `/status/<id>` 碰巧通过。
2. **引用推文内层 `<article>` 不含状态链接**：新版引用推文外层为 `<div data-slot="embedded-tweet-frame" role="link" data-href="/.../status/<quotedId>">`，内层 `<article>` 自身无 `a[href*="/status/"]`。直接放宽为 `article` 仍会导致引用推文解析不到 ID 或误用外层推文 ID。
3. **海报格式差异与自定义 `/media/` 封面**：
   - X 实时 `<video poster>` 常为无扩展名写法（`...?format=jpg&name=medium`），而 syndication 返回的 `media_url_https` 带 `.jpg` 扩展名；原 `stripQueryAndHash()` 无法在多视频推文中精准匹配。
   - 部分 X 视频使用自定义封面 `pbs.twimg.com/media/...`（非 `amplify_video_thumb` / `ext_tw_video_thumb`），原 `isXVideoPayload()` 与 `posterVideoOf()` 仅认缩略图路径，导致此类视频被拒绝或误判为静态图。
4. **重复海报卡片与海报 `<img>` 降级边界**：
   - 列表页同屏出现原帖与引用帖共用同一海报时，`overlay.ts` 未向 `MediaActionBridge.downloadMedia()` 传递实时悬停元素 `anchorElement`，仅按文档顺序查第一个匹配节点。
   - 当列表页仅挂载海报 `<img>` 且 syndication 请求失败时，`directVideoSources()` 未限定 `localName === 'video'`，会把海报 `.jpg` 当作直链 MP4 候选。

## 兄弟路径排查

- `plugins/plugins/omnimux-browser/extension/src/content/media-hover/classifier.ts`：`isTweetContext()` 未命中 `article[data-testid="tweet"]` 时自然落入 `isWorkContainerMedia()`（匹配 `article, [role="article"]` 与 `>= 120px` 尺寸门限），新旧 X 列表页视频均可正常弹出悬停胶囊，无需改动。
- `plugins/plugins/omnimux-browser/extension/src/content/surfaces/media-trigger.ts`：仅服务 `tiktok.com` 网格卡片，通过 `MediaActionBridge.downloadMedia(payload)` 复用同一动作桥接，新增的可选 `anchorElement` 参数完全向后兼容。
- `plugins/plugins/omnimux-browser/extension/src/background/x-video-variants.ts` 与 `media-download.ts`：已核验公开 `cdn.syndication.twimg.com/tweet-result` 在新老推文 ID 上均正常返回 200 及完整 MP4 variants，下载调度逻辑无需变更。

## 修复规则

1. **兼容新旧 X 推文与引用卡片容器（`video-source.ts`）**：`xTweetIdOf()` 依次检查直包 `a[href*="/status/"]`（网格项）、`article[data-testid="tweet"]`、`[data-slot="embedded-tweet-frame"]`、`[role="link"][data-href*="/status/"]`、`article` 与 `[role="article"]`，读取外层容器链接时忽略嵌套推文/引用卡片/`[role="article"]` 内部的链接；遇到缺少状态链接的显式边界（`article[data-testid="tweet"]`、引用卡片、嵌套 `<article>` 或嵌套 `[role="article"]`）立即返回 `null`，绝不窃取外层或页面 URL 的推文 ID。状态 ID 长度支持 15–20 位 Snowflake ID。
2. **规范化海报键与引用推文回退匹配（`video-source.ts`）**：`normalizePosterKey()` 统一剥离查询串、片段和尾部图片扩展名（`.jpg`/`.jpeg`/`.png`/`.webp`），修复多视频推文匹配；`xVariantsOfTweetResult()` 在主推文未命中精确海报时，仅按精确海报匹配检查 `quoted_tweet.mediaDetails`，不盲目替代。
3. **支持 X 域自定义封面与实时悬停元素（`download-plan.ts`、`actions.ts`、`overlay.ts`、`payload.ts`）**：
   - `isXVideoPayload()` 在 X 域名（`x.com` / `twitter.com` 及其子域）下允许 `<video>` 走推文 ID 查询，不再被自定义 `/media/` 封面阻断；非 X 站点仍保持原有严格校验。
   - `overlay.ts` 将实时悬停节点 `this.anchorElement` 透传给 `downloadMedia(payload, anchorElement)`；`mediaElementFor()` 补充规范化海报键回退匹配。
   - `posterVideoOf()` 按规范化海报键匹配同一 `article` / `[role="article"]` 内共享相同海报（含不同 CDN 查询变体）的 `<video>`；`directVideoSources()` 限定仅读取 `<video>` 节点，`posterOf()` 兼容海报 `<img>` 读取资源媒体 ID。

## 回归验证

### X 列表页视频下载解析与容器隔离

- 输入范围：来自真实 X 列表页形态与固定种子（`seed: 20261215`，36 组变体）的时间线 DOM 样本，覆盖无 `data-testid="tweet"` 的 `<div role="article"><article role="none">`、传统 `article[data-testid="tweet"]`、`[role="article"]` 兄弟链接与嵌套 `[role="article"]` 隔离、`[data-slot="embedded-tweet-frame"]`（含 `data-href`、仅锚点及缺链异常态）、网格直包 `<a href*="/status/">`、18–20 位推文 ID、`?format=jpg&name=medium` 无扩展名海报、自定义 `/media/` 封面（含查询参数变体）、同页双卡片共享海报以及 syndication 失败时的海报 `<img>` 样本。
- 性质：对任意合法 X 列表页视频或引用推文视频，点击下载始终解析到所属推文的精确 ID（绝不窃取外层推文或页面 URL 的 ID），在多视频及引用推文载荷中按海报命中目标视频，最终向 `DSH_MEDIA_DOWNLOAD` 派发最高码率 `video/mp4`；当嵌入引用卡片或嵌套 `[role="article"]` 缺状态链接或 syndication 失败且仅有海报 `<img>` 时，绝不误用外层推文 ID 或将海报 `.jpg` 当作 MP4 下载。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/x-list-video-download.spec.ts`
- 撤回后失败：在隔离工作树中仅撤回 5 个核心源码文件（`video-source.ts`、`download-plan.ts`、`actions.ts`、`overlay.ts`、`payload.ts`）后，运行 `corepack pnpm --dir plugins/plugins/omnimux-browser/extension exec vitest run tests/x-list-video-download.spec.ts` 退出码 1，10 项业务断言全部失败：现代 `<article role="none">` 卡片 `xTweetIdOf` 返回 `null`（预期 `'2132701294515425760'`）；多视频无扩展名海报匹配返回 `undefined`；自定义 `/media/` 封面与查询参数变体 `findMediaElement` 返回 `<img>` 而非 `<video>`；缺链引用卡片窃取外层状态 ID；双卡共享海报下载失败；海报 `<img>` 降级误产出 `.jpg` 作为 `kind: 'mp4'` 候选；`quoted_tweet` 精确匹配误返回外层视频；36 组固定种子属性用例（`seed: 20261215`）在 `run=0 kind=new-article poster=amplify-query` 失败（`outcome.ok === false`）。
- 恢复后通过：恢复上述 5 个核心源码文件后，运行同一命令 `corepack pnpm --dir plugins/plugins/omnimux-browser/extension exec vitest run tests/x-list-video-download.spec.ts` 全部通过（10/10 通过，含 36 组固定种子属性变体），退出码 0。

### 播放器遮罩子容器内海报 `<img>` 提升为 `<video>`

- 输入范围：X 未播放视频节点外层为 `<div class="player-shell"><video poster="..."><div data-slot="xds-context-menu-trigger"><button aria-label="播放"><div><img src="...">` 的嵌套遮罩结构，其中指针命中 `<button aria-label="播放">` 且直接父容器仅含海报 `<img>`（尤其自定义 `pbs.twimg.com/media/...` 封面）。
- 性质：`findMediaElement()` 通过 `siblingMediaOf()` 命中子容器海报 `<img>` 时必须调用 `posterVideoOf()` 提升为同一 `article` / `[role="article"]` 内的匹配 `<video>`，使 `mediaKindOf()` 判定为 `'video'`、悬停胶囊锚定右上角并触发 MP4 视频下载，绝不降级为静态图片下载 `.jpg`。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/x-list-video-download.spec.ts`
- 撤回后失败：在隔离工作树中撤回 `plugins/plugins/omnimux-browser/extension/src/content/media-hover/payload.ts` 对 `siblingMediaOf` 返回值的 `posterVideoOf` 提升后，运行 `corepack pnpm --dir plugins/plugins/omnimux-browser/extension exec vitest run tests/x-list-video-download.spec.ts` 退出码 1，`promotes a poster <img> found via siblingMediaOf inside a separate click-catcher wrapper to its <video>` 失败：`findMediaElement(playCatcher, { x: 220, y: 220 })` 返回 `<img id="overlay-poster">`（预期 `<video id="real-video">`）。
- 恢复后通过：恢复 `payload.ts` 修复后，同一命令 `corepack pnpm --dir plugins/plugins/omnimux-browser/extension exec vitest run tests/x-list-video-download.spec.ts` 全部通过（11/11 通过），退出码 0。
