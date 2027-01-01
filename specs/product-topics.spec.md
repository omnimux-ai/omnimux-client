# 按产品管理关键词、选题历史与采纳

## 假设

产品卡片目前直接进入编辑。新增独立入口能在不改变档案编辑、勾选和加入对话的情况下回看既往选题。按具体选题关联关键词，允许主动添加，才能区分曾提议、已选定和外部发布三种事实。采纳只描述人的明确选择，不能当作平台交付。产品档案是能力的事实来源，搜索结果只提供可追溯的创意方向。

## 证伪方式

在两个同名产品间切换，验证记录不会相互泄露。提议五题后试写第三题、确认第二题、重试同一操作、重开会话、撤销和恢复产品，检查每次的词条数、选题数与采纳数。若取消或错误产生虚假记录、含糊语句触发确认、重复指令重复计数、重试覆盖后续选择、读取行为写入档案，均判失败。实际回执缺失不能视为通过。分别验证离线、日常策划和依赖新鲜资料的任务，桌面覆盖浅色、深色、窄窗口和返回列表。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture、contract、ux-paradigm
- 决策边界：产品库按稳定产品标识维护关键词与选题的多对多关联。原产品编辑入口和外部发布均不变。工具与界面共用服务，使用已有宿主模型能力，只有需要外部资料时才经指定的官方搜索接口查询。

### 对标 1：Zotero

- 来源：zotero/zotero
- 固定版本：2027-01-01 核查的 Collections and Tags 文档
- 证据引用：https://www.zotero.org/support/collections_and_tags 与 https://www.zotero.org/support/licensing
- 证据等级：official-doc
- 许可证核验：项目为 AGPL-3.0，文档有独立授权。仅观察交互关系，不复制代码、文案或图标。
- 借鉴点：按条目关联多个标签，再通过标签筛选相关条目。关键词使用次数从关联的不同选题推导。
- 不采用及原因：不跨库复制词条或自动接受全部外部标签，产品记录的归属不能从名称推断。
- 反面样本或已知限制：标签可随条目复制，不能用同名标签作为跨产品的唯一身份，更不能据标签判断内容已采用。

### 对标 2：SQLite

- 来源：sqlite/sqlite
- 固定版本：2027-01-01 核查的 SQLite 3 约束文档
- 证据引用：https://www.sqlite.org/foreignkeys.html#fk_actions 与 https://www.sqlite.org/lang_conflict.html
- 证据等级：official-doc
- 许可证核验：SQLite 核心和文档为公有领域，见 https://www.sqlite.org/copyright.html 。只研究引用完整性与冲突语义。
- 借鉴点：以稳定标识维护归属，关联对象随所属产品恢复，版本冲突明确失败。
- 不采用及原因：本地产品已有受管目录和异步原子写入，暂无引入新存储引擎和迁移机制的必要。
- 反面样本或已知限制：REPLACE 会删除冲突旧记录。用同名替换来消除重复可能破坏已有选题关联，故重试与编辑分开处理。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 基于现状最小改动，在产品档案中追加词和历史数组 | 少建文件 | 每次维护均重写完整档案 | 拥有大量选题的产品会拖慢普通档案读取与保存 | 放弃 |
| 按产品独立存储并联动回收站，从关联推导计数 | 兼顾历史隔离与重试，支持双向回看 | 要处理并发选择和删除恢复 | 失败恢复无法保证原关联时不得交付 | 采用 |

### 证伪条件与最小验证

- 推翻条件：产品重命名后历史丢失、同名重建继承旧历史、后台重试重复写入或绕过明确采纳时，应撤回该实现。
- 最小实验：先从演示回看一个词对应的两题，分别采纳与撤销；在隔离桌面通过相同产品的界面和 Agent 读取验证计数，再核查实际调用的搜索渠道与模型回执。
- 原创与许可证声明：独立实现，不引入外部代码、媒体和新的运行时依赖。

## 交付边界

功能验证通过后交付。真人运营人员对照试用与改稿效率评估独立进行，不将模型评分计为真人采纳。外部平台发帖、效果归因、自动重排和定期刷新均不在本次范围。

## 旧标准变更

资产库挂载断言原先只匹配普通容器。打开选题页时保留列表滚动位置并隔离底层键盘焦点，要求原容器显式接入 inert。

- `plugins/plugins/omnimux-assets/src/client/ProductsIntegration.test.js` :: `mounts ProductTab under AssetsBody when sourceTab is product`

内置技能从三项增为四项，各注册路径仍逐一比较完整清单、排序和正文，新增产品选题技能。

- `plugins/plugins/omnimux-products/src/products-skills.test.js` :: `falls back to skills.register for minimal test registries`
- `plugins/plugins/omnimux-products/src/products-skills.test.js` :: `loads both bundled product analysis skills with clean frontmatter and body`
- `plugins/plugins/omnimux-products/src/products-skills.test.js` :: `registers provider at rank 600 via ctx.inject(["skills"])`
- `plugins/plugins/omnimux-products/src/products-skills.test.js` :: `wires bundled skill provider registration inside plugin apply(ctx)`

原测试名与实际注册数不一致。新增聚合工具后继续精确匹配所有工具和顺序，单独断言选题与删除入口都在。

- `plugins/plugins/omnimux-products/src/tools.test.js` :: `registers all seven tools including products_delete`

桌面提供的服务列表增加官方搜索。默认、禁用部分能力与注册顺序用例仍精确比较完整列表，保留原有服务与工具检查。

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `fine-grained disables media, text models, and official tools via gate`
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 56 tools and every provided seam by default`
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers media, text, identity, attachments, and catalog seams in a stable order`

产品导入与选题均为按需加载。保留原冷启动隐藏以及激活后可用的断言，增加选题工具同样的可见性验证。

- `plugins/plugins/omnimux/src/tools/activation.test.js` :: `hides products_import_from_link at omni-agent cold start and unlocks it on products domain activation`
