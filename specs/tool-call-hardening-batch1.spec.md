# 工具调用全量加固（第 1 批：契约门禁、P0 参数与空值防护、路径与确认安全）

关联工单：#1418
基准提交：`7212de759`

## 假设

在全仓 15 个活跃插件与 237 个已注册工具的源码审计及近期本地会话日志复盘中，发现多类高频或高风险工具调用缺陷：

1. `schema-lint.mjs` 未覆盖 DSH Harness / 模型适配器的 JSON Schema 支持子集，导致 14 处违规定义进入运行时（含 `type` 数组、`type` 与 `oneOf` 共存、无 `properties` 的根 `oneOf`、`array` 缺 `items`）；`objectParams()` 静默吞掉非法第 2 参数导致 5 处 `required` 声明丢失。
2. `execution-guard.mjs` 未探测 `execute(null)`，导致 92 个工具在传入 `null` 参数时抛出未受控 `TypeError`。
3. 社媒帖子翻页参数未透传、URL 句柄未提取且 `posts` 回退至 `query`；`workflow_list` / `workflow_snapshot` 描述与入参不一致；`video_depth.max_edge` 描述与校验矛盾；`omnimux_jev_decision.choices` 与实现不符；`inspiration_rival_refresh` 缺失 `account_id` 时默认全量刷新；`plaza_search` 缺乏显式切换开关。
4. 存在 5 处本地路径与发布确认安全缺口：工作流 `local-file` 路由与 provider 未拦截敏感路径/非系统软链/SVG；`asset://` URI 解析与网关上传未校验作用域及 `..` 穿越；资产库入库未校验敏感源路径及目录内软链；`runtime-guard.js` 遗漏媒体路径字段、部分 DSH 敏感文件名与包装 URL 解包，且 `social_publish_manage` 的 `retry_task`/`resume_paused` 缺少人工确认守卫。

将上述校验前置到 `host-kit`、`schema-lint.mjs` 与 `execution-guard.mjs` 门禁，并逐项修复契约、空参数防护与路径/确认边界后，同类 schema 失配、空值崩溃、参数错位和敏感路径绕过可在本地与 CI 阶段被稳定拦截；外部上游模型下线、网络超时与供应商限流仍属于运行期外部故障，不在此门禁覆盖承诺范围内。

## 证伪方式

- 若任意工具出现 `type` 数组、`type` 与 `oneOf` 共存、无 `properties` 的根 `oneOf`、非布尔 `additionalProperties`、缺 `items` 的 `array` 或不受支持关键字，或 `execute(null)` 抛出 `TypeError`/`ReferenceError`，说明门禁或工具防护失效。
- 若 `workflow_director` 接受嵌套数组中的未知字段（例如 `scene.cameras[0].transform.script`），或 `local-file`、`asset://`、资产库入库、`runtime-guard.js` 放行敏感文件、非系统软链或包装 URL 穿越，或 `resume_paused`/`retry_task` 未带 `confirm: true` 即可执行，说明安全修复未生效。
- 可执行验证命令：`node plugins/scripts/test-agent-tools.mjs --all --budget && node --test plugins/packages/host-kit/test/tools.test.mjs plugins/scripts/agent-tools-suite/schema-lint.test.mjs`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：收敛 `host-kit` `objectParams` 校验、收紧 `schema-lint.mjs` 与 `execution-guard.mjs` 门禁、修复 P0 工具契约与空参数崩溃、补齐工作流/资产库/网关上传/运行时守卫/社媒发布 5 处安全边界，并同步社媒前端按钮与 HTTP 路由确认语义（不改动 `budget-baseline.json`，不新增跨插件源码直引）。

### 对标 1：仓内剪辑媒体授权校验 `authorizeToolMedia.js`

- 来源：`plugins/plugins/omnimux-clip/src/media/authorizeToolMedia.js`
- 固定版本：`7212de759`
- 证据引用：`plugins/plugins/omnimux-clip/src/media/authorizeToolMedia.js`（`hasNonOsSymlinkInChain` 逐级 `lstat` 软链检查）
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接对齐安全语义。
- 借鉴点：在工作流 `localFileSecurity.ts` 中沿用逐级 `lstat` 检查并仅在 macOS 放行系统根软链 `/var -> /private/var` 与 `/tmp -> /private/tmp`，同时在存在性判定上区分 `missing`（404）与 `symlink`（403），保留既有缺失文件语义。
- 不采用及原因：不把 `omnimux-clip` 的对话消息引用白名单耦合进工作流；工作流继续由 `localFileRoutes.ts` 与 `workflowMediaProviders.ts` 共用 `localFileSecurity.ts`。
- 反面样本或已知限制：仅校验最终 `realpath` 会漏掉路径中段软链或误把缺失路径判为 `403`。

### 对标 2：仓内运行时安全守卫 `runtime-guard.js`

- 来源：`plugins/plugins/omnimux/src/tools/runtime-guard.js`
- 固定版本：`7212de759`
- 证据引用：`plugins/plugins/omnimux/src/tools/runtime-guard.js`（`PATH_ARG_KEYS`、`DSH_SENSITIVE_FILE_RE`、`LIVE_SOCIAL_PUBLISH_ACTIONS`）
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接扩展现有唯一守卫。
- 借鉴点：与 `runtime-guard.js` 同源对齐敏感目录/文件名/后缀规则，补齐媒体字段键名与 `file://`、`/api/local-file?path=`、`/omnimux-workflow/api/local-file?path=`、`/omnimux-viewer/asset?p=` 解包检查，并将 `retry_task`/`resume_paused` 纳入 `ask` 审批与 `requireConfirm` 双重门禁。
- 不采用及原因：不另起第二套独立守卫插件，以免两套规则漂移。
- 反面样本或已知限制：未解包包装 URL 或未将 `resume_paused`/`retry_task` 加入确认守卫时，调用方可绕过既有敏感路径拦截或审批询问。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅修复单点报错工具，不收紧 CI 门禁也不补前端确认参数） | 改动行数最少 | 无法阻止新 PR 再次引入不支持的 JSON Schema 关键字、`objectParams` 错误传参或 `null` 参数崩溃 | 新增工具继续漏配 `items`/`required` 或触发 `TypeError`，社媒按钮也会因缺 `confirm` 失效 | 放弃 |
| 方案 B（收紧 `host-kit`/`schema-lint`/`execution-guard` + 修复 P0 契约、空参数防护与 5 处安全边界 + 对齐社媒 UI 确认参数） | 从源头阻断同类契约漂移与路径/审批漏洞，前后端保持同一确认契约 | 改动覆盖 12 个插件，需全量重建并逐个复核单测与预算 | 仍无法替代后续批次的统一媒体解析与提示词清理，也不覆盖上游模型停用等外部故障 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一插件触发 `schema-lint` 或 `null_args_crash`、`workflow_director` 漏拦嵌套未知字段、敏感路径或软链绕过校验、或工具定义超出既有预算上限。
- 最小实验：`build:all`、`registry:build`、`test-agent-tools.mjs --all --budget`（209 个工具 5 层全部通过）、`verify:host-kit`、`typecheck`、各受影响插件单测，以及 `schema-lint.mjs` 双向撤回/恢复验证。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/workflow/agent/directorTools.test.mjs` :: `published argument JSON schema exposes only six strict actions and documents browser handoff without arbitrary data`
  - 原断言：`workflow_director` 的公开 `parameters` JSON Schema 采用顶层 `oneOf` 联合分支结构（Anthropic 非严格适配器会丢弃无 `properties` 的根 `oneOf`）。
  - 变更原因：将 `workflow_director` 公开参数扁平化为根 `properties` + `action.enum` + `required: ['action']` + `additionalProperties: false`，以满足 DSH 与模型适配器的严格 JSON Schema 子集；运行时继续通过 Zod `argsSchema` 与递归 `findUnknownFields`（含数组下标）执行严格校验。
  - 新期望证据：更新测试断言为 `schema.oneOf === undefined`、`schema.properties.action.enum` 为 6 个动作、`schema.required` 为 `['action']`、`schema.additionalProperties === false`，同时保留 `validateToolContract(h.tool)` 与 `<= 3000` 字符预算断言，并在 `directorTools.test.mjs` 17/17 全部通过（含 `scene.cameras[0].transform.script` 嵌套未知字段拒绝）。

## 回归验证

### DSH JSON Schema 严格子集与工具契约门禁

- 输入范围：合法输入覆盖扁平根对象、`action.enum`、`array` 带 `items` 与合法 `oneOf` 联合分支；反向输入覆盖不受支持关键字（`minimum`/`pattern`/`anyOf`/`$ref`/`nullable`/`minItems`）、`type` 数组、`type` 与 `oneOf` 共存、无 `properties` 的根 `oneOf`、非布尔 `additionalProperties`、缺 `items` 的 `array`、长度小于 2 的 `oneOf` 及分支内非法关键字。
- 性质：所有合法子集 Schema 通过 `validateJsonSchema` / `validateToolContract`；所有反向输入均被显式拒绝并返回可定位的错误描述，阻止不兼容 Schema 合入。
- 属性用例：`plugins/scripts/agent-tools-suite/schema-lint.test.mjs`
- 撤回后失败：仅将 `plugins/scripts/agent-tools-suite/schema-lint.mjs` 临时还原至 `7212de759` 并运行 `node --test plugins/scripts/agent-tools-suite/schema-lint.test.mjs`，出现 `pass 1, fail 3`（报错 `expected reject for {"type":"number","minimum":0}` 及 `type` 数组、缺 `items` 校验均返回 `true !== false`，`EXPECTED_FAIL_EXIT=1`）。
- 恢复后通过：恢复改动后以同一命令复跑，结果 `pass 4, fail 0`。

兄弟路径同步覆盖：`host-kit` `objectParams` 选项校验（`plugins/packages/host-kit/test/tools.test.mjs`）、`execution-guard.mjs` `execute(null)` 探针（209/209 工具通过）、`localFileRoutes.test.mjs`（敏感路径 403、软链 403、SVG 415、macOS `/var` <-> `/private/var` 对称匹配）、`protocol.test.js` 与 `gateway-upload.test.js`（`asset://` 大小写、编码穿越与软链逃逸拒绝）、`library.test.js`（敏感源、目录软链与异步 `O_NOFOLLOW` 拒绝，普通 `$DSH_HOME/omnimux/*` 放行）、`runtime-guard.test.js`（新增媒体键名、DSH 敏感文件、协议相对/包装 URL 与 `asset://` 解包、`retry_task`/`resume_paused` 询问）、`omnimux-social/src/dispatcher.test.js`（`resume_paused`/`retry_task` 缺失 `confirm` 拒绝）、`social-data.test.js` 与 `social-seams.js`（翻页参数透传、无 `query` 回退、URL 句柄提取、`posts` 禁回退 `query`）、`rival-agent-tools.test.js`（`inspiration_rival_refresh` 必填约束）与 `plaza-tools.test.ts`（`allow_switch` 切换开关）。
