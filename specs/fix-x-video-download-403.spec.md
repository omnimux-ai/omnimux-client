# Fix Spec: 修复 X/Twitter 视频下载因公开嵌入接口 403 失效

关联工单：#1841

## 问题背景与根因

在 X（Twitter）时间线及帖子详情页悬停视频并点击下载按钮时，浮层提示「该视频仅在页面内可播，无法直接下载」，无法触发真实 MP4 文件下载。

实地核查线上请求与 X 官方嵌入脚本后，确认根因如下：

1. 扩展后台 `plugins/plugins/omnimux-browser/extension/src/background/x-video-variants.ts` 仅请求 `https://cdn.syndication.twimg.com/tweet-result?id=<id>&token=<token>&lang=en`。
2. 当前 X 已拒绝不带动态混淆参数与 `Origin: https://platform.twitter.com` 请求头的 `tweet-result` 调用，统一返回 HTTP `403 {"error":"Forbidden."}`（已在历史推文、近期推文及双视频推文 `2138900532614115427` 上复现）；浏览器扩展 `fetch()` 规范禁止脚本自行设置 `Origin` 受禁请求头，因此旧方案在扩展内无法恢复。
3. 后台 `lookupXVariant` 失败后，`MediaActionBridge.downloadMedia()` 无可用 `variants`，退回页面资源仅见 HLS `.m3u8` 播放列表，最终落入 `video-unavailable`。同一 `lookupXVariant` 亦会影响 X 分享菜单「加入灵感库」的视频直链解析。
4. 实测确认两处可靠数据源：
   - **第一层（页面主世界被动旁听，零外站请求）**：X 前端本身在 `https://api.x.com/graphql/*` 的 `fetch`/`XHR` 响应（含 `GET` 的 `UserOriginalsTimeline` 与 `POST` 的 `HomeTimeline`）以及首屏 SSR `<script type="application/json" data-graphql-request-stream>` 中均携带完整的 `media_url_https` 与 `video_info.variants[]`（渐进式 `video/mp4`）。
   - **第二层（后台免凭据公开回退）**：`GET https://api.fxtwitter.com/i/status/<tweetId>`（`credentials: 'omit'`）返回 HTTP `200` 及完整多视频 `variants[]`、`thumbnail_url`（含自定义 `/media/` 封面）和 `quote` 引用推文结构，可覆盖未刷新的旧标签页、扩展重载场景与分享菜单后台入库。

## 假设

1. 在 X 页面 `document_start` 注入只读主世界旁听脚本 `x-media-main.js` 后，能够无感提取 `api.x.com/graphql/*`（`GET`/`POST`）及 SSR `script[data-graphql-request-stream]` 中的渐进式 MP4 变体并按 `(tweetId, poster, mediaId)` 精确匹配，不触发任何额外外部请求，也不把用户 `rest_id` 或媒体 `id_str` 误认为推文 ID。
2. 在后台 `createXVariantLookup` 将 `https://api.fxtwitter.com/i/status/<id>` 设为主源并标准化为既有 `mediaDetails` / `quoted_tweet` 结构、保留 `https://cdn.syndication.twimg.com/tweet-result` 为二级回退后，即使 `cdn.syndication.twimg.com` 持续返回 403，旧标签页、引用推文、多视频与分享菜单视频保存仍能拿到最高码率 MP4。
3. 扩展 `connect-src` 白名单仅新增单一明确主机 `https://api.fxtwitter.com`（无通配符、不开放 `video.twimg.com`），符合既有安全边界与静态门禁要求。

## 证伪方式

1. 若实测中 `x-media-main.js` 在真实 Chromium 下漏抓 `HomeTimeline` `fetch` 或 SSR `<script data-graphql-request-stream>`，或在双视频推文（如 `2138900532614115427`）中发生串视频、误用用户 `rest_id`，则第一层方案不成立。
2. 若 `api.fxtwitter.com` 在扩展后台 `fetch` 下返回非 200、缺字段或无法匹配自定义 `/media/` 海报与引用推文视频，则第二层主源需更换为备选公开接口。
3. 分别撤回 `x-video-variants.ts`、`actions.ts` 与 `x-page-video-cache.ts` 核心修复后运行新增单测与属性测试，必须出现明确失败；恢复后必须全部通过，且在真实 Chromium 加载打包产物验证双层下载路径均产出有效 `.mp4`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security
- 决策边界：修复 `omnimux-browser` 扩展的 X/Twitter 视频直链解析，同时更新扩展 CSP `connect-src` 白名单（仅限明确公开主机，禁止通配符、禁止携带用户凭据）并通过双层兜底保证多视频、引用推文、未刷新旧标签页及分享菜单视频保存均能解析渐进式 MP4。

### 对标 1：vercel/react-tweet

- 来源：vercel/react-tweet
- 固定版本：cb5070e392fe707f43cdcfcddbd9e3972142eb43（关联 PR #229，2026-09-24 基准）
- 证据引用：https://github.com/vercel/react-tweet/pull/229 （packages/react-tweet/src/api/fetch-tweet.ts）
- 证据等级：issue-postmortem
- 许可证核验：MIT，仅核查故障成因与协议限制，未复制任何代码
- 借鉴点：确认 `cdn.syndication.twimg.com/tweet-result` 新增动态参数并校验 `Origin: https://platform.twitter.com`，浏览器扩展 `fetch()` 规范禁止自行设置受禁请求头 `Origin`
- 不采用及原因：不逆向复刻混淆签名函数 `getSignature`——浏览器侧无法设置 `Origin`，且反爬参数随时轮换，维护成本高且不可靠
- 反面样本或已知限制：纯服务端补丁无法用于浏览器端或扩展 worker；一旦上游再次轮换混淆规则仍会返回 403

### 对标 2：FixTweet/FxTwitter

- 来源：FixTweet/FxTwitter
- 固定版本：9dd59ff40a296bc67e1c4aa4b67627d48d130697（2027-01-01）
- 证据引用：https://github.com/FixTweet/FxTwitter/commit/9dd59ff40a296bc67e1c4aa4b67627d48d130697 与实测响应 https://api.fxtwitter.com/i/status/2138900532614115427
- 证据等级：local-run
- 许可证核验：MIT，仅消费公开免鉴权 HTTP JSON 接口，未复制第三方源码或资产
- 借鉴点：免凭据（`credentials: 'omit'`）公开查询返回完整多视频 `variants[]`、`thumbnail_url`（含自定义 `/media/` 封面）与 `quote` 引用推文结构
- 不采用及原因：不作为唯一来源、不发送用户凭据或 Cookie，也不经 `d.fxtwitter.com` 重定向下载（仍由浏览器直接从 `video.twimg.com` 下载）
- 反面样本或已知限制：第三方社区服务存在限流或波动风险，且无法读取受保护或仅登录可见推文，因此必须置于页面主世界旁听层（第一层）之后的回退层

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，继续仅请求 syndication 或拼接混淆参数） | 不改 CSP 白名单 | 扩展 `fetch()` 无法设置受禁 `Origin` 请求头，实测仍 403；混淆逻辑易再次失效 | 所有公开与私密 X 视频均报无法直接下载 | 放弃 |
| 方案 B（仅切换后台主源至 FxTwitter） | 改动面小、可覆盖旧标签页与分享菜单 | 强依赖第三方服务可用性，私密/受限推文无法解析 | 第三方限流或受保护账号视频失败 | 放弃 |
| 方案 C（仅页面主世界旁听 GraphQL/SSR） | 零外部请求、支持受保护推文 | 无法覆盖扩展重载前已打开的旧标签页，也无法覆盖后台分享菜单无页面缓存场景 | 已开页面点击下载或分享菜单保存视频失败 | 放弃 |
| 方案 D（双层兜底：页面主世界一等旁听 + 后台 FxTwitter 主源 / Syndication 备源） | 正常浏览零外站请求且支持多视频与受保护推文；旧标签页与分享菜单仍由后台免凭据公开接口兜底 | 新增 1 个独立主世界脚本与 1 个严格主机级 CSP 白名单条目 | 若页面缓存缺失且两个公开接口同时故障，诚实返回不可下载提示，不误存海报或 HLS | 采用 |

### 证伪条件与最小验证

- 推翻条件：真实 Chromium 加载打包产物后，若第一层未能从 SSR 或 `HomeTimeline` `fetch` 捕获 MP4 变体，或第二层 `api.fxtwitter.com` 在扩展后台无法返回多视频/引用视频 MP4，或 CSP/静态门禁拒绝新增明确主机，则推翻当前方案并回退评估替代接口。
- 最小实验：先在扩展构建产物中验证 `x-media-main.js` 独立打包成功；再用真实 Chromium 加载 `extension/dist`，分别实测「双外部接口返回 403 时靠第一层完成双视频下载」与「无页面缓存时靠真实 `api.fxtwitter.com` 完成 `2138900532614115427` 双视频下载」。
- 原创与许可证声明：本修复全部代码与测试均为原创实现，未复制任何第三方代码或视觉资产；主世界旁听模式沿用本仓既有 `douyin-main.ts` 架构。

## 旧标准变更

- `plugins/plugins/omnimux-browser/extension/tests/attach-media-real-image.spec.ts` :: `AC-9: the extension page policy still names no outbound host of its own` — 扩展 `connect-src` 白名单新增单一公开回退主机 `https://api.fxtwitter.com`（仍为严格主机级白名单、无通配符、不开放 `video.twimg.com`）。
- `plugins/plugins/omnimux-browser/extension/tests/extension-network-policy.spec.ts` :: `requests the public payload once, without credentials` — 后台视频变体查询主源更新为 `https://api.fxtwitter.com/i/status/<id>`，`cdn.syndication.twimg.com` 保留为二级回退并新增独立回退测试。

## 回归验证

### X 视频下载双层解析（页面主世界 GraphQL/SSR 旁听 + 后台 FxTwitter 主源 / Syndication 二级回退）

- 输入范围：来自真实 X 网页接口形态与固定种子（`seed: 20270102`，24 组变体）的样本，覆盖 `HomeTimeline` GraphQL 响应（含用户 `rest_id` 与嵌套 `quoted_status_result`）、SSR `<script data-graphql-request-stream>` 分块、双并排视频推文（如 `2138900532614115427`）、自定义 `/media/` 封面、无扩展名 `?format=webp&name=medium` 海报、页面缓存仅含 HLS 需回退第二层、`api.fxtwitter.com` 多视频/引用/GIF/照片混合载荷、`cdn.syndication.twimg.com` 持续返回 `403 {"error":"Forbidden."}`，以及非法/伪造协议 URL（如 `javascript:`）与损坏缓存 JSON。
- 性质：对任意目标 X 视频，第一层存在有效渐进式 MP4 缓存时零外站请求直接解析出精确最高码率 MP4（绝不把用户 `rest_id` 或媒体 `id_str` 误作 `tweetId`，也绝不串用另一视频）；缓存缺失或仅含 HLS 时第二层按 `credentials: 'omit'` 优先查询 `api.fxtwitter.com`（失败则回退 `cdn.syndication.twimg.com`）；两者均失败时诚实返回 `fetch-failed` 且不缓存失败结果。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/x-video-dual-layer.spec.ts`
- 撤回后失败：在隔离工作树中临时将 `x-video-variants.ts`、`actions.ts`、`video-source.ts` 撤回至 `origin/main` 并将 `x-page-video-cache.ts` 提取/读取函数置空后，运行 `./node_modules/.bin/vitest run tests/x-video-dual-layer.spec.ts tests/extension-network-policy.spec.ts` 退出码 `1`，12 项核心断言失败：包括双视频 SSR/GraphQL 零外站下载返回 `false`、LRU 缓存去重失败、HLS 缓存回退第二层失败、`media_id` 兜底匹配返回 `undefined`，以及 24 组固定种子属性用例（`seed: 20270102`）在 `run=0 mode=0` 失败（`outcome.ok === false`）。
- 恢复后通过：恢复上述 4 个文件后，运行同一命令退出码 `0`，全部通过（`extension-network-policy.spec.ts` 41/41、`x-video-dual-layer.spec.ts` 7/7，共 48/48）。
- 兄弟路径排查：已核查 `plugins/plugins/omnimux-browser/extension/tests/extension-network-policy.spec.ts`（41/41 通过）、`plugins/plugins/omnimux-browser/extension/src/background/x-share-save.ts`（分享菜单视频入库复用同一 `lookupXVariant`，`x-share-menu-inspiration.e2e.spec.ts` 2/2 通过）、`extension/tests/x-list-video-download.e2e.spec.ts`（模拟 syndication 403 与双接口 403 均通过，4 个 MP4 全部下载成功）、`extension/manifest.json` 与 `manifest.firefox.json`（均同步注册 `x-media-main.js` 与 `https://api.fxtwitter.com`）以及 `plugins/scripts/auto-qa-scan.test.mjs`（30/30 通过）。
