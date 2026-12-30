# fix(clip): 媒体目录未初始化误报拒绝访问与编辑/分析报错自愈增强

## 假设

1. 当 `omnimux-products`、`omnimux-inspiration` 或 `omnimux-assets` 的托管媒体根目录尚未创建（`ENOENT`），且配置根目录及所有已存在祖先目录均不包含非系统符号链接时，位于托管根目录之外的候选路径应判定为 `not-managed` 而非 `path-denied`，位于托管根目录之内的候选路径应判定为 `no-local-media`。这样 Hub `mediaResolver.resolveReference` 不会在首个未初始化提供方处把外部路径错误锁定为拒绝访问，`omnimux-clip` 可正常回退到当前会话的用户引用本地文件授权检查，同时不放宽悬空符号链接根目录与越界逃逸防护。
2. 在不增加模型侧工具 Schema 字符预算（保持 18 个工具与 `clipEditModelOperations` 紧凑投影不变）的前提下，增强运行时 `validateValue`、`requireSourceRange`、`onlyKeys` 与 `executeClipAnalyze` 的错误诊断（包含操作名、缺失必填项、不支持字段及别名提示、多操作一次性汇总、越界时的媒体/片段标识与可用区间及溢出秒数、以及分析模式支持参数清单与路由提示），并补充精简的 `clip-craft` 高频字段速查，能够让 Agent 在单次报错后确定性地完成自我修正。

## 证伪方式

1. 分别针对 `omnimux-products`、`omnimux-inspiration` 与 `omnimux-assets` 运行单元测试：验证托管目录不存在（`ENOENT`）时外部路径返回 `not-managed`、内部路径返回 `no-local-media`，而悬空符号链接根目录仍返回 `path-denied` 且不泄露宿主路径；再通过接入真实 Hub `createMediaResolver` 与三家真实提供方的 `omnimux-clip` 集成测试，验证会话内用户提及的外部本地文件可正常解析，未提及外部路径及悬空符号链接根目录仍被拒绝。
2. 运行 `batch3-tools-schema.test.js`、`headlessEdit.test.js` 与 `test-agent-tools.mjs --all --budget`：验证 `clip_edit` 批量与别名报错、`motion-expression-denied` 安全优先级、`requireSourceRange` 精确越界诊断、`onlyKeys` allowed 字段清单、`clip_analyze` 跨模式支持参数提示均生效，且工具 Schema 预算不突破 `budget-baseline.json`（`<= 1.1x`）。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：修复 `omnimux-products`、`omnimux-inspiration`、`omnimux-assets` 在托管媒体根目录未创建（`ENOENT`）时误报 `path-denied` 污染 Hub `mediaResolver` 的缺陷，同时在不突破 `omnimux-clip` 工具 Schema 字符预算（维持 18 个工具与 18506 字符投影）前提下增强 `clip_edit`、`requireSourceRange`、`onlyKeys`、`clip_analyze` 的运行时错误诊断，且不放宽悬空符号链接根目录与越界逃逸安全边界。

### 对标 1：Augani/openreel-video

- 来源：Augani/openreel-video
- 固定版本：ed150e8900a6b75713d4fd57418ea132e1a0a888
- 证据引用：https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/apps/desktop/src/main/mcp/core.ts 和 https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/apps/desktop/src/main/mcp/path-guard.ts
- 证据等级：source-read
- 许可证核验：MIT，仅借鉴错误修复提示与路径边界分层原则，未复制上游源码。
- 借鉴点：在错误返回时附带可操作的修复指引（参考 `MCP_ERROR_HINTS` 思路），并严格区分「域外非托管路径」与「符号链接越界」。
- 不采用及原因：不照搬其全量按域懒加载工具拆分与桌面自带聊天通道，因为本仓需保持 18 个 `omnimux-clip` 工具契约稳定并经宿主 `mediaResolver` 统一鉴权。
- 反面样本或已知限制：上游工具面将错误提示集中映射在错误码层，缺少对单次批量操作内多条字段误拼与别名（如 `index` 对比 `position`）的一次性汇总。

### 对标 2：nexu-io/openmotion

- 来源：nexu-io/openmotion
- 固定版本：7390abc9237e80bf1846d5975f00a532c5c5466c
- 证据引用：https://github.com/nexu-io/openmotion/blob/7390abc9237e80bf1846d5975f00a532c5c5466c/packages/edit-core/schema.ts
- 证据等级：source-read
- 许可证核验：Apache-2.0，仅吸收批量命令结构校验与明确字段反馈思路，未复制任何代码或模板资产。
- 借鉴点：校验批量编辑命令时明确暴露操作名、必填字段与允许字段，帮助 Agent 首轮修正而非逐个试错。
- 不采用及原因：不将全部 38 个 `clip_edit` 联合分支 Schema 直接展开到模型工具定义，避免大幅推高每轮上下文字符税并突破 `budget-baseline.json`（上限 `1.1x`）。
- 反面样本或已知限制：完整展开联合 Schema 虽然能提前约束入参，但会导致上下文开销随操作数线性膨胀，且其工具体系以独立工作区为中心，与本仓 OpenReel 多轨模型不同。

### 对标 3：robbietilton/Editroom

- 来源：robbietilton/Editroom
- 固定版本：34eefa77b8a76a6d012d4a7f98cae8efae62f0bd
- 证据引用：https://github.com/robbietilton/Editroom/blob/34eefa77b8a76a6d012d4a7f98cae8efae62f0bd/Editroom/MCP/MCPTools.swift
- 证据等级：source-read
- 许可证核验：MIT，仅吸收剪辑越界报错直接给出素材真实可用区间的设计思路，未复制 Swift/AppKit 源码。
- 借鉴点：素材入出点越界时直接返回素材 ID、请求区间、实际可用范围与钳位提示，避免仅返回笼统错误句子。
- 不采用及原因：不自动静默钳位越界请求（`clamp` 仍交由 Agent 显式重算），防止模型误以为已写入全长片段而造成隐式内容截断。
- 反面样本或已知限制：自动钳位在多段口播或强卡点场景可能掩盖时长计算错误，因此本仓仅强化报错信息并拒绝静默改写时间范围。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 零代码变更风险 | 未初始化媒体目录持续阻断用户引用本地文件；批量编辑报错需多次往返试错 | 新用户首次启动尚无商品/灵感/资产目录即引用本地视频时会失败 | 放弃 |
| 方案 B（模型侧展开全部 38 个 `clip_edit` 联合 Schema） | 模型在调用前可见全部字段 | 工具定义字符税显著上涨并突破 `budget-baseline.json` 预算棘轮 | 多轮长会话每轮都重复支付高额 Schema token 成本 | 放弃 |
| 方案 C（修复 3 家 `ENOENT` 分支语义 + 运行时自愈报错 + 精简 `clip-craft` 字段速查） | 保持工具 Schema 预算持平（18506 字符）；保留悬空符号链接根目录拒止与 `motion-expression-denied` 安全优先；一次报错给出完整修复线索 | 需同步重新编译 `src/client/live/*` 对应的无头与客户端产物 | 若未通过 `inspectUninitializedRoot` 逐段检查祖先目录，可能误放行悬空符号链接根目录，故必须保留单测与集成测试兜底 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若任意一家提供方在悬空符号链接根目录或非系统符号链接祖先下不再返回 `path-denied`，或 `test-agent-tools.mjs --all --budget` 报告 `omnimux-clip` 超出预算上限，或 `verify:skills` 报错，即推翻当前方案并回退调整。
- 最小实验：先在 `omnimux-products`、`omnimux-inspiration`、`omnimux-assets` 单测与 `plugins/tests/integration/clip-uninit-media-dirs.test.mjs` 中验证 `ENOENT` 返回 `not-managed`/`no-local-media` 且悬空符号链接仍返回 `path-denied`，再验证 `batch3-tools-schema.test.js`、`headlessEdit.test.js`、`test-agent-tools.mjs --all --budget` 与 `verify:skills` 全通过。
- 原创与许可证声明：本变更全部为原创实现，仅参考公开基准仓库的错误处理与边界设计思路，未复制第三方代码、模板或视觉资产。

## 回归验证

### 商品库未初始化媒体目录 ENOENT 误报 path-denied

- 输入范围：商品库 `mediaDir` 尚未创建（`ENOENT`）或指向不存在目标的悬空符号链接，输入为目录外文件与目录内缺失文件。
- 性质：目录未创建且祖先无非系统符号链接时，外部路径返回 `not-managed`、内部路径返回 `no-local-media`（顶层 `resolveProductManagedMedia` 返回 `not-managed`），不泄露宿主路径；悬空符号链接根目录仍返回 `path-denied`。
- 属性用例：`plugins/plugins/omnimux-products/src/media-provider.test.js`
- 撤回后失败：运行 `node --test --test-name-pattern "mediaDir does not exist yet" plugins/plugins/omnimux-products/src/media-provider.test.js`，断言失败：`actual: 'path-denied', expected: 'not-managed'`。
- 恢复后通过：同一命令与输入全部通过，退出码为 0。

### 灵感库未初始化媒体目录 ENOENT 误报 path-denied

- 输入范围：灵感库 `mediaDir` 与 `rivalPaths.mediaDir` 尚未创建（`ENOENT`）或为悬空符号链接根目录，输入为目录外文件与目录内缺失文件。
- 性质：目录未创建且祖先无非系统符号链接时，外部与内部未登记路径均返回 `not-managed`，不泄露宿主路径；悬空符号链接根目录仍返回 `path-denied`。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/media-provider.test.js`
- 撤回后失败：运行 `node --test --test-name-pattern "mediaDir does not exist yet" plugins/plugins/omnimux-inspiration/src/media-provider.test.js`，断言失败：`actual: 'path-denied', expected: 'not-managed'`。
- 恢复后通过：同一命令与输入全部通过，退出码为 0。

### 资产库未初始化目录 ENOENT 误报 path-denied

- 输入范围：资产库 `paths.dir` 尚未创建（`ENOENT`）或为悬空符号链接根目录，输入为目录外文件与目录内缺失文件。
- 性质：目录未创建且祖先无非系统符号链接时，`verifyContainedVaultFile` 对外部路径返回 `not-managed`、内部路径返回 `no-local-media`，不泄露宿主路径；悬空符号链接根目录仍返回 `path-denied`。
- 属性用例：`plugins/plugins/omnimux-assets/src/media-provider.test.js`
- 撤回后失败：运行 `node --test --test-name-pattern "vault dir does not exist yet" plugins/plugins/omnimux-assets/src/media-provider.test.js`，断言失败：`actual: 'path-denied', expected: 'not-managed'`。
- 恢复后通过：同一命令与输入全部通过，退出码为 0。

### Hub mediaResolver 跨插件联调与用户引用本地文件放行

- 输入范围：真实 Hub `createMediaResolver` 同时挂载未初始化目录的 `omnimux-products`、`omnimux-inspiration` 与 `omnimux-assets` 三家真实提供方，输入为用户消息明确引用的外部本地图片、未引用外部图片与悬空符号链接根目录。
- 性质：未初始化目录不污染 `mediaResolver` 拒绝分支，用户引用外部本地图片经 `resolveAuthorizedMediaDigest` 正常放行；未引用外部文件与悬空符号链接根目录仍返回 `path-denied` 且不泄露宿主路径。
- 属性用例：`plugins/tests/integration/clip-uninit-media-dirs.test.mjs`
- 撤回后失败：仅撤回 `omnimux-products/src/media-provider.js` 并运行 `node --test plugins/tests/integration/clip-uninit-media-dirs.test.mjs`，抛出 `ClipDomainError: product media directory unavailable (code: 'path-denied')`。
- 恢复后通过：同一命令与输入全部通过，退出码为 0。

### clip_edit 批量与别名校验及 clip_analyze 跨模式参数自愈提示

- 输入范围：`clip_edit` 常见误传字段（`add_track.index`、`add_text.text/x/y`、`set_transform.transform`、`relink_media.path`、多操作批量错误、`expression` 动效代码字段），以及 `clip_analyze` 跨模式传参（`mode="plan"` 混传 `canvasNodeId` 或 `mediaId`）。
- 性质：报错包含操作名、缺失必填项、不支持字段与别名修正提示、必填与允许字段清单，并一次性汇总多条操作错误（上限 5 条展示、`details.errors` 最多 20 条）；`motion-expression-denied` 安全拒止仍优先于批量 `invalid-json` 汇总；`clip_analyze` 报错附带目标模式支持的参数列表与路由提示。
- 属性用例：`plugins/plugins/omnimux-clip/src/batch3-tools-schema.test.js`
- 撤回后失败：分别撤回 `tools-schema.js` 与 `tools-media-analyze.js` 并运行对应单测，断言失败：前者实际返回 `clip_edit.operations[0] contains an unsupported field "index".`（缺 `(add_track)` 与别名提示），后者实际返回 `canvasNodeId is only supported in media_index analysis mode.`（缺 `mode="media_index"` 路由提示与参数清单）。
- 恢复后通过：同一命令与输入全部通过，退出码为 0。

### requireSourceRange 越界区间诊断与 onlyKeys 允许字段清单

- 输入范围：无头 `clip_edit` 对 2s 音频素材执行越界 `add_clip`（`0s..5s`）和 `trim_clip`（`sourceOutSec: 3.5`），以及绕过工具层 Schema 直接经 `createHeadlessEditRunner` 向视觉媒体片段传入含多余键 `extraField` 的 `crop` 对象。
- 性质：`requireSourceRange` 保留 `"The edit exceeds the source bounds"` 前缀并给出 `mediaId`、可选 `clipId`、请求区间、可用区间与溢出秒数且不泄露宿主路径；`onlyKeys` 列出非法键与 `Allowed fields` 清单。
- 属性用例：`plugins/plugins/omnimux-clip/src/live/headlessEdit.test.js`
- 撤回后失败：撤回 `native-timeline.ts` 并重建 `omnimux-clip` 后运行 `node --test --test-name-pattern "media bounds and allowed nested keys" plugins/plugins/omnimux-clip/src/live/headlessEdit.test.js`，断言失败：`The input did not match the regular expression /mediaId=med-vo/`。
- 恢复后通过：恢复并重建后同一命令全部通过，退出码为 0。

## 兄弟路径排查

- `plugins/packages/host-kit/src/managed-media-provider.js`：核对 `verifyContainedFile` 在 `realpath(configuredRoot)` 抛出 `ENOENT` 时已返回 `not-found`（不返回 `path-denied`），无需修改。
- `plugins/plugins/omnimux/src/host/media-resolver.js`：核对 `resolveReference` 仅在提供方明确返回 `path-denied` / `unsupported-media` / `access-denied` 时锁定 `denial`，全部返回 `not-managed` 时保持 `not-managed` 供下游回退。
