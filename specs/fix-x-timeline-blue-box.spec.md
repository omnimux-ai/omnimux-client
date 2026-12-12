# 修复账号监控时间线 X 帖子容器蓝色背景框（Issue #855）

- **关联 Issue**：`omnimux-ai/omnimux-client#855`
- **影响范围**：`plugins/plugins/omnimux-inspiration`

## 问题与根因

账号监控时间线此前通过 `rivalEmbedTarget()` 将 `x` / `twitter` 帖子解析为整卡官方嵌入（`platform.twitter.com/widgets.js` → `platform.twitter.com/embed/Tweet.html?theme=dark`）。

1. OmniMux 宿主侧 CSS（`.omnimux-rival-timeline-embed.is-card iframe`）已设置 `border: 0; background: transparent;`，并未绘制蓝色边框或蓝底。
2. 线上 `Tweet.html` 参数校验仅放行 `light` 与 `dark`，而 `dark` 主题硬编码了深蓝底色 `#15202B` 与蓝灰边框 `#38444D`。因跨域 iframe 隔离，宿主样式表无法覆盖内部文档，导致在中性深色宿主表面（`#151517`）内嵌一块突兀的蓝色外框卡片。

## 方案与边界

采用原生无框时间线方案：

1. `rivalEmbedTarget(card)` 对 `x` / `twitter` 直接返回 `null`，使 X 帖子与抖音/小红书一致，改用 OmniMux 原生无框透明的 `RivalTimelineRow` 渲染（头像、作者、平台标识、handle、发布时间、8 行折叠正文与「显示更多 / 收起」、封面/视频、互动指标及全部操作按钮），完全融合亮/暗双主题宿主底色。
2. `RivalTimelineRow` 仅在非官方嵌入视频行（`!embedTarget && isVideo && Boolean(videoSrc) && !videoFailed`）点击播放按钮时切换为行内原生 `<video controls>` 播放，点击播放器仅阻止冒泡（保留控制条原生交互）且不打开详情弹窗；播放出错或旧缓存无 `video_src` 时回退到原有封面与 `RivalPostPreviewModal` 官方嵌入兜底。
3. 为 `.omnimux-rival-timeline-media` 补齐 `box-sizing: border-box;`，使行内播放态 `.omnimux-rival-timeline-media.is-playing { width: 100%; }` 在宿主默认 `content-box` 盒模型下不产生 2px 边框溢出；保留 `rivalEmbedUrl()` / `rivalEmbedIsCard()` 对 X 的解析供 `RivalPostPreviewModal` 使用，Instagram（整卡嵌入）与 TikTok / YouTube（播放器嵌入）路径保持不变。

## 回归验证

### 缺陷 1：X 时间线不再挂载官方蓝色嵌入卡片

- 输入范围：通过 `fast-check`（`seed: 20261212`，`numRuns: 100`）随机生成 `x` / `twitter` 状态 URL（覆盖 `x.com` / `www.x.com` / `mobile.x.com` / `twitter.com` / `www.twitter.com` / `mobile.twitter.com`、`status` / `statuses`、`ra_x:<id>` 回退 ID 与查询参数）以及 TikTok / YouTube / Instagram / 抖音 / 小红书对照组。
- 性质：`rivalEmbedTarget` 对所有 X/Twitter 帖子必须恒返回 `null`（`RivalTimelineRow` 的 `data-embed-platform=""`、`data-embed-kind=""`、不调用 `twttr.widgets.createTweet` 且无 `iframe`），`rivalEmbedUrl` 仍保留用于详情弹窗兜底，且 TikTok/YouTube/Instagram 保持原有嵌入映射。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/rival-embed-target.test.js`
- 撤回后失败：暂退 `rival-embed.js` 改动后运行 `node --import ./scripts/deny-network.mjs --test src/client/rival-embed-target.test.js src/client/rival-cards.e2e.test.js` 退出码 `1`，`rival-embed-target.test.js` 两条用例及属性测试失败（`seed: 20261212` 反例 `["x","x.com","status","A","10000",""]` 实得 `{ platform: 'x', kind: 'card', id: '10000', url: '...' }` 而非 `null`）。
- 恢复后通过：恢复 `rival-embed.js` 改动后重新执行同一测试命令退出码 `0`，全部断言与属性采样通过。

### 缺陷 2：X 原生行内视频播放与无直链详情兜底

- 输入范围：账号监控时间线中的 X 文本帖（`p11`）、无直链视频帖（`p4`，`video_src=''`）、有直链视频帖（`p6`，`video_src` 为 mp4 地址）及播放错误事件。
- 性质：点击有 `video_src` 的 X 视频播放按钮在行内渲染 `<video class="omnimux-rival-timeline-video is-playing" controls>` 且不打开详情弹窗，播放出错时退出播放态并恢复封面与详情兜底；点击无 `video_src` 的 X 视频播放按钮仍打开 `RivalPostPreviewModal`；Instagram 与 TikTok 嵌入仍按既有语义工作。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/rival-cards.e2e.test.js`
- 撤回后失败：暂退 `rival-embed.js` 与 `RivalTimelineRow.jsx` 改动后运行上述测试命令退出码 `1`，X 时间线原生与行内播放用例失败（`AssertionError [ERR_ASSERTION]: an X row must not declare an embed platform`、`'x' !== ''` 与未挂载行内 `<video>`）。
- 恢复后通过：恢复改动并完成全量测试后重新执行上述测试命令退出码 `0`，全部用例通过。

### 缺陷 3：行内播放器容器在宿主默认盒模型下不得产生 2px 溢出

- 输入范围：在真实无头 Chrome 中显式以 `:where(#content, #content *) { box-sizing: content-box; }` 还原宿主默认盒模型，在暗色与亮色双主题、窄屏（`420px`）下测量 `.omnimux-rival-timeline-item.is-x` 与 `.omnimux-rival-timeline-media.is-playing` 几何与计算背景色。
- 性质：X 时间线行与内容列背景必须保持透明（`rgba(0, 0, 0, 0)`）、无边框与 `iframe`，且带 `1px` 边框的 `.omnimux-rival-timeline-media.is-playing`（`width: 100%`）测量宽度不得超出 `.omnimux-rival-timeline-main` 宽度。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/rival-filter-polish.e2e.test.js`
- 撤回后失败：仅撤回 `rival-styles.js` 中 `.omnimux-rival-timeline-media` 的 `box-sizing: border-box;` 后运行 `node --import ./scripts/deny-network.mjs --test src/client/rival-filter-polish.e2e.test.js` 退出码 `1`，真实 Chrome 测得 `mediaWidth: 314 > mainWidth: 312`（溢出 2px）。
- 恢复后通过：补齐 `box-sizing: border-box;` 后重跑同一命令退出码 `0`，暗/亮双主题下均满足 `mediaWidth: 312 <= mainWidth: 312`。

## 旧标准变更

- `plugins/plugins/omnimux-inspiration/src/client/rival-embed-target.test.js` :: `rivalEmbedTarget — 官方嵌入目标解析（#3542）`
  - 原断言：套件标题为 `rivalEmbedTarget — 官方嵌入目标解析（#3542）`，整体验证 X 帖子解析为 `kind: 'card'` 嵌入目标。
  - 必须改的理由：Issue #855 起 X 时间线改用原生无框行渲染而非官方嵌入卡，套件范围扩展并更新标题为 `rivalEmbedTarget — 官方嵌入目标解析（#3542, #855）`。
  - 新期望证据：`rival-embed-target.test.js` 在新标题下全部单测与 100 次 `fast-check` 属性采样通过。

- `plugins/plugins/omnimux-inspiration/src/client/rival-embed-target.test.js` :: `parses an X status URL into a whole-card embed`
  - 原断言：断言 `x.com` 状态 URL 由 `rivalEmbedTarget` 解析为 `kind: 'card'` 的 Twitter 嵌入对象。
  - 必须改的理由：Twitter `Tweet.html?theme=dark` 硬编码 `#15202B` 深蓝底与 `#38444D` 边框且不支持透明或纯黑主题，跨域不可覆盖；改由时间线原生无框行渲染，故 `rivalEmbedTarget` 必须返回 `null`。
  - 新期望证据：`rival-embed-target.test.js` 验证 `rivalEmbedTarget` 返回 `null`，同时验证 `rivalEmbedUrl` 仍返回详情弹窗兜底 URL。

- `plugins/plugins/omnimux-inspiration/src/client/rival-embed-target.test.js` :: `treats the twitter alias as X and keeps the card kind`
  - 原断言：断言 `twitter` 别名及 `mobile.twitter.com` 状态 URL 解析为 `platform: 'x'` 且 `kind: 'card'`。
  - 必须改的理由：同上，`twitter` 别名在时间线同样改用原生无框渲染，`rivalEmbedTarget` 必须返回 `null`。
  - 新期望证据：`rival-embed-target.test.js` 单测与 `fast-check` 属性采样（覆盖 `twitter` 与 `mobile.twitter.com`）全部返回 `null` 并通过。

- `plugins/plugins/omnimux-inspiration/src/client/rival-embed-target.test.js` :: `falls back to the row post id when the URL carries no status id`
  - 原断言：断言 `{ source_platform: 'x', id: 'ra_x:2112' }` 回退解析为 `kind: 'card'` 嵌入目标。
  - 必须改的理由：同上，所有 X 帖子在时间线均不挂载官方嵌入卡，仅保留 `rivalEmbedUrl` 在 `rival-embed.test.js` 验证回退解析供详情弹窗使用。
  - 新期望证据：`rival-embed-target.test.js` 断言 `{ source_platform: 'x', id: 'ra_x:2112' }` 返回 `null`，`rival-embed.test.js` 仍验证其返回 `Tweet.html` URL。

- `plugins/plugins/omnimux-inspiration/src/client/rival-cards.e2e.test.js` :: `mounts the official card only after the row nears the viewport`
  - 原断言：断言 X 视频行在 `revealRows()` 后调用 `twttr.widgets.createTweet` 并挂载 `is-embed-card` iframe。
  - 必须改的理由：X 时间线已取消官方整卡嵌入，改为原生无框行；改为验证 X 行在 `revealRows()` 后不触发 `createTweet`、无 `iframe`，同时保留 Instagram 整卡嵌入与 TikTok 播放器嵌入验收。
  - 新期望证据：`rival-cards.e2e.test.js` 用例 `renders X posts natively without an embed frame and keeps Instagram/TikTok embeds working (#855, #3542)` 通过。

- `plugins/plugins/omnimux-inspiration/src/client/rival-cards.e2e.test.js` :: `keeps the hand-written card when the X widget cannot render the post`
  - 原断言：通过 X 行模拟 `twttr.widgets.createTweet` 返回 `null` 验证卡级嵌入失败回退。
  - 必须改的理由：X 行已不再调用 `twttr.widgets.createTweet`，卡级嵌入失败回退行为改由仍使用 `kind: 'card'` 的 Instagram 行验证。
  - 新期望证据：`rival-cards.e2e.test.js` 用例 `keeps the hand-written card when an Instagram embed cannot load` 通过。

- `plugins/plugins/omnimux-inspiration/src/client/rival-cards.e2e.test.js` :: `rebuilds the embed without stacking a second card when theme or language changes`
  - 原断言：通过 X 行模拟主题切换触发 `createTweet` 重建单卡嵌入。
  - 必须改的理由：X 行已改用宿主原生 CSS Token 自动适配主题，不再存在 iframe 重建；主题切换不叠框的卡级嵌入生命周期改由 Instagram 行验证。
  - 新期望证据：`rival-cards.e2e.test.js` 用例 `rebuilds the Instagram card embed without stacking a second card when theme changes` 通过。
