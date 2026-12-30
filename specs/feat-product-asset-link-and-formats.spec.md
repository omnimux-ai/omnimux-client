# 产品素材支持资产库关联索引与多格式文件/文件夹

> 关联工单：#1646

本规格定义 `omnimux-products` 产品素材能力的两个增量扩展（同时补齐 `omnimux` `mediaResolver` 与 `omnimux-assets` `assetLibrary` 的最小只读 Seam）：

1. **资产库关联索引（`source: 'asset-ref'`）**：产品 `media[]` 支持以关联索引（`asset_ref: { asset_id, file_id?, sub_path? }`）引用本地资产库中的整项资产、单个文件/文件夹或文件夹下的嵌套子路径，不向 `$DSH_HOME/omnimux/products/media/` 复制文件。从产品解绑或删除产品绝不影响资产库原资产。每次经 `products_get`、`products_read_media`、`products_list`、`products_search`、`productsLibrary` Seam、`mediaResolver`（`product-media`）、HTTP 读取路由与会话引用读取产品时，均实时追踪关联资产库的最新名称、类型、大小与单层目录项；原资产被移除或 `assetLibrary` 不可用时显式标注 `status: 'missing' | 'unavailable'`。
2. **多格式文件与文件夹安全支持**：本地暂存与资产库关联均支持文件、文件夹、文本、图片、视频、音频与文档；同时保持严格安全边界（拒收符号链接、敏感凭据路径、`.svg`/`.html`/`<script>` 等主动网页载荷与伪造魔数）。
3. **产品表单交互升级**：数字与实物产品表单的「产品素材」区提供「选择文件」「选择文件夹」「关联资产库」三个入口、支持文件/文件夹拖放、`ProductAssetLinkModal` 资产库关联弹窗、`ProductMaterialPreviewModal` 多格式预览与目录钻取弹窗、`资产库`/`原资产已移除` 徽章以及仅图片可设为封面的规则。

## 假设

1. **关联索引与实时追踪可在不破坏现有调用方的前提下落地**：在 `product.media[]` 中通过 `source: 'managed' | 'asset-ref'` 区分受管副本与资产库引用索引，并在 `viewOf` / `getForEdit` 中实时查询只读 `assetLibrary` Seam 填充展示字段，即可实现零冗余复制与源资产变更实时可见；对于缺少 `assetLibrary` 的隔离测试或旧调用方，已存 `asset-ref` 会显式降级为 `status: 'unavailable'` 而非抛错崩溃或伪造成功。
2. **扩展多格式支持不削弱既有安全边界**：按扩展名分桶校验（位图/视频沿用严格魔数、音频校验 RIFF/WAVE/ID3v2/MPEG/fLaC/OggS/ftyp/ADTS/FORM、文本校验无 NUL 与严格 UTF-8 且拒收 `<svg`/`<script`/`<html`、PDF 校验 `%PDF-`），叠加敏感路径拦截与全链路非符号链接校验，并保持 `sendPreview`/`sendText` 的 `sandbox; default-src 'none'` 与 `nosniff` 响应头，可在放开多格式的同时继续阻断伪造与主动载荷。
3. **将弹窗拆分为独立兄弟组件可保持既有单测契约**：保持 `ProductMediaSection.jsx` 仅从 `dsh-ui-kit` 导入 `{ Button, IconButton, InputField }`，把 `ModalDialog`/`SearchField`/`EmptyState`/`Badge` 放在兄弟组件 `ProductAssetLinkModal.jsx` 与 `ProductMaterialPreviewModal.jsx` 中由 `ProductFormFields.jsx` 挂载，可与现有 `product-media-preview-zoom.test.js`、`product-media-preview-zoom.spec.js` 及 `client-form-subscreen.test.js` 完全兼容。

## 证伪方式

1. 若关联资产库文件或文件夹后 `$DSH_HOME/omnimux/products/media/` 新增了复制文件，或修改/删除资产库原资产后 `products_get`/`getView`/`getForEdit` 未实时反映最新名称、目录项或 `missing` 状态，或删除产品误删了原资产，则假设 1 被推翻。
2. 若本地暂存允许 `.svg`、HTML、脚本、`ID3<script>`、UTF-16LE BOM `<svg`、NUL 二进制伪装 `.txt`、符号链接或 `.env`/`.ssh`/`.key` 敏感路径入库，则假设 2 被推翻。
3. 若 `product-media-preview-zoom.test.js`、`product-media-preview-zoom.spec.js` 或 `client-form-subscreen.test.js` 出现回归失败，则假设 3 被推翻。
4. 可执行验证命令：`corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux-products test`、`corepack pnpm --dir plugins --filter omnimux-assets test`、`corepack pnpm --dir plugins --filter omnimux test`、`corepack pnpm --dir plugins run verify:dsw-tokens`、`corepack pnpm --dir plugins run guard:popover`、`corepack pnpm --dir plugins run test:ui`、`corepack pnpm --dir plugins run lint:i18n`、`corepack pnpm --dir plugins run check:boundaries`、`corepack pnpm --dir plugins run verify:no-cycles`、`corepack pnpm --dir plugins run verify:tools`、`corepack pnpm --dir plugins run test:agent-tools`、`corepack pnpm --dir plugins run verify:decision-research`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture, contract, ux-paradigm
- 决策边界：在不修改只读上游 `app/deepseek-harness`、不新增独立工具名（保持 `PRODUCT_TOOL_NAMES` 为 7 个）且不弱化现有媒体安全校验的前提下，为 `omnimux-products` 增加资产库关联索引（零复制、实时追踪）与多格式文件/文件夹支持，同步补齐 `mediaResolver` `library-file` 可选 `subPath` 与 `assetLibrary` 只读查询 Seam。

### 对标 1：vendure-ecommerce/vendure

- 来源：vendure-ecommerce/vendure
- 固定版本：v3.2.0
- 证据引用：https://github.com/vendure-ecommerce/vendure/releases/tag/v3.2.0 （及 `packages/core/src/entity/product/product.entity.ts` 中 `featuredAsset` 与有序 `ProductAsset` 关联实体的索引引用设计）
- 证据等级：official-doc
- 许可证核验：MIT（仅吸收产品与共享资产库分离、外键/索引关联及删除不级联毁损源资产的建模思想，零代码与资产复制）
- 借鉴点：`featuredAsset` 与有序 `ProductAsset` 关联表引用共享 `Asset` 库而非按商品复制文件，解绑或删商品不影响源资产。
- 不采用及原因：不引入关系型数据库/TypeORM 外键表与多渠道模型；本仓插件坚持扁平本地 JSON 账本与 Cordis 只读 Seam 解耦。
- 反面样本或已知限制：共享资产删除后若使用 `SET NULL` 静默置空，用户在本地文件工作台中难以定位失效原因；本仓改为在编辑态保留索引并显式标注 `status: 'missing'` 供查看与解绑。

### 对标 2：directus/directus

- 来源：directus/directus
- 固定版本：v11.0.0
- 证据引用：https://docs.directus.io/releases/v11.html （`directus_files`、`directus_folders` 与 `directus_relations` 的文件/文件夹索引与单层按需浏览模式）
- 证据等级：official-doc
- 许可证核验：BSL-1.1（仅观察公开文档中的文件/文件夹关系索引与按需浏览语义，零代码与资产复制）
- 借鉴点：将文件与文件夹统一纳入可浏览的关系索引，查询时按层级懒加载子目录而非递归打平整棵目录树。
- 不采用及原因：不引入服务端虚拟文件夹表与独立元数据迁移系统；本地资产库已由 `omnimux-assets` 以真实受管目录与单层扫描提供真源。
- 反面样本或已知限制：强耦合统一文件库时无法区分「本地直传临时素材」与「跨实体复用资产」；本仓在同一 `media[]` 列表内以 `source: 'managed' | 'asset-ref'` 显式区分两者所有权与清理边界。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：继续复制资产库文件进 `products/media` 且仅支持图片/视频） | 改动范围小，不涉及跨插件 Seam 扩展 | 无法实时追踪资产库变更、磁盘双倍占用，且无法关联文件夹、文本、音频与文档 | 资产库重命名、替换内容或往文件夹新增素材后，产品页仍显示旧副本；用户无法挂接话术脚本、配音或素材包 | 放弃 |
| 方案 B（推荐方案：`media[]` 内建 `asset-ref` 关联索引 + 跨插件只读 Seam 实时追踪 + 本地多格式文件/文件夹安全入库） | 零冗余复制、读写全链路实时追踪源资产状态，统一支持文件/文件夹/文本/图片/视频/音频/文档并保留 fail-closed 安全边界 | 涉及 `mediaResolver` 与 `assetLibrary` 只读扩展及多格式校验逻辑，需覆盖跨插件委托、缺省降级与前端双弹窗回归 | 若未区分 `missing`/`unavailable` 或允许符号链接/主动网页载荷入库，会导致静默丢数据或安全逃逸；通过只读 Seam 委托、编辑态保留与全链路魔数/路径校验封堵 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一关联资产写入在 `products/media/` 产生拷贝，或 `productsLibrary` / `mediaResolver` 委托读取绕过 `omnimux-assets`  containment 校验，或任一主动载荷/符号链接/敏感路径绕过本地多格式入库校验，或现有产品/资产插件测试及静态门禁失败。
- 最小实验：先扩展 `mediaResolver` `library-file` `subPath` 与 `assetLibrary` 只读方法并跑通对应单测，再完成 `omnimux-products` 后端存储/入库/路由/工具与前端界面，最后在真实浏览器完成端到端交互与双主题/窄屏验收。
- 原创与许可证声明：全部新增代码与样式均为本仓原创实现，未复制第三方源码或视觉资产；无新增第三方依赖。

## 旧标准变更

- `plugins/plugins/omnimux-products/src/library.test.js` :: `rejects invalid paths on create without persisting a partial product`
  - 原断言：`invalidMediaCases()` 中 `{ media: [{ real_path: root }], code: 'media-path-unavailable' }` 断言传入目录路径时抛出 `media-path-unavailable`。
  - 变更理由：本需求明确要求产品素材支持的格式包括文件与文件夹，目录路径现为合法素材输入并映射为 `kind: 'directory'`；缺失路径、不可读路径、符号链接及非文件/非目录特殊文件仍保持 fail-closed 拒绝。
  - 新期望证据：同用例保留空值、空字符串、相对路径、空字节及缺失路径的拒绝断言，移除目录拒绝断言，并新增目录入库、`kind: 'directory'` 与单层目录项读取测试（`corepack pnpm --dir plugins --filter omnimux-products test` 通过）。

- `plugins/plugins/omnimux-products/src/library.test.js` :: `rejects invalid media updates before mutating any product fields or persisted state`
  - 原断言：共用 `invalidMediaCases()` 中的 `{ media: [{ real_path: root }], code: 'media-path-unavailable' }`，断言更新产品时传入目录路径被拒绝。
  - 变更理由：产品素材现支持文件夹类型，目录路径在创建与更新时均应被允许，同时保留缺失、不可读、相对路径、空字节及符号链接拒绝保护。
  - 新期望证据：同用例继续校验其余非法路径不会污染已有产品状态与版本，并在新增测试中校验更新挂载目录、替换及删除不触碰源目录（`corepack pnpm --dir plugins --filter omnimux-products test` 通过）。

- `plugins/plugins/omnimux-assets/tests/e2e/product-cover-preview.spec.js` :: `资产中心产品库商品微卡封面图预览路径规范与图片渲染契约 (Issue #2338)`
  - 原断言：`assert.doesNotMatch(apiJs, /\/omnimux\/products\/\$\{encodeURIComponent\(productId\)\}\/media\/\$\{encodeURIComponent\(mediaId\)\}/)` 拦截 `api.js` 中任意 `/media/${mediaId}` 子串。
  - 变更理由：封面图预览 `previewUrl` 仍严格使用 `?preview=` 查询参数；本任务为文件夹浏览与 UTF-8 文本预览新增了已注册的 `/media/:mediaId/files` 与 `/media/:mediaId/text` 只读子路由，因此在禁止未注册 `/media/${mediaId}` 预览路径时需排除这两个显式子路径。
  - 新期望证据：继续断言 `previewUrl` 使用 `?preview=`，并以负向前瞻 `(?!\/(?:files|text))` 拦截其余 `/media/${mediaId}` 误用（`node --test plugins/plugins/omnimux-assets/tests/e2e/product-cover-preview.spec.js` 通过）。
