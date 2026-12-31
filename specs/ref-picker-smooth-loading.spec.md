# 参考素材选择浮层流畅加载与读取优化

- 关联工单：#1744
- 范围：`@omnimux/host-kit`、`omnimux-assets`、`omnimux-products`、`omnimux-viewer`

## 背景

在图像/视频生成输入框上方的参考素材选择浮层（本地 / AI 生成 / 产品库）打开与滚动时存在明显卡顿：

1. 90px 高的缩略图格子直接流式读取原尺寸图片（本地库与 AI 生成产物单图普遍 1–9 MB，最大达 37 MB，产物目录合计超 300 MB）。
2. `/omnimux/assets/library/preview`、`/omnimux/assets/artifacts/preview` 与 `/omnimux/products/:id?preview=...` 响应头强缓存仅 `private, max-age=30`，且缺少 `ETag` 与 `If-None-Match` (`304 Not Modified`) 协商缓存。
3. `ReferencePickerPopover.jsx` 一次将全部卡片挂载到 190px 高滚动容器中，Chromium 原生 `loading="lazy"` 存在约 1250px 预加载边距，会提前并发拉取大量原图；无封面 `<video preload="metadata">` 卡片同时挂载无并发上限；重开或切 Tab 时因内联 ref 回调与未记录已解码 URL 反复闪烁。
4. 浮层后台 SWR 刷新未携带后端已支持的 `lrev` / `arev` / `prev` 版本号，每次重开均触发全量扫描返回。

## 目标

1. 在 `@omnimux/host-kit` 新增共享的异步磁盘缩略图缓存（`media-thumbnail.js`，动态 `sharp` + macOS `sips` 兜底、LRU 上限、并发上限、去重与损坏回退原图）及预览 `ETag` / `304` 协商工具（`http.js`）。
2. 在 `omnimux-assets` 与 `omnimux-products` 预览路由支持向后兼容的可选 `?w=` 缩略图参数、`ETag` / `304` 协商缓存与分级 `Cache-Control`（`artifacts` 不可变、`library`/`products` 缩略图 24h、普通预览 300s，不动云端签名 `no-store`）。
3. 在 `omnimux-viewer` 的 `ReferencePickerPopover` 接入 `?w=320` 缩略图 URL（选中入槽始终传递原图完整 URL）、分批 DOM 渲染（首批 24、滚底递增 24）、共享滚动容器 `IntersectionObserver` 视口门控（首批 12 直接加载）、无封面视频并发上限（2 路）、已解码缩略图缓存防闪烁、图片加载失败占位态，以及基于 `lrev`/`arev`/`prev` 的增量 SWR。

## 非目标

- 不改变任何现有不带 `?w=` 的原图预览字节与响应语义。
- 不新增外部 npm 依赖，不向插件包静态写入 `sharp` 依赖。
- 不修改云端目录签发与 `cloudMediaRoute` 的 `Cache-Control: no-store` 策略。
- 不修改选择浮层的视觉结构、上传卡布局或既有文案契约。

## 验收标准

1. 带 `?w=320` 请求 PNG/JPEG/WebP 大图预览时返回缩放后的 WebP（或 `sips` 兜底 JPEG），体积显著低于原图；SVG、GIF、音视频与小于 40 KB 的小图不转码，原样返回。
2. 重复请求预览携带匹配 `If-None-Match`（且无 `Range`）时返回 `304 Not Modified`。
3. 打开 60 项参考浮层时，首批仅渲染 24 张卡片，前 12 张直发加载，其余卡片经滚动容器 `IntersectionObserver`（`rootMargin: 90px 0px`）仅在接近视口时按需挂载 `<img>`（桌面 6 列首屏仅挂载 18 张而非全量 60 张），滚动到底部自动扩展至 48 → 60 项；点击卡片传给 `onSelectAsset` 的仍是无 `w=` 的原图 URL。
4. 无封面视频项受视口门控与最大 2 路并发元数据加载限制。
5. 二次打开浮层时携带已缓存版本号请求后端 `unchanged: true` 且不触发冗余重渲染或已解码图片闪烁。
6. 亮/暗双主题与 `390px` 窄屏无布局裁切、重叠或横向溢出。

## 影响文件

- `plugins/packages/host-kit/src/http.js`
- `plugins/packages/host-kit/src/media-thumbnail.js`
- `plugins/packages/host-kit/src/index.js`
- `plugins/packages/host-kit/package.json`
- `plugins/packages/host-kit/types/index.d.ts`
- `plugins/packages/host-kit/test/http.test.mjs`
- `plugins/packages/host-kit/test/media-thumbnail.test.mjs`
- `plugins/plugins/*/lib/host-kit.js`（由 `build:host-kit` 自动生成）
- `plugins/plugins/omnimux-assets/src/library.js`
- `plugins/plugins/omnimux-assets/src/http-routes.js`
- `plugins/plugins/omnimux-assets/src/http-routes.test.js`
- `plugins/plugins/omnimux-products/src/library.js`
- `plugins/plugins/omnimux-products/src/draft-media.js`
- `plugins/plugins/omnimux-products/src/http-routes.js`
- `plugins/plugins/omnimux-products/src/http-routes.test.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/picker-thumb-url.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/picker-thumb-url.test.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/reference-asset-cache.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/reference-asset-cache.test.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/ReferencePickerPopover.jsx`
- `plugins/plugins/omnimux-viewer/src/media-viewer/styles.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/ref-picker-smooth-loading.e2e.test.js`
- `plugins/plugins/omnimux-viewer/scripts/run-tests.mjs`

## 假设

1. 动态加载宿主已有 `sharp`（并在 macOS 下提供 `/usr/bin/sips` 异步兜底）可以在不新增依赖的前提下稳定生成缩放缩略图，且生成失败或不可用时安全回退原图。
2. 后端已有 `lrev` / `arev` / `prev` 版本号语义准确反映本地资产、产物和产品库的变更，未变更时返回 `unchanged: true` 不会遗漏更新。
3. 浮层卡片在 90px 高区域内请求 `w=320`（服务端量化至 `384` 档）可在 2x 屏下保持清晰，同时选中入槽保留原图完整 URL 不影响后续生图质量。

## 证伪方式

若真实浏览器实测中：缩略图响应体积未明显下降、打开 60 项列表仍一次性并发拉取全部原图、滚动时出现无法触达的卡片、选中入槽被错误传入 `?w=` 缩略图地址、或在 `sharp` 不可用/图片损坏时出现 500 报错而非回退原图，则说明对应假设不成立并须修正实现。

## 免调研声明

本改动属模块内既有模式复用的 L2-Light 优化：直接复用本仓 `omnimux-viewer/src/sidebar-image-convert.ts` 已验证的动态 `sharp` 与 macOS `sips` 异步兜底模式、复用 `@omnimux/host-kit` 单文件零外部依赖打包机制、复用 `omnimux-assets` 与 `omnimux-products` 已实现的 `lrev` / `arev` / `prev` 增量版本号协议，以及 `omnimux-assets`（#324）已采用的 `IntersectionObserver` + `contain` 性能优化模式；`?w=` 为既有只读预览 GET 路由的可选向后兼容扩展，不涉及新增核心依赖或破坏性跨模块协议变更。

## 回归验证

### 共享缩略图并发取消隔离

- 输入范围：同一缓存键在队列等待期间存在两个并发调用方 `callerA`（携带可中止 `signal`）与 `callerB`（未中止），同时并发上限设为 `1`。
- 性质：`callerA` 中止后仅其自身返回 `null`，未中止的 `callerB` 仍共享同一次编码并获得有效 WebP 缩略图。
- 属性用例：`plugins/packages/host-kit/test/media-thumbnail.test.mjs`
- 撤回后失败：移除 `flight.callers.size === 0` 守卫后运行 `node --test plugins/packages/host-kit/test/media-thumbnail.test.mjs`，断言 `keeps a coalesced queued encode alive when only one caller aborts` 失败（退出码为 1）。
- 恢复后通过：恢复同一守卫后重跑同一命令，10/10 全部通过，退出码为 0。

### 预览 ETag 与条件请求 304 判定

- 输入范围：GET/HEAD/POST 方法、带或不带 `Range` 头、以及 `*`、多值列表、弱/强 ETag、`null` ETag 等 `If-None-Match` 组合。
- 性质：仅 GET/HEAD、无 `Range` 且 ETag 匹配（忽略弱前缀）时判定 `304 Not Modified`。
- 属性用例：`plugins/packages/host-kit/test/http.test.mjs`
- 撤回后失败：将 `normalizeEtagValue(token) === expected` 改为恒 `false` 后运行 `node --test plugins/packages/host-kit/test/http.test.mjs`，断言 `builds preview ETags and evaluates If-None-Match conditional requests` 失败（退出码为 1）。
- 恢复后通过：恢复原判断后重跑同一命令，6/6 全部通过，退出码为 0。

### 资产库缩略图与产物 304 短路

- 输入范围：本地资产 PNG/SVG 与内容寻址产物 PNG 预览请求，携带或不携带 `?w=320` 与匹配 `If-None-Match`。
- 性质：带 `?w=320` 的光栅图返回 `image/webp` 与分级 `Cache-Control`；SVG 不调用缩略图缓存；产物命中 `If-None-Match` 直接返回 `304` 且不进入缩略图缓存查询。
- 属性用例：`plugins/plugins/omnimux-assets/src/http-routes.test.js`
- 撤回后失败：关闭产物 `isPreviewNotModified(req, baseStream.etag)` 短路后运行 `node --test plugins/plugins/omnimux-assets/src/http-routes.test.js --test-name-pattern="serves downscaled"`，断言失败（退出码为 1）。
- 恢复后通过：恢复短路后重跑同一命令，75/75 全部通过，退出码为 0。

### 产品库缩略图与 304 响应

- 输入范围：产品封面 PNG 预览请求，覆盖不带 `?w=` 的原图、`?w=320` 缩略图及对应 `If-None-Match` 条件请求。
- 性质：原图不调用缩略图缓存并返回 `private, max-age=300`；`?w=320` 返回 `image/webp` 与 `private, max-age=86400`；匹配 ETag 返回 `304` 且响应体为空。
- 属性用例：`plugins/plugins/omnimux-products/src/http-routes.test.js`
- 撤回后失败：撤回产品预览路由 `?w=` 分流逻辑后运行 `node --test plugins/plugins/omnimux-products/src/http-routes.test.js --test-name-pattern="serves downscaled"`，断言失败（退出码为 1）。
- 恢复后通过：恢复后重跑同一命令，59/59 全部通过，退出码为 0。

### 参考浮层分批挂载、视口门控与增量 SWR

- 输入范围：60 项本地图片素材、4 项本地图片素材（关闭重开带 `{ lrev: 5, arev: 2 }` 与 `unchanged: true`），以及 5 项 `AI 生成` 无封面视频素材。
- 性质：首批仅挂载 24 张卡片并随滚动扩展至 48 与 60；交叉观测触发前仅前 12 张挂载 `<img src="...&w=320">`；点击卡片传出无 `w=` 原图 URL；重开携带版本号且保留已解码图片 `is-loaded` 态；无封面视频并发加载上限为 2。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/ref-picker-smooth-loading.e2e.test.js`
- 撤回后失败：将 `INITIAL_RENDER_BATCH` 改回 `100` 后运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/ref-picker-smooth-loading.e2e.test.js`，断言 `initial DOM batch must cap at 24 cards` 失败（退出码为 1）。
- 恢复后通过：恢复为 `24` 后重跑同一命令，3/3 全部通过，退出码为 0。
