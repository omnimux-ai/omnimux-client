# omnimux-inspiration

灵感插件提供帖子阅读、按对象分析和创作参考整理。页面只调用 Host 的 `/omnimux/inspiration`、`/omnimux/inspiration/local` 及对应媒体路由；账户、凭据和模型请求由执行中枢提供，业务插件不直接访问提供方。

安装：

```sh
dsh plugin --profile omnimux add ./plugins/plugins/omnimux-inspiration
```

安装后重启宿主，从侧栏打开灵感。登录由执行中枢的个人资料入口处理。插件边界与规范见[插件规则](../../AGENTS.md)。

## 内容卡片

灵感库（爆款趋势与灵感库）与合集详情采用共享组件包 `dsh-ui-kit/social-card` 的六原型语义卡片与自然列流瀑布流（`MasonryGrid`）：按上游真实数据结构区分 X/Substack 长文章（`article`）、推特等短帖/图文帖（`social-post`）、TikTok/Reels/Shorts 竖屏短视频（`short-video`）、Instagram/小红书单图或多图组（`photo-feed`）、YouTube/B 站横屏视频（`landscape-video`）与普通网页链接卡片（`web-link`），不伪造或推导不存在的播放量或爆款倍数字段；列表模式继续提供紧凑列表浏览。

每张卡片通过卡片右上角 `⋯` 与右键上下文菜单共享同一套宿主原生 `Menu` 动作集合，按当前记录归属展示收藏星标、分享公共链接、打开详情、在右侧栏打开、添加到对话、AI 解构灵感、打开原始链接、复制链接地址、立即复刻、添加到合集（含新建合集子菜单）或移出合集、以及删除（二次确认并将本地记录与媒体移入废纸篓）。本地卡片内置多选框、星标Pin与导入微光动效；导入失败或部分未完成收敛为右上角状态图标并附原因提示。账号监控按独立浏览队列设计，保留既有排版不受影响。

## 本地灵感合集

合集整理仅在“灵感库”作用于本地记录。独立卡片拖到另一张卡片或已有合集后，经确认才合并；也可从菜单“合并为合集”选择目标。新建时可修改默认名称，名称去首尾空白、1至20字且不重复；重命名保留成员顺序。一条灵感最多属于一个合集，归组后不在根层重复显示。

合集使用尺寸固定的横版卡片，按加入顺序展示1至3列封面；超过三项仅在第三列叠加剩余数量。名称区只显示文件夹图标、名称和更多操作，不显示条数；弹窗预览与合集内标题同样不显示条数。

点击合集在原内容区查看成员并返回。合集详情页头提供返回、加入会话与重命名，滚动时吸附在工具栏下方；成员卡按封面优先排列（封面 4:5、标题两行、平台/时长/加入时间一行），导入失败或 AI 拆解失败只在卡片上显示状态胶囊，具体原因在详情中查看。移出只解除归属，灵感回到根层；创建、加入、改名和移出支持最近操作撤销，过期或后续冲突会明确提示。合集关系保存在现有本地库，刷新或重开后保留；导入、编辑、分析及重新导入保留归属，真实删除清理成员引用，空合集保留。

悬停在合集卡上（或键盘聚焦操作按钮）时，封面底部显示「查看」与「加入会话」。查看进入合集内容；加入会话会打开当前会话栏，并把带来源标注的合集名称、合集 ID、成员条数与成员清单整理为一个 Markdown 文件（`{合集名}-灵感库合集.md`），通过官方 composer 的原生附件轨挂到当前输入框（与图片附件并排），由用户自己提问并提交。输入框正文不会被写入或覆盖；同一合集重复点击不会重复添加，已存在时提示「该合集附件已在输入框中」。该操作不发送消息、不改动合集数据；合集为空、成员读取失败、没有活动会话或原生附件能力不可用时给出明确提示。

## 帖子阅读与按对象分析

- 正文与媒体分开阅读，保留完整原文、作者和来源；原文可以复制，正文译文独立保存，不以生成的分镜台词代替原文。
- 图片、图组、视频与混合帖按原顺序选择素材；图片支持完整查看与放大，视频保持独立播放。
- 分析对象是整帖、正文或具体一项媒体；方向可选内容、表达、创作。整帖提交完整正文和全部已保存附件，不能只分析首视频便称为整帖完成。
- 每个对象独立保存结果、输入指纹、来源、模型和状态。原文或素材改变后，旧结果不能直接用于当前对象。
- 只有真实工具返回有效结果才记为完成；缺素材标记部分未完成，取消或失败保留原因并允许重试，不生成固定带货模板冒充分析。历史来源未知的结果与新模型结果分开显示。

正文翻译只读取保存的原文，写入 `body_translation` 并绑定原文指纹；旧脚本翻译仍保留在 `script_translation`。推特新导入的标题和正文在解析源解码一层实体，已有库记录不会自动批量改写。

## 保存草稿与用于创作

可选择正文、具体图片或视频、当前有效的分析思路作为参考，并注明借鉴用途。自动草稿随参考变化更新；手工编辑的草稿保留，关闭后可恢复。

选视频时必须明确起止时间。服务端从记录内素材解析路径，核验时长和媒体后生成实际片段；选图片则准备所选图片。客户端不能提供任意本机路径，准备过程不改动原始素材。

“用于创作”先保存草稿、准备所选文件及来源说明，再通过现有新会话与附件能力带入。附件与草稿须核对一致；来源、片段或草稿变化、文件准备失败、附件未全部接收时，不宣称交接完成。不自动发送消息或触发生成，正文和图片不默认进入商品替换模板。

## 本地接口与记录

以下路径都位于 `/omnimux/inspiration/local/:id/`：

| 路径 | 请求与行为 |
| --- | --- |
| `analyze` | POST `{ scope: 'post' \| 'body' \| 'media', media_index?, directions? }`；方向为 `content`、`expression`、`creative`。无范围的旧请求兼容首视频分析。 |
| `translate` | POST `{ scope: 'body', lang }` 翻译原文；不带此范围时保留旧脚本翻译行为。 |
| `creation-draft` | POST `{ draft }` 保存领域草稿，不开启会话或生成媒体。 |
| `creation-reference` | POST `{ draft }` 准备来源说明及实际选中的图片、视频片段，返回已保存参考编号。 |
| `creation-attachments` | POST `{ sessionId, reference_id }` 将已准备、仍有效的参考物化到目标会话；不接收客户端指定的文件路径。 |

`analysis_results` 以 `post`、`body`、`media:<原索引>` 寻址。条目保留范围、方向、输入指纹、`running` / `done` / `failed` / `partial`、`live` / `legacy_unknown`、模型、结果、错误和时间。`live` 是执行结果来源字段，不能用离线测试返回的同名字段替代真实模型验收。

本地帖子、译文和草稿保存于 `<DSH_HOME>/omnimux/inspirations/`。分析失败不删除已导入素材；替换、删除及失败清理处理记录所属文件，保留用户手工草稿的边界由领域存储负责。

## 导入外发与关闭方式

社媒导入使用执行中枢的 `omnimux_social_data`，支持微信视频号（`weixin.qq.com/sph/<code>`）、抖音、小红书、快手、哔哩哔哩、TikTok、Instagram、YouTube 与 X（含分享文案中内嵌链接提取），并按平台经研究视频接口或社交数据中继解析公开内容与签名媒体代理。推特优先读取官方公开嵌入数据，包含正文、图片和视频；其他平台使用配置的云端解析。未取得内容时，现有公开备用来源可能接收正在导入的帖子链接：

| 主机 | 用途 |
| --- | --- |
| `www.tikwm.com` | TikTok 视频直链解析 |
| `www.tiktok.com` | TikTok oEmbed 标题与封面 |
| `www.youtube.com` | YouTube oEmbed 标题与封面 |
| `cdn.syndication.twimg.com` | 官方推特嵌入数据（含长文章、全量长帖与作者头像），归执行中枢管理 |
| `publish.twitter.com` | 推特末级 oEmbed，仅作者与正文 |
| 目标公开网页 | 未命中特定社媒平台时安全抓取公开 OpenGraph/meta 与站点图标，受 SSRF 规则约束 |

这些公开解析只发送帖子链接和浏览器标识，不发送凭据或灵感库内容。备用解析总预算为 10 秒，单次请求上限为 8 秒。设置以下本地开关可关闭公开元数据读取，包括执行中枢的推特公开来源；此时只依赖云端解析：

```sh
OMNIMUX_INSPIRATION_SOCIAL_FALLBACK=off
```

媒体下载单独校验目标及每次重定向，只接受公开 `http(s)` 地址，拒绝本地、私有、链路本地地址以及 `.local`、`.internal` 和 `file:`。每份文件限时 60 秒、限量 512 MB。

附件逐项下载并按原顺序保存；真实照片全部保存后可记为就绪，仅正文备用结果仍标记降级。任何必要附件失败都会使该次导入失败并清理本次文件。

## Agent 工具（12 个）

完整契约见 [插件 Agent 工具契约清单](../../docs/contracts/plugin-agent-tools-inventory.md#34-omnimux-inspiration灵感社区)：

- 灵感库 CRUD 与检索：`inspiration_search`、`inspiration_get`、`inspiration_create`、`inspiration_update`、`inspiration_delete`（需 `confirm: true`）、`inspiration_favorite`
- 对标账号工作台：`inspiration_rival_accounts`、`inspiration_rival_posts`、`inspiration_rival_post`、`inspiration_rival_posts_add_to_session`、`inspiration_rival_to_inspiration`、`inspiration_rival_refresh`

## 云端灵感检索与按 `cloud_id` 本地化

- `inspiration_search` 支持 `include_cloud`、`category`、`country`、`sort`（含 `views`）、`traffic_type`、`views_min`、`duration_max` 并关联 `local_id`；上游未登录等错误通过 `cloud_error` 显式透传（不静默吞没）。
- 对于无公开原帖 `source_url` 的云端 R2 条目，`inspiration_create`、`/import-url` 与前端 `ensureLocalInspiration` 均支持仅凭 `cloud_id` 幂等下载并持久化，随后经 `@inspiration/<id>` 解析到本地文件供 `video_analyze`、`video_process` 或 `clip_edit` 消费；同时传入 `url` 与 `cloud_id` 时保留原有非鉴权回退语义。

## 账号监控

当同宿主存在已启用且就绪的 `omnimux-social` 插件（`ctx.get('omnimuxSocial')` 就绪）时，账号监控与单帖导入优先通过社媒运营插件的隔离浏览器只读采集接口获取 TikTok、X、YouTube、Instagram、抖音与小红书公开资料及作品，不消耗云端日额度；若 `omnimux-social` 未加载或不可用，则自动平滑回退到执行中枢 `omnimux_social_data` 与公开元数据解析。

Host 启动时会恢复失去执行者的账号监控记录。仅手动刷新账号可从错误态重试，自动刷新账号按已有计划或退避后再采集。启动恢复本身不发起采集或扣除额度。[账号调度器](src/rival/rival-refresh.js)

## 验证边界

本次帖子详情改动具有离线检查及隔离浏览器链路证据；隔离浏览器中的模型与正式会话附件依赖桩不构成真实模型调用或完整 App 宿主验收。真实模型输出质量、当前账户模型配置和完整宿主中的交接仍未在本任务验收，能力等级不提升。当前状态见[插件工作区说明](../../README.md#工程结构与能力状态)，验收规则见[插件验证规范](../../AGENTS.md#verification)。
