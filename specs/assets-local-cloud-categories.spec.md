# 资产库本地分类对齐云端目录与自定义分类管理

> 关联工单：#1698

## 假设

1. 资产库本地分类与云端目录当前处于两套互不对齐的词表：本地仅固定 `character` / `scene` / `style` / `prop` / `knowledge` / `custom` 6 类，而云端网关快照返回 12 类（`character` / `scene` / `prop` / `material` / `style` / `audio` / `costume` / `pose` / `accessory` / `furniture` / `animal` / `lighting`）。统一真源后，从云端收藏任何分类的素材到本地都应原样保留分类 ID，且云端未来新增分类无需发版即可在本地筛选栏和编辑表单出现。
2. 将 `knowledge`（内部 ID 保持不变）的展示文案与引用前缀从「知识包」改为「提示词」，将 `style` 从「风格包」统一为「风格」，同时在各虚拟引用解析器中保留 `@知识包/`、`@风格包/`、`@素材/`、`@自定义/` 等旧前缀兼容解析，可在零数据迁移前提下避免存量复刻配方与历史引用断裂。
3. 把「自定义」转化为用户可新增、重命名、删除的自定义分类集合（持久化在 `library.json` 的 `custom_categories`，ID 形如 `cat_<hex>`），并将内部兜底 `'custom'` 展示为「未分类」，删除自定义分类仅把该分类下已有资产重归为 `'custom'` 而不删除任何记录或文件，既满足用户自定义分类需求，又守住资产安全红线。
4. 通过在 `GET /omnimux/assets/state` 与 `GET /omnimux/assets/library` 中同步返回统一解析后的 `categories` 与 `custom_categories`，并更新对话资产选择器、画布主体抽屉、产品库关联弹窗、社媒素材弹窗与数字人同步，可消除跨页面分类词表分裂。

## 证伪方式

1. 离线冷启动反证：在没有网关快照缓存或断网状态下重启后，若 `hydrateAsset` 将已保存的 `costume`、`lighting` 或 `cat_*` 资产错误降级为 `'custom'`，或本地分类栏缺失 12 个云端内置分类中的任意一个，即证伪假设 1。
2. 收藏归类反证：从公共页收藏 `material`（特效素材）、`audio`（声音）或 `costume`（服饰）素材到本地后，若保存结果 `asset.type` 被压回 `'custom'`，或点击提示条「查看」未跳转至对应本地分类胶囊，即证伪假设 1。
3. 兼容与安全反证：若已有 `type: 'knowledge'` 复刻配方无法被 `isRecipeAsset` 识别、旧 `@知识包/名称` 与 `@风格包/名称` 引用解析失败、删除自定义分类导致该分类下资产记录或受管文件丢失、或 `asset://unknown/a.png` 未被 `protocol.js` 拒绝，即证伪假设 2 或假设 3。
4. 跨端与工具契约反证：若对话/画布/产品库/社媒弹窗缺失新分类标签、横向溢出截断、或在 `POST /omnimux/assets/categories` 与 `assets_manage_categories` 工具之间存在行为不一致（含 `action: 'delete'` 缺少 `confirm: true` 守卫），即证伪假设 4。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：统一 `omnimux-assets` 本地与云端分类契约、`library.json` 可向后兼容的 `custom_categories` 字段、`asset://` 协议作用域校验、`/omnimux/assets/categories` HTTP 接口、`assets_manage_categories` Agent 工具与跨插件选择器词表，保证零迁移兼容存量 `knowledge` 复刻配方与历史引用前缀。

### 对标 1：immich-app/immich

- 来源：immich-app/immich
- 固定版本：v4.0.1 (276e3c4d6ad2090ae82fbd530a3cef6912ecae1a)
- 证据引用：https://github.com/immich-app/immich/blob/276e3c4d6ad2090ae82fbd530a3cef6912ecae1a/server/src/dtos/tag.dto.ts
- 证据等级：source-read
- 许可证核验：AGPL-3.0，仅借鉴数据模型与输入校验规则，未复制第三方代码或视觉资产。
- 借鉴点：使用不可变 ID（本项目沿用 `cat_<hex>`）承接用户分类，展示名通过 `name` 字段单独更新，重命名不改资产引用 ID；在 DTO 层用正则禁止分类名包含 `/` 字符，避免破坏 `@分类/名称` 与路径语义。
- 不采用及原因：不引入 `parentId` 多级树形标签与颜色选择器 `hexColor`，本项目一级分类栏与云端目录同构为扁平胶囊行，多余层级与配色会增加窄屏溢出和视觉噪声。
- 反面样本或已知限制：`tag.dto.ts` 在响应映射里通过按 `/` 切分 `value` 还原显示名，一旦存量数据混入非法分隔符或层深变化就会导致展示名漂移；本项目改为直接存储独立 `name` 字段。

### 对标 2：strapi/strapi

- 来源：strapi/strapi
- 固定版本：v5.68.0 (0caf29949e8bd65f16572b0478c950182fff6fe7)
- 证据引用：https://github.com/strapi/strapi/blob/0caf29949e8bd65f16572b0478c950182fff6fe7/packages/core/upload/server/src/services/folder.ts
- 证据等级：source-read
- 许可证核验：MIT Expat（Community Edition，非 `ee/` 目录），仅借鉴事件通知与并发存在性校验原则，未复制代码或资产。
- 借鉴点：在分类创建与变更后统一通过事件总线广播状态变化（本项目复用 `omnimux:assets:changed`），并在写操作前再次确认目标存在，避免并发删除后出现空引用崩溃。
- 不采用及原因：明确不采用其 `deleteByIds` 递归连带删除文件策略；用户删除自定义分类只是取消分组标签，绝不能连带删除资产记录或受管文件副本，本项目删除分类时原子将该分类下资产重归 `'custom'`（未分类）。
- 反面样本或已知限制：`folder.ts` 的 `setPathIdAndPath` 依赖数据库查询最大值并拼接数值路径 `pathId`，在并发创建场景下存在路径冲突和树形重构成本；本项目自定义分类为扁平结构且使用随机 `newRecordId('cat')` 作为主键，消除序号竞争。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅改前端展示文案并硬编码 12 个分类） | 改动文件最少，无需新增 HTTP 路由与工具 | 云端网关再新增分类时本地立即失配；无法支持用户自定义分类名称；云端收藏仍压进 `custom` | 云端新增第 13 类或用户需要自建「品牌主视觉」分类时立即失效 | 放弃 |
| 方案 B（推荐方案：动态合并云端分类 + 12 类离线兜底 + `library.json` 扁平 `custom_categories` + 全站同步） | 本地与云端实时对齐且离线可用；`knowledge` 零迁移改名「提示词」；自定义分类支持增删改且删类不丢资产；HTTP 与 `assets_manage_categories` 双面同源 | 需同步修改 `omnimux-assets`、5 处引用解析器、4 个跨插件选择弹窗与工具契约文档 | 离线冷启动先读旧 `library.json` 时若无动态 ID 放行会误降级，须在 `hydrateAsset` 放行合法动态分类 ID | 采用 |

### 证伪条件与最小验证

- 推翻条件：若 `library.json` 扩展 `custom_categories` 导致老版本数据加载异常、若 `verify-plugin-agent-tools` 或工具预算门禁阻断新增 `assets_manage_categories`、或若真浏览器验证出现跨插件弹窗分类条严重换行溢出且无法用横向滚动收敛，则回退重新评估。
- 最小实验：先在隔离工作树跑通 `library.test.js`（离线冷启动保留动态云端分类 ID、自定义分类 CRUD 与删除重归 `'custom'`）与 `cloud-catalog.test.js`（`typeForCategory` 原样保留云端分类），并用交互 HTML 演示在真实浏览器验证亮/暗双主题及 `580px`/`390px` 窄屏排版。
- 原创与许可证声明：全部代码、样式、测试与契约均为本仓原创实现，未复制第三方源码、文案或视觉资产。

## 接口与兼容清单

1. **云端内置兜底顺序（12 类）**：`character`（角色）、`scene`（场景）、`prop`（道具）、`material`（特效素材）、`style`（风格）、`audio`（声音）、`costume`（服饰）、`pose`（姿势）、`accessory`（配饰）、`furniture`（家具）、`animal`（动物）、`lighting`（灯光）。
2. **本地扩展项**：`knowledge`（内部 ID 保留，展示与引用改为「提示词」）、用户 `custom_categories`（`cat_*`）、内部兜底 `custom`（展示为「未分类」，不作为顶部固定胶囊，与「+ 自定义」创建入口区隔）。
3. **HTTP 路由**：`GET /omnimux/assets/categories`、`POST /omnimux/assets/categories`（`action: create | rename | delete`）；`/state` 与 `/library` 同步返回 `categories` 与 `custom_categories`。
4. **Agent 工具**：新增 `assets_manage_categories`（`list` / `create` / `rename` / `delete`，删除强制 `confirm: true`）；放宽 `assets_create`、`assets_update`、`assets_cloud_save` 的 `type` 枚举限制并由 `library.normalizeType` 统一校验；`assets_search` 按 `library.isKnownType(type)` 决定是否同时检索本地库。
5. **引用兼容**：输出 `@风格/名称`、`@提示词/名称`、`@<自定义分类名>/名称`；所有 5 处解析器保留 `@风格包/`、`@知识包/`、`@素材/`、`@自定义/` 兼容解析。

## 旧标准变更

以下既有测试断言原本锁定「本地仅 6 类且 `material` 折叠到 `custom`」，因本需求将本地内置分类与云端 12 类动态对齐并支持用户自定义分类，按新契约更新：

- `plugins/plugins/omnimux-assets/src/client/AssetsStage.test.js` :: `appends one chip per asset type, rendering only label without count`
  - 原断言：匹配旧静态 `ASSET_TYPE_KEYS` 遍历渲染 6 个固定胶囊。
  - 变更理由：本地导航改为动态读取 `resolvedCategories`（云端 12 类 + `提示词` + 自定义分类）并追加 `+ 自定义` 按钮。
  - 新期望证据：校验 `resolvedCategories`、`resolveCategoryLabel` 与 `data-omnimux-add-custom-category`，且已在隔离浏览器 QA 与 `cloud-favorite-jump.e2e.test.js` 实测通过。
- `plugins/plugins/omnimux-assets/src/cloud-catalog.test.js` :: `maps all 6 cloud categories to their target local library types`
  - 原断言：仅覆盖 6 类并将 `material`/`audio` 折叠为 `custom`。
  - 变更理由：需求要求云端保存到本地时完整保留云端真实分类 ID（含全部 12 类及未来新增分类 ID）。
  - 新期望证据：覆盖全部 12 个云端分类及 `future_cat` 原样保留，单测通过。
- `plugins/plugins/omnimux-influencer/src/asset-sync.test.js` :: `downloads character sheet, attaches multiview to root asset, and handles idempotency & name conflicts`
  - 原断言：预期传入 `assetType: 'material'` 时保存类型为 `'custom'`。
  - 变更理由：本地分类现已直接包含 `material`（特效素材），不再强制折叠到 `custom`。
  - 新期望证据：预期保存结果为 `'material'`，`omnimux-influencer` 单测 10/10 通过。
- `plugins/tests/integration/influencer-assets-sync.test.mjs` :: `auto-ingests character, multiview & styling sheets into real omnimux-assets, resolves preview uploads, and skips video auto-ingest`
  - 原断言：预期 `influencer_save_asset` 传入 `assetType: 'material'` 时落库为 `'custom'` 且 `custom` 计 2 条。
  - 变更理由：与本地 12 类对齐，不再将 `material` 改写为 `custom`。
  - 新期望证据：预期落库为 `'material'`（`material` 计 1 条、`custom` 计 1 条），集成测试通过。
- `plugins/plugins/omnimux-workflow/src/canvas/bridge/assetsLibraryMapper.test.mjs` :: `6. mapLibraryAssetToSubject 六类 + 未知 → custom`
  - 原断言：仅识别 6 类且标签为 `风格包`/`知识包`/`自定义`。
  - 变更理由：画布素材抽屉须与资产库本地 12 类 + `提示词` + `cat_*` 自定义分类及新标签对齐。
  - 新期望证据：覆盖 14 个内置 ID、`cat_brand12` 自定义 ID、`未分类` 回落与新标签顺序，`omnimux-workflow` 4578/4578 通过。
- `plugins/plugins/omnimux/src/client/components/asset-picker/picker-model.test.js` :: `keeps the six asset categories`
  - 原断言：`ASSET_CATEGORIES` 仅含 6 类 `['character', 'scene', 'style', 'prop', 'knowledge', 'custom']`。
  - 变更理由：对话引用选择器分类标签与本地 12 类 + `knowledge`（提示词）对齐，自定义分类由列表接口动态补充。
  - 新期望证据：校验 13 项有序分类数组，`picker-model.test.js` 与隔离浏览器 QA 通过。
- `plugins/plugins/omnimux-assets/src/client/cloud-favorite-jump.e2e.test.js` :: `E2E: cloud favorite -> top toast pause/dismiss -> jump to local category & highlight -> delete resets`
  - 原断言：收藏云端 `material`（`Gold Foil`）后 Toast 含 `/自定义/` 并跳转至 `自定义` 胶囊。
  - 变更理由：需求要求保留云端真实分类 ID，收藏 `material` 现落地到 `material`（特效素材）并跳转到 `特效素材` 胶囊，同时新增了 12 类 + `提示词` 排序断言与自定义分类增改删保资产断言。
  - 新期望证据：校验 Toast 含 `/特效素材/`、跳转后 `特效素材` 胶囊 `aria-pressed="true"` 并高亮目标行，且已完成隔离浏览器 QA 与 E2E 复跑通过。

## 回归验证

### 离线动态分类与已删除分类筛选

- 输入范围：离线重启后的 `library.json` 含动态网关分类 `vehicle` 资产与常规资产，调用方传入 `type: 'vehicle'` 或已删除自定义分类 `type: 'cat_deleted01'`。
- 性质：`library.list({ type })` 对非 `'all'` 类型严格按 `row.type === type` 过滤，未知或已删除分类不得退化为返回全库资产；`isValidDynamicCategoryId` 拒绝 `constructor`、`prototype`、`__proto__` 等原型键。
- 属性用例：`plugins/plugins/omnimux-assets/src/library.test.js`
- 撤回后失败：仅将 `library.js` 筛选条件撤回为 `if (type && isKnownType(type))`，运行 `node --test --test-name-pattern "preserves dynamic cloud and custom category types during offline hydration" plugins/plugins/omnimux-assets/src/library.test.js` 退出码为 1，断言未按 `vehicle` 过滤且放行全库。
- 恢复后通过：同一命令与输入全部通过，退出码为 0。

### 工具层离线动态分类检索

- 输入范围：`assets_search` 传入离线落库的动态云端分类 `type: 'vehicle'` 或已删除分类 `type: 'cat_deleted01'` 且 `include_cloud: false`。
- 性质：工具层不得在 `!library.isKnownType(type)` 时跳过本地检索，存在匹配本地资产时正常返回，不存在时返回空数组。
- 属性用例：`plugins/plugins/omnimux-assets/src/tools.test.js`
- 撤回后失败：仅恢复 `index.js` 中的 `isCloudOnlyCategory` 排除逻辑，运行 `node --test --test-name-pattern "assets_manage_categories supports list/create/rename/delete" plugins/plugins/omnimux-assets/src/tools.test.js` 退出码为 1，本地 `vehicle` 命中被误丢弃。
- 恢复后通过：同一命令与输入全部通过，退出码为 0。

### HTTP 删除自定义分类确认守卫

- 输入范围：`POST /omnimux/assets/categories` 请求 `action: 'delete'`，分别缺省 `confirm` 与携带 `confirm: true`。
- 性质：未携带 `confirm: true` 时拒绝执行并返回 400（`confirmation-required`），携带 `confirm: true` 时正常删除并重归资产至 `custom`。
- 属性用例：`plugins/plugins/omnimux-assets/src/http-routes.test.js`
- 撤回后失败：仅撤回 `http-routes.js` 中的 `body.confirm !== true` 守卫，运行 `node --test --test-name-pattern "custom category HTTP routes" plugins/plugins/omnimux-assets/src/http-routes.test.js` 退出码为 1，缺少确认仍被执行删除。
- 恢复后通过：同一命令与输入全部通过，退出码为 0。
