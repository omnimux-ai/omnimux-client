# 规格：内容发布页素材选择区分本地与云端资产库 (Issue #924)

## 背景与目标

当前 `omnimux-social` 内容发布工作区（「添加素材」下拉与视频「自定义封面 → 资产库」）打开的 `PublishAssetLibraryModal` 仅查询本地资产库 `GET /omnimux/assets/library`：
1. 若用户本地仅存少数资产（甚至 0 条匹配素材），弹窗中只能看到极少本地文件，无法浏览与复用仓内 `omnimux-assets` 已挂载的 6,375 条云端公共目录（其中含 1,191 条可发布视频与 4,322 张高清图片）。
2. 「添加素材」下拉仅提供「本地选择 / 资产库」，用户无法区分并在入口处直达本地资产库或云端资产库。
3. 从云端资产库选取素材用于当次发布时，用户期望直接暂存进社媒发布草稿媒体存储（`$DSH_HOME/omnimux/social/media/`），而非污染或强制收藏进自己的「本地资产库」。

本任务旨在明确区分「本地资产 / 云端资产」，同时守住跨插件调用边界、Host 侧出站 SSRF 防护与零隐式本地入库红线。

### 明确范围
1. **`PublishComposer`「添加素材」入口与封面入口**：
   - 将右上角「添加素材 ▾」下拉菜单拆分为 3 项：`本地文件`（`local`）、`本地资产库`（`library_local`）、`云端资产库`（`library_cloud`）。
   - 视频模式「自定义封面」保留既有 4 按钮操作栈，其中「资产库」按钮打开同一弹窗并支持顶部切换本地/云端。
2. **`PublishAssetLibraryModal` 顶栏本地 / 云端切换与动态筛选**：
   - 借助 `dsh-ui-kit` 向后兼容扩展的 `MediaPickerDialogBase`（`headerLeading`、受控 `activeTab`/`activePill`/`searchQuery`、`filterItemsLocally`、`hasMore`/`onLoadMore` 与保留视频封面预览的 `PickerCard.thumbUrl`），在弹窗顶部左侧提供黑白单色分段切换：`本地资产` | `云端资产`。
   - **本地资产模式**：沿用 `/omnimux/assets/library`，展示本地资产 6 大分类（角色、场景、风格包、道具、知识包、自定义）与标签胶囊；按目标用途（视频 `.mp4/.mov/.webm/.m4v`；图文与封面 `.jpg/.jpeg/.png/.webp`）本地精确过滤。
   - **云端资产模式**：查询 `GET /omnimux/assets/cloud/search?media_type=<video|image>&category=...&sub_category=...&q=...&limit=48&offset=...&include_facets=1`，仅返回且按 `media_type` 与远端定位符真实过滤有可用媒体文件的云端行；分类 Tab 与子分类胶囊由后端 `facets` 实时驱动（非空桶展示、空桶自动隐藏），支持防抖搜索与「加载更多」分页，跨分类/分页勾选保留选中状态。
3. **Host 侧安全暂存与零本地资产库写入**：
   - `omnimux-assets` 在 `ctx.provide('assetLibrary', ...)` 增加只读 `resolveCloudMedia(id, which)` 方法，供受权插件解析经校验的云端行定位符。
   - `omnimux-social` 后端新增 `publish/cloud-media-stage.js`：通过 `ctx.get('assetLibrary').resolveCloudMedia(cloudAssetId, 'media')` 获取权威 HTTPS URL，使用 `@omnimux/host-kit` 的 `resolvePublicHost` + `createPinnedLookup`（Socket 级 DNS IP 固定 + 手动重定向逐跳校验证书/私有地址 + 剥离认证头 + 128 MiB 双上限截断 + 60s 超时 + `sniffSafeMedia` 魔数嗅探）下载并原子写入 `$DSH_HOME/omnimux/social/media/`，**绝不调用 `/omnimux/assets/cloud/save` 或写入 `omnimux-assets` 本地库**。
   - `POST /omnimux/social/publish/media/stage` 与 Agent 工具 `social_publish_manage`（`action=stage_media`）统一支持 `cloudAssetId`（与 `sourcePath` 互斥），同步更新 `plugins/docs/contracts/plugin-agent-tools-inventory.md`。

### 非目标
- 不将「本地 / 云端」切换扩改到主对话 `AssetPicker`、`omnimux-influencer` 或 `omnimux-clip` 弹窗。
- 不在社媒选取云端素材时自动收藏到用户「本地资产库」（严格只进发布暂存区）。
- 不允许客户端前端直传任意公网 URL 给后端下载；后端只接受目录行标识 `cloudAssetId`。

## 既有先例与设计对齐
- **云端目录单一真源**：`plugins/plugins/omnimux-assets/src/cloud-catalog.js`（`manifest.json` / `index.json` 与 `/omnimux/assets/cloud/search`）。
- **插件间窄服务边界**：`plugins/plugins/omnimux-assets/src/index.js`（`ctx.provide('assetLibrary', ...)`）与 `plugins/scripts/verify-plugin-boundaries.mjs`（零跨插件源码私自导入）。
- **共享弹窗基座**：`plugins/packages/dsh-ui-kit/src/picker-dialog/`（`MediaPickerDialogBase`、`PickerHeaderTabs`、`PickerCard`、`contract.js`），零裸色 Hex/rgba、零中点 `·`、零未定义 Token。
- **运行时安全边界**：`plugins/docs/contracts/plugin-security-boundaries.md` §1-§6（Host 鉴权 fail-closed、DNS IP 固定防 TOCTOU、手动重定向校验、字节流上限 `413`、魔数嗅探 `415`）。

## 验证与验收计划
1. **前端高保真 HTML 对比演示**：制作包含改前/改后、亮/暗主题、3 项添加菜单、本地/云端切换、分类/子分类筛选与分页的 HTML 演示，通过真实 Chromium 截图审视（含 `1440x900` 与 `390x844`）。
2. **前后端单测与安全边界回归**：
   - `omnimux-assets`：`cloud-catalog.test.js` 与 `http-routes.test.js` 覆盖 `media_type` 过滤、`include_facets=1` 计数与 `resolveCloudMedia`。
   - `omnimux-social`：`cloud-media-stage.test.js` 覆盖合法云端 MP4/图片暂存、零本地入库、缺失服务 `503` / 不存在 `404` / 试听音色拒绝 `403` / 种类不匹配 `400` / 超限 `413` / HTML 或 SVG 伪装 `415` / 私有 IP 与非法跳转拦截；`publish-media-cover.test.js` 与 `social-stage.e2e.test.js` 覆盖 3 项下拉、本地/云端切换、子分类过滤、分页加载及端到端混合选材。
   - `dsh-ui-kit`：`picker-dialog.test.js` 校验共享选择器契约与构建产物。
3. **构建后产物 Chromium 实测与全仓门禁**：打包真实 `SocialStage` + `dsh-ui-kit` + 宿主样式并在 Chromium 核验交互与截图；运行 `build:all`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`verify:dsw-tokens`、`verify:stages`、`test:ui`、`guard:popover`、`lint:i18n`、`verify:plugin-boundaries`、`verify:plugin-load`、`test:agent-tools` 与 `verify-public-boundaries`。

## 假设
- 云端目录中标明 `media_type` 为 `video` 或 `image` 且带有效远端 `media_url` / `source_media_url` 的条目，均可经 Host 侧安全下载并通过 `sniffSafeMedia`（JPG/PNG/WebP/MP4/MOV/WebM）落入 `media-store`。
- 扩展 `MediaPickerDialogBase` 新增的受控/分页/顶栏插槽 Props 均为可选，不改变 `omnimux-influencer` 等既有调用方的默认行为。

## 证伪方式
- 在单测中构造 `media_type=other`、`official-voice-preview`、私网重定向与 `text/html` 响应：若 `cloud.search` 误返不可用行或 `stageCloudMedia` 未按预期拒绝，即证伪过滤与安全边界假设。
- 在真实 Chromium 中打开构建产物并切换本地/云端与桌面/窄屏布局：若存在横向溢出、双层弹窗头、裸色退化或视频卡片缺封面占位，即证伪布局与组件复用假设。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/publish-media-cover.test.js` :: `renders 添加素材 dropdown menu, keeps primary media input first, and toggles 封面 section by mode`
  - 原断言：校验菜单项为 `['本地选择', '资产库']`，点击后 `onOpenAssetLibrary` 参数为 `['media', 'video', 'batch']`。
  - 变更原因：Issue #924 按产品方案将「添加素材」下拉拆分为「本地文件 / 本地资产库 / 云端资产库」3 项入口，并向 `onOpenAssetLibrary` 传入第 4 个 `libraryScope` 参数（`'local'` / `'cloud'`）。
  - 新期望证据：断言菜单文案为 `['本地文件', '本地资产库', '云端资产库']`，分别验证点击「本地资产库」与「云端资产库」传出 `'local'` / `'cloud'`，且视频自定义封面区「资产库」按钮继续默认传入 `'local'`。
