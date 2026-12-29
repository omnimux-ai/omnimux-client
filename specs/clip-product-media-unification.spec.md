# 商品库受管媒体接入统一媒体解析（`product-media`）

关联工单：#1412
基准提交：`b0a1476cc`

## 假设

`omnimux-products` 托管的商品图片与视频存储在 `$DSH_HOME/omnimux/products/media/` 下，此前未注册到 Hub `mediaResolver` 且 `productsLibrary` seam 不提供受管路径解析，导致 `omnimux-clip` 的 `clip_look_media`、`clip_note_media`、`clip_analyze(media_index)` 与 `clip_edit(import_media / relink_media)` 在读取 `products_read_media` 返回的商品素材时被 `[path-denied]` 拒绝。

将商品库按与灵感库（`inspiration-media`）和资产库（`library-file`）一致的安全方案接入 Hub `mediaResolver` 的 `product-media` 作用域，并在 `omnimux-clip` 中支持 `productId`（加可选 `productMediaId`）、`@product/<id>`（兼容 `@products/`、`@产品/`）及已登记商品绝对路径后，商品媒体可安全跨插件流转，同时严格拒绝未登记孤儿文件、软链接逃逸、根目录软链、伪装非媒体载荷与工作区外任意路径。

## 证伪方式

- 若传入有效 `productId`、`productId + productMediaId`、`@product/<id>`、`@product/<id>/<mediaId>`、`@products/<id>`、`@产品/<handle>` 或已登记商品媒体绝对路径时，`clip_look_media`、`clip_note_media`、`clip_analyze(media_index)`、`clip_edit(import_media / relink_media)` 或 HTTP `/media/contact-sheet`、`/media/index`、`/media/notes/resolve` 无法解析或未走 `product-media` 句柄，说明修复未生效。
- 若未登记的目录内孤儿文件、叶节点/祖先目录/根目录非系统软链接、伪装成 `.png` 的 SVG / 注释填充 HTML / `<iframe>` 载荷、越界路径或 HTTP 原始 `path`/`sourceUrl` 被放行，或错误信息泄露宿主机绝对路径，或 `omnimux-clip` 工具定义字符数超过既有预算上限，说明破坏了安全或预算边界。
- 可执行验证命令：`node --test plugins/plugins/omnimux/src/host/media-resolver.test.js plugins/plugins/omnimux-products/src/media-provider.test.js plugins/plugins/omnimux-products/src/products-library-seam.test.js plugins/plugins/omnimux-clip/src/tools-modules.test.js plugins/plugins/omnimux-clip/src/tools.test.js`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 Hub `mediaResolver` 新增 `product-media` 句柄作用域，在 `omnimux-products` 新增 `media-provider.js` 并扩展只读冻结 seam `productsLibrary.resolveManagedMedia`，在 `omnimux-clip` Host/Client/HTTP/Schema/契约文档同步支持 `product-media` 与 `productId`（不修改 `budget-baseline.json`，不新增跨插件源码直引）。

### 对标 1：仓内灵感库媒体提供器 `omnimux-inspiration`

- 来源：`plugins/plugins/omnimux-inspiration/src/media-provider.js`
- 固定版本：`c9ab4ae83`
- 证据引用：`plugins/plugins/omnimux-inspiration/src/media-provider.js`（`createInspirationMediaProvider` 与 `resolveInspirationManagedMedia`）
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接对齐契约。
- 借鉴点：复用 `stat`/`open` + `O_RDONLY | O_NOFOLLOW` + 256 KiB 分块 SHA-256 缓存 + 区间读流 + `resolveManagedMedia` 虚拟引用/登记路径查表与不泄露宿主机路径的通用错误语义。
- 不采用及原因：不照搬单槽位 `mediaKey` 模型；商品库按 `product.media[].id` 寻址，且默认未指定 `mediaId` 时优先匹配 `cover_media_id`，其次 `is_primary`，最后首个受支持媒体条目。
- 反面样本或已知限制：未注册进 `mediaResolver` 前，即使路径位于受管目录下，剪辑侧也无法签发会话绑定的 `/media-transfer/:token`。

### 对标 2：仓内资产库媒体提供器 `omnimux-assets`

- 来源：`plugins/plugins/omnimux-assets/src/media-provider.js`
- 固定版本：`c9ab4ae83`
- 证据引用：`plugins/plugins/omnimux-assets/src/media-provider.js`（`verifyContainedVaultFile` 与 `library-file` 提供器）
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接对齐契约。
- 借鉴点：逐级 `lstatSync` 检查非软链路径 containment（macOS 仅放行系统根软链 `/var -> /private/var` 与 `/tmp -> /private/tmp`）并校验根目录本身无非系统软链，同时在前 64 字节执行与扩展名强绑定的媒体魔数白名单校验（阻止 SVG、HTML、注释填充 HTML、`<iframe>`、UTF-16LE BOM、短 ASCII 前缀及跨扩展名伪装，并按 `(dev, ino, size, mtimeNs)` 仅缓存头部字节避免硬链接跨扩展名 MIME 污染）。
- 不采用及原因：商品库需同时支持图片与音视频魔数，故包装既有 `sniffProductMediaType`（补充 BMP 保留字段校验，`.mkv` 映射 `video/x-matroska`、`.m4v` 映射 `video/mp4`）并补齐受扩展名门控的 WAV/M4A/MP3(ID3v2/MPEG 帧头)/AAC(ADTS 帧头)/FLAC(STREAMINFO)/OGG(version 0) 魔数校验，而不复用纯后缀白名单。
- 反面样本或已知限制：仅校验叶节点或仅对 canonicalized `realRoot` 做根目录软链检查，会漏掉指向外部目录的祖先或根目录软链。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：在 `omnimux-clip` 内硬编码放行 `$DSH_HOME/omnimux/products/media/` 目录） | 改动行数少 | 绕过 Hub `mediaResolver` 鉴权与摘要校验，无法拦住目录内未登记孤儿文件，违背插件隔离边界 | 任意写入商品媒体目录的未登记文件或替换叶节点都会被剪辑直接读取 | 放弃 |
| 方案 B（新增 `product-media` 作用域并复用 `mediaResolver` + `productsLibrary.resolveManagedMedia` 只读 seam） | 与灵感库/资产库同源鉴权、支持内容摘要防漂移、覆盖工具与 HTTP 及无头/实时编辑 | 需同步更新 Hub、商品库、剪辑 Host/Client/契约文档与注册表，并控制 `omnimux-clip` 上下文预算 | 若 `omnimux-products` 未提供或未挂载 `mediaResolver`，须显式报 `media-resolver-unavailable` 而非静默降级 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`product-media` 句柄被拒绝、`productsLibrary` 暴露写接口、非系统软链或伪装非媒体载荷通过校验，或 `omnimux-clip` 工具定义字符数超过预算上限。
- 最小实验：已提交单测覆盖 Hub `media-resolver`、`omnimux-products` provider/seam（含真实文件系统与魔数校验）、`omnimux-clip` 全工具与 HTTP 路由（mocked `productsLibrary`/`mediaResolver`），另以仓外临时脚本验证 `omnimux` + `omnimux-products` + `omnimux-clip` 进程内真实 ESM 三插件联动及 `test-agent-tools.mjs --budget`。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-products/src/products-library-seam.test.js` :: `provides frozen read-only list and getView without mutating or exposing write APIs`
  - 原断言：`Object.keys(seam).sort()` 等于 `['getView', 'list']`。
  - 变更原因：在保持冻结且零写接口的前提下，为 `productsLibrary` seam 新增只读受管媒体解析方法 `resolveManagedMedia(refOrPath)`，供剪辑等消费插件经 `mediaResolver` 鉴权读取商品媒体。
  - 新期望证据：更新期望键列表为 `['getView', 'list', 'resolveManagedMedia']` 并断言 `typeof seam.resolveManagedMedia === 'function'`，同时保留冻结与无写 API（`add`/`update`/`remove`）断言。

## 回归验证

### 商品库受管媒体统一接入 `mediaResolver` 与剪辑授权链路

- 输入范围：有效输入覆盖 `productId`、`productId + productMediaId`、`@product/<id>`、`@product/<id>/<mediaId>`、`@products/<id>`、`@产品/<handle>` 以及已登记的商品图片/视频绝对路径；反向输入覆盖目录内未登记孤儿文件、叶节点软链接、祖先目录软链接、非系统软链接根目录、工作区外文件、伪装成 `.png` 的 SVG / >2048B 注释填充 HTML / `<iframe>`、内容摘要漂移、缺失商品/媒体、缺失 `productId` 仅传 `productMediaId`、含 `/` 或 `..` 的非法 `productId`/`productMediaId`、互斥选择器冲突、路径泄露错误消息以及 HTTP 原始 `path`/`sourceUrl`。
- 性质：所有合法已登记商品媒体均规范化为 `v: 1, scope: 'product-media', productId, mediaId, sha256?` 句柄并通过 `mediaResolver` 的 `stat`/`open` 校验读取（默认优先 `cover_media_id`，其次 `is_primary`）；所有未登记、逃逸、伪装与越界输入均被拒绝（`path-denied` / `media_missing` / `unsupported-media` / `invalid-json`，HTTP 原始路径保持 `403`），且错误文本不含宿主机路径。
- 属性用例：`plugins/plugins/omnimux-clip/src/tools.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux-clip/src/media/authorizeToolMedia.js` 修改并运行 `node --test --test-name-pattern="#1412" plugins/plugins/omnimux-clip/src/tools.test.js`，用例失败并报 `Error [ClipDomainError]: media requires exactly one of path/sourceUrl, inspirationId, libraryAssetId, canvasNodeId, projectAssetId, or motionClipId. (code: 'invalid-json')`（`fail 1`）。
- 恢复后通过：恢复修改后以同一命令复跑，1/1 通过（`pass 1, fail 0`）。

兄弟路径同步覆盖：`clip_look_media`、`clip_note_media`、`clip_analyze(media_index)`、无头/实时 `clip_edit(import_media / relink_media)` 以及 HTTP `POST /media/contact-sheet`、`POST /media/index`、`POST /media/notes/resolve`、`POST /projects/:id/media/index-all`（均已接线；同步强化 `plugins/plugins/omnimux-products/src/media-provider.test.js` 与 `plugins/plugins/omnimux/src/host/media-resolver.test.js`）。
