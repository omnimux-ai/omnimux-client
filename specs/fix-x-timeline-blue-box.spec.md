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
2. `RivalTimelineRow` 仅在非官方嵌入视频行（`!embedTarget && isVideo && Boolean(videoSrc) && !videoFailed`）点击播放按钮时切换为行内原生 `<video controls>` 播放，点击播放器不再冒泡打开详情弹窗（并保留点击控制条的原生行为）；播放出错或旧缓存无 `video_src` 时回退到原有封面与 `RivalPostPreviewModal` 官方嵌入兜底。
3. 保留 `rivalEmbedUrl()` / `rivalEmbedIsCard()` 对 X 的解析供 `RivalPostPreviewModal` 使用；Instagram（整卡嵌入）与 TikTok / YouTube（播放器嵌入）路径保持不变。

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

## 旧标准变更

- `plugins/plugins/omnimux-inspiration/src/client/rival-embed-target.test.js` :: `rivalEmbedTarget — 官方嵌入目标解析（#3542, #855）`
  - 原断言：断言 X/Twitter 状态 URL 与 `ra_x:<id>` 解析为 `kind: 'card'` 的官方 Twitter 嵌入目标。
  - 必须改的理由：X 官方 `Tweet.html?theme=dark` 硬编码无法去除的 `#15202B` 深蓝背景与 `#38444D` 边框，导致时间线出现蓝色卡片框；按 Issue #855 改由时间线原生无框行渲染，故 `rivalEmbedTarget` 对 X 必须返回 `null`，同时保留 `rivalEmbedUrl` 供详情弹窗兜底使用。
  - 新期望证据：`rival-embed-target.test.js` 单测与 100 次 `fast-check` 属性采样验证 `rivalEmbedTarget` 对 X/Twitter 恒返回 `null` 且 `rivalEmbedUrl` 保持有效。

- `plugins/plugins/omnimux-inspiration/src/client/rival-cards.e2e.test.js` :: `账号监控 — 时间线内嵌官方卡片 (#3542)`
  - 原断言：断言 X 视频行在 `revealRows()` 后调用 `twttr.widgets.createTweet` 并挂载 `is-embed-card` iframe，并将卡级嵌入生命周期用例（懒加载失败、主题切换不叠框、点击嵌入不开详情）挂在 X 行上。
  - 必须改的理由：时间线已停止为 X 挂载官方嵌入卡，上述卡级官方嵌入生命周期由仍使用 `kind: 'card'` 的 Instagram 行承接；X 行改为验证无嵌入 iframe 且支持有/无 `video_src` 两条播放路径。
  - 新期望证据：`rival-cards.e2e.test.js` 中 X 原生渲染、X 行内播放与回退用例以及迁移到 Instagram 的卡级嵌入生命周期用例全部通过，叠加 `rival-filter-polish.e2e.test.js` 真实无头 Chrome 亮/暗双主题与窄屏布局实测通过。
