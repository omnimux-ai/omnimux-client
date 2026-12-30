# P1 跨插件媒体交接矩阵、CI 必跑收口与工具错误时间窗过滤

- 关联工单：#1532
- 基准提交：bf932b96a693917f764c34d4e3256c61010414a6

## 假设

1. 在 `cross-plugin-media-matrix.test.mjs` 中补齐“真实 Hub `mediaResolver` × 虚拟句柄/受管路径 × `omnimux-clip` 与 `omnimux-video` 消费端”的双向交接矩阵，可在单测阶段拦截“同一文件上游可读、下游拒读”以及错误泄露宿主机根路径的问题。
2. 在 `.github/workflows/quality-gate.yml` 的常驻 `gates` 作业（`build-all.mjs` 之后）直接执行 `test-agent-tools.test.mjs` 与 `cross-plugin-media-matrix.test.mjs`，并在 `scripts/prepush-check.mjs` 增加纯 JS 的 `schema-lint.test.mjs`，可在仅增加约数秒开销的前提下确保每个 PR 都跑齐第 1 至 4 层工具契约、变异快照、边界探测和跨插件媒体交接校验。
3. 为 `summarizeToolErrorLogs` 与 `tool:errors` 增加 `--since`（ISO-8601 时间戳或 `30m`/`2h`/`7d` 相对时长，禁止与 `--all`/`--hours` 混用），可让 Agent 在修复后精确对比新增报错增量。

## 证伪方式

- 在 `cross-plugin-media-matrix.test.mjs` 中校验 `@inspiration/insp_handoff`、受管绝对路径、`@asset/ast_handoff`、`@asset/ast_video`、`@product/prd_handoff` 与工作区内文件在三端返回一致的 SHA-256 与 MIME，同时验证越界路径、软链逃逸、伪装 HTML MP4 与 `@/etc/passwd` 全部被拒且报错不含临时根目录。
- 运行 `node --test scripts/prepush-check.test.mjs`、`node --test plugins/scripts/verify-ci-gates.test.mjs` 与 `corepack pnpm prepush:check --strict-research`，确认 CI 语法、门禁清单与决策校验全部通过。
- 运行 `node --test plugins/plugins/omnimux/src/session/tool-error-log.test.js`（含真实 CLI 子进程调用），验证 `--since` 边界包含性、非法值报错与互斥参数拒止。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：仅调整 `quality-gate.yml` 的常驻 `gates` 测试步骤、`scripts/prepush-check.mjs` 的快速静态检查、`cross-plugin-media-matrix.test.mjs` 的交接断言以及 `tool-error-log.js`/`tool-errors.mjs` 的 `--since` 只读过滤；不改动 CI 权限、发布/打包工作流、密钥配置或 `budget-baseline.json`。

### 对标 1：仓库现有 Quality Gate 分片与预算执行顺序

- 来源：`.github/workflows/quality-gate.yml` 与 `scripts/ci-scope.mjs`
- 固定版本：基准提交 `bf932b96a693917f764c34d4e3256c61010414a6`
- 证据引用：`.github/workflows/quality-gate.yml` 的 `gates` 作业在 `build-all.mjs` 完成后仅运行 `node scripts/test-agent-tools.mjs --budget`，而 `test-agent-tools.test.mjs` 位于按条件触发的 `script-regressions` 作业中；实测本地 `test-agent-tools.test.mjs` 在插件构建后全量耗时约 4.5s。
- 证据等级：source-read
- 许可证核验：仓内自有文件（AGPL-3.0），不引入第三方代码或外部动作。
- 反面样本或已知限制：若未来新增耗时极长的插件工具且未受 `probeParameterBoundaries` 超时中止约束，`gates` 作业运行时间会上升，需通过按工具超时上限兜底。
- 借鉴点：复用 `gates` 作业已有的全量构建产物直接执行 `test-agent-tools.test.mjs` 与 `cross-plugin-media-matrix.test.mjs`，零重复安装与构建成本，且避免条件跳过。
- 不采用及原因：不移除 `script-regressions` 里的原有命令以免影响既定分片与注册表校验，也不在 `prepush:check` 中强跑需要完整插件构建产物的测试（改放零构建成本的 `schema-lint.test.mjs`）。

### 对标 2：现有跨插件媒体提供方矩阵与消费端解析链路

- 来源：`plugins/tests/integration/cross-plugin-media-matrix.test.mjs` 与 `plugins/plugins/omnimux-clip/src/media/resolveToolMedia.js`
- 固定版本：基准提交 `bf932b96a693917f764c34d4e3256c61010414a6`
- 证据引用：`cross-plugin-media-matrix.test.mjs` 已挂载 `createLibraryMediaProvider`、`createInspirationMediaProvider` 与 `createProductMediaProvider`，但未端到端把同一批虚拟句柄及受管绝对路径喂给 `resolveAuthorizedMediaDigest` 与 `assertLocalVideo` 做消费端一致性断言。
- 证据等级：source-read
- 许可证核验：仓内自有测试与模块（AGPL-3.0），不引入第三方依赖或外部二进制素材。
- 反面样本或已知限制：受管媒体路径所有权校验依赖各领域 provider 的 `readAll`/`getView` 实现；模拟夹具仍不能替代真实 Electron/CDP 与跨进程权限验收。
- 借鉴点：直接在既有集成矩阵上扩展第 3 条交接一致性测试，复用真实 provider、真实 `createMediaResolver()` 与真实消费端解析函数。
- 不采用及原因：不另起平行测试文件重复维护 PNG/MP4/HTML 夹具，不 mock 各插件私有路径规则。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 现状基线（仅 `--budget` 常驻 + 条件 `script-regressions` + 提供方单独单测） | 表面 CI 耗时最短 | 插件业务改动 PR 可能跳过工具套件第 1 至 4 层，上下游媒体拒读与旧参数回归在合并后才暴露 | 仅改单一插件消费端路径校验而未触发 `script-regressions` 时漏检 | 放弃 |
| 在 `prepush:check` 强跑全套 `build:all` + `test-agent-tools.test.mjs` | 本地拦截面最大 | 推前检查耗时飙升到数分钟，未构建 worktree 直接失败，开发体验差 | 纯文档 PR 也被迫全量构建 | 放弃 |
| `gates` 常驻跑 2 份快速契约/交接测试 + `prepush:check` 加零构建 `schema-lint` + `tool:errors --since` | 本地快、CI 必跑、不破坏既有分片，且补齐真实报错回流过滤 | `gates` 作业每次增加数秒运行时间 | 若后续新增慢工具超时，由 `probeParameterBoundaries` 快速中止兜底 | 采用 |

### 证伪条件与最小验证

- 推翻条件：如果 `gates` 作业耗时显著恶化，或 `cross-plugin-media-matrix.test.mjs` 在干净构建环境下出现偶发失败，或 `--since` 允许与 `--all`/`--hours` 混用产生歧义结果，即停下重评。
- 最小实验：依次执行 `cross-plugin-media-matrix.test.mjs`、`tool-error-log.test.js`、`prepush-check.test.mjs`、`verify-ci-gates.test.mjs`、`verify-governance-registry.test.mjs` 与 `prepush:check --strict-research`。
- 原创与许可证声明：全部改动为仓内原创实现，未复制第三方代码或外部资产。
