# 修复云端灵感视频 `media_keys` 播放与内置 `analysis` 拆解展示

关联工单：#872

## 背景与根因

在「灵感社区 → 爆款趋势」打开云端灵感条目（如视频或图文轮播）详情侧栏或宽屏弹窗时，尽管远端数据库表（`analysis`、`media_keys`）与登录态接口已下发完整五维拆解与视频路径，本地界面仍显示无视频播放器且提示「当前对象还没有分析结果。」。排查确认根因如下：

1. **云端视频 `media_keys` 未接入视频解析链路**
   - 云端目录返回的视频路径存放在 `media_keys` 中，而 [analysis-input.js](plugins/plugins/omnimux-inspiration/src/analysis-input.js) 的 `analysisMediaItems()` 仅在图片分支读取了 `media_keys`，视频分支只读取 `media_urls`；同时 [post-detail.js](plugins/plugins/omnimux-inspiration/src/client/post-detail.js) 的 `getPostMedia()` 入口以 `item?.media_items?.length || item?.media_urls?.length` 短路返回 `[]`，[api.js](plugins/plugins/omnimux-inspiration/src/client/api.js) 的 `pickVideoSrc()` 也仅读 `media_urls`。
   - 导致所有云端视频条目 `media` 为空，详情侧栏既无 `<video>` 播放器，对象切换区也缺少「视频 1」。
2. **旧/云端 `analysis` 回退逻辑被锁死在 `media:firstVideo`**
   - [post-detail.js](plugins/plugins/omnimux-inspiration/src/client/post-detail.js) 的 `getTargetAnalysis()` 与 [InspirationPostDetail.jsx](plugins/plugins/omnimux-inspiration/src/client/InspirationPostDetail.jsx) 的初始 `target` 仅在 `target.scope === 'media' && target.media_index === firstVideo` 时才回退读取 `item.deconstruction || item.analysis`。
   - 因云端视频解析出 `firstVideo === -1`，加上无视频直链仅提供 TikTok embed 的云端视频与云端图文/轮播天然 `firstVideo === -1`，上述条目默认落在 `post`（整条内容）作用域时全部命中 `null`，进而显示空状态提示。
   - 同时 `InspirationPostDetail.jsx` 渲染嵌入播放器时只读取了 `item.source_url`，未读取云端 `item.analysis?.embed_player_url` / `item.analysis?.tiktok_video_id`。
3. **云端转存本地时丢弃内置 `analysis` 且未区分纯元数据对象**
   - [http-handlers.js](plugins/plugins/omnimux-inspiration/src/http-handlers.js) 的 `localizeFromCloudCatalog()` 转存云端条目后未把有效拆解写入 `deconstruction`。
   - 若直接用 `Boolean(item.analysis)` 判定，会把仅含 `creator`、`tiktok_video_id`、`embed_player_url` 的元数据对象误判成「已拆解」，导致渲染空白拆解面板或在 [save-recipe.js](plugins/plugins/omnimux-inspiration/src/client/save-recipe.js) 的 `hasCompletedAnalysis()` 中误标状态。

## 方案与兄弟路径排查

- **共享视频 `media_keys` 与可渲染拆解判断（[analysis-input.js](plugins/plugins/omnimux-inspiration/src/analysis-input.js)）**：
  - 新增 `normalizeLegacyVideoKeyUrl(value)`：复用同一路径穿越与协议白名单校验，显式过滤图片扩展名（保留 `{ type: 'video', media_keys: ['*.jpg'] } -> []` 的既有边界），支持 Host 前缀、`/api/inspiration/v1/media/*`、裸相对 key 与 `http(s)` URL。
  - 在 `analysisMediaItems(item)` 视频分支补充读取 `media_keys`（去重后返回 `{ type: 'video', url }`）。
  - 新增 `hasRenderableLegacyAnalysis(value)`：仅当字符串非空或对象包含真实拆解文本/`sections`/`shots`/`segments` 时返回 `true`，彻底排除仅含 `creator` 等元数据的对象。
- **前端视频地址与详情作用域（[api.js](plugins/plugins/omnimux-inspiration/src/client/api.js)、[post-detail.js](plugins/plugins/omnimux-inspiration/src/client/post-detail.js)、[InspirationPostDetail.jsx](plugins/plugins/omnimux-inspiration/src/client/InspirationPostDetail.jsx)、[locales.js](plugins/plugins/omnimux-inspiration/src/client/locales.js)）**：
  - `pickVideoSrc(row)` 在 `media_urls` 为空时回退读取 `rec.media_keys` 并经 `normalizeLegacyVideoKeyUrl` 校验；仍严禁读取 `local_paths.video`。
  - `getPostMedia(item)` 将 `item?.media_keys?.length` 纳入非空检查。
  - `getTargetAnalysis(item, target)`：对含可渲染旧/云端拆解的条目，有视频媒体时绑定到 `media:firstVideo`，无视频媒体（纯 embed 视频或图文/轮播）时绑定到 `post`，标记云端目录来源为 `source: 'cloud_catalog'`（保持 `status: 'legacy'`，不伪造 `live` 创作参考资格）。
  - `InspirationPostDetail.jsx` 初始 `target` 改为校验 `hasLegacyAnalysis(item)`；展示 `post.cloudCatalogResult`（「云端内置拆解」/「Built-in cloud breakdown」）；无直链 `media` 时兼容解析 `item.analysis?.embed_player_url || item.analysis?.tiktok_video_id || item.source_url` 渲染 TikTok 嵌入播放器并在无播放器时对视频类型显示封面回退图。
- **兄弟路径同步**：
  - [save-recipe.js](plugins/plugins/omnimux-inspiration/src/client/save-recipe.js)（`hasCompletedAnalysis`，同时服务列表视图 [InspirationListView.jsx](plugins/plugins/omnimux-inspiration/src/client/InspirationListView.jsx) 与右键菜单）：改为调用 `hasRenderableLegacyAnalysis`，避免把仅含元数据的云端行误标为「已拆解」。
  - [http-handlers.js](plugins/plugins/omnimux-inspiration/src/http-handlers.js)（`localizeFromCloudCatalog`）：若本地化后尚无实时分析结果且云端 `item.analysis` 含可渲染拆解，继承写入 `deconstruction` 并标记 `source: 'cloud_catalog'`；纯元数据则不写入。
  - `creation-draft.js`（`resolveCreationAnalysis`）：已要求 `status === 'done' && source === 'live'`，继续保持不变，云端内置拆解不绕过本地真实校验直接充当 `analysis` 参考，避免破坏创作参考真相边界。

## 验收标准

- **AC-1**：云端视频携带 `media_keys`（R2/Host/相对 key）与五维 `analysis` 时，详情侧栏与弹窗正常渲染 `<video>` 播放器、显示「视频 1」分析对象并默认展示「云端内置拆解」五维拆解内容。
- **AC-2**：云端视频无 `media_keys` 仅带 `embed_player_url` / `tiktok_video_id` / `source_url` 与五维 `analysis`，以及云端图文/轮播带五维 `analysis` 时，详情默认停留在「整条内容」并展示「云端内置拆解」与 TikTok `<iframe>`（如适用）。
- **AC-3**：`analysis` 仅含 `creator`/`tiktok_video_id`/`embed_player_url` 元数据时，不渲染空拆解面板、`hasCompletedAnalysis` 返回 `false`，正常展示分析方向选择与「开始分析」按钮。
- **AC-4**：云端条目经 `localizeFromCloudCatalog` 转存本地（`auto_analyze: false`）后保留有效云端 `deconstruction`（`source: 'cloud_catalog'`），且不伪造 `live` `analysis_results`。
- **AC-5**：`omnimux-inspiration` 全量单测、E2E 与仓库构建/静态/安全门禁全部通过。

## 回归验证

### 云端视频 `media_keys` 与内置 `analysis` 拆解链路

- 输入范围：含云端 R2/Host/相对/HTTP `media_keys` 与非法扩展名/路径穿越字符的视频数据；带五维拆解文本的云端 `media_keys` 视频、无 `media_keys` 仅 TikTok `embed_player_url` 视频、图文轮播、仅含 `creator`/`tiktok_video_id` 元数据的 `analysis`、含本地 `live` `analysis_results` 的条目，以及离线 `localizeFromCloudCatalog` 转存流程。
- 性质：`media_keys` 合法视频地址正确产出视频媒体项并拒绝图片/穿越路径；可渲染云端拆解在有视频时落到 `media:firstVideo`、无视频直链时落到 `post` 并标注 `cloud_catalog`；纯元数据 `analysis` 始终返回 `null` / `false`；云端转本地保留有效拆解且不伪造 `live`。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/cloud-video-analysis.test.js`
- 撤回后失败：临时撤回核心修复文件至 `origin/main` 后在 `plugins/plugins/omnimux-inspiration` 运行 `node --import ./scripts/deny-network.mjs --test src/cloud-video-analysis.test.js` 退出码 `1`（9 项中 5 项失败）：`analysisMediaItems` 对云端视频 `media_keys` 返回 `[]`（预期含 `{ type: 'video', url }`）、`getTargetAnalysis` 对带 `media_keys` 与 embed 的云端条目均返回 `undefined`（预期 `'legacy'`）、`hasCompletedAnalysis` 对仅含 `creator`/`tiktok_video_id` 的元数据 `analysis` 误返回 `true`（预期 `false`）、`localizeFromCloudCatalog` 转存后 `deconstruction?.source` 为 `undefined`（预期 `'cloud_catalog'`）。
- 恢复后通过：恢复全部修复文件后在同目录重跑 `node --import ./scripts/deny-network.mjs --test src/cloud-video-analysis.test.js` 退出码 `0`，9/9 全部通过（0 skipped，0 出网）。

### 详情侧栏云端视频播放、内置拆解展示与本地化端到端

- 输入范围：打包真实 `InspirationDetailSidebar`、`InspirationPostDetail`、`api.js` 与 `createLocalInspirationDispatcher`，覆盖带 `media_keys` MP4 + 五维 `analysis` 云端视频、仅 `embed_player_url` + 五维 `analysis` 云端视频、纯元数据 `analysis` 云端视频、以及触发转存本地后的详情延续展示。
- 性质：带 `media_keys` 与内置拆解的云端视频自动渲染 `<video>`、选中「视频 1」并展示「云端内置拆解」全部维度；纯 embed 视频渲染 `<iframe>` 并在「整条内容」展示拆解；纯元数据保持未分析态；云端转本地后拆解继续保留可见。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/cloud-video-analysis.e2e.test.js`
- 撤回后失败：临时撤回核心修复文件至 `origin/main` 后在 `plugins/plugins/omnimux-inspiration` 运行 `node --import ./scripts/deny-network.mjs --test src/client/cloud-video-analysis.e2e.test.js` 退出码 `1`（4/4 全部失败）：带 `media_keys` 云端视频与纯元数据云端视频均缺失 `<video.omnimux-inspiration-player-frame>`、仅 `embed_player_url` 云端视频缺失 `<iframe.omnimux-post-embed>`、转存本地后 `currentRow.deconstruction?.source` 为 `undefined`（预期 `'cloud_catalog'`）。
- 恢复后通过：恢复全部修复文件后在同目录重跑 `node --import ./scripts/deny-network.mjs --test src/client/cloud-video-analysis.e2e.test.js` 退出码 `0`，4/4 全部通过（0 skipped，0 出网）。
