# 桌面公共素材目录接入

## 范围

桌面公共资产库的分类、搜索、预览、收藏及其他插件的公共素材查询由资产 Host 提供。Host 从统一目录拉取桌面快照并保存最近成功的版本。画布和图像创作入口继续通过 Host 取参考，图像参考支持搜索公共素材并选择视图。社媒仅加载允许发布的素材。个人资产、产品库和生成记录沿用原有入口。

## 假设

统一目录提供稳定 ID、修订、变体和用途。Host 依据版本提供各查询，渲染端为同一页会话传递版本，向本地收藏和创作入口传递精确的素材变体。离线时仍可浏览最近一次成功的目录及本地收藏，需授权的素材操作仍经 Gateway 校验。

## 证伪方式

- 在公共资产库按城市街景搜索，找不到该版本中的素材，或分页收到不同目录版本的数据。
- 单独收藏服饰背面以后，正面也显示已收藏，或下载请求使用了正面。
- 旧收藏被视为当前托管修订，导致无法另存新版。
- 公共素材等待授权时切换会话，附件仍被投递。
- 重启且 Gateway 不可用时，已下载的目录清单或收藏无法浏览。
- 普通下架的创作引用无法按原版本解析，或紧急撤销后仍能解析。
- 图像参考选择背面后，提交或重试使用了其他变体，或历史请求丢失了素材修订。
- 画布从旧分页追加新版数据，从旧修订收藏新版文件，或继续应用已撤销的官方风格。已写入画布的历史提示词继续可读。
- 社媒支持的图片列表载入原件，或试听音色被误标为可收藏或允许创作。

## 验证

使用 Host 自动回归覆盖查询、离线重启、旧 ID 和解析授权。使用隔离渲染演练检查 033 搜索、变体预览与收藏。线上发布与真实生成另行验收。

- 随包兼容夹具继续核对经会话加入、工具保存、双文件入库、封面关联和变更广播。
- 托管声音用例通过真实 Host 分享接口与保存入口，分别查验同一 ID、修订、视图的 `share` 和 `save` 授权。分享不下载文件。保存核对两个实体文件的内容及封面关联。
- 主干 Wave 2 合并后，参考选择器沿用「关闭」「生成」文案和无角标的视频缩略图。公共标签页继续支持搜索、按用途筛选和选择视图，生成和重试携带已选视图的素材修订。保留缺少图片地址时的留空回退，时长约束继续在添加参考时生效。
- 主干 Wave 3 合并后，公共资产卡沿用主干的展示文本清洗和简化分类标题，类别仍按目录的多语言名称显示。收藏和加入对话沿用公共目录的用途授权，并传递已选视图的固定修订。

## 回归验证

### 随包目录版本与授权

- 输入范围：尚无 Gateway 快照的桌面冷启动以及带固定修订的历史引用。
- 性质：随包搜索首屏携带目录版本，刷新后不能跨版本追加。随包数据不绕开 Gateway 授权，固定历史引用仍向 Gateway 校验。
- 属性用例：`plugins/plugins/omnimux-assets/src/gateway-catalog.test.js`
- 撤回后失败：用同一用例读提交 `5772f44e` 的旧 Host 模块，冷启动搜索版本未定义，断言预期 `1`。
- 恢复后通过：提交 `5de7a6f8` 同一用例通过，覆盖冷启版本、随包写入拒绝和历史解析。

### 分享权限与创作用途

- 输入范围：有固定修订的图片，分别具备场景用途，或仅具备预览与分享。
- 性质：只有分享权限的素材不会得到创作定位符。具有创作用途的图片按固定修订和变体解析。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/picker-asset-mime.test.js`
- 撤回后失败：同一用例使用 `5772f44e` 的映射模块，仅分享的记录生成了媒体 URL，断言预期空 URL。
- 恢复后通过：`5de7a6f8` 同一用例通过；场景参考可解析，仅分享素材不入生成候选。

### 风格分页和收藏

- 输入范围：读到旧版风格第一页后目录发布，随后翻页或收藏显示中的条目。
- 性质：分页固定版本，冲突后从新版第一页开始。收藏携带显示中风格的修订和视图。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/canvas-style-library.test.mjs`
- 撤回后失败：同一用例使用 `5772f44e` 的桥接模块，目录版本未定义，断言预期 `1`。
- 恢复后通过：`5de7a6f8` 同一用例通过。模态树回归另核对 409 后请求新版第一页，以及收藏的修订和视图。

### 官方风格实时授权

- 输入范围：旧文字风格、获准图片风格、仅获准分享的图片、已更新及已下架风格。
- 性质：新增应用时按 Gateway 当前详情核对用途、修订、视图和提示词；已经写入画布的提示词仍可读取。
- 属性用例：`plugins/plugins/omnimux-assets/src/gateway-catalog.test.js`
- 撤回后失败：同一用例使用 `5772f44e` 的 Host 模块，风格文字请求落入分页路由并报目录未找到，断言预期旧风格授权文本。
- 恢复后通过：`5de7a6f8` 同一用例通过，拒绝未获批准、已更新及已下架的素材。

### 旧收藏与当前默认视图

- 输入范围：本地只有旧 ID 或旧修订收藏，托管目录发布同素材当前修订。
- 性质：托管收藏只按精确修订与视图回显，旧 ID 别名可匹配同一修订；旧本地副本可浏览，当前修订可另存。
- 属性用例：`plugins/plugins/omnimux-assets/src/client/cloud-favorite-jump.e2e.test.js`
- 撤回后失败：在 `bbd5b681` 运行同一用例，旧别名导致当前正面按钮错误回显已收藏。
- 恢复后通过：在 `5de7a6f8` 运行同一用例，当前正面请求携带固定修订与 `front`，旧副本仍可见。隔离 Electron 44 核对正反面分别入库。

### 等待分享授权时切换草稿

- 输入范围：在草稿 A 请求分享，授权响应前切换至草稿 B 或继续停留。
- 性质：切换后取消此次加入对话；获准分享只投递到发起操作时的草稿。
- 属性用例：`plugins/plugins/omnimux-assets/src/client/add-to-chat.test.js`
- 撤回后失败：在 `bbd5b681` 运行同一用例，迟到的授权把素材投递给草稿 B，断言预期零投递。
- 恢复后通过：在 `5de7a6f8` 运行同一用例，切换后零投递。隔离 Electron 44 复验主动重试后才进入草稿 B。授权失败也不能投递。

### 无法读取目录缓存

- 输入范围：目录缓存首次缺失、缓存路径含不安全的链接、托管快照地址无法解析。
- 性质：缺失缓存按冷启动处理。无法读取的缓存触发固定诊断，不记录路径或上游内容。无效快照及不安全缓存不得替换有效目录。
- 属性用例：`plugins/plugins/omnimux-assets/src/gateway-catalog.test.js`
- 撤回后失败：在 `f841a577` 运行扩充后的用例，发现不安全的缓存后实际只记录写入失败，断言缺少 `invalid-cache`。
- 恢复后通过：同一用例记录读取和写入各自的失败，保留最后一个有效快照，将首次缺失作为正常情况。全量和增量静默吞错门禁均核对已移除的产品会话旧豁免。

### 亮色参考限制文字可读性

- 输入范围：亮色主题的公共参考选择器，在桌面和 390px 窄视口展示格式和已选数量。
- 性质：参考限制用无边框、无底色的文字呈现，沿用主题的次级标签色保持可读。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/ux-overhaul-viewer.test.js`
- 撤回后失败：合并主干后的 `79f199bc` 使用三级标签色，新增用例失败。桌面和窄视口实际对比度均为 3.71:1。
- 恢复后通过：同一用例通过，保留 Wave 2 的纯文本样式，恢复次级标签色。

### 切换视图保持预览标题

- 输入范围：显示名带目录内部后缀，且有正面和背面两个视图的公共素材。
- 性质：初次打开和切换视图都显示同一清理后的名称。媒体请求及收藏继续携带选定的视图和固定修订。
- 属性用例：`plugins/plugins/omnimux-assets/src/client/cloud-favorite-jump.e2e.test.js`
- 撤回后失败：`752d3279` 初始预览正确，实际点击背面后预览标题重新显示内部后缀。
- 恢复后通过：同一用例核对初始、切换背面和返回正面时的显示名，既有的正反面媒体和收藏精确引用断言继续通过。

### 社媒刷新目录时保留已选素材修订

- 输入范围：在社媒公共素材选择器选中素材的 r1 背面，加载下一页遇到 409 后，同一 ID 的 r2 正面出现在刷新后的第一页。
- 性质：新版卡片不会自动成为已选，确认暂存按已选的 ID、修订与视图发起。若在同一次选择中也主动选中新版，两版分别固定；再次打开选择器时，草稿已有素材仍按 ID 标记已添加。
- 属性用例：`plugins/plugins/omnimux-social/src/client/publish-media-cover.test.js`
- 撤回后失败：在 `73fb771a` 运行新增用例，暂存实际收到 r2 和正面。
- 恢复后通过：同一用例验证新版卡片未选中，暂存收到 r1 和背面。

## 旧标准变更

### ux-overhaul-viewer.test.js

公共标签页由共享目录提供，条目不属于当前账号。筛选仍按标签页范围生效，断言只在产品库展示归属筛选，保留空态、重试、点外部关闭与拒绝假素材的原断言。

- `plugins/plugins/omnimux-viewer/src/media-viewer/ux-overhaul-viewer.test.js` :: `ReferencePickerPopover removes fake 1x1 PNG presets and exposes retryable error + outside dismiss + tab-scoped filter`

### AssetPreviewModal.test.js

同步加入对话改为授权后投递。继续核对操作区、1800ms 成功提示和试听条目禁止分享。新行为回归涵盖授权被拒绝和跨草稿。

- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal.test.js` :: `conforms to Backdrop, Container, Header, Body and Footer layout`
- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal.test.js` :: `implements 1800ms timer feedback on AddToConversation click`
- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal.test.js` :: `renders no footer actions at all for an official voice preview item`
- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal.test.js` :: `the add handler refuses an official voice preview before dispatching`

### AssetPreviewModal-media-lifecycle.e2e.test.js

保留一次投递、当前预览 ID 及投递完成后关闭三条断言。使用实际预览弹窗与统一引用总线，额外核对授权请求携带修订、视图及 no-store，交付使用授权返回的媒体。

- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal-media-lifecycle.e2e.test.js` :: `AssetPreviewModal：点击「加入对话」投递一次并调用 onClose 自动关闭预览（Issue #4024）`

### AssetsStage.test.js

预览保存改传素材、修订和视图。通过用途门禁验证原有的试听拒绝。

- `plugins/plugins/omnimux-assets/src/client/AssetsStage.test.js` :: `refuses the save callback for preview-only purpose before any request`

### CloudAssetsView.test.js

素材卡职责移入共享组件，目录走 Host。媒介分支、无封面视频加载限流、试听拒绝及分类首项随取数入口更新断言。

- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `branches the card body on the row kind`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `mounts a card into the conversation through the shared attachment path`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `gives a poster-less clip the face of the tile and gates its loading by viewport and queue`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `guards both handlers so a stray call cannot save or deliver the row`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `hands the save state to the card in both grid forms`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `hides the whole save/chat action cluster for every official voice preview row`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `labels the first chip generically in every category`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `opens the tab on 全部 and leads the nav with it`

### CloudCategoryRow.test.js

各分类分页缓存增加目录版本，收藏变为精确引用。保留音色试播范围和同一版本内排序缓存。

- `plugins/plugins/omnimux-assets/src/client/CloudCategoryRow.test.js` :: `CloudCategoryRow consumes globalShuffleCache to ensure randomized order with session cache`
- `plugins/plugins/omnimux-assets/src/client/CloudCategoryRow.test.js` :: `forwards the save trio down to the card`
- `plugins/plugins/omnimux-assets/src/client/CloudCategoryRow.test.js` :: `narrows the 声音 row sample to the two playable second-level scopes (#2664)`

### character-dimensions.test.js

搜索增加版本参数。首屏和续页仍核对选择的维度完整传递。

- `plugins/plugins/omnimux-assets/src/client/character-dimensions.test.js` :: `carries the selection into the search request, on the first search and on later pages`

### cloud-favorite-jump.e2e.test.js

保留原收藏通知、跳转及删除后解锁流程。夹具加入旧别名收藏，区分正反面及旧副本。

- `plugins/plugins/omnimux-assets/src/client/cloud-favorite-jump.e2e.test.js` :: `E2E: cloud favorite -> top toast pause/dismiss -> jump to local category & highlight -> delete resets`

### cloud-local-bridge.test.js

卡片和详情共享同一收藏控制器，预览增加版本和视图。继续核对素材 ID 与状态交接。

- `plugins/plugins/omnimux-assets/src/client/cloud-local-bridge.test.js` :: `keeps one save controller on the stage, shared by the modal and the cards`
- `plugins/plugins/omnimux-assets/src/client/cloud-local-bridge.test.js` :: `translates a cloud row into a preview item that still knows its row id`

### cloud-source.test.js

渲染端的远程静态目录覆盖及探测已退役。通过 Host 回归核对唯一取数入口、Gateway 条件刷新、版本冲突和离线缓存。

- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `accepts the local aliases, including the Host route prefix itself`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `builds Host routes for the local sentinel`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `builds gateway paths otherwise`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `cloud API source wiring`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `cloudManifestUrl / cloudPageUrl`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `configuredCloudBaseUrl`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `createCloudSource`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `defaults to the catalog shipped with this install, not a gateway`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `encodes each scope segment separately so the slashes survive`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `falls back to the local Host when the probe fails or throws`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `ignores a blank runtime global instead of pinning local by accident`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `keeps an unrecognized value as given so the probe can reject it`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `keeps search on the Host even when the pages come from the gateway`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `keeps the gateway as an explicit destination a deployment can opt into`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `lets the runtime global override the build default`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `never probes when the base is pinned to the local Host`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `normalizeCloudBaseUrl`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `probes once per session, and again only when forced`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `re-probes the gateway on a forced refresh`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `reads the manifest and pages from the Host when the base is local`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `reads them from the resolved gateway when one answers`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `resolves to the gateway when the manifest probe succeeds`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `strips trailing slashes from a gateway URL`
- `plugins/plugins/omnimux-assets/src/client/cloud-source.test.js` :: `treats an unset or empty value as the local Host`

### media-viewer-composer.test.js

预置素材点击增加选择视图的路径。保留相同的异步互斥控制与结束动作。

- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-composer.test.js` :: `审秋毫最新具体修改（1 High + 1 Medium）专项闭环验证`

### ref-picker-loading.e2e.test.js

旧用例只取 CSS 第一个全局减动效声明。现在对照素材弹层的减动效规则，继续验证骨架动画与缩略图淡入。

- `plugins/plugins/omnimux-viewer/src/media-viewer/ref-picker-loading.e2e.test.js` :: `prefers-reduced-motion 下关闭扫光与淡入`

### canvas-style-library.test.mjs

桥接从裸 ID 迁移到精确引用，模态在目录切换时整体重载。搜索、保存、详情关闭及应用继续覆盖，并核对版本和权限。

- `plugins/plugins/omnimux-workflow/tests/canvas-style-library.test.mjs` :: `StyleLibraryModal JSDOM: tabs, filters, star save, detail preview ESC LIFO, and direct selection`
- `plugins/plugins/omnimux-workflow/tests/canvas-style-library.test.mjs` :: `styleLibraryClient maps cloud manifest/pages/search/save & local style assets without inventing fields`
