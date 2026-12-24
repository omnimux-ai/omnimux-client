# 恢复云端灵感库与公共资产库的可读取和本地化链路

## 范围

修复客户端 `omnimux`、`omnimux-inspiration`、`omnimux-assets` 与 `omnimux-market`（`app-social-video` 运行时绑定文档）之间的四处读取和本地化断链，使已在线的云端灵感条目（含无公开原帖链接的 R2 视频与图文）和云端公共资产（含 `material/hook`、`material/green-screen` 等非本地分类）可直接被 Agent 检索、筛选、分页浏览并按 ID 本地化。同步更新 [工具契约清单](../plugins/docs/contracts/plugin-agent-tools-inventory.md)。不改动 `omnimux-gateway` 匿名公开接口或公开网页播放器，不新增或重命名任何 Agent 工具（工具总数维持 235）。

## 假设

1. 网关鉴权路由 `/api/inspiration/v1/inspirations`、`/api/inspiration/v1/media/*` 与公共资产快照 `/api/assets/v1/snapshot?surface=desktop` 在生产环境已在线可用，且已支持完整查询参数与 R2 分段读取。
2. 客户端 `inspirationCatalog` Cordis 缝口与 `omnimux-assets` 的 `cloud.search()` 可承载扩展后的筛选与分页参数，同时对现有仅调用本地仓库或同时传递 `url` 与 `cloud_id` 的调用方保持向后兼容。
3. 未携带公开 `source_url` 的云端灵感记录通过持久化 `cloud_id` 实现幂等去重，且本地化后可经 `@inspiration/<id>` 直接交由 `video_analyze`、`video_process` 或 `clip_edit` 消费。

## 证伪方式

- 在隔离单测中，若 `omnimux_inspiration_list` 缺失任一 `LIST_KEYS` 字段或 `sort: 'views'`，或 `inspirationCatalog.listItems` 未透传参数与重写媒体 URL，则修复不成立。
- 若无 `source_url` 的 `cloud_id` 导入仍返回 400、无法持久化 `cloud_id`、重复导入产生双份记录或未拦截非法 `cloud_id`，则本地化修复不成立。
- 若同时传入 `url` 与 `cloud_id` 时云端非鉴权失败不再回退 `fetchSocialMeta`，或鉴权失败 401 `needs-omnimux` 被吞没，则兼容性与安全边界不成立。
- 若 `assets_search` 在 `type: 'material'` 下仍泄露无关本地角色资产、拒绝空 `query`、无法按 `sub_category`/`media_type` 筛选分页或缺失 `cloud_facets`，则资产检索修复不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不改动网关公开接口、不新增或删除工具名、保持 `inspiration_search` 既有字段与 `url`+`cloud_id` 回退语义的前提下，扩展 `inspirationCatalog` 缝口及 `omnimux_inspiration_list`、`inspiration_search`、`inspiration_create`、`assets_search` 四个既有契约的筛选与本地化入参，并通过工具契约清单和单测锁定双向一致性。

### 对标 1：omnimux-gateway 鉴权灵感路由与列表契约

- 来源：omnimux-ai/omnimux-gateway（`controller/inspiration.go` 与 `controller/inspiration_public_test.go`）
- 固定版本：a9bdd5254303a8b64a5f1e96745179544624648b
- 证据引用：`controller/inspiration.go:1-320`、`controller/inspiration_public_test.go:101-125`
- 证据等级：source-read
- 许可证核验：同组织自有公开仓，仅对照已有 HTTP 查询参数与鉴权边界，未复制第三方代码或视觉资产。
- 借鉴点：鉴权路由 `/api/inspiration/v1/inspirations` 直接透传全部查询参数（含 `category`、`country`、`sort=views`、`duration_min/max`、`views_min/max`、`traffic_type`、`posted_after/before`），客户端 `LIST_KEYS` 早已与之一致，仅需将工具 schema 与 `inspirationCatalog.listItems` 对齐同一参数真源。
- 不采用及原因：不放宽匿名路由 `/api/inspiration/v1/public/inspirations` 的 `q`/`tags` 限制，因为 `controller/inspiration_public_test.go` 明确将其作为防滥用白名单契约。
- 反面样本或已知限制：云端灵感条目大量来自 R2 对象键（如 `genviral`、`src_video_001`、`pippit`），缺少可公开抓取的 `source_url`；客户端若仍把 `url` 设为必填，会让大部分已上架 R2 视频无法本地化。

### 对标 2：omnimux-client 内建云端资产目录检索契约

- 来源：omnimux-ai/omnimux-client（`plugins/plugins/omnimux-assets/src/cloud-catalog.js` 与 `library.js`）
- 固定版本：17d243f1e15ea723efe8880e940c560da9f66d98
- 证据引用：`plugins/plugins/omnimux-assets/src/cloud-catalog.js:330-430`、`plugins/plugins/omnimux-assets/src/library.js:651-664`
- 证据等级：source-read
- 许可证核验：本仓自有模块，沿用现有 `cloud.search()` 与 `ASSET_TYPES` 集合，未引入第三方依赖或复制外部代码。
- 借鉴点：复用 `cloud.search()` 已实现的空词浏览、`category`、`subCategory`、`mediaType`、`limit`、`offset`、`includeFacets` 能力，以及 `omnimux-assets` 的 `include_cloud` 与本地空结果回退模式，让 `omnimux-inspiration` 的 `inspiration_search` 与之保持一致的调用体验。
- 不采用及原因：不修改 `library.list()` 去抛错或扩展本地 `ASSET_TYPES`（本地库无 `material` 创意对象类型），改在 `assets_search` 适配层显式识别非本地分类并将 `localAssets` 置空，避免影响现有本地资产读写语义。
- 反面样本或已知限制：`library.list({ type: 'material' })` 会因 `'material'` 不在 `TYPE_SET` 内而静默忽略 `type` 过滤并返回全部本地资产；若仅透传参数而不做分类分流，会导致云端分类查询混入无关本地角色且阻断云端回退。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅在技能文档提醒模型改调现有 `omnimux_inspiration_list` 与 `assets_search` | 无法突破 `omnimux_inspiration_list` 缺少 9 个参数和 `sort: 'views'`、`inspiration_create` 强制 `url`、`assets_search` 强制 `query` 且泄露本地资产的硬限制 | 传入无原帖链接的 R2 `cloud_id` 必返回 400；检索 `material/hook` 视频必漏网或返回无关本地角色 | 放弃 |
| 方案 B（新开一批独立云端工具） | 隔离旧工具 schema，避免旧参数包袱 | 增加工具总数与上下文税，破坏与现有 `inspiration_*` / `assets_*` 的双面契约同源，需同步扩展动态域规则与多处前端工具视图 | 旧工作流与技能仍需在两套工具之间切换，且同源去重易分叉 | 放弃 |
| 方案 C（原地向后兼容扩展既有 4 个工具与 `inspirationCatalog` 缝口） | 零新增工具名，完全复用现有网关 API、`cloud.search()` 与本地化下载管线；保留 `count`/`items`/`inspirations` 与 `url`+`cloud_id` 回退契约 | 需同步更新 `dsh.manifest.json`、工具契约清单与 4 组双向回归测试 | 若上游未登录返回 401 `needs-omnimux`，需显式透传 `cloud_error` 而非静默返回空列表 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一既有 `omnimux`、`omnimux-inspiration`、`omnimux-assets` 或 `omnimux-market` 测试出现非预期回归；或 `verify:tools`、`verify-host-kit-bundles`、`workspace-check` 任一门禁报契约漂移；或无 `source_url` 云端条目无法通过 `@inspiration/<id>` 解析到本地 MP4。
- 最小实验：先在未修复源码上运行 4 组新增/修改单测记录业务断言失败，再合入修复后重跑 13 个受影响测试文件、`build:all`、`bundle-lock.mjs` 与静态门禁，并在合并后同步至隔离 Dev 复核落盘产物与工具 schema。
- 原创与许可证声明：全部改动为本仓原创增量实现，复用本仓既有缝口与目录实现，未复制第三方代码或视觉资产。

## 回归验证

### Hub 缝口缺少 listItems 且 omnimux_inspiration_list 丢弃 9 个筛选参数与 views 排序

- 输入范围：包含 `type`、`tag`、`tags`、`q`、`is_favorite`、`sort`（含 `'views'`）、`page`、`page_size`、`country`、`category`、`duration_min`、`duration_max`、`views_min`、`views_max`、`traffic_type`、`posted_after`、`posted_before` 共 17 个查询键及 `AbortSignal`。
- 性质：`inspirationCatalog.listItems` 须编码全部参数、转发 `signal`、将媒体路径重写为 `/omnimux/inspiration/media/` 并返回 `{ items, total, page, page_size }`；`omnimux_inspiration_list` 须声明全部 17 个参数且 `sort.enum` 包含 `'views'`。
- 属性用例：`plugins/plugins/omnimux/src/official/inspiration.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/official/inspiration.test.js`，断言 `typeof api.listItems === 'function'` 失败（实得 `'undefined'`），断言参数覆盖失败（`missing filter param country`）。
- 恢复后通过：同一测试文件全部用例通过，退出码为 0。

### ensureLocalInspiration 拒绝无 source_url 的云端条目

- 输入范围：云端记录 `{ is_local: false, id: 'cloud_r2_1' }`（无 `source_url`），以及同时缺少 `source_url` 与 `id` 的非法记录 `{ is_local: false }`。
- 性质：有云端 `id` 无 `source_url` 时应携带 `cloud_id` 发起本地化且不伪造 `url`；两者皆缺时显式抛错。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/post-api.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-inspiration/src/client/post-api.test.js`，`{ is_local: false, id: 'cloud_r2_1' }` 抛出 `Error: 该内容尚未保存本地，且缺少原帖链接`，空记录报错文案未匹配 `/缺少原帖链接或云端标识/`。
- 恢复后通过：同一测试文件全部用例通过，退出码为 0。

### import-url 无法直接本地化无 source_url 的云端 R2 条目

- 输入范围：数字与字符串 `cloud_id`（含无 `source_url`、重复调用、缺失条目、非法遍历 `../bad`、缝口未就绪、401 `needs-omnimux`）。
- 性质：无 `source_url` 时可凭 `cloud_id` 下载并持久化 `cloud_id` 与元数据，支持 `@inspiration/<id>` 解析本地 MP4，重复调用幂等复用且不重复下载；分别返回 404、400、503、401。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/social-import.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-inspiration/src/social-import.test.js`，无 `source_url` 的 `cloud_id: 2977` 导入返回 `400 !== 200`。
- 恢复后通过：同一测试文件全部用例通过，退出码为 0。

### inspiration_search 与 inspiration_create 无法检索或按 cloud_id 本地化云端条目

- 输入范围：`inspiration_search` 在 `include_cloud: true/false`、云端筛选参数与 401 `needs-omnimux` 下的调用，以及 `inspiration_create` 仅传 `cloud_id`、重复调用及空参数调用。
- 性质：`inspiration_search` 正确透传筛选参数、关联 `local_id`、`include_cloud: false` 时跳过云端并暴露 `cloud_error`；`inspiration_create` 拒绝同时缺少 `url` 与 `cloud_id`，仅传 `cloud_id` 时可幂等本地化。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/tools.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-inspiration/src/tools.test.js`，`inspiration_create({})` 抛出 `'url is required'` 而非 `/url or cloud_id is required/`。
- 恢复后通过：同一测试文件全部用例通过，退出码为 0。

### assets_search 强制 query 且在云端分类下泄露无关本地资产

- 输入范围：本地存在 `character` 资产时，以空 `query`、`type: 'material'`、`sub_category: 'hook'`、`media_type: 'video'`、`include_cloud: true`、`limit: 5`、`offset: 0/5`、`include_facets: true` 调用 `assets_search`，以及 `include_cloud: false` 离线对照。
- 性质：非本地分类 `localAssets` 必须为空数组；`query` 非必填；返回指定分页长度与 `cloud_total`、`cloud_facets` 且翻页不重复；`include_cloud: false` 不触发云端查询。
- 属性用例：`plugins/plugins/omnimux-assets/src/tools.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-assets/src/tools.test.js`，断言 `page1.assets` 严格等于 `[]` 失败，实际返回本地角色 `{ id: 'ast_cd70ca26', name: 'Local Char', type: 'character' }`。
- 恢复后通过：同一测试文件全部用例通过，退出码为 0（其中宿主集成测试按环境缺失跳过 1 项，其余全过）。

## 旧标准变更

- `plugins/plugins/omnimux-inspiration/src/client/post-api.test.js` :: `localization never invents a source URL or a local identity`
  - 原断言：对 `{ is_local: false, id: 'cloud' }`（无 `source_url`）断言抛出匹配 `/缺少原帖链接/` 的错误。
  - 变更理由：云端灵感库大量已上架 R2 视频没有公开原帖 `source_url`，仅凭 `id`（即 `cloud_id`）必须可直接走云端目录本地化且不得伪造 `url`；只有同时缺少 `source_url` 与云端 `id` 的记录 `{ is_local: false }` 才应被拒绝。
  - 新期望证据：新增用例 `cloud records without source_url localize by cloud_id without inventing a URL` 校验只传 `cloud_id` 不伪造 `url`；改写后的 `localization never invents a source URL or a local identity` 校验 `{ is_local: false }` 拒绝并匹配 `/缺少原帖链接或云端标识/`，同时保留 502 失败透传断言；运行 `node --test plugins/plugins/omnimux-inspiration/src/client/post-api.test.js` 全部通过。
