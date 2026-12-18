# 全量兼容上游支持的社媒导入平台链接（#1075）

## 范围

对齐上游网关与客户端公共契约，使「导入社媒灵感」弹窗、Hub `socialData` seam、灵感入库流水线与工作流视频提取链路完整支持上游已开放的 9 个社媒内容平台（`wechat-channels`、`douyin`、`xiaohongshu`、`kuaishou`、`bilibili`、`tiktok`、`instagram`、`x`、`youtube`），并支持从粘贴的中文分享文案中提取内嵌链接，同时保持未支持域名与无效路径严格拒绝。

## 假设

1. 公共共享包 `dsh-ui-kit` 作为平台域名与纯链接提取的单一真源，可通过精确主机匹配（仅 `weixin.qq.com` 全等匹配，排除 `mp.weixin.qq.com`）和分享文案 URL 提取，消除灵感库、对标分类与工作流提取三处判定漂移。
2. Hub `omnimux` 在不扩充 `SOCIAL_DATA_CATALOG`（维持 38 对）和不新增顶层 seam / 工具（维持 42 个工具）的前提下，可在 `socialData` 内部将微信视频号、抖音、小红书、快手、哔哩哔哩以及 TikTok/`instagr.am` 短链与 `withSk` 失败请求路由至官方 `POST /api/research/v1/video`（经由 `withPat`），并严格校验证书同源 `/api/research/v1/media` 代理地址。
3. 灵感入库与对标分类修复 TikTok 短链、小红书 `/user/profile/<uid>/<noteId>`、抖音 `?modal_id=` 的账号误判，并在 `mediaLikeUrl` 放行官方同源签名媒体代理 `t=video` 后，即可复用现有下载、封面探测、去重与展示链路。

## 证伪方式

- 在 `dsh-ui-kit` 单测中验证 `weixin.qq.com/sph/AB6yttD4dj`、`mp.weixin.qq.com`、9 平台短链与分享文案提取；若任一合法链接漏判或非 `/sph/` 微信链接误放行则证伪。
- 在 `omnimux` Hub 单测中验证 `SOCIAL_DATA_CATALOG` 仍为 38 对、新增 `research-video.test.js` 覆盖同源校验/跨域拒绝/`withSk` 兜底保留原错；若既有目录或无 PAT 错误码漂移则证伪。
- 在 `omnimux-inspiration` 单测与 E2E 测试中验证 `classify`、去重键、媒体下载与 `InspirationInlineImportDialog` 状态切换，并执行撤回核心修复失败、恢复后通过的双向证伪回归验证。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract, architecture
- 决策边界：调整公共契约（`dsh-ui-kit` 导出的平台类型与提取接口、工具说明文档）以及跨 `omnimux` / `omnimux-inspiration` / `omnimux-workflow` 的社媒导入路由边界；维持 `SOCIAL_DATA_CATALOG` 38 对与 42 个 Hub 工具不变，所有签名媒体地址严格校验同源 `/api/research/v1/media`。

### 对标 1：omnimux-gateway

- 来源：omnimux-ai/omnimux-gateway
- 固定版本：2ed5cb1abda0fb186785b4669df6c998f4974f62
- 证据引用：service/research/url.go（`ParseTargetURL` 与 8 平台规则）、service/research/types.go（`IsVideoPlatformSupported`）、service/research/video.go、controller/research.go、controller/device_login.go:597
- 证据等级：source-read
- 许可证核验：AGPL-3.0-only（仅只读对照公开 URL 校验边界、接口路径与响应数据结构，本仓全部代码原创实现，不复制任何 AGPL 源码）
- 借鉴点：以 `POST /api/research/v1/video`（PAT `research:read`）与同源签名 `GET /api/research/v1/media` 统一承载微信视频号、抖音、小红书、快手、B 站及短链解析，并将微信视频号严格限定为 `weixin.qq.com/sph/<code>`。
- 不采用及原因：不在客户端自造微信加密视频解密或绕过防盗链逻辑，也不修改 `/v1/chat/completions` 的 38 对社交数据模型目录，避免与服务端路由契约产生漂移。
- 反面样本或已知限制：研究视频接口不支持 YouTube，也不支持 TikTok/小红书纯图文贴的 MP4 提取，因此 TikTok/Instagram/YouTube/X 需继续保留现有 `withSk` 通道作为图文与主/备用路径。

### 对标 2：omnimux-influencer-app

- 来源：omnimux-ai/omnimux-influencer-app
- 固定版本：6aa6206d2d063dc0df408b3a002be75394c01efd
- 证据引用：src/domain/influencer/research-video.ts（`SUPPORTED_RESEARCH_PLATFORMS`、`RESEARCH_MEDIA_PATH` 与变体选择逻辑）
- 证据等级：source-read
- 许可证核验：AGPL-3.0-only（仅核对客户端消费研究视频 DTO 与媒体路径校验契约，未复制移动端实现代码与资产）
- 借鉴点：客户端优先选取兼容 MP4 变体，并将返回的相对 `/api/research/v1/media?...` 路径按站点 `origin` 严格归一化后下载。
- 不采用及原因：本仓桌面与插件已有 `dsh-ui-kit` 纯平台工具层、Hub `socialData` seam 与 `omnimux-inspiration` 本地持久化队列，不另起平行解析器或第二套工具接口。
- 反面样本或已知限制：独立研究提取器不包含「对标账号主页 vs 作品链接」二分类、YouTube/X 公开解析与分享文案清洗，需在 `dsh-ui-kit` 与 `omnimux-inspiration` 中统一补齐。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，仅在灵感库放行微信域名） | 改动行数最少，仅触及单插件分类校验 | 微信视频号/快手/B站仍因 `SOCIAL_DATA_CATALOG` 无对应 pair 与 `mediaLikeUrl` 拒绝无后缀代理流而导入失败，短链误判与兄弟工作流同步缺失 | 导入 `weixin.qq.com/sph/...` 或快手/B站视频时被 `unsupported social data pair` 阻断，无法下载视频 | 放弃 |
| 方案 B（推荐方案，`dsh-ui-kit` 真源扩充 + Hub `socialData` 对接研究视频接口 + 灵感/工作流联调） | 一处统一 9 平台识别与分享文案提取，零新增 Hub 工具面即可兼容全量上游链接及短链兜底 | 需同步校验 `dsh-ui-kit`、`omnimux`、`omnimux-inspiration`、`omnimux-workflow` 与安全策略，确保同源 SSRF 校验与既有 38 对/42 工具门禁不被破坏 | 若上游变更 `/api/research/v1/media` 路径前缀或无 PAT 环境下误吞 `withSk` 原错，会导致导入失败或错误提示失真 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若扩展 `dsh-ui-kit` 与 `socialData` 后破坏既有 38 对目录契约或 42 个工具清单门禁、导致 `mp.weixin.qq.com` 误归类为视频号、或使无 PAT 下的既有 `tiktok`/`x`/`youtube` 测试错误码漂移，即推翻当前实现并收窄路由范围。
- 最小实验：先在隔离 worktree 内完成 `dsh-ui-kit` 纯函数单测与 `omnimux` 研究视频适配器单测，验证 9 平台输入输出、`resolveResearchMediaUrl` SSRF 拦截与既有 `social-data.test.js` 全绿后再串联灵感导入与工作流。
- 原创与许可证声明：本任务全部代码、图标与本地化文案均为本仓原创实现，仅对照公开仓库的 API 协议与 URL 规范，未复制上游 AGPL-3.0 源码或第三方版权图形。

## 回归验证

- 缺陷场景：微信视频号 `weixin.qq.com/sph/<code>`、TikTok/快手/B 站短链、小红书 `/user/profile/<uid>/<noteId>`、抖音 `?modal_id=` 与粘贴中文分享文案时被前端/对标分类拒绝或误归类为账号，同时需防止 `mp.weixin.qq.com` 子域名误判为微信视频号。
- 输入范围：覆盖上游 9 平台有效 URL、短链与中文分享文案（含固定 `seed=1075` 确定性生成器生成的各平台多形态链接与噪声包装文本），以及 `mp.weixin.qq.com`、非 `/sph/` 微信路径、裸域、非 HTTP(S) 协议和跨源 `/api/research/v1/media` 等负例输入。
- 性质：`EXACT_MATCH_ONLY_DOMAINS` 下仅精确主机 `weixin.qq.com` 且匹配 `/sph/([A-Za-z0-9_-]{4,64})/?$` 判为 `wechat-channels`（`mp.weixin.qq.com` 恒返回空与 `unknown`）；`detectInputKind` 对 `seed=1075` 生成的全部 9 平台合法内容链接与分享文案恒返回 `content`、非法形态恒返回 `unknown` 且不误判为 `account`；`resolveResearchMediaUrl` 对跨源、错误路径或带凭据媒体 URL 恒返回空字符串。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/rival/rival-parsers.test.js`
- 撤回后失败：在隔离 worktree 中临时撤回 `plugins/packages/dsh-ui-kit/src/social-url.js` 内 `EXACT_MATCH_ONLY_DOMAINS` 的 `'weixin.qq.com'` 约束及 `plugins/plugins/omnimux-inspiration/src/rival/rival-identity.js` 内 `wechat-channels`/`isTikTokShortUrl` 内容分类分支，执行 `node --test plugins/packages/dsh-ui-kit/src/social-url.test.js plugins/plugins/omnimux-inspiration/src/rival/rival-parsers.test.js`，128 项测试中 3 项核心业务断言失败：`enforces dot-boundary hostname matching and rejects substring spoofs`（`mp.weixin.qq.com` 返回 `'wechat-channels'` 而非 `''`）、`classifies all newly supported upstream video/short-link/share-text forms as content`（`https://weixin.qq.com/sph/AB6yttD4dj` 返回 `'unknown'` 而非 `'content'`）及 `property (seed=1075)`（`https://weixin.qq.com/sph/2dYXKh` 返回 `'unknown'` 而非 `'content'`）。
- 恢复后通过：恢复两处核心修复后重新执行 `node --test plugins/packages/dsh-ui-kit/src/social-url.test.js plugins/plugins/omnimux-inspiration/src/rival/rival-parsers.test.js`，128/128 全部通过（0 失败，0 跳过）。
- 覆盖边界与兄弟路径：单测均在无出站网络限制下以确定性 mock/harness 验证，真实上游网关签名媒体拉取待持有有效 PAT 凭据后实机补验；同步排查并对齐 `plugins/packages/dsh-ui-kit/src/social-url.test.js`、`plugins/plugins/omnimux/src/official/research-video.test.js`、`plugins/plugins/omnimux-inspiration/src/url-normalizer.test.js`、`plugins/plugins/omnimux-inspiration/src/social-import.test.js`、`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/socialMediaVideoUrl.test.mjs` 与 `plugins/plugins/omnimux-workflow/src/workflow/routes/videoExtractionRoutes.test.mjs` 全部兄弟路径。

## 旧标准变更

由于上游 9 平台（新增 `bilibili`、`kuaishou`、`wechat-channels`、`douyin`、`xiaohongshu` 完整导入兼容与 9 平台提示文案）已从「未注册平台」升级为受支持平台，对应既有旧标准断言必须同步更新（仍保留未注册/不支持平台的严格否定断言，未做任何标准降级）：

- `plugins/plugins/omnimux-inspiration/src/client/inspiration-platform.test.js` :: `formats known and self-registered platforms accurately with i18n support`
  - 原断言期望 `bilibili` 显示 `'Bilibili'`、`kuaishou` 显示 `'Kuaishou'`（按未注册平台首字母大写）；现已接入中文本地化（`'哔哩哔哩'`、`'快手'`、`'微信视频号'`），同步改为校验三者官方译名并以 `vimeo` 保留未注册平台首字母规则验证。
- `plugins/plugins/omnimux-inspiration/src/client/use-inspiration-feed.test.js` :: `keeps the first-letter rule for self-registered platforms`
  - 原断言使用 `bilibili` 作为未注册平台代表；现 `bilibili` 返回本地化名称 `'哔哩哔哩'`，改用 `vimeo` 继续验证首字母大写回退规则。
- `plugins/plugins/omnimux-inspiration/src/social-import.test.js` :: `reports a self-registered platform through the whitelist, not an internal cloud error`
  - 原断言以 `bilibili` 触发白名单拒绝；现 `bilibili` 已受支持，改用 `vimeo` 验证白名单拒绝提示且云端 `calls === 0`。
- `plugins/plugins/omnimux-inspiration/src/social-import.test.js` :: `skips the cloud call for Facebook and reports an actionable reason`
  - 原正则仅匹配 4 平台提示语 `TikTok / Instagram / YouTube / X`；现提示语已扩展至 9 平台（仍保留 `TikTok / Instagram / YouTube / X` 前缀，继续验证 `calls === 0` 且禁提「公开直链」）。
- `plugins/plugins/omnimux-inspiration/src/social-import.test.js` :: `skips the cloud call for Threads as well`
  - 同上，同步匹配扩展后的 9 平台受支持提示，继续验证 `calls === 0` 且禁提「公开直链」。
- `plugins/plugins/omnimux-inspiration/src/url-normalizer.test.js` :: `extracts canonical key and self-registers unknown platforms dynamically`
  - 原断言用 `bilibili.com` 验证未知平台 `bilibili:url:` 回退规则；现 `bilibili` 已新增结构化键 `bilibili:video:<id>`，改用 `vimeo.com` 继续验证动态 `vimeo:url:` 归一化契约。
