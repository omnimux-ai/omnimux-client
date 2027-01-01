# omnimux-products

OmniMux **产品库**（P0）：一条产品是名称 + 怎么卖 + 可选主图路径引用，不是资产库第七类。

- **媒体只记 `real_path`**：不拷贝、不移动、不改原文件。保存时拒绝无效、相对、不存在、非文件或不可读路径；校验失败不改变商品。已保存的文件后来消失时，该素材不显示
- **删除与恢复**：删除产品时将记录、托管媒体与选题关联一起移到回收站。外部原文件继续保留。存在关键词或选题时，回收站未确认接收会阻止删除。
- **导入边界**覆盖页面、跳转、商品图片与数字产品双端首屏截图。HTTP 只用 80 端口，HTTPS 只用 443 端口；禁止内嵌凭据、裸私网/环回/元数据地址、单标签内网名与常见内网后缀。主动链接导入可继承宿主已发布的 `http:`/`https:` 系统代理（环回绕过、拒收 SOCKS 槽位且不跨协议误回退、`Proxy-Authorization` 仅发往代理）；透明 TUN / Fake-IP（规范 IPv4 `198.18.0.0/15`）仅对非 IP 多段公网域名的 `https:`/`wss:`（端口 443，强制公网 CA 证书校验与 SNI）放行，明文 `http:`、`https:` → `http:` 降级跳转与混合私有 DNS 应答继续拒绝，TikTok Shop 图床继续维持 `isTikTokShopCdnHost` 窄白名单。正文按解压后的字节数限制，Hub 阅读结果最多 2 MiB。图片按位图文件头识别格式，拒绝 SVG 和无法识别的内容。图片和网页截图写入前检查存储目录及上级路径，拒绝重定向目录。
- **链接导入**：二级表单页左栏顶部粘贴商品落地页，`POST /omnimux/products/import-from-link` 与 Agent 工具 `products_import_from_link`（默认 `mode="draft"`，支持 `create`/`update` 与 `id` 重试已失败记录）共用 `importProductFromUrl` 从页面结构化数据和正文回填草稿（本机充足静态 HTML 优先放行，薄壳 SPA/拦截页才等待带超时上限与取消透传的云端阅读器；实物商品图与大模型分析并行并发下载；请求携带 `Accept: application/x-ndjson` 时按 `stage`/`patch`/`done`/`error` 逐阶段流式回填）。失败响应在保留既有 HTTP 状态码与 `error` 字段的同时附带机器可读 `reason`（如 `proxy-blocked`、`site-blocked`、`timeout`、`network-unreachable`、`cloud-unavailable`），供产品库与商品选择器展示可执行提示。配置可用时，Hub 的 `headlessSkill` 调用内置分析技能：数字商品先以 `products-digital-basics`（`reasoning: 'minimal'`）快速提取基础字段，再由 `products-brand-strategy` 并行补全六维品牌战略；实物商品以 `products-physical-import`（`reasoning: 'minimal'`）提取卖点、价格、SKU 等字段。智能分析不可用但仍能回填时，表单提示已按网页信息回填。响应数据的 `analysis.reason` 记录降级原因。该 POST 仅限本机，用户确认保存后才写库
- **二级表单页**：添加/编辑产品是同 Tab 内的整屏子视图（`position:absolute; inset:0`），不是弹窗：顶部常驻返回栏与面包屑，底部常驻动作条，中间双栏（左：解析 / 基础信息 / 商业化 / 品牌战略；右：双端首屏截图 / 分类标签 / 素材列表）。有未保存修改时，返回、取消与 Esc 会先弹三选一确认（继续编辑 / 放弃修改 / 保存并返回）；未修改则直接返回列表
- **脏数据指纹**：`useProductFormState` 用 canonical 指纹比对初始快照，字段域与 `buildPayload` 严格对齐（数字产品不比对价格/SKU/促销，实体产品不比对隐藏战略），纯 UI 状态（标签草稿、面板展开）不参与判定
- **草稿截图只读预览**：创建态下截图已写盘但产品记录还不存在，走 `GET /omnimux/products/draft-media/{id}`（内存登记表，TTL 15 分钟、容量 200，只放行本插件媒体目录内的文件）
- **引用**：`@产品/{name}`
- **Agent 工具**：`products_list` / `products_search`（支持 `kind`/`status` 筛选并返回紧凑战略摘要）/ `products_get`（含完整 `brand_strategy` 与脱敏 `missing_media` 诊断）/ `products_read_media` / `products_import_from_link`（默认 `mode="draft"`，支持 `create`/`update`/重试失败导入）/ `products_create`（显示名称 1–40 字符且不含 `/`；拒绝未知战略模块键）/ `products_update`（支持 `@产品/{name}`、战略按模块合并、增量 `add_media`/`remove_media_ids` 及 `cover_index` 换封面）/ `products_delete`（需 `confirm: true`）
- **UI 挂载**：本插件不独立声明 `dsh.client` bundle，客户端入口 `src/client/ui.js`（`./ui`）由 `omnimux-assets` 在资产中心产品库视图中挂载（对应 `products` Tab）

## 关键词与选题

从产品卡片的独立入口查看关键词和选题历史。卡片主体仍编辑产品。关键词关联具体选题，使用数与采纳数按选题去重。归档只影响日常推荐，历史关联保留。改名、删除和恢复按产品标识处理，同名新建不继承原记录。

页面和 Agent 共用主题服务。__GET /omnimux/products/:id/topics__ 返回产品的关键词和选题快照，__POST__ 通过 action 选择操作。Agent 调用 __products_topics__，id 可以使用产品引用。

| action | 输入与行为 |
| --- | --- |
| list / get | 默认返回近期摘要，按 offset 翻页，可筛 keywordId、adopted 和 archived。用 topicId 获取详情。选题的 sources 保留当次引用的 keywordId 与 url，复用已有词时不改词条的初始来源。 |
| keyword | term 添加词条。修改或归档同时传 keywordId 和 expectedRevision，避免覆盖新版本。 |
| generate | brief 描述目标，count 为 1 到 5，offline 限定不搜索。页面重试沿用原 requestId。对话只在完整展示按原顺序编号的标题且正常结束后记录。若列表回报未保存，可省略 brief 在原会话重试保存。 |
| research | 只查询公开资料，返回摘要和来源，不修改产品记录。 |
| adopt | topicId 和 adopted 表示决定。页面提交修订号和请求标识。对话由宿主核对实际用户消息、选题回执和已展示顺序。试写、复制和发布都不构成采纳。 |

内置选题技能使用 GPT-6.3 Astra，每次调用核实上游回执。日常策划参考产品、关键词和历史，只将是否需要搜索的决定传给下一步。独立拟词步骤仅接收当前任务说明与日期，不读产品档案或历史会话。任务说明应写要查的公开方向，避免粘贴内部信息。

宿主仅将经过筛查的短查询发送到 DeepSeek 官方搜索。检查会拒绝产品名、历史题名、资料原文片段和疑似标识符，不能判定所有短词和改写内容是否公开。研究摘要中的引用编号须能对应本次返回的来源。指定能力不可用、来源无效或模型不匹配时明确报错。

## 安装与验证

日常进 App：

```sh
cd <omnimux-client 检出目录>/app
corepack yarn omnimux:sync omnimux-products omnimux-assets
corepack yarn omnimux:restart dev
```

开发：

```sh
pnpm test # node --test src/*.test.js src/client-form-subscreen.test.js src/client/*.test.js tests/e2e/*.spec.js
```

## 数据位置

全部落 `$DSH_HOME || ~/.dsh` → `omnimux/products/`（本插件唯一可写区；目录 `0700`、JSON `0600`）：

```text
omnimux/products/
├── library.json     # 产品档案与列表版本
└── topics/<product-id>.json  # 关键词、批次、选题和采纳决定
```

## 内置技能

- `skills/products-brand-strategy/SKILL.md`
- `skills/products-digital-basics/SKILL.md`
- `skills/products-physical-import/SKILL.md`
- `skills/products-topics/SKILL.md`
