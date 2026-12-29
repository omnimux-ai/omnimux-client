# 工具调用全量加固（第 3 批：剪辑参数校验与枚举收紧、全插件边界及报错对齐）

关联工单：#1425
基准提交：`8a6fe837f`

## 假设

在第 1 批（门禁与 P0 修复）和第 2 批（统一媒体解析与虚拟引用对齐）合入后，全仓 15 个活跃插件的工具定义与参数校验仍存在以下 P1/P2 问题：

1. `omnimux-clip/src/tools-schema.js` 的 `validateValue()` 存在 7 处缺陷（非对象回落泛报错、非操作 `oneOf` 吞掉分支说明、操作 `oneOf` 缺少实参类型与支持列表、缺 `properties` 时抛 `TypeError`、数组缺上下界输出 `undefined`、枚举列表在超过 6 项时截断隐藏了 `clip_analyze.mode` 第 7 项 `improve` 且未校验数值型 `enum`、兜底 `else` 误将无类型节点视为数字）。此外，其余 17 个 Clip 工具剥离了数值/长度/数组范围却未在参数说明中标注，`clip_motion_clip.fps`（仅接受 `24/25/30/60`）与 `clip_analyze.subdivision` / `sync_clips_to_beats.subdivision`（仅接受 `1/2/4`）未收敛为 `enum`，`clipEditModelOperations` 描述写为 `1-100` 与允许 `0` 项的草稿操作矛盾。
2. `omnimux-video` 中 `video_matting` 的 11 个参数没有任何描述，`video_depth` 与 `video_matting` 的输入报错暴露内部 camelCase 字段名（如 `maxEdge`、`backgroundColor`、`edgeBlur`），`video_process.dest` 对 `destKind='none'` 的只读能力也强制必填且 `input.description` 遗漏 `video_matting`。
3. 其余 9 个插件及中枢存在闭集参数缺 `enum`、运行时上限或默认值未写入描述、报错未列合法值、缺失 `id`/`filename` 被强转为 `"undefined"` 或空串请求、描述与磁盘复制/删除行为矛盾、非法 `timeRange` 被静默回落、以及 `omnimux-bots` `executeGoalAction('show')` 丢弃按成员定制账本的问题。

在不修改 `budget-baseline.json` 的前提下，修完上述校验缺陷、精简冗余描述以腾出字符空间并补齐精简范围/枚举/报错说明后，工具调用的可发现性与自愈性可在现有字符预算内显著提升。

## 证伪方式

- 若 `omnimux-clip` 的 `validateValue` 对非对象、未知操作、缺 `properties`、缺数组上下界、超过 6 项枚举或非法数值枚举仍返回泛化报错或崩溃，或 `clip_motion_clip.fps` / `clip_analyze.subdivision` 未暴露为 `enum`，说明第 3 批核心修复未生效。
- 若 `omnimux-video` 的 `video_matting` 缺少任一参数描述，或 `video_depth`/`video_matting` 仍回显 camelCase 字段报错，或任一插件超出既有 `budget-baseline.json` `1.1×` 字符上限，说明契约或预算守卫失效。
- 可执行验证命令：`node --test plugins/plugins/omnimux-clip/src/batch3-tools-schema.test.js plugins/plugins/omnimux-video/src/batch3-schema-errors.test.js && node plugins/scripts/test-agent-tools.mjs --all --budget`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：修复 `omnimux-clip` `validateValue` 7 处缺陷并精简重复描述以在现有预算内补齐范围与数值枚举；修复 `omnimux-video` `video_matting` 描述、snake_case 报错映射与 `video_process.dest` 可选性；对齐 `omnimux-influencer`、`omnimux-social`、`omnimux-tiktok-selection`、`omnimux-assets`、`omnimux-products`、`omnimux-inspiration`、`omnimux-analytics`、`omnimux-bots`、`omnimux-market` 与 Hub（`omnimux`）的参数边界、枚举、缺失 ID 快速失败与可读报错（不修改 `budget-baseline.json`）。

### 对标 1：仓内 `omnimux-clip` 既有的 `clip_look_media` 紧凑描述契约

- 来源：`plugins/plugins/omnimux-clip/src/tools.js`
- 固定版本：`8a6fe837f`
- 证据引用：`plugins/plugins/omnimux-clip/src/tools.js`（`clip_look_media` 的 `count`/`columns`/`tileWidth` 紧凑区间写法）
- 证据等级：source-read
- 许可证核验：仓内自有代码，沿用既有工具描述风格。
- 借鉴点：在 `omnimux-clip` 和 `omnimux-video` 中统一使用极简区间与枚举标注（如 `1-100.`、`240-1920 even.`、`0.01-1 (chroma).`），同时精简共享参数与顶层重复说明，实现在新增完整约束说明的同时净降字符开销。
- 不采用及原因：不通过上调 `budget-baseline.json` 来容纳冗余长句，以免冷启动提示与工具定义持续膨胀。
- 反面样本或已知限制：若对所有 39 个 `clip_edit` 子操作逐字段展开静态说明，会显著超出既有单插件与上下文预算；因此子操作详情继续留给 `clip-craft` 技能与 `clip_analyze(mode="plan"|"improve")`。

### 对标 2：仓内 DSH Harness JSON Schema 严格子集

- 来源：`plugins/scripts/agent-tools-suite/schema-lint.mjs`
- 固定版本：`8a6fe837f`
- 证据引用：`plugins/scripts/agent-tools-suite/schema-lint.mjs`（仅允许 `type`/`oneOf`/`properties`/`required`/`additionalProperties`/`items`/`enum`/`const`）
- 证据等级：source-read
- 许可证核验：仓内自有门禁契约。
- 借鉴点：对离散闭集参数优先采用 Harness 原生支持的 `enum`（包括数值枚举 `fps: [24, 25, 30, 60]` 与 `subdivision: [1, 2, 4]`），让适配器、PTC 与运行时校验同源消费。
- 不采用及原因：不向 `parameters` 透传 `minimum`/`maximum`/`pattern` 等会被 Harness 拒绝或导致 PTC 退化为 `unknown` 的关键字。
- 反面样本或已知限制：偶数值约束（如 `width`/`height` 须为偶数）与跨字段乘积约束（`round(durationSec * fps) <= 600`）无法用该 8 关键字子集表达，因此保留在紧凑描述与运行时校验中。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（只修 `validateValue` 报错文案，不补参数枚举/边界也不清理重复描述） | 改动行数最少 | 模型仍会高频传入 `fps: 29`、`subdivision: 3`、非法 `background_color` 或误以为 `products_create` 不复制文件 | `clip_motion_clip`、`video_matting` 与 `products_*` 首调失败率保持高位 | 放弃 |
| 方案 B（上调 `budget-baseline.json` 并展开全量长文档说明） | 无需精简既有描述 | 膨胀每次会话的工具定义开销，并掩盖重复说明 | 会话上下文占用上升，仍不解决 `validateValue` 或 `omnimux-bots` 逻辑缺陷 | 放弃 |
| 方案 C（修完 7 处 `validateValue` 缺陷 + 精简重复描述 + 补齐数值/字符串 `enum` 与紧凑范围 + 对齐 10 插件报错与行为描述） | 在 `budget-baseline.json` 不变下净降总字符开销（`170,888 -> 169,869`），同时全面提升校验与报错可用性 | 涉及 12 个插件，需全量构建与多包测试复核 | 跨插件统一错误信封（`isError`/确认语义）与提示词/元数据清理留待第 4 批处理 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`omnimux-clip` 超出 `20,616` 或 `omnimux-video` 超出 `8,827`、`validateValue` 任一缺陷用例失败、`video_matting` 缺参数描述或 `video_depth`/`video_matting` 报错仍为 camelCase、`verify-product-baseline.mjs` 报错。
- 最小实验：`build:all`、`registry:build`、`typecheck`、`test-agent-tools.mjs --all --budget`（209/209 通过，合计 `169,869` 字符，`omnimux-clip` `18,506`、`omnimux-video` `8,221`）、`verify-product-baseline.mjs`、受影响插件单测及 `tools-schema.js` 双向撤回/恢复验证。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。

## 触发依据

- 来自全量工具调用审计与既定 4 批加固计划（第 3/4 批），对应工单 #1425。

## 对标调研

- 主要参考 1：`plugins/plugins/omnimux-clip/src/tools.js`（`8a6fe837f`）— 紧凑参数区间描述规范。
- 主要参考 2：`plugins/scripts/agent-tools-suite/schema-lint.mjs`（`8a6fe837f`）— DSH Harness 严格 JSON Schema 子集。

## 备选方案对比

详见上表「备选方案与权衡」。

## 证伪条件

详见上文「证伪方式」与「证伪条件与最小验证」。

## 实施摘要

- `omnimux-clip`：修复 `validateValue()` 全部 7 处缺陷并支持数值 `enum`；`clip_motion_clip.fps`（`[24, 25, 30, 60]`）、`clip_analyze.subdivision` 与 `sync_clips_to_beats.subdivision`（`[1, 2, 4]`）改为 `enum`；修复 `clipEditModelOperations` 的 `0-100` 描述；精简共享/导出说明并补齐其余 17 个 Clip 工具的紧凑范围标注（总字符 `20,418 -> 18,506`）。
- `omnimux-video`：补齐 `video_matting` 全部 11 个参数描述；在 `video_depth`/`video_matting` 执行封装中将 camelCase 校验报错映射回 snake_case 参数名；将 `video_process.dest` 改为可选并补充 `video_matting` 到 `input.description`（总字符 `8,642 -> 8,221`）。
- 其余 9 插件与 Hub：`omnimux-influencer`（闭集 `enum`、字节上限说明与 `validateTaskId` 格式提示）、`omnimux-social`（`platform` `enum`、`targetType`/`stagger`/`retryPolicy`/`accountIds` 范围与动作/状态错误枚举）、`omnimux-tiktok-selection`（上限/默认值说明、`source` `enum` 与 4 处动作错误枚举）、`omnimux-assets`（资产类型/作用域报错列表、`assets_update` 范围、`assets_cloud_save` 提示、加固 `createFallbackDefineTool`）、`omnimux-products`（商品类型报错列表、修正媒体复制/报错/清理描述与文本/名称长度说明）、`omnimux-inspiration`（缺失 `id` 快速失败、移除不存在的 `deconstruction notes` 描述、`limit` 与闭集 `enum`、`resolveAccountId` 缺少参数提示）、`omnimux-analytics`（非法非空 `timeRange` 显式报错 400）、`omnimux-bots`（修复 `executeGoalAction('show')` 丢弃 `resultRef` 的缺陷）、`omnimux-market`（补齐 `skillhub_search.limit` `1-80`）、`omnimux`（缺失 `id`/`filename` 快速失败、`unsupported social data pair` 列出合法能力、`workbench_open_tab.tabId` 加 `WORKBENCH_OCCUPANTS` 枚举并附可读 `message`、`taskId` 文案对齐 `task_id`）。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/tools-modules.test.js` :: `publishes clip_look_media bounds and selector descriptions and reports actionable range errors`
  - 原断言：校验 8 项枚举 `['a'..'h']` 时截断显示 `... (8 options)`（原截断上限为 `6`）。
  - 变更原因：将 `validateValue()` 枚举展示上限从 `6` 提高到 `16`，以完整显示 `clip_analyze.mode` 的全部 7 个合法值，避免隐藏 `improve` 选项。
  - 新期望证据：8 项枚举完整输出 `a, b, c, d, e, f, g, h`，并新增 18 项枚举断言 `... (18 options)` 仍覆盖超长列表截断分支。

## 回归验证

### `omnimux-clip` `validateValue` 7 处缺陷与数值枚举校验

- 输入范围：合法输入覆盖无 `properties` 的自由对象、声明属性且 `additionalProperties: true` 的对象、省略上下界的数组、合法数值枚举 `fps: 30` 及无类型节点；反向输入覆盖 `null`/数组传入对象、`oneOf` 类型不匹配、`null`/未知 `type` 传入操作联合、7 项/8 项枚举展示、非法 `fps: 29` 与 `subdivision: 3`。
- 性质：合法输入全部通过；所有反向输入抛出明确指出字段、原因、实参或合法选项列表的 `ClipDomainError('invalid-json', ...)`；`toHarnessParameters` 保留数值型 `enum`。
- 属性用例：plugins/plugins/omnimux-clip/src/batch3-tools-schema.test.js
- 撤回后失败：临时将 `plugins/plugins/omnimux-clip/src/tools-schema.js` 还原至基准提交 `8a6fe837f` 并执行 `node --test plugins/plugins/omnimux-clip/src/batch3-tools-schema.test.js`，输出 `pass 0, fail 2`（报错 `root has an invalid value.` 与绕过 Schema 直接落入 `Invalid motion scene: fps must be one of 24, 25, 30, 60`，`REVERT_EXIT=1`）。
- 恢复后通过：恢复工作副本后以同一命令复跑，输出 `pass 2, fail 0`（`RESTORE_EXIT=0`）。

兄弟路径同步覆盖：`omnimux-video`（`batch3-schema-errors.test.js`）、`omnimux-influencer`、`omnimux-social`、`omnimux-tiktok-selection`、`omnimux-assets`（`library.test.js` 与 `batch2-virtual-ref.test.js`）、`omnimux-products`、`omnimux-inspiration`、`omnimux-analytics`、`omnimux-bots`、`omnimux-market` 与 `omnimux`（`official/*.test.js`、`workbench/*.test.js`、`tools/*.test.js` 及隔离 `HOME`/`DSH_HOME` 下 `apply.test.js`）。
