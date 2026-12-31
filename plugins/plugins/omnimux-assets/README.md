# omnimux-assets

OmniMux **创作资产库**（v0.2）：一条资产是有名字、类型、描述、可选素材路径的创作对象，不是文件夹挂载。

- **本地分类与云端对齐**：内置分类实时对齐云端目录（离线兜底 12 类：角色 / 场景 / 道具 / 特效素材 / 风格 / 声音 / 服饰 / 姿势 / 配饰 / 家具 / 动物 / 灯光），末尾附「提示词」（内部 ID `knowledge`，零迁移兼容存量复刻配方）与用户自定义分类（`cat_*`，支持新增 / 重命名 / 删除；删除仅将资产重归 `custom`「未分类」，不删资产或文件）。
- **素材物化（2026-08-30）**：导入 copy 进 `$DSH_HOME/omnimux/assets/data/files/<id>/`。用户原文件不删、不改名。删资产记录可回收受管副本。安全边界详见 [插件安全边界契约](../../docs/contracts/plugin-security-boundaries.md)。
- **手动入库**时，创建和替换文件均须使用本次选择器或桌面拖放选中的文件。选择限用一次，15 分钟后需重选。文件夹按选择范围逐项检查，含符号链接、硬链接文件或受保护文件时拒绝整批。仅修改描述或创建空资产无需选文件。画布媒体由 Workflow 核对项目和资产登记，生成物按已登记的 ID 提升。
- **入口**：侧栏「资产库」→ 一级页「+ 添加资产」弹窗。本轮不做导入资产包
- **产物**：`assets_upload` 仍写入自有 artifacts 区；一级页不再作为主视图

一级页入口：侧栏「资产库」行（新会话下方）。页面通过 `registerNativeWorkbenchTab` 注册到 DSH 原生 `sidebarRightTabs`（`omnimux-assets:library`「资产库」与 `ASSET_HUB_TAB_ID`「素材工作台」两个工作台页签），顶栏 chrome `12px 20px 12px`。

## 对外 Seam：`ctx.get('assetLibrary')` 与 `ctx.get('assetImportSources')`

领域插件写入与读取资产库的唯一合法通道，持有与页面同一个活跃 `LibraryStore` 实例（完整方法见 `src/index.js`）：

| 方法 | 语义 |
|---|---|
| `getAsset(id)` | 读取单条资产视图 |
| `listAssets(filter)` | 列出资产（支持过滤） |
| `resolveLocalVideo(ref)` | 解析本地视频引用路径 |
| `resolveCloudMedia(id, which?, variant?, revision?)` | 等待网关缓存就绪后解析公共/云端素材媒体引用 |
| `readTextFile(assetId, fileId, subPath)` | 读取受管文本文档 |
| `writeTextFile(assetId, fileId, subPath, { content, expectedEtag })` | 带 `expectedEtag` 乐观锁写入受管文本文档（不透传 `force`） |
| `ingestDownloadedImage(input)` | 浏览器抓取的图片字节入库（既有，行为未变） |
| `saveTypedAsset({ name, type, description, tags, files, source })` | 新建一条带分类的资产；`files` 为本地绝对路径数组，首项即封面 |
| `attachFiles({ assetId, files, targetFileId? })` | **追加**文件引用，不改封面；可选目标必须是本资产已受管目录编号，文件写入原目录、不新增根引用。同名同内容幂等，异内容明确冲突，真实祖先外跳拒绝 |
| `findBySource(source, opts?)` | 按 `source` 幂等查询，返回资产或 `null` |

`update()` 仍保持「整组替换 files」语义不变；需要后续追加请用 `attachFiles`（或 store 的 `appendFiles`），
否则既有引用会被重拷、封面会被重置。`saveTypedAsset` / `attachFiles` 会发同一条
`omnimux:assets:changed` 事件（op 分别为 `create` / `update`）。

Workflow 使用 Host 的 `assetImportSources`（`ctx.provide('assetImportSources', importSources)`）记录文件选择并在导入前核对身份。画布转存通过 `workflowAssetSources` 核对登记媒体，不能消费其他入口的选择。

当前消费方：`omnimux-workflow`（画布转存）、`omnimux-influencer`（形象建档与多视角目录归档，接替已退役的 `omnimux-avatar`）、`omnimux-browser`（`ingestDownloadedImage`）、`omnimux-clip` 与 `omnimux-video`（素材与配方解析）。

## 安装与验证

日常进 App：

```sh
cd <omnimux-client 检出目录>/app
corepack yarn omnimux:sync --isolated --wait omnimux-assets
corepack yarn omnimux:restart dev --wait
```

开发：

```sh
npm test                # node --test src/*.test.js src/client/*.test.js
npm run build           # esbuild → lib/client.js（ModuleLoader 包裹，ID = omnimux-assets）
npm run build:cloud-catalog   # 重扫本地素材库 → cloud-catalog/ 静态分片清单
```

## 云端素材中心（cloud tab）

「公共」标签从资产 Host 读取目录。Host 缓存 Gateway 快照，并提供 `manifest.json` 和
`{category}[/{sub_category}]/page-NNNN.json`，页面按需读取，每页 24 条。每次打开或整页重载时换序，
翻页、切换分类或重试沿用种子与目录版本。Host 优先从托管快照排序。没有快照时，Host 按同样的种子协议重排随包目录，
每个逻辑页最多异步读取三个原始分片，保留短尾和完整素材字段。角色维度先筛选再排序。搜索和省略
`shuffle_seed` 的调用沿用原顺序。

随包目录 `cloud-catalog/`（随插件提交，`package.json` 的 `files` 已列入）当前共包含 **6,375 条**内置项（在线目录运行时优先从 Gateway 快照同步），以 `cloud-catalog/manifest.json` 为准：

| 一级分类 | 内置条数 |
| --- | :---: |
| 角色 `character` | 423 |
| 场景 `scene` | 3,396 |
| 道具 `prop` | 940 |
| 素材 `material` | 848 |
| 风格 `style` | 151 |
| 声音 `audio` | 617 |

角色数字人支持 **10 维精准筛选**（类型、地区、性别、年龄、体型、姓名、行业、场景、姿势、服装风格），其中「地区 / Region」由 `#1103` 新增。目录分片与结构由 `npm run build:cloud-catalog` 生成，具体子分类与条数直接读取 `cloud-catalog/manifest.json`，本页不再重复维护易过期的静态子分类明细表。

### 随包目录早期分类演进说明（历史构建注记，条数以 `manifest.json` 为准）

- **场景按画面里的地方分，不按采集批次分**。旧的两个架子（`ambience` 场景氛围 14 / `environment` 实景环境
  125）说的是「怎么收来的」，14 条氛围视频和 125 条 Loomi 实景本来是同一类东西——可拍摄的环境。两个批次标签
  已废除，`ambience` / `environment` 不再出现在清单里。
- **素材彻底废除表情包**（`meme` 161 条已删除）。gpt-image-2 的 161 张专业生图按其原生 `category` 落到四个架子：
  `graphic-design` / `illustration` / `anime` / `concept-art`（后者的 5 个题材类合并：photography / creative /
  architecture / ecommerce / cultural）。其余五个素材架子不变。
- **风格按视觉流派分，不按交付格式分**。旧的「生图预设 / 视频调性」只说这是图还是视频。`image-preset` 已废除，
  六派为：真人影视 / 2D 动漫 / 3D 动画 / 胶片摄影 / 国风传统 / 调性氛围。落架规则 = 数据源自带的分类 → 逐条补正表
  （`STYLE_SHELF_OVERRIDES`，例如「新中式水墨」按作品补到国风传统）→ 兜底调性氛围。

场景的逐条落架写在 `SCENE_SHELF_BY_ID`：60 条 Loomi 视频的标题只有摄影师昵称、没有画面信息，少量图片的标题也与
画面不符（`mat-living-room` 的画面是一条荒漠公路），所以 139 条逐条按画面复核，判定结果以一张表固化，未收录的新
素材再走标题关键词兜底（`SCENE_SHELF_RULES`）。

## Loomi 素材库的归类映射

`gxgen-data/inspiration-library/loomi/` 是一份离线快照：632 条素材（图片 333 + 视频 299），媒体文件已
全部下载到同级 `media/`。它是唯一一个「一个源喂三个大类」的数据源，所以下面的映射表在代码里叫
`LOOMI_SHELVES`，**源分类名与落地二级分类名是两个字段**（`sourceClass` / `subCategory`）：

| 源分类 | 条数 | 落地大类 | 落地二级分类 | 中文 / 英文 |
| --- | --- | --- | --- | --- |
| `prop` | 125 | 道具 | `object` | 实物道具 / Props & Objects |
| `scene` | 125 | 场景 | 逐条判定（`SCENE_SHELF_BY_ID`） | 自然山水 / 生活室内 / 城市街景 / 出行车载 / 极境奇观 / 商务办公 |
| `pet` | 127 | 素材 | `pet` | 萌宠动物 / Pets & Animals |
| `clothing` | 128 | 素材 | `clothing` | 服饰穿搭 / Fashion & Outfits |
| `portrait` | 127 | 素材 | `portrait` | 人像写真 / Portraits |

**不要直接把源分类名当二级分类名用**：源站把 `prop` 和 `scene` 各当一个独立大类，而本清单里 `prop` 是
一级大类的 id，`scene` 是大类 id 而二级架子按画面判定。早期实现按二级分类名去匹配源分类，结果
道具与场景两个大类一条都收不到（构建日志会显示 `prop 0 rows`）；匹配必须走 `sourceClass`。`scene` 是唯一
按「行」而不是按「源文件夹」落架的源分类，它在 `LOOMI_SHELVES` 里带的是 `resolveShelf` 而不是 `subCategory`。

每行还带 `meta.source_id` / `source_category` / `provider` / `creator` / `license` /
`attribution_required` / `source_url`，源站署名信息完整保留；标签固定三枚（源分类 + 媒体类型 + 图库），
媒体类型随行而非随架子，所以同一架子下视频行标「视频」、图片行标「图片」。

早期初始构建时（历史口径），角色仅含 Pippit 329 套实景数字人（女性 185 + 男性 144 + 生活居家 254 + 职场商务 43，因 `sub_categories` 多维归属合计大于 329）；当前随包 `cloud-catalog/manifest.json` 已扩展至 **423 条角色**与 **617 条声音**（总计 **6,375 条**，各子分类实时计数以 `manifest.json` 为准）。名字里读不出性别或场景线索的行不会被猜进任何一个架子，只出现在「全部」。Loomi 的 632 条不进角色。

一级栏最左是跨六个分类的「全部」，默认选中，它自己不展开二级栏；其余大类按数据开二级栏：清单里有非空
子分类就展开（角色 / 场景 / 道具 / 素材 / 风格 / 声音），首个 Tab 固定是「全部」并带该大类总数。

生成脚本 `scripts/build-cloud-assets-catalog.mjs`：

- 必须用 `--assets-root=<OPC 资产库根目录>` 指定扫描根（无默认值，缺省即报错退出）；`--out=` 换输出、`--dry-run` 只统计
- 每个数据源都可缺失：缺源只让该分类变空，不会让整次构建失败
- 灵感社区是独立系统，按目录名跳过；只有专业生图画廊与 Loomi 两处按精确路径读它的素材
- 素材路径写 `file:<相对 assets-root 的路径>`；同时有本地副本与可公开访问的远端地址时，远端地址存进
  `meta.source_media_url`，换机器仍可播放。Loomi 的媒体已全部落盘，所以本地 `file:` 优先，远端只作兜底；
  某条源文件缺失时该行自动退回远端地址，不会写出打不开的定位符
- 角色只收 `gxgen-data/character-library/pippit-local-avatars-source/` 的实景数字人；`素材库/AI 网红/` 一类的
  零散图片不进清单，提示词（内部类型 ID `knowledge`，本地资产类型）也没有云端分类；风格只收三个策展预设文件 + `element-library/视频风格/`
  的模式预设，每条都带 `meta.prompt_text`；音效只收 `素材库/音频/音效/` 下的真实转场音效
- `asset://<scope>/...` 协议白名单仅允许 12 个内置云端分类、`knowledge`、`custom`、`artifact`、`workspace`、`tmp` 与 `cat_*` 自定义分类；网关后续新增的未知分类 ID 仍可通过资产 ID/handle 或 `@<分类名>/` 引用解析
- `all/` 分片与分类分片同一次构建产出，行按导航顺序拼接，所以「全部」的分页与各大类不会互相漂移

Host 侧由 `src/cloud-catalog.js`、`src/gateway-catalog.js` 和 `src/http-routes.js` 提供同一目录视图。

| 路由 | 作用 |
| --- | --- |
| `GET /omnimux/assets/cloud/manifest` | 返回当前版本、分类和分页数量 |
| `GET /omnimux/assets/cloud/{category}[/{sub}]/page-NNNN.json` | 读取指定分片，支持 `all` 和 `?version=`，版本变化时返回 409 |
| `GET /omnimux/assets/cloud/index` | 返回当前版本的完整索引 |
| `GET /omnimux/assets/cloud/search?q=&category=&sub_category=` | 在同一索引检索，`category=all` 匹配全部行 |
| `GET /omnimux/assets/cloud/filter?dims=&limit=&offset=` | 按多维标签（如 `dims=1female`）筛选并分页 |
| `GET /omnimux/assets/cloud/resolve` | 解析托管公共素材修订、变体与用途授权 |
| `GET /omnimux/assets/cloud/style-prompt` | 获取指定风格条目的提示词 |
| `GET /omnimux/assets/cloud/share` | 查询或校验公共素材分享元数据 |
| `GET /omnimux/assets/cloud/media?id=&which=media\|cover` | 按素材 ID 查找预览，支持选择 `variant` 和校验 `revision` |
| `POST /omnimux/assets/cloud/save` | 按 ID、可选 `variant` 和 `revision` 保存副本 |

### 目录同步与离线缓存

Host 从 Gateway 的 `/api/assets/v1/snapshot?surface=desktop` 读取完整目录。Host 配置 `catalogGatewayUrl` 优先于 `OMNIMUX_SITE_URL` 和默认官网。启动时异步读取本机持久缓存，后台发起首次检查，此后每两分钟按 ETag 请求更新。成功验证完整版本并原子写入缓存文件后，分片、检索、筛选、媒体与收藏切换到同一版本。首次启用且没有有效的已发布快照时展示随包目录。已有缓存时，断网、无效数据和网关只提供种子包都保留最后一个有效快照。故障日志记录脱敏原因和 HTTP 状态。启用新的共享视图时，前端应使用默认 Host 元数据路由。旧前端的静态远程来源覆盖仍可用于旧部署。

托管素材的预览、收藏与社媒引用分别检查用途。收藏与社媒引用先向网关解析选中的素材 ID、修订和变体，再使用获授权的媒体。离线时可以查询缓存的目录和已有的本地副本，新的托管素材下载需要网关授权。撤销后移出目录，既有本地收藏仍可打开。网关引用用 HTTPS，Host 下载逐跳校验公网地址并限制响应大小。已核验官方音色按原用途试听。

### 收藏到本地与定位跳转

- **入口与持久化同步**：公共单行流、瀑布流与预览弹窗统一提供「收藏到本地」星标操作，与本地资产 `source: cloud:<id>` 持久化状态实时同步（重开或刷新保持已收藏；本地删除后解锁可再次收藏；官方试听音色仅支持试听，不提供收藏并由后端拒绝保存）。
- **本地库分类映射**：收藏云端素材时原样保留其云端分类 ID（`character`、`scene`、`prop`、`material`、`style`、`audio`、`costume`、`pose`、`accessory`、`furniture`、`animal`、`lighting` 及后续网关新增分类），缺失或非法的类别兜底归入 `custom`（未分类）。
- **名称消毒**：`cloudCatalog.saveToLocal` 默认使用 `sanitizePromotedAssetName` 去除斜杠并裁剪至 40 UTF-16 字符内，重名追加 `(2)` 时截断词干，防止长标题或含 `/` 条目写入本地时触发 `name-invalid`。
- **顶部 Toast 与跨页定位**：保存成功后通过 Portal 在页面顶部弹出通知条（4.5s 自动收起，鼠标悬停或键盘聚焦暂停倒计时），附带可点击「查看」动作；点击「查看」关闭提示与弹窗、清空搜索词、切换到「本地」标签与目标分类，并滚动居中定位目标卡片或列表行，高亮显示 2.4s。

## 数据位置

全部落 `$DSH_HOME || ~/.dsh` → `omnimux/assets/`（本插件唯一可写区；目录 `0700`、JSON `0600`）：

```
omnimux/assets/
├── library.json           # schema 2：assets[] + revision；files[] 记仓内相对路径
├── mappings.json          # v0.1 遗留；启动时一次性迁成 custom 资产
├── data/files/<assetId>/  # 全局受管物理副本（2026-08-30）
├── artifacts.json         # 产物索引（一级页隐藏）
├── scans/<mapping_id>.json
└── artifacts/<aa>/<sha256>.<ext>
```

用户桌面原文件留在原地。删除资产删 `library.json` 行并回收 `data/files/<id>/`。

## 只读红线

- 对用户桌面原路径只读；禁止 rename / unlink 原文件。**允许** copy 进 `data/files/`
- 删除资产永不触碰用户原文件；可删受管副本；UI 确认文案写明
- 仓内副本缺失且无法惰性迁移时，不进入 API visible files
- 不 import hub 任何内部模块
- POST 路由一律过 loopback 写校验

## 响应密钥保护

资产 HTTP JSON 只序列化一次，并按该序列化输出检查键名和字符串值。含大小写敏感
`access_token` 的内容一律拒绝；`sk-` 后跟 ASCII 字母数字时，只有前一字符是 ASCII
字母数字才视为普通词内文本。因此 `Task-owned`、`risk-taking` 可正常返回，而下划线、
中文或空白后的 token 前缀会固定返回 500 `{ error: 'refused to emit a secret' }`。

## Agent tools

本插件共注册 9 个 Agent 工具，完整契约见 [插件 Agent 工具契约清单](../../docs/contracts/plugin-agent-tools-inventory.md)：

- `assets_list`：列出全部或按类目过滤本地资产（优先 `scope=assets`，兼容旧 `mappings` / `mapping_files` / `artifacts`）
- `assets_search`：检索本地与云端资产（`query` 可省略以支持空词浏览）；支持 `include_cloud`、`sub_category`、`media_type`、`limit`、`offset`、`include_facets` 并返回 `cloud_total` / `cloud_facets`。查询已知本地/云端同步分类时会同时检索本地与云端并透传 `cloud_error`（例如未登录时的 `needs-omnimux`）
- `assets_cloud_save`：按公共素材 ID、可选修订和变体核验用途权限并保存至本地库（默认保留云端原分类）
- `assets_get`：按 id 或 handle 取一条资产详情与当前可见文件
- `assets_create`：新建本地创作资产
- `assets_update`：更新本地资产元数据与文件引用
- `assets_manage_categories`：列出本地全部分类或新增、重命名、删除用户自定义分类（删除需 `confirm=true`，仅将已有资产重归未分类）
- `assets_delete`：删除本地资产记录（受引用守卫保护，永不删除用户原文件）
- `assets_upload`：上报产物到自有 artifacts 目录；不会自动变成某类资产

引用句：`@角色/林晓`

## 已知限制（v0.2）

- OmniMux 桌面端从当前主窗口打开文件和文件夹选择器。纯 Web 入口由 Host 的 `nativeFilePicker` 提供，支持 macOS Host。
- 添加素材支持多选文件 / 多选文件夹；文件夹只记一条目录引用，详情里一层一层进，不拍平子孙文件
- 本地资产卡片封面本轮用类型占位，真实缩略图 / 视频首帧是 P1
- 无 FSEvents；靠 5s revision 轮询
- 导入 / 导出资产包本轮不做
- 云端清单是**构建期快照**：本地素材库变了要重跑 `npm run build:cloud-catalog`
- 509 款火山引擎官方音色只有描述、没有试听样本，卡片不显示试听按钮
- 云端音频试听一次只放一条（换卡或切分类会停掉上一条）
- 云端卡片没有「加入对话」，本地资产才有
