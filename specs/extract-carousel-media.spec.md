# Support Carousel Image & Separate Audio Extraction in Canvas, Rename Pill to 「提取素材」, and Fix CDN FakeIP

Issue: #829

## 背景与问题

1. 用户在画布文本节点粘贴社媒图文链接（如 `https://www.tiktok.com/@wanedsanity/photo/7710889899095821598?...`）点击提取时：
   - 本机开启透明代理 FakeIP（`198.18.0.0/15`）后，`www.tiktok.com` 与 `www.tikwm.com` 解析为 `198.18.x.x`，被 `plugins/plugins/omnimux-workflow/src/workflow/videoExtraction/urlGuard.ts` 无条件当作保留地址拦截，直接报错「目标域名解析到私网或环回地址，已拒绝请求」。
   - 提取服务与前端只支持单视频路径（`video_url` / `play`），而实测 TikTok 图文帖返回 `images[]`（6 张 JPEG）、`duration: 0`、`cover` 为 404 `.heic`、且 `play`/`wmplay` 实际指向 `audio/mp4`（`ftypM4A `）背景音乐流，导致图文帖无法分别提取出多张图片节点与独立音频节点。
   - 提取失败时 `MaterialNode` 会把 `executionStatus: 'error'` 写回源文本节点，覆盖用户的原始链接并显示绑定到生图/生视频的「重新生成」按钮。
   - 胶囊按钮与提示仍写「提取视频 / Extract Video」。

## 范围与设计

1. **SSRF 与 FakeIP 边界对齐（`urlGuard.ts` / `service.ts`）**：
   - 对齐同仓 `omnimux-inspiration` (#474) 的经审社媒 CDN 白名单（`REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES`）、严格规范点分四段 `198.18.0.0/15` 判断（`isSyntheticProxyIpv4`）与 `tikwm.com` 兜底主机白名单（`isTikWmApiHost`）。
   - 字面 IP（如 `https://198.18.52.121/...`）、未审域名、混合本地 IP、IPv4-mapped IPv6（`::ffff:198.18.x.x`）与跨源不安全重定向继续严格拒绝。
   - 调用中枢 `omnimux_social_data` 前仅做语法/字面主机校验，不再对分享页原始域名做多余本机 DNS 预检；所有真实出站 HTTP 请求（`tikwm.com` 兜底、视频/图片/音频下载与每跳重定向）均执行 DNS 解析与 Socket IP 固定。
2. **多图轮播与背景音频分离提取（`service.ts` / `schema.ts` / `videoExtractionRoutes.ts` / `serveFile.ts`）**：
   - 解析层（`omnimux_social_data` 与 `tikwm.com` 兜底）优先识别图文轮播字段（TikTok `image_post_info.images[]` / `images[]`、X `mediaDetails[]` / `entities.media[]`、Instagram `carousel_media[]` 等），优先挑选标准栅格图并规避 `.heic`。
   - 图文帖抑制 `play` / `video.play_addr` 误判为视频；分别下载轮播图片至 `media/images/`（魔数嗅探仅放行 JPEG/PNG/WEBP/GIF/AVIF，拒绝 HTML/SVG/HEIC）及独立背景音乐至 `media/audio/`（魔数嗅探支持 M4A/MP3/AAC/WAV/OGG/OPUS/FLAC）。音频提取按 best-effort 处理，不影响图片主产物返回。
   - `serveFile.ts` 补齐 `.m4a`、`.aac`、`.ogg`、`.opus`、`.avif` 的扩展名 MIME 兜底。
   - 应用发布态单视频执行器 `videoExtractionExecutor.ts` 显式拒绝图文结果（保持单输出节点契约安全）。
3. **画布下游节点布局与源节点隔离（`planVideoExtractionDownstream.ts` / `MaterialNode/index.tsx` / `dict.*.ts`）**：
   - 胶囊文案改为「提取素材 / Extract Media」（提取中显示「提取中… / Extracting…」），图标改为 `Layers`。
   - 提取过程与失败不再污染源文本节点的 `executionStatus`，仅通过局部锁状态与 toast 反馈。
   - 轮播结果：生成独立 `image` 节点（最多 3 列网格排布）与独立 `audio` 节点（置于图片网格下方行），并由源文本节点通过 `out -> in` 连线连接全部子节点；源文本未在组内且产物 ≥ 2 个节点时自动包装进一个 `GroupNode`（组节点先于子节点插入），源文本已在组内时平铺进同一父组并扩展分组边界（不嵌套分组）；再次提取原子替换同源提取产物。

## 假设

- 透明代理 FakeIP（`198.18.0.0/15`）是当前机器与代理用户访问 TikTok 分享链接及媒体 CDN 时出现「目标域名解析到私网或环回地址」的直接原因；只对经审静态社媒 CDN 与显式 TikTok 兜底接口主机豁免规范 IPv4 `198.18.0.0/15` 解析结果（同时保留字面 IP、混合答案与未审域拦截）可在不引入 SSRF 漏洞的前提下恢复拉取。
- TikTok 图文链接（`/photo/`）的 `images[]` 携带可渲染栅格图片，而 `play`/`music` 为背景音频（实测 `audio/mp4` / `ftypM4A `）；优先按图文分支处理并分别落盘为独立 `image` 节点与 `audio` 节点，可在不破坏画布全仓「单节点单资产（`mediaAssets[0]`）」下游执行契约的前提下完整支持轮播图文与音频复用。

## 证伪方式

- 在隔离测试中注入返回 `198.18.x.x` 的 DNS lookup，若经审 CDN / `tikwm.com` 仍被拒绝，或字面 `https://198.18.x.x/` / 未审域名被放行，则安全边界假设被证伪。
- 使用包含 6 张图文与 `audio/mp4` BGM（以及 404 `.heic` cover）的真实结构运行 `extract-video` 路由与 `planVideoExtractionDownstream`，若仍把音频当视频报错、漏提图片/音频、未按规则成组、或失败时把错误遮罩写到源文本节点上，则功能假设被证伪。
- 实跑 `corepack pnpm --filter omnimux-workflow typecheck`、`corepack pnpm --filter omnimux-workflow test`、新增端到端测试 `tests/media-extraction-carousel.e2e.test.mjs`，以及在真实浏览器中验收工作树画布交互与本机真实 TikTok 图文链接解析。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/extractVideoPill.test.mjs` :: `MaterialNode 提取视频胶囊契约：主区 primary + Film 图标 + i18n 文案`
  - 原断言：断言 `extract-video` 胶囊使用 `icon: Film` 且 `label` 字面等于 `t('pill.extractVideo')`。
  - 必须改的理由：需求明确将功能由单一「提取视频」升级为支持视频与图文/音频混合提取，胶囊文案改为「提取素材 / Extract Media」并支持提取中态切换（`isExtractingMedia ? t('pill.extractingMedia') : t('pill.extractVideo')`），图标调整为多素材语义的 `Layers`。
  - 新期望证据：更新该用例断言 `icon: Layers`、`t('pill.extractVideo')` 与 `t('pill.extractingMedia')`，且配合 `dict.zh.ts` / `dict.en.ts` 确认中英文分别为「提取素材」与「Extract Media」，测试通过。

## 回归验证

### 透明代理 FakeIP（198.18.0.0/15）对经审社媒 CDN 的合法解析被误拦截

- 输入范围：经审社媒静态 CDN（含 `tiktokcdn-us.com` 等）与兜底接口域名（`tikwm.com`）在本地 DNS 返回规范 IPv4 `198.18.0.0/15`，以及字面 `https://198.18.x.x/`、未审域名、`::ffff:198.18.x.x`、混合本地回环地址和跨源重定向反例。
- 性质：仅非字面 IP 的经审域名在启用白名单回调时放行规范 IPv4 `198.18.0.0/15` 并做 Socket IP 固定；字面 `198.18.x.x`、未审域名、混合答案及不安全重定向始终拒绝。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/videoExtraction/videoExtractionSecurity.test.mjs`
- 撤回后失败：在 `urlGuard.ts` 将 `allowedSynthetic` 置为 `false` 后运行 `corepack pnpm --filter omnimux-workflow exec node --import ./test-setup.mjs --test src/workflow/videoExtraction/videoExtractionSecurity.test.mjs`，2 条用例失败，抛出 `VideoExtractionError(code='unsafe-url', status=400, '目标域名解析到私网或环回地址，已拒绝请求')`。
- 恢复后通过：恢复 `urlGuard.ts` 放行判定后重跑同一命令，9/9 用例全部通过，退出码为 0。

### TikTok 图文轮播帖误判背景音频为视频并漏提多图与独立音频

- 输入范围：包含 `image_post_info.images[]` 或 `images[]`（1–6 张 JPEG 及 `.heic` 混排）、`duration: 0`、`play` 指向 `audio/mp4` 背景音频流且 `cover` 为 `.heic` 的 TikTok 图文响应载荷。
- 性质：图文轮播载荷优先分别提取并落盘所有可渲染图片（`media/images/`）及独立背景音频（`media/audio/`），抑制假视频字段；音频失败或缺失时仍完整返回已落盘图片。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/carouselExtractionRoutes.test.mjs`
- 撤回后失败：在 `service.ts` 将 `extractImageUrlsFromLayers` 短路返回空数组后运行 `corepack pnpm --filter omnimux-workflow exec node --import ./test-setup.mjs --test src/workflow/routes/carouselExtractionRoutes.test.mjs`，3 条轮播用例失败（带 `play` 音频的用例返回 `415 !== 200`，仅图片用例返回 `422 !== 200`）。
- 恢复后通过：恢复 `service.ts` 轮播提取后重跑同一命令，3/3 用例全部通过，退出码为 0。

## 新用户基线

- 不依赖开发机专属端口、本地服务或静态密钥；云端解析优先走官方 `omnimux_social_data` 工具，TikTok 公开兜底仅作无凭证弹性补充，FakeIP 放行仅限于编译内白名单域名且受 Socket IP 固定与魔数嗅探保护。
